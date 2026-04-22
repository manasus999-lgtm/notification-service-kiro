import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import type { APIGatewayProxyHandler } from "aws-lambda";
import { v4 as uuidv4 } from "uuid";
import { validate } from "./validator";
import { log } from "./logger";
import type { QueuedNotification } from "../shared/types";

const sqsClient = new SQSClient({});

export const handler: APIGatewayProxyHandler = async (event) => {
  const method = event.httpMethod;
  const path = event.path;

  try {
    // Parse request body
    let body: unknown;
    try {
      body = JSON.parse(event.body ?? "");
    } catch {
      log({
        timestamp: new Date().toISOString(),
        level: "INFO",
        method,
        path,
        outcome: "validation_error",
        errors: [{ field: "body", message: "Request body must be valid JSON" }],
      });
      return {
        statusCode: 400,
        body: JSON.stringify({
          status: "error",
          errors: [{ field: "body", message: "Request body must be valid JSON" }],
        }),
      };
    }

    // Validate fields
    const errors = validate(body);
    if (errors.length > 0) {
      log({
        timestamp: new Date().toISOString(),
        level: "INFO",
        method,
        path,
        outcome: "validation_error",
        errors,
      });
      return {
        statusCode: 400,
        body: JSON.stringify({ status: "error", errors }),
      };
    }

    // Enqueue valid notification
    const messageId = uuidv4();
    const queuedNotification: QueuedNotification = {
      ...(body as QueuedNotification),
      messageId,
    };

    try {
      await sqsClient.send(
        new SendMessageCommand({
          QueueUrl: process.env.QUEUE_URL,
          MessageBody: JSON.stringify(queuedNotification),
        })
      );
    } catch (sqsError) {
      const err = sqsError instanceof Error ? sqsError : new Error(String(sqsError));
      log({
        timestamp: new Date().toISOString(),
        level: "ERROR",
        method,
        path,
        outcome: "enqueue_failure",
        errorMessage: err.message,
        stackTrace: err.stack,
      });
      return {
        statusCode: 500,
        body: JSON.stringify({
          status: "error",
          errors: [{ field: "queue", message: "Failed to enqueue notification request" }],
        }),
      };
    }

    log({
      timestamp: new Date().toISOString(),
      level: "INFO",
      method,
      path,
      outcome: "accepted",
      messageId,
    });

    return {
      statusCode: 202,
      body: JSON.stringify({ status: "accepted", messageId }),
    };
  } catch (unexpectedError) {
    const err = unexpectedError instanceof Error ? unexpectedError : new Error(String(unexpectedError));
    log({
      timestamp: new Date().toISOString(),
      level: "ERROR",
      method,
      path,
      outcome: "enqueue_failure",
      errorMessage: err.message,
      stackTrace: err.stack,
    });
    return {
      statusCode: 500,
      body: JSON.stringify({
        status: "error",
        errors: [{ field: "internal", message: "Internal server error" }],
      }),
    };
  }
};
