import type { ApiLogEntry, WorkerLogEntry } from "../shared/types";

export type LogEntry = ApiLogEntry | WorkerLogEntry;

export function log(entry: LogEntry): void {
  process.stdout.write(JSON.stringify(entry) + "\n");
}
