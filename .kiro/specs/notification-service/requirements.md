# Requirements Document

## Introduction

The Notification Service is an asynchronous notification dispatch system that exposes an HTTP API for clients to submit notification requests. The API validates incoming requests and enqueues valid ones for background processing by a worker. The worker simulates sending notifications via email or SMS. Failed processing attempts are retried automatically, and messages that exhaust all retries are moved to a Dead Letter Queue (DLQ) for inspection. The system is deployed on AWS using API Gateway, Lambda, and SQS, with infrastructure defined in AWS CDK.

## Glossary

- **API_Handler**: The AWS Lambda function that handles HTTP requests from API Gateway.
- **Worker**: The AWS Lambda function that consumes messages from the Main Queue and processes notifications.
- **Main_Queue**: The Amazon SQS queue that holds validated notification requests awaiting processing.
- **DLQ**: The Dead Letter Queue — a separate Amazon SQS queue that receives messages after all retry attempts have been exhausted.
- **Notification_Request**: A JSON payload submitted by a client containing `type`, `to`, `message`, and optionally `shouldFail`.
- **Validator**: The component within the API_Handler responsible for validating Notification_Request fields.
- **Logger**: The structured JSON logging component used by both the API_Handler and Worker.
- **messageId**: A unique identifier assigned to each accepted Notification_Request by the API_Handler.

---

## Requirements

### Requirement 1: Submit Notification Request

**User Story:** As a client, I want to submit a notification request via HTTP, so that I can trigger an email or SMS notification asynchronously.

#### Acceptance Criteria

1. THE API_Handler SHALL expose a `POST /notify` endpoint via API Gateway.
2. WHEN a `POST /notify` request is received with a valid JSON body, THE API_Handler SHALL return an HTTP 202 response with body `{"status": "accepted", "messageId": "<uuid>"}`.
3. WHEN a `POST /notify` request is received with a body that is not valid JSON, THE API_Handler SHALL return an HTTP 400 response with body `{"status": "error", "errors": [{"field": "body", "message": "Request body must be valid JSON"}]}`.
4. THE API_Handler SHALL assign a unique `messageId` to each accepted Notification_Request.

---

### Requirement 2: Validate Notification Request Fields

**User Story:** As a client, I want to receive clear validation errors for malformed requests, so that I can correct my input without ambiguity.

#### Acceptance Criteria

1. WHEN a Notification_Request is received where `type` is not `"email"` or `"sms"`, THE Validator SHALL include an error `{"field": "type", "message": "type must be either 'email' or 'sms'"}` in the response.
2. WHEN a Notification_Request is received where `type` is `"email"` and `to` is not a valid email address, THE Validator SHALL include an error `{"field": "to", "message": "to must be a valid email address when type is 'email'"}` in the response.
3. WHEN a Notification_Request is received where `type` is `"sms"` and `to` is not a valid E.164 phone number, THE Validator SHALL include an error `{"field": "to", "message": "to must be a valid phone number in E.164 format when type is 'sms'"}` in the response.
4. WHEN a Notification_Request is received where `message` is an empty string or absent, THE Validator SHALL include an error `{"field": "message", "message": "message must be a non-empty string"}` in the response.
5. WHEN a Notification_Request is received where `message` exceeds 500 characters, THE Validator SHALL include an error `{"field": "message", "message": "message must not exceed 500 characters"}` in the response.
6. WHEN a Notification_Request is received where `shouldFail` is present and is not a boolean, THE Validator SHALL include an error `{"field": "shouldFail", "message": "shouldFail must be a boolean if provided"}` in the response.
7. WHEN a Notification_Request contains one or more validation errors, THE API_Handler SHALL return an HTTP 400 response containing all validation errors in the format `{"status": "error", "errors": [{"field": "string", "message": "string"}]}`.
8. THE Validator SHALL collect and return all validation errors in a single response rather than stopping at the first error.

---

### Requirement 3: Enqueue Valid Notification Requests

**User Story:** As a system operator, I want valid notification requests to be queued for async processing, so that the API remains responsive and decoupled from notification delivery.

#### Acceptance Criteria

1. WHEN a Notification_Request passes all validation checks, THE API_Handler SHALL publish the Notification_Request as a message to the Main_Queue before returning the HTTP 202 response.
2. THE API_Handler SHALL NOT attempt to send a notification directly; all delivery is delegated to the Worker via the Main_Queue.
3. IF the API_Handler fails to publish a message to the Main_Queue, THEN THE API_Handler SHALL return an HTTP 500 response with body `{"status": "error", "errors": [{"field": "queue", "message": "Failed to enqueue notification request"}]}`.

---

### Requirement 4: Process Notification Messages

**User Story:** As a system operator, I want a worker to consume queued messages and simulate notification delivery, so that notifications are processed asynchronously and reliably.

#### Acceptance Criteria

1. WHEN a message is available on the Main_Queue, THE Worker SHALL consume and process it.
2. WHEN processing a message where `shouldFail` is `false` or absent, THE Worker SHALL log a structured JSON entry indicating the notification type, recipient (`to`), and a confirmation that the notification was simulated successfully.
3. WHEN processing a message where `shouldFail` is `true`, THE Worker SHALL throw an error without logging a success entry, so that the SQS retry mechanism is triggered.
4. THE Worker SHALL NOT swallow errors; any unhandled error during processing SHALL propagate to allow SQS to manage retries.

---

### Requirement 5: Retry Failed Messages

**User Story:** As a system operator, I want failed messages to be retried automatically, so that transient failures do not result in lost notifications.

#### Acceptance Criteria

1. THE Main_Queue SHALL be configured with a maximum receive count of 3, so that each message is attempted up to 3 times before being moved to the DLQ.
2. WHEN a message has been received and failed 3 times, THE Main_Queue SHALL move the message to the DLQ automatically.
3. THE DLQ SHALL be a separate Amazon SQS queue from the Main_Queue.

---

### Requirement 6: Dead Letter Queue

**User Story:** As a system operator, I want exhausted messages to be captured in a DLQ, so that I can inspect and reprocess failed notifications.

#### Acceptance Criteria

1. THE DLQ SHALL retain failed messages for a minimum of 14 days.
2. THE DLQ SHALL be accessible for manual inspection and reprocessing.
3. THE Main_Queue SHALL reference the DLQ as its redrive policy target.

---

### Requirement 7: Structured Logging

**User Story:** As a system operator, I want all Lambda functions to emit structured JSON logs, so that I can query and monitor system behavior in CloudWatch.

#### Acceptance Criteria

1. THE API_Handler SHALL emit a structured JSON log entry for every inbound request, including the HTTP method, path, and outcome (accepted or validation error).
2. THE Worker SHALL emit a structured JSON log entry for every message processed, including the `messageId`, notification `type`, recipient (`to`), and processing outcome.
3. IF an error occurs in the API_Handler or Worker, THEN THE Logger SHALL include the error message and stack trace in the structured JSON log entry.

---

### Requirement 8: Infrastructure as Code

**User Story:** As a developer, I want all AWS infrastructure defined in CDK, so that the system can be deployed and reproduced consistently.

#### Acceptance Criteria

1. THE infrastructure code SHALL define the API Gateway, API_Handler Lambda, Worker Lambda, Main_Queue, and DLQ as CDK constructs.
2. THE Main_Queue SHALL be configured with the DLQ as its redrive target and a maximum receive count of 3.
3. THE API_Handler Lambda SHALL be granted permission to send messages to the Main_Queue.
4. THE Worker Lambda SHALL be configured as an event source for the Main_Queue.
5. THE infrastructure code SHALL use the latest Node.js LTS runtime for both Lambda functions.
