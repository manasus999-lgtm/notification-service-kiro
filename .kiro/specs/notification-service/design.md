# Design Document

## Notification Service

---

## Overview

The Notification Service is an asynchronous notification dispatch system built on AWS serverless infrastructure. Clients submit notification requests (email or SMS) via an HTTP API. The API handler validates the request and enqueues it for background processing; a separate worker Lambda consumes the queue and simulates delivery. Failed messages are retried automatically and eventually moved to a Dead Letter Queue (DLQ) for inspection.

The system is designed around three core principles:

- **Decoupling**: The API handler never delivers notifications directly — it only validates and enqueues. This keeps the HTTP response fast and independent of delivery latency.
- **Reliability**: SQS provides at-least-once delivery with configurable retries. The DLQ captures exhausted messages without data loss.
- **Observability**: Both Lambda functions emit structured JSON logs to CloudWatch, enabling queryable audit trails and error diagnostics.

### Key Design Decisions

- **TypeScript + Node.js (LTS)**: Consistent language across API handler, worker, and CDK infrastructure code. Strong typing reduces runtime errors in validation logic.
- **SQS Standard Queue**: Sufficient for this use case; at-least-once delivery with the worker being idempotent-safe (simulated sends have no real side effects).
- **`shouldFail` flag**: Enables deterministic failure injection for testing the retry/DLQ path without external dependencies.
- **`fast-check`** for property-based testing: The leading TypeScript PBT library with rich arbitraries and automatic shrinking.

---

## Architecture

```mermaid
graph TD
    Client -->|POST /notify| APIGW[API Gateway]
    APIGW --> APIHandler[API Handler Lambda]
    APIHandler -->|valid request| MainQueue[SQS Main Queue]
    APIHandler -->|invalid request| Client
    MainQueue --> Worker[Worker Lambda]
    Worker -->|shouldFail=true, throws| MainQueue
    MainQueue -->|after 3 failures| DLQ[SQS Dead Letter Queue]
    Worker -->|success| CloudWatch[CloudWatch Logs]
    APIHandler --> CloudWatch
```

### Request Flow

1. Client sends `POST /notify` with a JSON body.
2. API Gateway forwards the request to the **API Handler Lambda**.
3. The API Handler:
   - Parses and validates the request body.
   - On validation failure: returns HTTP 400 with all errors.
   - On success: assigns a `messageId` (UUID v4), publishes to the **Main Queue**, returns HTTP 202.
4. The **Worker Lambda** is triggered by SQS event source mapping.
5. The Worker:
   - Processes each record from the SQS batch.
   - If `shouldFail` is `false` or absent: logs success, returns normally (SQS deletes the message).
   - If `shouldFail` is `true`: throws an error (SQS retains the message for retry).
6. After 3 failed receive attempts, SQS moves the message to the **DLQ**.

---

## Components and Interfaces

### Folder Structure

```
/
├── api/
│   ├── handler.ts          # Lambda entry point for POST /notify
│   ├── validator.ts        # Field validation logic
│   └── logger.ts           # Structured JSON logger (shared)
├── worker/
│   ├── handler.ts          # Lambda entry point for SQS events
│   └── logger.ts           # Structured JSON logger (shared or re-exported)
├── shared/
│   └── types.ts            # Shared TypeScript types
├── infra/
│   ├── bin/
│   │   └── app.ts          # CDK app entry point
│   └── lib/
│       └── notification-stack.ts  # CDK stack definition
├── package.json
└── tsconfig.json
```

### API Handler Lambda

**Entry point**: `api/handler.ts`

```typescript
// Handler signature
export const handler: APIGatewayProxyHandler = async (event) => { ... }
```

Responsibilities:
- Parse the raw request body as JSON (return 400 on parse failure).
- Invoke the Validator with the parsed body.
- On validation errors: return 400 with all collected errors.
- On success: generate a UUID `messageId`, publish to SQS, return 202.
- On SQS publish failure: return 500.
- Emit a structured log entry for every request.

### Validator

**Module**: `api/validator.ts`

```typescript
export interface ValidationError {
  field: string;
  message: string;
}

export function validate(body: unknown): ValidationError[]
```

Responsibilities:
- Collect **all** validation errors (not fail-fast).
- Validate `type`, `to` (conditional on `type`), `message`, and `shouldFail`.
- Return an empty array when the request is valid.

### Worker Lambda

**Entry point**: `worker/handler.ts`

```typescript
export const handler: SQSHandler = async (event) => { ... }
```

Responsibilities:
- Iterate over `event.Records`.
- Parse each record body as a `NotificationRequest`.
- If `shouldFail` is `true`: throw an error (do not catch).
- Otherwise: log a structured success entry.
- Never swallow errors — let SQS manage retries.

### Logger

**Module**: `api/logger.ts` (re-used or re-exported for worker)

```typescript
export function log(entry: LogEntry): void
```

Emits a JSON-serialized log entry to `stdout` (CloudWatch captures Lambda stdout automatically).

### CDK Stack

**Module**: `infra/lib/notification-stack.ts`

Defines:
- `Queue` (DLQ) with 14-day retention.
- `Queue` (Main Queue) with `deadLetterQueue: { queue: dlq, maxReceiveCount: 3 }`.
- `Function` (API Handler) with SQS send permissions.
- `Function` (Worker) with `SqsEventSource` on the Main Queue.
- `RestApi` with a `POST /notify` resource backed by the API Handler.

---

## Data Models

### NotificationRequest

The JSON payload submitted by clients and stored in SQS.

```typescript
interface NotificationRequest {
  type: "email" | "sms";
  to: string;           // email address or E.164 phone number
  message: string;      // 1–500 characters
  shouldFail?: boolean; // optional; defaults to false
}
```

### AcceptedResponse (HTTP 202)

```typescript
interface AcceptedResponse {
  status: "accepted";
  messageId: string;  // UUID v4
}
```

### ErrorResponse (HTTP 400 / 500)

```typescript
interface ValidationError {
  field: string;
  message: string;
}

interface ErrorResponse {
  status: "error";
  errors: ValidationError[];
}
```

### SQS Message Body

The message published to the Main Queue is the `NotificationRequest` JSON plus the assigned `messageId`:

```typescript
interface QueuedNotification extends NotificationRequest {
  messageId: string;
}
```

### Log Entry (API Handler)

```typescript
interface ApiLogEntry {
  timestamp: string;       // ISO 8601
  level: "INFO" | "ERROR";
  method: string;          // e.g. "POST"
  path: string;            // e.g. "/notify"
  outcome: "accepted" | "validation_error" | "enqueue_failure";
  messageId?: string;
  errors?: ValidationError[];
  errorMessage?: string;
  stackTrace?: string;
}
```

### Log Entry (Worker)

```typescript
interface WorkerLogEntry {
  timestamp: string;
  level: "INFO" | "ERROR";
  messageId: string;
  type: "email" | "sms";
  to: string;
  outcome: "simulated" | "failed";
  errorMessage?: string;
  stackTrace?: string;
}
```

### Validation Rules Summary

| Field        | Rule                                                                 |
|--------------|----------------------------------------------------------------------|
| `type`       | Must be `"email"` or `"sms"`                                         |
| `to`         | Valid email when `type="email"`; E.164 format when `type="sms"`      |
| `message`    | Non-empty string, max 500 characters                                 |
| `shouldFail` | Boolean if present; absence is treated as `false`                   |

**Email validation**: RFC 5322-compatible regex (e.g. `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`).  
**E.164 validation**: `/^\+[1-9]\d{1,14}$/` — a `+` followed by 2–15 digits, first digit non-zero.


---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The following properties are derived from the acceptance criteria. Infrastructure-only criteria (SMOKE/INTEGRATION) are excluded from property-based testing and covered by CDK snapshot tests and integration tests instead.

---

### Property 1: Valid requests are accepted and enqueued

*For any* valid `NotificationRequest` (any combination of `type`, valid `to`, non-empty `message` ≤ 500 chars, optional boolean `shouldFail`), the API handler SHALL return HTTP 202 with `status: "accepted"` and a non-empty `messageId`, AND SHALL invoke SQS `SendMessage` with the request payload.

**Validates: Requirements 1.2, 3.1**

---

### Property 2: Invalid JSON bodies are rejected

*For any* string that is not valid JSON, the API handler SHALL return HTTP 400 with `status: "error"` and exactly one error `{"field": "body", "message": "Request body must be valid JSON"}`.

**Validates: Requirements 1.3**

---

### Property 3: messageIds are unique across requests

*For any* collection of N valid `NotificationRequest` objects processed by the API handler, all N returned `messageId` values SHALL be distinct (no two requests share the same `messageId`).

**Validates: Requirements 1.4**

---

### Property 4: Invalid type values produce a type validation error

*For any* string that is not `"email"` or `"sms"`, when used as the `type` field of a `NotificationRequest`, the validator SHALL include the error `{"field": "type", "message": "type must be either 'email' or 'sms'"}` in its output.

**Validates: Requirements 2.1**

---

### Property 5: Invalid email addresses produce a "to" validation error

*For any* string that does not match the email address format, when used as the `to` field with `type: "email"`, the validator SHALL include the error `{"field": "to", "message": "to must be a valid email address when type is 'email'"}` in its output.

**Validates: Requirements 2.2**

---

### Property 6: Invalid E.164 phone numbers produce a "to" validation error

*For any* string that does not match the E.164 format (`/^\+[1-9]\d{1,14}$/`), when used as the `to` field with `type: "sms"`, the validator SHALL include the error `{"field": "to", "message": "to must be a valid phone number in E.164 format when type is 'sms'"}` in its output.

**Validates: Requirements 2.3**

---

### Property 7: Messages exceeding 500 characters produce a length validation error

*For any* string with length greater than 500, when used as the `message` field of a `NotificationRequest`, the validator SHALL include the error `{"field": "message", "message": "message must not exceed 500 characters"}` in its output.

**Validates: Requirements 2.5**

---

### Property 8: Non-boolean shouldFail values produce a validation error

*For any* value that is not a boolean (e.g. strings, numbers, objects, arrays, null), when used as the `shouldFail` field of a `NotificationRequest`, the validator SHALL include the error `{"field": "shouldFail", "message": "shouldFail must be a boolean if provided"}` in its output.

**Validates: Requirements 2.6**

---

### Property 9: All validation errors are collected in a single pass

*For any* `NotificationRequest` with K distinct invalid fields (K ≥ 2), the validator SHALL return at least K errors — one for each invalid field — in a single call, without stopping at the first error encountered.

**Validates: Requirements 2.8**

---

### Property 10: Worker logs contain required fields for successful messages

*For any* valid `QueuedNotification` with `shouldFail` absent or `false`, when processed by the worker handler, the emitted log entry SHALL be valid JSON and SHALL contain the fields `messageId`, `type`, `to`, and `outcome: "simulated"`.

**Validates: Requirements 4.2, 7.2**

---

### Property 11: API handler emits a structured log entry for every request

*For any* inbound request (valid or invalid), the API handler SHALL emit at least one log entry that is valid JSON and contains the fields `method`, `path`, and `outcome`.

**Validates: Requirements 7.1**

---

## Error Handling

### API Handler Error Scenarios

| Scenario | HTTP Status | Response Body |
|---|---|---|
| Request body is not valid JSON | 400 | `{"status":"error","errors":[{"field":"body","message":"Request body must be valid JSON"}]}` |
| One or more field validation failures | 400 | `{"status":"error","errors":[...all errors...]}` |
| SQS `SendMessage` throws | 500 | `{"status":"error","errors":[{"field":"queue","message":"Failed to enqueue notification request"}]}` |
| Unexpected internal error | 500 | `{"status":"error","errors":[{"field":"internal","message":"Internal server error"}]}` |

**Design principle**: The API handler wraps the entire request lifecycle in a try/catch. JSON parse errors and validation errors are handled explicitly. Any other thrown error falls through to the generic 500 handler. All error paths emit a structured log entry including `errorMessage` and `stackTrace`.

### Worker Error Scenarios

| Scenario | Behavior |
|---|---|
| `shouldFail: true` | Worker throws `Error("Simulated failure")`. SQS retains the message for retry. |
| Malformed SQS record body | Worker throws a parse error. SQS retains the message for retry. |
| Any unhandled error | Error propagates out of the handler. SQS retains the message for retry. |

**Design principle**: The worker has **no top-level try/catch**. Errors must propagate so SQS can manage retries. The only logging that occurs is on the success path. Error details are captured by Lambda's built-in error logging in CloudWatch.

### SQS Retry and DLQ Flow

```
Attempt 1 → Worker throws → SQS retains message (receiveCount=1)
Attempt 2 → Worker throws → SQS retains message (receiveCount=2)
Attempt 3 → Worker throws → SQS retains message (receiveCount=3)
After attempt 3 → SQS moves message to DLQ (maxReceiveCount=3 exceeded)
```

The DLQ retains messages for 14 days, giving operators a window to inspect and reprocess.

---

## Testing Strategy

### Overview

The testing strategy uses a dual approach:

- **Unit / property tests**: Cover the pure logic of the validator, API handler (with mocked SQS), and worker handler. Use `fast-check` for property-based tests.
- **CDK snapshot tests**: Verify infrastructure configuration (queue settings, IAM permissions, Lambda runtimes, event source mappings).
- **Integration tests**: Verify end-to-end flow in a deployed or local-stack environment (optional, for CI/CD pipelines).

### Test Framework

- **Test runner**: [Jest](https://jestjs.io/) (standard for TypeScript/Node.js Lambda projects)
- **Property-based testing**: [fast-check](https://github.com/dubzzz/fast-check) v4.x — the leading TypeScript PBT library with rich arbitraries and automatic shrinking
- **CDK testing**: `aws-cdk-lib/assertions` (built-in CDK snapshot and fine-grained assertions)
- **Mocking**: Jest's built-in mock functions (`jest.fn()`, `jest.spyOn()`) for SQS client and logger

### Property-Based Test Configuration

Each property-based test runs a **minimum of 100 iterations** (fast-check default). Tests are tagged with a comment referencing the design property they validate.

Tag format: `// Feature: notification-service, Property <N>: <property_text>`

### Test File Structure

```
tests/
├── unit/
│   ├── validator.test.ts       # Properties 4–9 (validator logic)
│   ├── api-handler.test.ts     # Properties 1–3, 11 (handler with mocked SQS)
│   └── worker-handler.test.ts  # Property 10 (worker with captured logs)
└── infra/
    └── notification-stack.test.ts  # CDK snapshot tests (Requirements 5, 6, 8)
```

### Property Test Implementations

**Property 1** — Valid requests accepted and enqueued:
```typescript
// Feature: notification-service, Property 1: Valid requests are accepted and enqueued
fc.assert(fc.asyncProperty(validNotificationRequestArb, async (req) => {
  const mockSend = jest.fn().mockResolvedValue({});
  const result = await handler(buildEvent(req), mockSend);
  expect(result.statusCode).toBe(202);
  expect(JSON.parse(result.body).status).toBe("accepted");
  expect(JSON.parse(result.body).messageId).toMatch(UUID_REGEX);
  expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining(req.type) }));
}), { numRuns: 100 });
```

**Property 4** — Invalid type values:
```typescript
// Feature: notification-service, Property 4: Invalid type values produce a type validation error
fc.assert(fc.property(
  fc.string().filter(s => s !== "email" && s !== "sms"),
  (invalidType) => {
    const errors = validate({ type: invalidType, to: "a@b.com", message: "hello" });
    expect(errors.some(e => e.field === "type")).toBe(true);
  }
), { numRuns: 100 });
```

**Property 9** — All errors collected:
```typescript
// Feature: notification-service, Property 9: All validation errors are collected in a single pass
fc.assert(fc.property(multiInvalidRequestArb, (req) => {
  const errors = validate(req);
  const invalidFields = computeExpectedInvalidFields(req);
  invalidFields.forEach(field => {
    expect(errors.some(e => e.field === field)).toBe(true);
  });
}), { numRuns: 100 });
```

### Unit Tests (Example-Based)

Cover specific scenarios not suited to property testing:

- **2.4**: Empty and absent `message` field → validation error
- **2.7**: Multiple invalid fields → HTTP 400 with all errors in response
- **3.3**: SQS `SendMessage` throws → HTTP 500 with correct error body
- **4.3 / 4.4**: Worker with `shouldFail: true` → throws, no success log
- **7.3**: Error conditions → log entry contains `errorMessage` and `stackTrace`

### CDK Snapshot Tests

Verify synthesized CloudFormation template contains:

- Two SQS queues (Main Queue and DLQ) as distinct resources
- DLQ retention period = 14 days (1,209,600 seconds)
- Main Queue redrive policy: `maxReceiveCount: 3`, target = DLQ ARN
- API Handler Lambda: `NODEJS_22_X` runtime, `sqs:SendMessage` IAM permission on Main Queue
- Worker Lambda: `NODEJS_22_X` runtime, SQS event source mapping to Main Queue
- API Gateway: `POST /notify` resource backed by API Handler Lambda

### Integration Tests (Optional)

Run against a deployed stack or [LocalStack](https://localstack.cloud/):

- Submit a valid request → verify message appears in Main Queue
- Submit a `shouldFail: true` request → verify message moves to DLQ after 3 attempts
- Submit an invalid request → verify HTTP 400 and no SQS message

### Test Coverage Targets

| Layer | Target |
|---|---|
| Validator (`validator.ts`) | 100% branch coverage |
| API Handler (`api/handler.ts`) | ≥ 90% branch coverage |
| Worker Handler (`worker/handler.ts`) | 100% branch coverage |
| CDK Stack | All resource configurations verified by snapshot |
