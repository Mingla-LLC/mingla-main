/**
 * #4764 Phase 1 — the sign-in screen's words. English: en/auth.json, kept next
 * to the screen (registerBusinessEnglish pattern, as homeSetupPromptCopy.ts).
 * Other languages fall back to English, which is what sign-in showed before
 * this phase; translating auth.json is a follow-up.
 */
import english from "../../../i18n/locales/en/auth.json";
import { businessT, registerBusinessEnglish } from "../../../i18n";

registerBusinessEnglish(english);

export const authT = (key: string, variables?: Record<string, string | number>): string =>
  businessT(`auth.${key}`, variables);

/** Every notice the screen can show; each has title and body in en/auth.json. */
export const WELCOME_NOTICE_KEYS = [
  "emailInvalid",
  "rateLimited",
  "codeWrong",
  "codeExpired",
  "codeFormat",
  "offline",
  "retryExhausted",
  "providerFailed",
  "providerUnavailable",
  "cancelled",
  "sendFailed",
  "verifyFailed",
] as const;
export type WelcomeNoticeKey = (typeof WELCOME_NOTICE_KEYS)[number];
