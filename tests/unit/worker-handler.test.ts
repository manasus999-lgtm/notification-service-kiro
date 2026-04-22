import * as fc from "fast-check";
import type { SQSEvent } from "aws-lambda";
import * as workerLogger from "../../worker/logger";
import type { QueuedNotification } from "../../shared/types";

// Import handler after any setup
import { handler } from "../../worker/handler";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function buildSqsEvent(notification: QueuedNotification): SQSEvent {
  return {
    Records: [
      {
        messageId: notification.messageId,
        receiptHandle: "receipt-handle",
        body: JSON.stringify(notification),
        attributes: {
          ApproximateReceiveCount: "1",
          SentTimestamp: "1234567890",
          SenderId: "sender",
          ApproximateFirstReceiveTimestamp: "1234567890",
        },
        messageAttributes: {},
        md5OfBody: "md5",
        eventSource: "aws:sqs",
        eventSourceARN: "arn:aws:sqs:us-east-1:123456789:test-queue",
        awsRegion: "us-east-1",
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------
const validQueuedNotificationArb = fc.oneof(
  fc.record({
    messageId: fc.uuid(),
    type: fc.constant("email" as const),
    to: fc.emailAddress(),
    message: fc.string({ minLength: 1, maxLength: 500 }),
    shouldFail: fc.oneof(fc.constant(false), fc.constant(undefined)),
  }),
  fc.record({
    messageId: fc.uuid(),
    type: fc.constant("sms" as const),
    to: fc.stringMatching(/^\+[1-9]\d{1,14}$/),
    message: fc.string({ minLength: 1, maxLength: 500 }),
    shouldFail: fc.oneof(fc.constant(false), fc.constant(undefined)),
  })
);

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
beforeEach(() => {
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Property 10: Worker logs contain required fields for successful messages
// Feature: notification-service, Property 10: Worker logs contain required fields for successful messages
// Validates: Requirements 4.2, 7.2
// ---------------------------------------------------------------------------
describe("Property 10: Worker logs contain required fields for successful messages", () => {
  it("should emit a log entry with messageId, type, to, and outcome: simulated for valid notifications", async () => {
    await fc.assert(
      fc.asyncProperty(validQueuedNotificationArb, async (notification) => {
        const logSpy = jest
          .spyOn(workerLogger, "log")
          .mockImplementation(() => {});

        const event = buildSqsEvent(notification);
        await handler(event, {} as any, {} as any);

        expect(logSpy).toHaveBeenCalledTimes(1);

        const emittedEntry = logSpy.mock.calls[0][0] as unknown as Record<string, unknown>;
        expect(emittedEntry).toHaveProperty("messageId", notification.messageId);
        expect(emittedEntry).toHaveProperty("type", notification.type);
        expect(emittedEntry).toHaveProperty("to", notification.to);
        expect(emittedEntry).toHaveProperty("outcome", "simulated");

        logSpy.mockRestore();
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Unit tests: Worker failure behavior
// Validates: Requirements 4.3, 4.4
// ---------------------------------------------------------------------------
describe("Unit tests: Worker failure behavior", () => {
  // Requirement 4.3: shouldFail: true → handler throws, log() NOT called with outcome: "simulated"
  it("should throw and not log a simulated outcome when shouldFail is true", async () => {
    const logSpy = jest
      .spyOn(workerLogger, "log")
      .mockImplementation(() => {});

    const notification: QueuedNotification = {
      messageId: "00000000-0000-4000-8000-000000000001",
      type: "email",
      to: "test@example.com",
      message: "Test message",
      shouldFail: true,
    };

    const event = buildSqsEvent(notification);

    await expect(handler(event, {} as any, {} as any)).rejects.toThrow(
      "Simulated failure"
    );

    // log() must not have been called with outcome: "simulated"
    const simulatedCalls = logSpy.mock.calls.filter((call) => {
      const entry = call[0] as unknown as Record<string, unknown>;
      return entry.outcome === "simulated";
    });
    expect(simulatedCalls).toHaveLength(0);
  });

  // Requirement 4.4: Malformed record body → handler throws a parse error
  it("should throw a parse error when the record body is malformed JSON", async () => {
    const malformedEvent: SQSEvent = {
      Records: [
        {
          messageId: "bad-record",
          receiptHandle: "receipt-handle",
          body: "this is not valid json {{{",
          attributes: {
            ApproximateReceiveCount: "1",
            SentTimestamp: "1234567890",
            SenderId: "sender",
            ApproximateFirstReceiveTimestamp: "1234567890",
          },
          messageAttributes: {},
          md5OfBody: "md5",
          eventSource: "aws:sqs",
          eventSourceARN: "arn:aws:sqs:us-east-1:123456789:test-queue",
          awsRegion: "us-east-1",
        },
      ],
    };

    await expect(handler(malformedEvent, {} as any, {} as any)).rejects.toThrow();
  });
});
