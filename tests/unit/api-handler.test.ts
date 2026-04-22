import * as fc from "fast-check";
import { SQSClient } from "@aws-sdk/client-sqs";
import type { APIGatewayProxyEvent } from "aws-lambda";
import * as loggerModule from "../../api/logger";

// ---------------------------------------------------------------------------
// Mock SQS client at module level
// ---------------------------------------------------------------------------
jest.mock("@aws-sdk/client-sqs");

const mockSend = jest.fn();
(SQSClient as jest.MockedClass<typeof SQSClient>).mockImplementation(
  () => ({ send: mockSend } as any)
);

// Import handler AFTER mocking so it picks up the mocked SQSClient
import { handler } from "../../api/handler";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function buildEvent(body: unknown): APIGatewayProxyEvent {
  return {
    httpMethod: "POST",
    path: "/notify",
    body: JSON.stringify(body),
    headers: {},
    multiValueHeaders: {},
    isBase64Encoded: false,
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as any,
    resource: "",
  };
}

function buildRawEvent(rawBody: string): APIGatewayProxyEvent {
  return {
    httpMethod: "POST",
    path: "/notify",
    body: rawBody,
    headers: {},
    multiValueHeaders: {},
    isBase64Encoded: false,
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as any,
    resource: "",
  };
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------
const validEmailArb = fc.record({
  type: fc.constant("email" as const),
  to: fc.emailAddress(),
  message: fc.string({ minLength: 1, maxLength: 500 }),
});

const validSmsArb = fc.record({
  type: fc.constant("sms" as const),
  to: fc.stringMatching(/^\+[1-9]\d{1,14}$/),
  message: fc.string({ minLength: 1, maxLength: 500 }),
});

const validNotificationRequestArb = fc.oneof(validEmailArb, validSmsArb);

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
beforeAll(() => {
  process.env.QUEUE_URL =
    "https://sqs.us-east-1.amazonaws.com/123456789/test-queue";
});

beforeEach(() => {
  jest.resetAllMocks();
  // Re-apply the mock implementation after resetAllMocks clears it
  mockSend.mockResolvedValue({});
  (SQSClient as jest.MockedClass<typeof SQSClient>).mockImplementation(
    () => ({ send: mockSend } as any)
  );
});

// ---------------------------------------------------------------------------
// Property 1: Valid requests are accepted and enqueued
// Feature: notification-service, Property 1: Valid requests are accepted and enqueued
// Validates: Requirements 1.2, 3.1
// ---------------------------------------------------------------------------
describe("Property 1: Valid requests are accepted and enqueued", () => {
  it("should return 202 with accepted status and a UUID messageId, and call SQS send", async () => {
    await fc.assert(
      fc.asyncProperty(validNotificationRequestArb, async (req) => {
        mockSend.mockResolvedValue({});

        const event = buildEvent(req);
        const result = await handler(event, {} as any, {} as any);

        expect(result).toBeDefined();
        const response = result as { statusCode: number; body: string };
        expect(response.statusCode).toBe(202);

        const body = JSON.parse(response.body);
        expect(body.status).toBe("accepted");
        expect(body.messageId).toMatch(UUID_REGEX);
        expect(mockSend).toHaveBeenCalled();
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 2: Invalid JSON bodies are rejected
// Feature: notification-service, Property 2: Invalid JSON bodies are rejected
// Validates: Requirements 1.3
// ---------------------------------------------------------------------------
describe("Property 2: Invalid JSON bodies are rejected", () => {
  it("should return 400 with exactly one error with field 'body' for any non-JSON string", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string().filter((s) => {
          try {
            JSON.parse(s);
            return false;
          } catch {
            return true;
          }
        }),
        async (invalidJsonString) => {
          const event = buildRawEvent(invalidJsonString);
          const result = await handler(event, {} as any, {} as any);

          expect(result).toBeDefined();
          const response = result as { statusCode: number; body: string };
          expect(response.statusCode).toBe(400);

          const body = JSON.parse(response.body);
          expect(body.status).toBe("error");
          expect(body.errors).toHaveLength(1);
          expect(body.errors[0].field).toBe("body");
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 3: messageIds are unique across requests
// Feature: notification-service, Property 3: messageIds are unique across requests
// Validates: Requirements 1.4
// ---------------------------------------------------------------------------
describe("Property 3: messageIds are unique across requests", () => {
  it("should assign distinct messageIds to all N valid requests", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 20 }).chain((n) =>
          fc.tuple(fc.constant(n), fc.array(validNotificationRequestArb, { minLength: n, maxLength: n }))
        ),
        async ([n, requests]) => {
          mockSend.mockResolvedValue({});

          const messageIds: string[] = [];
          for (const req of requests) {
            const event = buildEvent(req);
            const result = await handler(event, {} as any, {} as any);
            const response = result as { statusCode: number; body: string };
            expect(response.statusCode).toBe(202);
            const body = JSON.parse(response.body);
            messageIds.push(body.messageId);
          }

          const uniqueIds = new Set(messageIds);
          expect(uniqueIds.size).toBe(n);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 11: API handler emits a structured log entry for every request
// Feature: notification-service, Property 11: API handler emits a structured log entry for every request
// Validates: Requirements 7.1
// ---------------------------------------------------------------------------
describe("Property 11: API handler emits a structured log entry for every request", () => {
  it("should emit at least one log entry with method, path, and outcome for valid requests", async () => {
    await fc.assert(
      fc.asyncProperty(validNotificationRequestArb, async (req) => {
        mockSend.mockResolvedValue({});
        const logSpy = jest.spyOn(loggerModule, "log").mockImplementation(() => {});

        const event = buildEvent(req);
        await handler(event, {} as any, {} as any);

        expect(logSpy).toHaveBeenCalled();
        const calls = logSpy.mock.calls;
        const hasRequiredFields = calls.some((call) => {
          const entry = call[0] as unknown as Record<string, unknown>;
          return (
            "method" in entry &&
            "path" in entry &&
            "outcome" in entry
          );
        });
        expect(hasRequiredFields).toBe(true);

        logSpy.mockRestore();
      }),
      { numRuns: 100 }
    );
  });

  it("should emit at least one log entry with method, path, and outcome for invalid JSON bodies", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string().filter((s) => {
          try {
            JSON.parse(s);
            return false;
          } catch {
            return true;
          }
        }),
        async (invalidJsonString) => {
          const logSpy = jest.spyOn(loggerModule, "log").mockImplementation(() => {});

          const event = buildRawEvent(invalidJsonString);
          await handler(event, {} as any, {} as any);

          expect(logSpy).toHaveBeenCalled();
          const calls = logSpy.mock.calls;
          const hasRequiredFields = calls.some((call) => {
            const entry = call[0] as unknown as Record<string, unknown>;
            return (
              "method" in entry &&
              "path" in entry &&
              "outcome" in entry
            );
          });
          expect(hasRequiredFields).toBe(true);

          logSpy.mockRestore();
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Task 4.6: Unit tests for API handler error paths
// Validates: Requirements 2.7, 3.3, 7.3
// ---------------------------------------------------------------------------
describe("Unit tests: API handler error paths", () => {
  // Requirement 3.3: SQS SendMessage throws → HTTP 500 with field "queue"
  it("should return 500 with field 'queue' when SQS send throws", async () => {
    mockSend.mockRejectedValue(new Error("SQS unavailable"));

    const event = buildEvent({
      type: "email",
      to: "user@example.com",
      message: "Hello",
    });
    const result = await handler(event, {} as any, {} as any);
    const response = result as { statusCode: number; body: string };

    expect(response.statusCode).toBe(500);
    const body = JSON.parse(response.body);
    expect(body.status).toBe("error");
    expect(body.errors).toContainEqual(
      expect.objectContaining({ field: "queue" })
    );
  });

  // Requirement 2.7: Multiple invalid fields → HTTP 400 with all errors present
  it("should return 400 with all validation errors when multiple fields are invalid", async () => {
    const event = buildEvent({
      type: "invalid-type",
      to: "not-an-email",
      message: "",
      shouldFail: "not-a-boolean",
    });
    const result = await handler(event, {} as any, {} as any);
    const response = result as { statusCode: number; body: string };

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body.status).toBe("error");
    // type and message errors must be present (to is skipped when type is invalid)
    expect(body.errors.some((e: { field: string }) => e.field === "type")).toBe(true);
    expect(body.errors.some((e: { field: string }) => e.field === "message")).toBe(true);
  });

  // Unexpected thrown error → HTTP 500 with field "internal"
  it("should return 500 with field 'internal' for unexpected errors", async () => {
    // Force an unexpected error by making validate throw
    const validatorModule = await import("../../api/validator");
    const validateSpy = jest
      .spyOn(validatorModule, "validate")
      .mockImplementation(() => {
        throw new Error("Unexpected internal error");
      });

    const event = buildEvent({
      type: "email",
      to: "user@example.com",
      message: "Hello",
    });
    const result = await handler(event, {} as any, {} as any);
    const response = result as { statusCode: number; body: string };

    expect(response.statusCode).toBe(500);
    const body = JSON.parse(response.body);
    expect(body.status).toBe("error");
    expect(body.errors).toContainEqual(
      expect.objectContaining({ field: "internal" })
    );

    validateSpy.mockRestore();
  });

  // Requirement 7.3: Error log entries contain errorMessage and stackTrace (SQS failure)
  it("should include errorMessage and stackTrace in log entry when SQS send throws", async () => {
    mockSend.mockRejectedValue(new Error("SQS connection failed"));
    const logSpy = jest.spyOn(loggerModule, "log").mockImplementation(() => {});

    const event = buildEvent({
      type: "email",
      to: "user@example.com",
      message: "Hello",
    });
    await handler(event, {} as any, {} as any);

    const errorLogCall = logSpy.mock.calls.find((call) => {
      const entry = call[0] as unknown as Record<string, unknown>;
      return entry.level === "ERROR";
    });

    expect(errorLogCall).toBeDefined();
    const errorEntry = errorLogCall![0] as unknown as Record<string, unknown>;
    expect(errorEntry).toHaveProperty("errorMessage");
    expect(errorEntry).toHaveProperty("stackTrace");

    logSpy.mockRestore();
  });

  // Requirement 7.3: Error log entries contain errorMessage and stackTrace (unexpected error)
  it("should include errorMessage and stackTrace in log entry for unexpected errors", async () => {
    const validatorModule = await import("../../api/validator");
    const validateSpy = jest
      .spyOn(validatorModule, "validate")
      .mockImplementation(() => {
        throw new Error("Unexpected boom");
      });
    const logSpy = jest.spyOn(loggerModule, "log").mockImplementation(() => {});

    const event = buildEvent({
      type: "email",
      to: "user@example.com",
      message: "Hello",
    });
    await handler(event, {} as any, {} as any);

    const errorLogCall = logSpy.mock.calls.find((call) => {
      const entry = call[0] as unknown as Record<string, unknown>;
      return entry.level === "ERROR";
    });

    expect(errorLogCall).toBeDefined();
    const errorEntry = errorLogCall![0] as unknown as Record<string, unknown>;
    expect(errorEntry).toHaveProperty("errorMessage");
    expect(errorEntry).toHaveProperty("stackTrace");

    validateSpy.mockRestore();
    logSpy.mockRestore();
  });
});
