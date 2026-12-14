/**
 * #4569: which channel a sign-in code goes on when the app asks for
 * `channel: 'default'`.
 *
 * The destination country's `otp_default_channel` in
 * public.sms_country_switches decides (NG -> 'whatsapp' once ops flips it;
 * every other country 'sms'). A country with no row, an unreadable row, a
 * read error or a thrown error falls back to 'sms': the lookup never fails
 * the send. No phone number reaches the log line.
 */
import { parsePhoneEntry } from '../../../packages/phone-input/phoneNumber.ts'

export type DefaultOtpChannel = 'sms' | 'whatsapp'

/** Reads one country's switch row (injectable for tests). */
export type OtpChannelReader = (
  countryIso: string,
) => PromiseLike<{ data: { otp_default_channel?: unknown } | null; error: unknown }>

/** ISO country of an E.164 number for the countries we characterise, else null. */
export function otpCountryIso(phone: string): string | null {
  const parsed = parsePhoneEntry(phone, { mode: 'any' })
  return parsed.ok && typeof parsed.countryIso === 'string' ? parsed.countryIso : null
}

export async function resolveDefaultOtpChannel(
  read: OtpChannelReader,
  phone: string,
): Promise<DefaultOtpChannel> {
  const country = otpCountryIso(phone)
  if (country === null) return 'sms'
  try {
    const { data, error } = await read(country)
    if (error) {
      console.warn(`[send-otp] default channel lookup failed country=${country}; using sms`)
      return 'sms'
    }
    return data?.otp_default_channel === 'whatsapp' ? 'whatsapp' : 'sms'
  } catch {
    console.warn(`[send-otp] default channel lookup threw country=${country}; using sms`)
    return 'sms'
  }
}
