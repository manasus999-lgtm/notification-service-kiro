# Implementation Plan: Notification Service

## Overview

Implement an asynchronous notification dispatch system on AWS serverless infrastructure using TypeScript and Node.js. The implementation proceeds in layers: shared types and project scaffolding first, then the validator, then the API handler, then the worker, and finally the CDK infrastructure stack. Tests are co-located with each component to catch regressions early.

## Tasks

- [x] 1. Scaffold project structure and shared types
  - Create the folder structure: `/api`, `/worker`, `/shared`, `/infra/bin`, `/infra/lib`, `/tests/unit`, `/tests/infra`
  - Create `package.json` with dependencies: `aws-cdk-lib`, `aws-lambda`, `@aws-sdk/client-sqs`, `uuid`, `fast-check`, `jest`, `ts-jest`, `@types/aws-lambda`, `@types/uuid`, `@types/jest`, `typescript`
  - Create `tsconfig.json` targeting Node.js LTS (ES2022, `moduleResolution: node`)
  - Create `jest.config.ts` configured for `ts-jest`
  - Create `shared/types.ts` with all shared interfaces: `NotificationRequest`, `QueuedNotification`, `AcceptedResponse`, `ErrorResponse`, `ValidationError`, `ApiLogEntry`, `WorkerLogEntry`
  - _Requirements: 1.2, 1.4, 2.1–2.8, 3.1, 4.2, 7.1, 7.2_

- [x] 2. Implement the validator
  - [x] 2.1 Implement `api/validator.ts`
    - Export `validate(body: unknown): ValidationError[]`
    - Validate `type` (must be `"email"` or `"sms"`), `to` (email regex when `type="email"`, E.164 regex when `type="sms"`), `message` (non-empty, ≤ 500 chars), `shouldFail` (boolean if present)
    - Collect **all** errors before returning — do not fail-fast
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.8_

  - [x] 2.2 Write property test for invalid `type` values (Property 4)
    - **Property 4: Invalid type values produce a type validation error**
    - **Validates: Requirements 2.1**
    - Use `fc.string().filter(s => s !== "email" && s !== "sms")` as the arbitrary
    - Assert `errors.some(e => e.field === "type")` is true

  - [x] 2.3 Write property test for invalid email addresses (Property 5)
    - **Property 5: Invalid email addresses produce a "to" validation error**
    - **Validates: Requirements 2.2**
    - Use a string arbitrary that does not match the email regex
    - Assert `errors.some(e => e.field === "to")` is true when `type="email"`

  - [x] 2.4 Write property test for invalid E.164 phone numbers (Property 6)
    - **Property 6: Invalid E.164 phone numbers produce a "to" validation error**
    - **Validates: Requirements 2.3**
    - Use a string arbitrary that does not match `/^\+[1-9]\d{1,14}$/`
    - Assert `errors.some(e => e.field === "to")` is true when `type="sms"`

  - [x] 2.5 Write property test for messages exceeding 500 characters (Property 7)
    - **Property 7: Messages exceeding 500 characters produce a length validation error**
    - **Validates: Requirements 2.5**
    - Use `fc.string({ minLength: 501 })` as the arbitrary
    - Assert `errors.some(e => e.field === "message")` is true

  - [x] 2.6 Write property test for non-boolean `shouldFail` values (Property 8)
    - **Property 8: Non-boolean shouldFail values produce a validation error**
    - **Validates: Requirements 2.6**
    - Use `fc.anything().filter(v => typeof v !== "boolean" && v !== undefined)` as the arbitrary
    - Assert `errors.some(e => e.field === "shouldFail")` is true

  - [x] 2.7 Write property test for all-errors-collected behavior (Property 9)
    - **Property 9: All validation errors are collected in a single pass**
    - **Validates: Requirements 2.8**
    - Generate requests with K ≥ 2 invalid fields using a composite arbitrary
    - Assert that the returned errors array contains at least one error per invalid field

  - [x] 2.8 Write unit tests for validator edge cases
    - Test empty `message` → error `{"field": "message", "message": "message must be a non-empty string"}`
    - Test absent `message` → same error
    - Test `shouldFail: true` and `shouldFail: false` → no error
    - Test a fully valid email request → empty errors array
    - Test a fully valid SMS request → empty errors array
    - _Requirements: 2.4, 2.6_

- [x] 3. Implement the logger
  - Create `api/logger.ts` exporting `log(entry: LogEntry): void` that writes `JSON.stringify(entry)` to `stdout`
  - The same module (or a re-export) is used by the worker
  - _Requirements: 7.1, 7.2, 7.3_

- [x] 4. Implement the API handler
  - [x] 4.1 Implement `api/handler.ts`
    - Export `handler: APIGatewayProxyHandler`
    - Parse request body as JSON; on parse failure return 400 with `{"field": "body", "message": "Request body must be valid JSON"}`
    - Invoke `validate()`; on errors return 400 with all collected errors
    - On success: generate UUID v4 `messageId`, publish `QueuedNotification` to SQS Main Queue, return 202 with `{"status": "accepted", "messageId": "..."}`
    - On SQS failure: return 500 with `{"field": "queue", "message": "Failed to enqueue notification request"}`
    - Wrap entire lifecycle in try/catch; unexpected errors return 500 with `{"field": "internal", "message": "Internal server error"}`
    - Emit a structured `ApiLogEntry` via the logger for every request path
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.7, 3.1, 3.2, 3.3, 7.1, 7.3_

  - [x] 4.2 Write property test for valid requests accepted and enqueued (Property 1)
    - **Property 1: Valid requests are accepted and enqueued**
    - **Validates: Requirements 1.2, 3.1**
    - Build a `validNotificationRequestArb` covering all valid `type`/`to`/`message`/`shouldFail` combinations
    - Mock `SQSClient.send` to resolve successfully
    - Assert `statusCode === 202`, `body.status === "accepted"`, `body.messageId` matches UUID v4 regex, and `mockSend` was called with the payload

  - [x] 4.3 Write property test for invalid JSON bodies rejected (Property 2)
    - **Property 2: Invalid JSON bodies are rejected**
    - **Validates: Requirements 1.3**
    - Use `fc.string().filter(s => { try { JSON.parse(s); return false; } catch { return true; } })` as the arbitrary
    - Assert `statusCode === 400` and exactly one error with `field: "body"`

  - [x] 4.4 Write property test for unique messageIds (Property 3)
    - **Property 3: messageIds are unique across requests**
    - **Validates: Requirements 1.4**
    - Generate N valid requests (N between 2 and 20), process each through the handler
    - Collect all returned `messageId` values and assert they are all distinct

  - [x] 4.5 Write property test for structured log emission on every request (Property 11)
    - **Property 11: API handler emits a structured log entry for every request**
    - **Validates: Requirements 7.1**
    - Spy on `log()` for both valid and invalid requests
    - Assert at least one call per request where the entry is valid JSON containing `method`, `path`, and `outcome`

  - [x] 4.6 Write unit tests for API handler error paths
    - Test SQS `SendMessage` throws → HTTP 500 with `{"field": "queue", ...}` body
    - Test multiple invalid fields → HTTP 400 with all errors present in response body
    - Test unexpected thrown error → HTTP 500 with `{"field": "internal", ...}` body
    - Test error log entries contain `errorMessage` and `stackTrace`
    - _Requirements: 2.7, 3.3, 7.3_

- [x] 5. Checkpoint — Ensure all tests pass
  - Run `npx jest --testPathPattern="tests/unit/(validator|api-handler)"` and confirm all tests pass. Ask the user if any questions arise.

- [x] 6. Implement the worker handler
  - [x] 6.1 Implement `worker/handler.ts`
    - Export `handler: SQSHandler`
    - Iterate over `event.Records`; parse each record body as `QueuedNotification`
    - If `shouldFail` is `true`: throw `new Error("Simulated failure")` — do NOT catch
    - Otherwise: emit a structured `WorkerLogEntry` via the logger with `outcome: "simulated"` and return normally
    - No top-level try/catch — errors must propagate for SQS retry
    - _Requirements: 4.1, 4.2, 4.3, 4.4_

  - [x] 6.2 Write property test for worker success log fields (Property 10)
    - **Property 10: Worker logs contain required fields for successful messages**
    - **Validates: Requirements 4.2, 7.2**
    - Generate valid `QueuedNotification` objects with `shouldFail` absent or `false`
    - Spy on `log()` and assert the emitted entry is valid JSON containing `messageId`, `type`, `to`, and `outcome: "simulated"`

  - [x] 6.3 Write unit tests for worker failure behavior
    - Test `shouldFail: true` → handler throws, `log()` is NOT called with `outcome: "simulated"`
    - Test malformed record body → handler throws a parse error
    - _Requirements: 4.3, 4.4_

- [x] 7. Checkpoint — Ensure all tests pass
  - Run `npx jest --testPathPattern="tests/unit/worker-handler"` and confirm all tests pass. Ask the user if any questions arise.

- [x] 8. Implement the CDK infrastructure stack
  - [x] 8.1 Implement `infra/lib/notification-stack.ts`
    - Define DLQ (`Queue`) with `retentionPeriod: Duration.days(14)`
    - Define Main Queue (`Queue`) with `deadLetterQueue: { queue: dlq, maxReceiveCount: 3 }`
    - Define API Handler Lambda (`NodejsFunction`) with `NODEJS_22_X` runtime, pointing to `api/handler.ts`; grant `mainQueue.grantSendMessages(apiHandler)`
    - Define Worker Lambda (`NodejsFunction`) with `NODEJS_22_X` runtime, pointing to `worker/handler.ts`; add `SqsEventSource(mainQueue)` as event source
    - Define `RestApi` with a `POST /notify` resource backed by the API Handler Lambda integration
    - Pass Main Queue URL as an environment variable to the API Handler Lambda
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 5.1, 5.2, 5.3, 6.1, 6.2, 6.3_

  - [x] 8.2 Implement `infra/bin/app.ts`
    - Instantiate the CDK `App` and `NotificationStack`
    - _Requirements: 8.1_

  - [x] 8.3 Write CDK snapshot tests in `tests/infra/notification-stack.test.ts`
    - Synthesize the stack and assert:
      - Two SQS queues exist as distinct CloudFormation resources
      - DLQ retention period = 1,209,600 seconds (14 days)
      - Main Queue redrive policy: `maxReceiveCount: 3`, `deadLetterTargetArn` references DLQ
      - API Handler Lambda runtime = `nodejs22.x`, has `sqs:SendMessage` IAM permission on Main Queue
      - Worker Lambda runtime = `nodejs22.x`, has SQS event source mapping to Main Queue
      - API Gateway has a `POST /notify` resource
    - _Requirements: 5.1, 5.2, 5.3, 6.1, 6.3, 8.1–8.5_

- [x] 9. Final checkpoint — Ensure all tests pass
  - Run `npx jest` to execute the full test suite (unit, property, and CDK snapshot tests) and confirm all pass. Ask the user if any questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation at logical boundaries
- Property tests use `fast-check` v4.x with a minimum of 100 iterations per property (`numRuns: 100`)
- Unit tests cover specific examples and edge cases not suited to property testing
- The worker has no top-level try/catch by design — errors must propagate for SQS retry to function correctly
- All Lambda functions use `NODEJS_22_X` runtime (latest Node.js LTS)
