// MINGLA-INVARIANT: I-4764-AUTH-FLOW-ERROR | issue #4764 | A Supabase email-code failure is classified by its own code first, then HTTP status, then message, so a rate limit, an offline device and a rejected code each reach the screen as their own AuthFlowError code.
/**
 * #4764 Phase 1 (F4) — `classifySendCodeError` / `classifyVerifyCodeError`
 * decide which words the sign-in screen shows for an email-code failure, and
 * `AuthFlowError` carries that decision without losing the old message.
 *
 * fails-on-revert: drop Supabase's `code` (back to message sniffing), drop the
 * 429 check, treat a 504 retryable error as offline, let otp_expired beat a
 * rate limit, or lose the message / cause on AuthFlowError.
 */
import { describe, expect, test } from "@jest/globals";

import {
  AuthFlowError,
  authFlowErrorCode,
  classifySendCodeError,
  classifyVerifyCodeError,
} from "../authFlowError";

type Shape = { code?: unknown; status?: unknown; message?: unknown; name?: unknown };

/** Supabase answers with the code and a message that has none of the old wording. */
const NEUTRAL = "Request refused";

describe("#4764 classifySendCodeError", () => {
  test.each(([
    ["over_email_send_rate_limit code", { code: "over_email_send_rate_limit", status: 400, message: NEUTRAL }, "rate_limited"],
    ["over_request_rate_limit code", { code: "over_request_rate_limit", status: 400, message: NEUTRAL }, "rate_limited"],
    ["HTTP 429, no code", { status: 429, message: NEUTRAL }, "rate_limited"],
    ["message 'email rate limit exceeded' (older server)", { message: "Email rate limit exceeded" }, "rate_limited"],
    ["message 'Too many requests'", { message: "Too many requests" }, "rate_limited"],
    ["email_address_invalid code", { code: "email_address_invalid", status: 400, message: NEUTRAL }, "email_invalid"],
    ["validation_failed code", { code: "validation_failed", status: 400, message: NEUTRAL }, "email_invalid"],
    ["retryable fetch, status 0", { name: "AuthRetryableFetchError", status: 0, message: "{}" }, "offline"],
    ["retryable fetch, no status", { name: "AuthRetryableFetchError", message: "{}" }, "offline"],
    ["retryable fetch, null status", { name: "AuthRetryableFetchError", status: null, message: "{}" }, "offline"],
    ["retryable fetch, 504", { name: "AuthRetryableFetchError", status: 504, message: "{}" }, "unknown"],
    ["retryable fetch, 502", { name: "AuthRetryableFetchError", status: 502, message: "{}" }, "unknown"],
    ["'Failed to fetch' (browser)", { message: "Failed to fetch" }, "offline"],
    ["'Network request failed' (React Native)", { message: "Network request failed" }, "offline"],
    ["'TypeError: Failed to fetch' is not the exact phrase", { message: "TypeError: Failed to fetch" }, "unknown"],
    ["otp_expired during send is not a send reason", { code: "otp_expired", message: NEUTRAL }, "unknown"],
    ["anything else", { code: "unexpected_failure", status: 500, message: "Database error" }, "unknown"],
    ["empty object", {}, "unknown"],
    ["non-string message and code", { code: 42, message: { text: "rate limit" } }, "unknown"],
    ["rate limit beats invalid email", { code: "over_email_send_rate_limit", message: "invalid email" }, "rate_limited"],
    ["rate limit beats offline", { name: "AuthRetryableFetchError", status: 429, message: "{}" }, "rate_limited"],
    ["rate-limit code beats an offline-looking retryable error", { name: "AuthRetryableFetchError", status: 0, code: "over_email_send_rate_limit", message: "{}" }, "rate_limited"],
    ["429 beats 'Failed to fetch'", { status: 429, message: "Failed to fetch" }, "rate_limited"],
  ] as [string, Shape, string][]).map(([label, error, expected]) => [label, expected, error] as const))(
    "%s -> %s",
    (_label, expected, error) => {
      expect(classifySendCodeError(error)).toBe(expected);
    },
  );
});

describe("#4764 classifyVerifyCodeError", () => {
  test.each(([
    ["otp_expired code, neutral message", { code: "otp_expired", status: 403, message: NEUTRAL }, "code_rejected"],
    ["message 'Token has expired or is invalid' (older server)", { status: 403, message: "Token has expired or is invalid" }, "code_rejected"],
    ["message 'invalid'", { message: "Invalid code" }, "code_rejected"],
    ["over_request_rate_limit code", { code: "over_request_rate_limit", status: 400, message: NEUTRAL }, "rate_limited"],
    ["over_email_send_rate_limit code", { code: "over_email_send_rate_limit", message: NEUTRAL }, "rate_limited"],
    ["HTTP 429", { status: 429, message: NEUTRAL }, "rate_limited"],
    ["rate limit wins over otp_expired (code)", { code: "over_request_rate_limit", status: 403, message: "Token has expired or is invalid" }, "rate_limited"],
    ["rate limit wins over otp_expired (429 + otp_expired)", { code: "otp_expired", status: 429, message: NEUTRAL }, "rate_limited"],
    ["retryable fetch, status 0", { name: "AuthRetryableFetchError", status: 0, message: "{}" }, "offline"],
    ["retryable fetch, 504", { name: "AuthRetryableFetchError", status: 504, message: "{}" }, "unknown"],
    ["'Failed to fetch'", { message: "Failed to fetch" }, "offline"],
    ["rate-limit code beats an offline-looking retryable error", { name: "AuthRetryableFetchError", status: 0, code: "over_request_rate_limit", message: "{}" }, "rate_limited"],
    ["offline beats an expired-looking message", { name: "AuthRetryableFetchError", status: 0, message: "expired" }, "offline"],
    ["'Network request failed'", { message: "Network request failed" }, "offline"],
    ["validation_failed is not a verify reason", { code: "validation_failed", message: NEUTRAL }, "unknown"],
    ["anything else", { code: "unexpected_failure", status: 500, message: "Database error" }, "unknown"],
    ["empty object", {}, "unknown"],
  ] as [string, Shape, string][]).map(([label, error, expected]) => [label, expected, error] as const))(
    "%s -> %s",
    (_label, expected, error) => {
      expect(classifyVerifyCodeError(error)).toBe(expected);
    },
  );
});

describe("#4764 AuthFlowError", () => {
  test("keeps message, code, name and cause", () => {
    const cause = { code: "otp_expired" };
    const error = new AuthFlowError("code_rejected", "That code didn't match or has expired. Try again.", { cause });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AuthFlowError);
    expect(error.name).toBe("AuthFlowError");
    expect(error.code).toBe("code_rejected");
    expect(error.message).toBe("That code didn't match or has expired. Try again.");
    expect((error as { cause?: unknown }).cause).toBe(cause);
  });

  test("without a cause, has no cause", () => {
    const error = new AuthFlowError("offline", "offline");
    expect("cause" in error).toBe(false);
  });

  test("a falsy cause is still kept", () => {
    const error = new AuthFlowError("unknown", "x", { cause: 0 });
    expect((error as { cause?: unknown }).cause).toBe(0);
  });

  test("authFlowErrorCode reads the code", () => {
    expect(authFlowErrorCode(new AuthFlowError("rate_limited", "x"))).toBe("rate_limited");
  });

  test.each([
    [new Error("Too many attempts. Wait a minute before trying again.")],
    [Object.assign(new Error("x"), { code: "rate_limited" })],
    [{ code: "rate_limited", name: "AuthFlowError" }],
    [null],
    [undefined],
    ["rate_limited"],
  ])("authFlowErrorCode(%p) is null", (value) => {
    expect(authFlowErrorCode(value)).toBeNull();
  });
});
