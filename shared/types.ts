export interface NotificationRequest {
  type: "email" | "sms";
  to: string;
  message: string;
  shouldFail?: boolean;
}

export interface QueuedNotification extends NotificationRequest {
  messageId: string;
}

export interface AcceptedResponse {
  status: "accepted";
  messageId: string;
}

export interface ValidationError {
  field: string;
  message: string;
}

export interface ErrorResponse {
  status: "error";
  errors: ValidationError[];
}

export interface ApiLogEntry {
  timestamp: string;
  level: "INFO" | "ERROR";
  method: string;
  path: string;
  outcome: "accepted" | "validation_error" | "enqueue_failure";
  messageId?: string;
  errors?: ValidationError[];
  errorMessage?: string;
  stackTrace?: string;
}

export interface WorkerLogEntry {
  timestamp: string;
  level: "INFO" | "ERROR";
  messageId: string;
  type: "email" | "sms";
  to: string;
  outcome: "simulated" | "failed";
  errorMessage?: string;
  stackTrace?: string;
}
