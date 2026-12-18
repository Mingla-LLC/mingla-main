/**
 * #4569: send-otp's decision for Nigerian text codes.
 *
 * A text to a +234 number goes out as Mingla's own code on Termii's DND route
 * (sender "OE Alert", from public.otp_termii_sms_settings) when that row is
 * enabled. Anything else — another country, WhatsApp, a call, no or disabled
 * row, or any Termii failure — returns 'fall_through' and send-otp calls
 * Twilio Verify unchanged. A failure is reported (no code, no number).
 *
 * Only a real Nigerian MOBILE number takes the Termii route (10 digits after
 * +234, starting 70/71/80/81/90/91, per the shared entry rules). A +234 number
 * with a digit too few or too many goes to Twilio, which refuses it as an
 * invalid number (60200) so the app asks the person to check it. Termii may
 * accept such a number and deliver nothing, leaving them waiting for a code.
 */
import {
  sendTermiiOtpSms,
  type TermiiOtpDeps,
  type TermiiOtpFailureReason,
} from '../_shared/termiiOtpSms.ts'
// Deno needs the explicit `.ts` extension (same import as _shared/otpPhone.ts).
import { parsePhoneEntry } from '../../../packages/phone-input/phoneNumber.ts'

/** True only for a canonical +234 number that is a real Nigerian mobile. */
export function isNigerianMobile(phone: string): boolean {
  if (!phone.startsWith('+234')) return false
  const parsed = parsePhoneEntry(phone, { countryIso: 'NG', mode: 'mobile' })
  return parsed.ok && parsed.e164 === phone
}

export type NgSmsOwnCodeOutcome = 'sent' | 'rate_limited' | 'fall_through'

export type NgSmsFailureReporter = (
  reason: TermiiOtpFailureReason,
  httpStatus: number | null,
) => void

export async function trySendNgSmsOwnCode(
  channel: string,
  userId: string,
  phone: string,
  deps: TermiiOtpDeps,
  report: NgSmsFailureReporter,
): Promise<NgSmsOwnCodeOutcome> {
  if (channel !== 'sms' || !isNigerianMobile(phone)) return 'fall_through'
  try {
    const result = await sendTermiiOtpSms(userId, phone, deps)
    if (result.kind === 'sent') return 'sent'
    if (result.kind === 'rate_limited') return 'rate_limited'
    if (result.kind === 'failed') report(result.reason, result.httpStatus)
    return 'fall_through'
  } catch (err) {
    // sendTermiiOtpSms never throws; this guards the guard.
    console.error(
      '[send-otp] termii own code threw:',
      err instanceof Error ? err.name : typeof err,
    )
    return 'fall_through'
  }
}
