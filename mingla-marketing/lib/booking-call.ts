// #1086 / #4339 — Book a call: the live growth-tools-book function's slots and
// booking (Google Calendar + Meet invite, confirmation emails to both sides).
// Its own module so /schedule, /schedule/creators and /schedule/locals load
// only this and the transport, not every free tool (the first-load budget);
// lib/growth-tools-submit.ts re-exports it unchanged.

import { postGrowthTools, type GrowthToolsError } from './growth-tools-transport'
import { leadEventIdFrom, type MarketingAdContext } from './marketing-ad-context'

// #4743: the booking was refused because the team's calls for that day filled
// up while the person chose (daily_cap_reached). Every booking surface shows
// this, clears the chosen time and reloads the openings, which leave the day out.
export const DAY_FULL = 'That day just filled up. Pick another day.'

export interface BookingSlot {
  start: string
  end: string
}

export async function fetchBookingSlots(schedulerKey: string): Promise<
  { ok: true; slots: BookingSlot[]; durationMinutes: number } | { ok: false; error: GrowthToolsError }
> {
  // #4238: the booker's own zone, so a scheduler with a booker window (host demo:
  // 11:00–20:00 local) offers only times that suit them.
  let timeZone: string | undefined
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { timeZone = undefined }
  const result = await postGrowthTools('growth-tools-book', { action: 'slots', scheduler_key: schedulerKey, ...(timeZone ? { time_zone: timeZone } : {}) })
  if (!result.ok) return result
  const slots =
    result.body && typeof result.body === 'object' && 'slots' in result.body
      ? (result.body as { slots?: BookingSlot[] }).slots
      : undefined
  if (!Array.isArray(slots)) return { ok: false, error: 'server' }
  const duration = Number((result.body as { duration_minutes?: unknown })?.duration_minutes)
  return { ok: true, slots, durationMinutes: Number.isInteger(duration) && duration > 0 ? duration : 20 }
}

/**
 * #4820 — the whole booking window (up to 180 days) as a compact list of
 * start times (`shape: "compact"`): `{tz, duration_minutes, horizon_end,
 * starts: epoch seconds, ascending, truncated}`. Each time lasts
 * `duration_minutes`. An older function that does not know `shape` answers
 * the legacy `{slots:[{start,end}]}` body, which is accepted with
 * `horizonEnd: null`, so a deploy in either order is safe. Anything else is
 * `server`. `fetchBookingSlots` above stays as it was for the form
 * success-screen chips.
 */
export async function fetchBookingCalendar(schedulerKey: string): Promise<
  | { ok: true; slots: BookingSlot[]; durationMinutes: number; horizonEnd: string | null; truncated: boolean }
  | { ok: false; error: GrowthToolsError }
> {
  let timeZone: string | undefined
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { timeZone = undefined }
  const result = await postGrowthTools('growth-tools-book', {
    action: 'slots',
    scheduler_key: schedulerKey,
    shape: 'compact',
    ...(timeZone ? { time_zone: timeZone } : {}),
  })
  if (!result.ok) return result
  return parseBookingCalendar(result.body)
}

/** #4820: the compact (or legacy) slots body, checked. Pure, for the tests. */
export function parseBookingCalendar(body: unknown):
  | { ok: true; slots: BookingSlot[]; durationMinutes: number; horizonEnd: string | null; truncated: boolean }
  | { ok: false; error: GrowthToolsError } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'server' }
  const b = body as { starts?: unknown; slots?: unknown; duration_minutes?: unknown; horizon_end?: unknown; truncated?: unknown }
  const raw = Number(b.duration_minutes)
  const durationMinutes = Number.isInteger(raw) && raw > 0 ? raw : 20
  if (Array.isArray(b.starts)) {
    const starts = b.starts
    let previous = -Infinity
    for (const s of starts) {
      if (typeof s !== 'number' || !Number.isFinite(s) || s <= previous) return { ok: false, error: 'server' }
      previous = s
    }
    const horizon = typeof b.horizon_end === 'string' && Number.isFinite(Date.parse(b.horizon_end)) ? b.horizon_end : null
    return {
      ok: true,
      durationMinutes,
      horizonEnd: horizon,
      truncated: b.truncated === true,
      slots: (starts as number[]).map((s) => ({
        start: new Date(s * 1000).toISOString(),
        end: new Date((s + durationMinutes * 60) * 1000).toISOString(),
      })),
    }
  }
  if (Array.isArray(b.slots)) {
    const slots = b.slots.filter((s): s is BookingSlot =>
      !!s && typeof s === 'object' && typeof (s as BookingSlot).start === 'string' && Number.isFinite(Date.parse((s as BookingSlot).start)) && typeof (s as BookingSlot).end === 'string')
    if (slots.length !== b.slots.length) return { ok: false, error: 'server' }
    return { ok: true, slots, durationMinutes, horizonEnd: null, truncated: false }
  }
  return { ok: false, error: 'server' }
}

/**
 * Book a call: creates the event + Meet link and emails the invite.
 *
 * #4339 §6 — `icp`, `social_platform` and `social_handle` are required (the
 * function refuses a booking without them); `website` is optional. On a refusal
 * the function names the field, returned here as `field`.
 */
// #4339 Creators and Locals calls: one booking function for three audiences.
// Host (/schedule, `audience` absent) sends icp + social (+ venue, website,
// report_url); a Creators or Locals call sends `audience`, city and social
// (+ makes and work_url, or first_place). `time_zone` is the booker's IANA zone,
// so the team sees their local time.
export type BookCallInput = {
  start: string
  name: string
  email: string
  /** #3601 — funnel/standalone-link origin tag; renders on the calendar invite. */
  source?: string
  time_zone?: string
} & (
  | {
      audience?: undefined
      icp: string
      social_platform: string
      social_handle: string
      venue?: string
      website?: string
      report_url?: string
      /**
       * #4571 W4 — the host card's scheduler token (`/schedule?for=<token>`), so
       * the booking links itself to that card in Admin. Only a UUID is sent
       * (scheduleTokenFrom); the booker is never told either way.
       */
      for?: string
      /**
       * #4238 W3-3 — the page's ad context (lib/marketing-ad-context.ts). A
       * Host call only: the server records the host lead and answers its
       * `lead_event_id` for the browser Lead twin.
       */
      ad?: MarketingAdContext
    }
  | {
      audience: 'creator' | 'local'
      city: string
      social_platform: string
      social_handle: string
      makes?: string
      work_url?: string
      first_place?: string
    }
)

/** #4452 §4.6 / A1: phone, UTM, the form link, the ads context and the optional consent box, for every audience. */
export interface BookCallExtras {
  phone: string
  utm?: Record<string, string>
  form_submission_id?: string
  marketing_consent?: boolean
  consent_text?: string
  ad?: MarketingAdContext
  scheduler_key?: string
  handoff_token?: string
  /**
   * #4820 — up to 5 guests (trimmed, lower-case, no empty rows; see
   * guestPayload). Sent only when there are guests, so an older function
   * never sees the key.
   */
  guest_emails?: string[]
  /** #4847 S19.14: the scheduler questions' answers (kept until the card is linked). */
  qualify_answers?: Record<string, string>
}

const SCHEDULE_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** #4571 W4 — the `for` token from the page URL when it is a UUID, else undefined. */
export function scheduleTokenFrom(value: string | null | undefined): string | undefined {
  const v = typeof value === 'string' ? value.trim() : ''
  return SCHEDULE_TOKEN_RE.test(v) ? v.toLowerCase() : undefined
}

export async function bookCall(input: BookCallInput & BookCallExtras): Promise<
  | {
      ok: true
      event_url: string | null
      meet_url: string | null
      start: string
      /** #4238 W3-3 — `lead:<id>` when the server recorded a host lead, else null. */
      lead_event_id: string | null
      /** #4452: `<label>_call:<id>` when the server recorded the booked call. */
      goal_event_id: string | null
      /** #4640: a safe repeat of an already-confirmed form booking. */
      replay: boolean
      /** #4820: how many guests were invited (never their addresses). */
      guests: number
    }
  | { ok: false; error: GrowthToolsError; field?: string }
> {
  const result = await postGrowthTools('growth-tools-book', {
    action: 'book',
    ...input,
  })
  if (!result.ok) {
    const field =
      result.body && typeof result.body === 'object' && 'field' in result.body
        ? (result.body as { field?: unknown }).field
        : undefined
    // #4820: a switched-off scheduler (503 booking_closed) shows the same
    // "find a time by email" state as an unconfigured one.
    const closed =
      result.body && typeof result.body === 'object' && (result.body as { error?: unknown }).error === 'booking_closed'
    return { ok: false, error: closed ? 'booking_unconfigured' : result.error, ...(typeof field === 'string' ? { field } : {}) }
  }
  const b = result.body as
    | { ok?: boolean; event_url?: string | null; meet_url?: string | null; start?: string }
    | null
  if (!b || b.ok !== true || typeof b.start !== 'string') {
    return { ok: false, error: 'server' }
  }
  return {
    ok: true,
    event_url: b.event_url ?? null,
    meet_url: b.meet_url ?? null,
    start: b.start,
    lead_event_id: leadEventIdFrom(b),
    goal_event_id: typeof (b as { goal_event_id?: unknown }).goal_event_id === 'string'
      ? (b as { goal_event_id: string }).goal_event_id
      : null,
    replay: (b as { replay?: unknown }).replay === true,
    guests: typeof (b as { guests?: unknown }).guests === 'number' ? (b as { guests: number }).guests : 0,
  }
}

