import { ValidationError } from "../shared/types";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_REGEX = /^\+[1-9]\d{1,14}$/;

export function validate(body: unknown): ValidationError[] {
  const errors: ValidationError[] = [];

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    // Can't validate fields on a non-object — return a type error at minimum
    errors.push({ field: "type", message: "type must be either 'email' or 'sms'" });
    errors.push({ field: "message", message: "message must be a non-empty string" });
    return errors;
  }

  const record = body as Record<string, unknown>;

  // Validate `type`
  const type = record["type"];
  const typeIsValid = type === "email" || type === "sms";
  if (!typeIsValid) {
    errors.push({ field: "type", message: "type must be either 'email' or 'sms'" });
  }

  // Validate `to` (only when type is known and valid)
  const to = record["to"];
  if (typeIsValid) {
    if (type === "email") {
      if (typeof to !== "string" || !EMAIL_REGEX.test(to)) {
        errors.push({
          field: "to",
          message: "to must be a valid email address when type is 'email'",
        });
      }
    } else {
      // type === "sms"
      if (typeof to !== "string" || !E164_REGEX.test(to)) {
        errors.push({
          field: "to",
          message: "to must be a valid phone number in E.164 format when type is 'sms'",
        });
      }
    }
  }

  // Validate `message`
  const message = record["message"];
  if (typeof message !== "string" || message.length === 0) {
    errors.push({ field: "message", message: "message must be a non-empty string" });
  } else if (message.length > 500) {
    errors.push({ field: "message", message: "message must not exceed 500 characters" });
  }

  // Validate `shouldFail` (optional)
  if ("shouldFail" in record) {
    if (typeof record["shouldFail"] !== "boolean") {
      errors.push({
        field: "shouldFail",
        message: "shouldFail must be a boolean if provided",
      });
    }
  }

  return errors;
}
