// ===========================================================================
// Issue #4569 — the number send-otp and verify-otp work with.
//
// A Nigerian typing "0803 …" under +234 reached these functions as
// "+2340803…". That passes the E.164 regex, so it went to Twilio Verify as is
// and Twilio refused it (60200) — the person was stuck on the phone step.
//
// Both functions now pass the incoming number through the ONE entry rule set
// every app uses (`packages/phone-input/phoneNumber.ts`), which drops a trunk
// zero after a country code for the countries it characterises ("+234 (0) 803…"
// → "+234803…") and keeps Italy's, San Marino's and the Vatican's zeros. Both
// call this same function, so a code sent to the normalized number verifies.
//
// BACKWARD COMPATIBLE: input that is not E.164 is refused exactly as before,
// and an E.164 number the shared rules cannot read is used unchanged.
// ===========================================================================

// Deno needs the explicit `.ts` extension (same import as buyerPhone.ts).
import { parsePhoneEntry } from "../../../packages/phone-input/phoneNumber.ts";

const E164_RE = /^\+[1-9]\d{1,14}$/;

/** Canonical E.164 for an OTP request's `phone`, or null when it is invalid. */
export function normalizeOtpPhone(raw: unknown): string | null {
  // The accepted shape does not widen: anything that is not E.164 is refused
  // exactly as before (send-otp and verify-otp have never taken a national
  // number, and without a country reading one would be a guess).
  if (typeof raw !== "string" || !E164_RE.test(raw)) return null;
  const parsed = parsePhoneEntry(raw, { mode: "any" });
  return parsed.ok && E164_RE.test(parsed.e164) ? parsed.e164 : raw;
}
