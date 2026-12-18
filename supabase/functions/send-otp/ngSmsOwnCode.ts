/**
 * #4569: send-otp's decision for Nigerian text codes.
 *
 * A text to a +234 number goes out as Mingla's own code on Termii's DND route
 * (sender "OE Alert", from public.otp_termii_sms_settings) when that row is
 * enabled. Anything else — another country, WhatsApp, a call, no or disabled
 * row, or any Termii failure — returns 'fall_through' and send-otp calls
 * Twilio Verify unchanged. A failure is reported (no code, no number).
 */
import {
  sendTermiiOtpSms,
  type TermiiOtpDeps,
  type TermiiOtpFailureReason,
} from '../_shared/termiiOtpSms.ts'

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
  if (channel !== 'sms' || !phone.startsWith('+234')) return 'fall_through'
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
