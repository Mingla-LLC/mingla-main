/**
 * #4736 — the shape of a secure setup failure report. A leaf module with no
 * imports, so the sender and brandSetupAnalytics share it without a cycle.
 */
/**
 * #4736 (S5) — every time a phone cannot open secure setup (load error,
 * timeout, unsafe settings, module missing, switch off), one Sentry event and
 * one analytics event. Only these fields: never the client secret, session
 * link, account ids, brand name, email or the SDK's own free text.
 */
export interface SecureSetupFailureReport {
  surface: "onboarding" | "partner_onboarding" | "account_management" | "tax" | "partner_management";
  reason: "injection_unsafe" | "load_timeout" | "native_unavailable" | "sdk_load_error" | "flag_off" | "session_unavailable" | "offline";
  platform: string;
  brandId: string | null;
  secondsFromOpen: number | null;
  attempt: number;
}
