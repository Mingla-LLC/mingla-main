/**
 * #4569: the capped part of send-otp — everything from "a code is really
 * going out" to the response.
 *
 * Before any provider is called, ONE database decision
 * (public.reserve_otp_send) checks the destination country is enabled and not
 * paused, and that the account is under its daily caps (6 codes, 3 numbers per
 * 24 hours by default, every channel counted together), and records the
 * request in public.otp_send_ledger. Only then does a provider send: Mingla's
 * own code on Termii for a Nigerian text, else Twilio Verify. The ledger row
 * is then settled 'sent' or 'failed' with the provider that answered; a
 * failed send never counts toward a cap. One reservation covers the Termii try
 * and its Twilio fallback: one code to the person is one count.
 *
 * FAIL CLOSED: a reservation the database cannot make sends nothing.
 * The store-review number never reaches the database or a provider.
 * No phone number or user id reaches a log line.
 */
import { otpDestinationCountry } from '../_shared/otpCountry.ts'
import type { OwnOtpRpcClient } from '../_shared/ownOtp.ts'
import {
  alternativesAfter,
  CHANNEL_UNAVAILABLE_TEXT,
  classifySendFailure,
  COUNTRY_BLOCKED_TEXT,
  DAILY_LIMIT_TEXT,
  INVALID_NUMBER_TEXT,
  type OtpChannel,
  RATE_LIMITED_TEXT,
  SEND_FAILED_TEXT,
  type SendFailure,
} from './classifySendFailure.ts'
import type { NgSmsOwnCodeOutcome } from './ngSmsOwnCode.ts'

/**
 * ORCH-0977: App Store / Play Store review number (fictional NANP 555-0199).
 * send-otp answers it before anything else; deliverOtpCode also refuses to
 * spend a reservation or a provider call on it.
 */
export const REVIEWER_TEST_PHONE = '+12015550199'

export type OtpProvider = 'twilio_verify' | 'termii_own'

export type ReserveDecision =
  | { kind: 'allowed'; id: string }
  | { kind: 'rate_limited_account' }
  | { kind: 'country_blocked' }
  | { kind: 'country_paused'; newlyPaused: boolean }
  /** The database could not decide: nothing may be sent. */
  | { kind: 'error' }

export type DeliveryResponse = {
  status: number
  body: Record<string, unknown>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Reads reserve_otp_send's answer. Anything unexpected is an error. Never throws. */
export async function reserveOtpSend(
  client: OwnOtpRpcClient,
  userId: string,
  phone: string,
  country: string,
  channel: OtpChannel,
): Promise<ReserveDecision> {
  try {
    const { data, error } = await client.rpc('reserve_otp_send', {
      p_user_id: userId,
      p_phone: phone,
      p_country: country,
      p_channel: channel,
    })
    if (error) {
      console.error(`[send-otp] reserve_otp_send failed: ${error.message}`)
      return { kind: 'error' }
    }
    const row = (data ?? null) as { result?: unknown; id?: unknown; newly_paused?: unknown } | null
    switch (row?.result) {
      case 'allowed':
        if (typeof row.id === 'string' && UUID_RE.test(row.id)) return { kind: 'allowed', id: row.id }
        break
      case 'rate_limited_account':
        return { kind: 'rate_limited_account' }
      case 'country_blocked':
        return { kind: 'country_blocked' }
      case 'country_paused':
        return { kind: 'country_paused', newlyPaused: row.newly_paused === true }
    }
    console.error('[send-otp] reserve_otp_send returned an unreadable answer')
    return { kind: 'error' }
  } catch (err) {
    console.error('[send-otp] reserve_otp_send threw:', err instanceof Error ? err.name : typeof err)
    return { kind: 'error' }
  }
}

/**
 * Marks the reservation sent or failed. A row that cannot be settled stays
 * 'pending' and keeps counting (the safe side); it is logged. Never throws.
 */
export async function settleOtpSend(
  client: OwnOtpRpcClient,
  id: string,
  outcome: 'sent' | 'failed',
  provider: OtpProvider,
): Promise<void> {
  try {
    const { error } = await client.rpc('settle_otp_send', {
      p_id: id,
      p_outcome: outcome,
      p_provider: provider,
    })
    if (error) console.error(`[send-otp] settle_otp_send failed outcome=${outcome}: ${error.message}`)
  } catch (err) {
    console.error('[send-otp] settle_otp_send threw:', err instanceof Error ? err.name : typeof err)
  }
}

export type DeliverOtpDeps = {
  client: OwnOtpRpcClient
  /** Mingla's own Nigerian text code (ngSmsOwnCode.ts), bound to this request. */
  tryNgOwnCode: () => Promise<NgSmsOwnCodeOutcome>
  /** The Twilio Verify request, bound to this number and channel. */
  sendTwilioVerify: () => Promise<Response>
  reportSendFailure: (failure: SendFailure, channel: OtpChannel) => void
  /** Called once per spike pause (when the database newly paused the country). */
  reportCountryPaused: (country: string) => void
}

async function readProviderBody(response: Response): Promise<unknown> {
  try {
    return JSON.parse(await response.text())
  } catch {
    return null
  }
}

const sendFailed = (): DeliveryResponse => ({
  status: 500,
  body: { error: SEND_FAILED_TEXT, code: 'send_failed' },
})

export async function deliverOtpCode(
  input: { userId: string; phone: string; channel: OtpChannel },
  deps: DeliverOtpDeps,
): Promise<DeliveryResponse> {
  const { userId, phone, channel } = input
  if (phone === REVIEWER_TEST_PHONE) {
    return { status: 200, body: { success: true, status: 'pending', channel: 'sms' } }
  }

  const country = otpDestinationCountry(phone)
  const decision: ReserveDecision = country === null
    ? { kind: 'country_blocked' }
    : await reserveOtpSend(deps.client, userId, phone, country, channel)

  switch (decision.kind) {
    case 'error':
      return sendFailed()
    case 'country_blocked':
      console.warn(`[send-otp] refused: country not enabled country=${country ?? 'unknown'} channel=${channel}`)
      return { status: 400, body: { error: COUNTRY_BLOCKED_TEXT, code: 'invalid_number' } }
    case 'country_paused':
      console.warn(`[send-otp] refused: country paused country=${country} channel=${channel}`)
      if (decision.newlyPaused && country !== null) deps.reportCountryPaused(country)
      return { status: 429, body: { error: RATE_LIMITED_TEXT, code: 'rate_limited' } }
    case 'rate_limited_account':
      console.warn(`[send-otp] refused: account daily cap country=${country} channel=${channel}`)
      return { status: 429, body: { error: DAILY_LIMIT_TEXT, code: 'rate_limited' } }
    case 'allowed':
      break
    default: {
      const unreachable: never = decision
      return unreachable
    }
  }
  const reservation = decision.id

  // #4569: a Nigerian text may go out as Mingla's own code on Termii. Any
  // Termii trouble falls through to Twilio Verify on the same reservation.
  let ngOutcome: NgSmsOwnCodeOutcome
  try {
    ngOutcome = await deps.tryNgOwnCode()
  } catch (err) {
    console.error('[send-otp] termii own code threw:', err instanceof Error ? err.name : typeof err)
    ngOutcome = 'fall_through'
  }
  if (ngOutcome === 'sent') {
    await settleOtpSend(deps.client, reservation, 'sent', 'termii_own')
    return { status: 200, body: { success: true, status: 'pending', channel } }
  }
  if (ngOutcome === 'rate_limited') {
    await settleOtpSend(deps.client, reservation, 'failed', 'termii_own')
    return { status: 429, body: { error: RATE_LIMITED_TEXT, code: 'rate_limited' } }
  }

  let twilioResponse: Response
  try {
    twilioResponse = await deps.sendTwilioVerify()
  } catch (err) {
    console.error('[send-otp] twilio verify request threw:', err instanceof Error ? err.name : typeof err)
    await settleOtpSend(deps.client, reservation, 'failed', 'twilio_verify')
    return sendFailed()
  }
  const twilioData = await readProviderBody(twilioResponse)

  if (!twilioResponse.ok) {
    await settleOtpSend(deps.client, reservation, 'failed', 'twilio_verify')
    const failure = classifySendFailure(twilioResponse.status, twilioData)
    deps.reportSendFailure(failure, channel)
    switch (failure.code) {
      case 'rate_limited':
        return { status: 429, body: { error: RATE_LIMITED_TEXT, code: 'rate_limited' } }
      case 'invalid_number':
        return { status: 400, body: { error: INVALID_NUMBER_TEXT, code: 'invalid_number' } }
      case 'channel_unavailable':
        return {
          status: 422,
          body: {
            error: CHANNEL_UNAVAILABLE_TEXT,
            code: 'channel_unavailable',
            channel,
            alternatives: alternativesAfter(channel, phone),
          },
        }
      case 'send_failed':
        return sendFailed()
      default: {
        const unreachable: never = failure.code
        return unreachable
      }
    }
  }

  await settleOtpSend(deps.client, reservation, 'sent', 'twilio_verify')
  const sentStatus = (twilioData as { status?: unknown } | null)?.status
  return { status: 200, body: { success: true, status: sentStatus, channel } }
}
