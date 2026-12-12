/**
 * #4764 Phase 1 — turns a sign-in failure into the few words the screen shows.
 * Pure, so every code and the F3 time boundary are unit tests.
 */
import { EMAIL_SHAPE, authFlowErrorCode } from "../../../utils/authFlowError";
import type { WelcomeNoticeKey } from "./welcomeCopy";

/**
 * How long an email sign-in code works: production's auth setting
 * `mailer_otp_exp` is 600 s (Seth's decision on #4854, 12 Dec: keep 10
 * minutes). The sign-in email and the expired note say the same number; change
 * all three together.
 */
export const EMAIL_CODE_LIFETIME_MS = 10 * 60 * 1000;

/** The lifetime in whole minutes, for the words that name it. */
export const EMAIL_CODE_LIFETIME_MINUTES = EMAIL_CODE_LIFETIME_MS / 60_000;

export type WelcomeStep = "choices" | "email" | "code";
/** What the person was doing when it failed. */
export type WelcomeAction = "provider" | "send" | "resend" | "verify";

export type WelcomeNotice = {
  key: WelcomeNoticeKey;
  /** Neutral notes (cancelled) read differently from errors. */
  tone: "error" | "neutral";
  /** The one follow-up the notice offers, if any. */
  action?: "sendNewCode";
  /**
   * #4677: the body for a failure nobody mapped — the note's own words plus
   * "We've told the team. Reference X." (set where it is reported).
   */
  body?: string;
};

export function noticeForFailure(
  error: unknown,
  context: { action: WelcomeAction; codeSentAt: number | null; now: number },
): WelcomeNotice | null {
  const code = authFlowErrorCode(error);
  switch (code) {
    case "cancelled":
      return { key: "cancelled", tone: "neutral" };
    case "email_empty":
    case "email_invalid":
      return { key: "emailInvalid", tone: "error" };
    case "rate_limited":
      return { key: "rateLimited", tone: "error" };
    case "code_format":
      return { key: "codeFormat", tone: "error" };
    case "code_rejected": {
      // F3: the server says the same thing for a wrong code and an expired
      // one. A code older than its lifetime is certainly expired. A newer one
      // may be wrong OR replaced by a resend, so its words must be true for
      // both ("didn't work … send a new one").
      const sentAt = context.codeSentAt;
      if (sentAt !== null && context.now - sentAt >= EMAIL_CODE_LIFETIME_MS) {
        return { key: "codeExpired", tone: "error", action: "sendNewCode" };
      }
      return { key: "codeWrong", tone: "error" };
    }
    case "offline":
      return { key: "offline", tone: "error" };
    case "retry_exhausted":
      return { key: "retryExhausted", tone: "error" };
    case "provider_unavailable":
      return { key: "providerUnavailable", tone: "error" };
    case "provider_failed":
      return { key: "providerFailed", tone: "error" };
    default:
      // A plain Error or an unknown code: say what failed, never the raw text.
      if (context.action === "send" || context.action === "resend") {
        return { key: "sendFailed", tone: "error" };
      }
      if (context.action === "verify") return { key: "verifyFailed", tone: "error" };
      return { key: "providerFailed", tone: "error" };
  }
}

/** Why a web Google/Apple return came back signed out (welcome/oauthReturn.ts): what to say. */
export function noticeForOAuthReturn(value: string | null): WelcomeNotice | null {
  if (value === "cancelled") return { key: "cancelled", tone: "neutral" };
  if (value === "failed") return { key: "providerFailed", tone: "error" };
  return null;
}

/** F2: Send code lights up only for an address that can be sent to. */
export const isSendableEmail = (value: string): boolean => EMAIL_SHAPE.test(value.trim());
