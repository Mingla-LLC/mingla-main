/**
 * #4764 C4 — "Text from my phone": opens the host's own Messages app with the
 * invite prefilled (one recipient per open; no Mingla SMS cost). Offered only
 * when Mingla cannot text someone (limit reached, SMS off in that country,
 * Do-Not-Disturb) — never for anyone who opted out.
 */
import { Linking, Platform } from "react-native";

export function buildSmsComposerUrl(platform: string, phone: string, body: string): string {
  const to = phone.replace(/[^\d+]/g, "");
  const sep = platform === "ios" ? "&" : "?";
  return `sms:${to}${sep}body=${encodeURIComponent(body)}`;
}

/** Skip reasons where the host's own phone is a fair fallback. Opt-outs are never here. */
const PHONE_FALLBACK_REASONS = new Set([
  "invite_text_monthly_limit_exceeded",
  "sms_country_disabled",
  "sms_country_off",
  "dnd",
  "sms_dnd",
]);

export function canOfferTextFromMyPhone(input: {
  overLimitCount: number;
  skipReasonCounts?: Record<string, number> | null;
}): boolean {
  if (input.overLimitCount > 0) return true;
  const r = input.skipReasonCounts ?? {};
  return Object.entries(r).some(([reason, n]) => n > 0 && PHONE_FALLBACK_REASONS.has(reason));
}

export async function openTextFromMyPhone(phone: string, body: string): Promise<boolean> {
  const url = buildSmsComposerUrl(Platform.OS, phone, body);
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}
