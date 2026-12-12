/**
 * #4764 Phase 1 (F4) — a sign-in failure that carries a machine-readable code.
 *
 * Before this, AuthContext wrapped every failure in `new Error(message)`, so
 * the code was lost and the screen could only show one generic sentence (and
 * on phones, AuthContext showed a native Alert instead). The welcome screen
 * now maps `code` to its own words; `message` keeps the old English sentence so
 * callers that only read `.message` (the Till's `WhoIsSelling`) are unchanged.
 */
export const AUTH_FLOW_ERROR_CODES = [
  /** No address typed. */
  "email_empty",
  /** The address is not shaped like an email. */
  "email_invalid",
  /** Too many codes sent or too many tries (Supabase 429 / over_*_rate_limit). */
  "rate_limited",
  /** The code typed is not 6 digits. */
  "code_format",
  /**
   * The server refused the code. Supabase answers `otp_expired` for a wrong
   * code AND an expired one, so the screen decides which to say from when the
   * code was sent (see welcomeNotices.ts).
   */
  "code_rejected",
  /** The person backed out of the Google / Apple sheet. Not a failure. */
  "cancelled",
  /** No connection reached Mingla. */
  "offline",
  /** The automatic retries ran out. */
  "retry_exhausted",
  /** Google / Apple / Supabase refused, for any other reason. */
  "provider_failed",
  /** Apple off iOS, Play Services missing, or Google Sign-In not configured. */
  "provider_unavailable",
  "unknown",
] as const;
export type AuthFlowErrorCode = (typeof AUTH_FLOW_ERROR_CODES)[number];

/**
 * The one email check: AuthContext refuses to send to anything else, and the
 * sign-in screen only lights up Send code for what it accepts (F2).
 */
export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class AuthFlowError extends Error {
  readonly code: AuthFlowErrorCode;

  constructor(code: AuthFlowErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "AuthFlowError";
    this.code = code;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export const authFlowErrorCode = (error: unknown): AuthFlowErrorCode | null =>
  error instanceof AuthFlowError ? error.code : null;

type SupabaseAuthErrorLike = {
  code?: unknown;
  status?: unknown;
  message?: unknown;
  name?: unknown;
};

const lowerMessage = (error: SupabaseAuthErrorLike): string =>
  typeof error.message === "string" ? error.message.toLowerCase() : "";

const isRateLimited = (error: SupabaseAuthErrorLike): boolean => {
  const code = typeof error.code === "string" ? error.code : "";
  const message = lowerMessage(error);
  return (
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit" ||
    error.status === 429 ||
    message.includes("rate limit") ||
    message.includes("too many")
  );
};

const isOffline = (error: SupabaseAuthErrorLike): boolean => {
  const message = lowerMessage(error);
  return (
    (error.name === "AuthRetryableFetchError" &&
      (error.status === 0 || error.status === undefined || error.status === null)) ||
    message === "network request failed" ||
    message === "failed to fetch"
  );
};

/**
 * Classify a Supabase error from SENDING the email code. Supabase's own `code`
 * wins, then the HTTP status, then the message (older servers send no code).
 */
export const classifySendCodeError = (error: SupabaseAuthErrorLike): AuthFlowErrorCode => {
  if (isRateLimited(error)) return "rate_limited";
  if (isOffline(error)) return "offline";
  const code = typeof error.code === "string" ? error.code : "";
  if (code === "email_address_invalid" || code === "validation_failed") return "email_invalid";
  return "unknown";
};

/** Classify a Supabase error from CHECKING the email code. */
export const classifyVerifyCodeError = (error: SupabaseAuthErrorLike): AuthFlowErrorCode => {
  if (isRateLimited(error)) return "rate_limited";
  if (isOffline(error)) return "offline";
  const code = typeof error.code === "string" ? error.code : "";
  const message = lowerMessage(error);
  if (code === "otp_expired" || message.includes("expired") || message.includes("invalid")) {
    return "code_rejected";
  }
  return "unknown";
};
