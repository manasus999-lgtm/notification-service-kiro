import type { SQSHandler } from "aws-lambda";
import { log } from "./logger";
import type { QueuedNotification, WorkerLogEntry } from "../shared/types";

export const handler: SQSHandler = async (event) => {
  for (const record of event.Records) {
    const notification: QueuedNotification = JSON.parse(record.body);

    if (notification.shouldFail === true) {
      throw new Error("Simulated failure");
    }

    const entry: WorkerLogEntry = {
      timestamp: new Date().toISOString(),
      level: "INFO",
      messageId: notification.messageId,
      type: notification.type,
      to: notification.to,
      outcome: "simulated",
    };

    log(entry);
  }
};
