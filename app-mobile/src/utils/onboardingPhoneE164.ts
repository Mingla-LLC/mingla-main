/**
 * Issue #4569 — the number Explorer's onboarding phone step texts and verifies.
 *
 * Before this, the step glued the picker's dial code to the typed digits, so a
 * Nigerian typing "0803 …" under +234 sent "+2340803…", which Twilio refuses.
 * It now goes through the ONE entry rule set every surface uses
 * (`@mingla/phone-input` `parsePhoneEntry`), which drops the trunk zero
 * ("+234803…") and keeps Italy's leading zero. send-otp and verify-otp apply
 * the same rules on the server, so app and server agree on the number.
 *
 * When the shared rules cannot read the entry, the old concatenation is kept
 * so the step behaves exactly as it did for that input.
 */
// The `@mingla/phone-input` source, by relative path (as rsvpGuestPhone.ts) so
// this stays Deno-testable.
import { parsePhoneEntry } from "../../../packages/phone-input/phoneNumber.ts";

export const buildOnboardingPhoneE164 = (
  countryIso: string | null | undefined,
  dialCode: string,
  typed: string,
): string => {
  const parsed = parsePhoneEntry(typed, {
    countryIso: countryIso ?? null,
    dialCode,
    mode: "any",
  });
  if (parsed.ok) return parsed.e164;
  return `${dialCode}${typed.replace(/\D/g, "")}`;
};
