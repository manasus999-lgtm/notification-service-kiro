import * as fc from "fast-check";
import { validate } from "../../api/validator";

// ---------------------------------------------------------------------------
// Property 4: Invalid type values produce a type validation error
// Feature: notification-service, Property 4: Invalid type values produce a type validation error
// Validates: Requirements 2.1
// ---------------------------------------------------------------------------
describe("Property 4: Invalid type values produce a type validation error", () => {
  it("should include a type error for any string that is not 'email' or 'sms'", () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => s !== "email" && s !== "sms"),
        (invalidType) => {
          const errors = validate({ type: invalidType, to: "a@b.com", message: "hello" });
          expect(errors.some((e) => e.field === "type")).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 5: Invalid email addresses produce a "to" validation error
// Feature: notification-service, Property 5: Invalid email addresses produce a "to" validation error
// Validates: Requirements 2.2
// ---------------------------------------------------------------------------
describe("Property 5: Invalid email addresses produce a 'to' validation error", () => {
  it("should include a 'to' error for any string that is not a valid email address", () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)),
        (invalidEmail) => {
          const errors = validate({ type: "email", to: invalidEmail, message: "hello" });
          expect(errors.some((e) => e.field === "to")).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 6: Invalid E.164 phone numbers produce a "to" validation error
// Feature: notification-service, Property 6: Invalid E.164 phone numbers produce a "to" validation error
// Validates: Requirements 2.3
// ---------------------------------------------------------------------------
describe("Property 6: Invalid E.164 phone numbers produce a 'to' validation error", () => {
  it("should include a 'to' error for any string that is not a valid E.164 phone number", () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !/^\+[1-9]\d{1,14}$/.test(s)),
        (invalidPhone) => {
          const errors = validate({ type: "sms", to: invalidPhone, message: "hello" });
          expect(errors.some((e) => e.field === "to")).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 7: Messages exceeding 500 characters produce a length validation error
// Feature: notification-service, Property 7: Messages exceeding 500 characters produce a length validation error
// Validates: Requirements 2.5
// ---------------------------------------------------------------------------
describe("Property 7: Messages exceeding 500 characters produce a length validation error", () => {
  it("should include a message error for any string longer than 500 characters", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 501 }),
        (longMessage) => {
          const errors = validate({ type: "email", to: "a@b.com", message: longMessage });
          expect(errors.some((e) => e.field === "message")).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 8: Non-boolean shouldFail values produce a validation error
// Feature: notification-service, Property 8: Non-boolean shouldFail values produce a validation error
// Validates: Requirements 2.6
// ---------------------------------------------------------------------------
describe("Property 8: Non-boolean shouldFail values produce a validation error", () => {
  it("should include a shouldFail error for any non-boolean value", () => {
    fc.assert(
      fc.property(
        fc.anything().filter((v) => typeof v !== "boolean" && v !== undefined),
        (nonBoolean) => {
          const errors = validate({
            type: "email",
            to: "a@b.com",
            message: "hello",
            shouldFail: nonBoolean,
          });
          expect(errors.some((e) => e.field === "shouldFail")).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 9: All validation errors are collected in a single pass
// Feature: notification-service, Property 9: All validation errors are collected in a single pass
// Validates: Requirements 2.8
// ---------------------------------------------------------------------------
describe("Property 9: All validation errors are collected in a single pass", () => {
  // Composite arbitrary: invalid type + message too long (always 2 invalid fields)
  const invalidTypeAndLongMessageArb = fc
    .tuple(
      fc.string().filter((s) => s !== "email" && s !== "sms"),
      fc.string({ minLength: 501 })
    )
    .map(([invalidType, longMessage]) => ({
      type: invalidType,
      to: "a@b.com",
      message: longMessage,
    }));

  // Composite arbitrary: invalid type + non-boolean shouldFail (always 2 invalid fields)
  const invalidTypeAndShouldFailArb = fc
    .tuple(
      fc.string().filter((s) => s !== "email" && s !== "sms"),
      fc.anything().filter((v) => typeof v !== "boolean" && v !== undefined)
    )
    .map(([invalidType, nonBoolean]) => ({
      type: invalidType,
      to: "a@b.com",
      message: "hello",
      shouldFail: nonBoolean,
    }));

  it("should return errors for both 'type' and 'message' when both are invalid", () => {
    fc.assert(
      fc.property(invalidTypeAndLongMessageArb, (req) => {
        const errors = validate(req);
        expect(errors.some((e) => e.field === "type")).toBe(true);
        expect(errors.some((e) => e.field === "message")).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  it("should return errors for both 'type' and 'shouldFail' when both are invalid", () => {
    fc.assert(
      fc.property(invalidTypeAndShouldFailArb, (req) => {
        const errors = validate(req);
        expect(errors.some((e) => e.field === "type")).toBe(true);
        expect(errors.some((e) => e.field === "shouldFail")).toBe(true);
      }),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Task 2.8: Unit tests for validator edge cases
// Validates: Requirements 2.4, 2.6
// ---------------------------------------------------------------------------
describe("Unit tests: validator edge cases", () => {
  // Requirement 2.4: empty message
  it("should return a message error for an empty string message", () => {
    const errors = validate({ type: "email", to: "a@b.com", message: "" });
    expect(errors).toContainEqual({
      field: "message",
      message: "message must be a non-empty string",
    });
  });

  // Requirement 2.4: absent message
  it("should return a message error when message is absent", () => {
    const errors = validate({ type: "email", to: "a@b.com" });
    expect(errors).toContainEqual({
      field: "message",
      message: "message must be a non-empty string",
    });
  });

  // Requirement 2.6: shouldFail: true is valid (no shouldFail error)
  it("should not return a shouldFail error when shouldFail is true", () => {
    const errors = validate({
      type: "email",
      to: "a@b.com",
      message: "hello",
      shouldFail: true,
    });
    expect(errors.some((e) => e.field === "shouldFail")).toBe(false);
  });

  // Requirement 2.6: shouldFail: false is valid (no shouldFail error)
  it("should not return a shouldFail error when shouldFail is false", () => {
    const errors = validate({
      type: "email",
      to: "a@b.com",
      message: "hello",
      shouldFail: false,
    });
    expect(errors.some((e) => e.field === "shouldFail")).toBe(false);
  });

  // Fully valid email request → empty errors array
  it("should return an empty errors array for a fully valid email request", () => {
    const errors = validate({
      type: "email",
      to: "user@example.com",
      message: "Hello, world!",
    });
    expect(errors).toHaveLength(0);
  });

  // Fully valid SMS request → empty errors array
  it("should return an empty errors array for a fully valid SMS request", () => {
    const errors = validate({
      type: "sms",
      to: "+14155552671",
      message: "Hello, world!",
    });
    expect(errors).toHaveLength(0);
  });
});
