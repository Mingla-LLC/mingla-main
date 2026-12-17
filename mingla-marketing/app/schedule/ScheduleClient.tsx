'use client'
// #1086 [Standalone scheduler] → #4339 §6 — Book a call, redesigned.
//
// The design's flow ("Mingla, Edited", VIEWS.schedule): pick a day (one row of
// day chips that swipes on a phone) → pick a time (your time zone, 20 minutes)
// → details → confirm → "You're booked."
//
// Details: Name, Email, "What do you run?" (the eight ICPs) and "Your main
// social" (platform + handle) are required; Place or brand name (the existing
// `venue`) and Website are optional. `?icp=<slug>` from a Host landing page
// preselects what they run; `?venue`, `?report_url` and `?source` keep working
// exactly as before (the free tools' funnels, #3601 source attribution), and
// `?name` / `?email` still prefill.
//
// Availability and booking are the live `growth-tools-book` function through
// lib/booking-call.ts (Google Calendar + Meet invite, confirmation emails
// to both sides). The handle and website are checked here with the same rules
// the function enforces (lib/booking-social.ts); the function is the authority
// and names the field it refuses. Confirm stays pressable: a press with a
// problem shows every field's message and moves focus to the first one.
// Degrades to email when the calendar is unconfigured or has no openings.
//
// #4339 Creators and Locals calls (Seth approved, 9 Nov): the same flow and
// state machine serve /schedule/creators and /schedule/locals through the
// `audience` prop (host, the default, is /schedule and is unchanged). A
// program call asks for the city (every live Mingla city, from the server
// page, plus "Somewhere else"), the main social and, for Creators, "What do
// you make?" and an optional link to their best work; for Locals, an optional
// first place. Its analytics carry `audience` and never fire the Host
// `generate_lead`; "You're booked." asks them to get the Mingla app.

import { QualifyStep, Walkthrough } from './QualifyStep'
import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { ArrowRight, Check, Mail, Plus, X } from 'lucide-react'
import { captureMarketing, captureSearchMeasurement } from '@/components/marketing/marketing-capture'
import { ExplorerHandoffButton } from '@/components/landing/explorer-handoff'
import { landingIcp } from '@/lib/page-measurement'
import { DAY_FULL, bookCall, fetchBookingCalendar, scheduleTokenFrom, type BookingSlot } from '@/lib/booking-call'
import { BookingMonthPicker, dayKey, fDay, fromKey, lastPickerDay, monthOf, nextOpenAfter, zoneNameAt } from './BookingMonthPicker'
import { marketingAdContext } from '@/lib/marketing-ad-context'
import { sessionUtm } from '@/lib/forms/utm'
import { takeFlowsOffCarry } from '@/lib/flows/carry'
import {
  BOOKING_ICPS,
  CREATOR_MAKES,
  SOCIAL_PLATFORMS,
  SOMEWHERE_ELSE,
  GUEST_MESSAGES,
  MAX_GUESTS,
  bookingErrors,
  guestErrors,
  guestPayload,
  icpFromParam,
  programBookingErrors,
  type BookingAudience,
  type BookingField,
  type ProgramBookingField,
} from '@/lib/booking-social'
import type { ProgramCallCopy } from '@/lib/program-call-copy'
import type { EmbeddedScheduleStateProps, EmbeddedSummaryData } from './EmbeddedScheduleState'

const CALL_MAILTO = 'mailto:seth@usemingla.com?subject=Book%20a%20call%20with%20Mingla'

type Field = BookingField | ProgramBookingField

/** The booker's IANA time zone, so the team sees their local time; omitted when unknown. */
function bookerTimeZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof zone === 'string' && zone.length <= 64 ? zone : undefined
  } catch {
    return undefined
  }
}

// Locale-aware, stable at module scope. #4820: days are keyed by the booker's
// own local date ('YYYY-MM-DD', dayKey), so a window over 180 days never
// mixes two years' "Monday, March 1".
const dayKeyFmt = fDay
const monthNameFmt = new Intl.DateTimeFormat(undefined, { month: 'long' })
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const compactDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
const zoneFmt = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
const longZoneFmt = new Intl.DateTimeFormat(undefined, { timeZoneName: 'long' })

interface Day {
  key: string
  date: Date
  slots: BookingSlot[]
}

type Phase = 'loading' | 'ready' | 'unavailable' | 'confirming' | 'done'

interface Confirmed {
  start: string
  email: string
  meet_url: string | null
  name?: string
  phone?: string
  /** #4820: how many guests were invited (never their addresses). */
  guestCount?: number
}

/** #4820: the done-screen line for guests (a count, never addresses). */
export function guestLine(n: number): string | null {
  if (!n) return null
  return n === 1 ? 'Your guest gets the invite too.' : `Your guests get the invite too: ${n} people.`
}

const TIME_GROUPS: ReadonlyArray<readonly [string, (h: number) => boolean]> = [
  ['Morning', (h) => h < 12],
  ['Afternoon', (h) => h >= 12 && h < 17],
  ['Evening', (h) => h >= 17],
]

const FIELD_ORDER: Readonly<Record<BookingAudience, readonly Field[]>> = {
  host: ['name', 'email', 'icp', 'social', 'website'],
  creator: ['name', 'email', 'city', 'social', 'makes', 'work_url'],
  local: ['name', 'email', 'city', 'social', 'first_place'],
}

const SERVER_MESSAGE: Readonly<Record<Field, string>> = {
  name: 'Add your name.',
  email: 'Add an email we can send the invite to.',
  icp: 'Choose what you run.',
  social: 'We couldn’t use that social. Check the handle, or paste your profile link.',
  website: 'Use a web address, like yourplace.com.',
  city: 'Choose your city.',
  makes: 'Choose what you make.',
  work_url: 'Use a web address, like a link to a post or your portfolio.',
  first_place: 'Keep it to one place name.',
}

export interface ScheduleClientProps {
  /** host (/schedule, the default), creator (/schedule/creators) or local (/schedule/locals). */
  audience?: BookingAudience
  /** Program calls: every live Mingla city by name, then "Somewhere else" (read on the server). */
  cities?: readonly string[]
  /** Program calls: the page's words (lib/program-call-copy.ts, passed from the server so they stay out of the client bundle). */
  copy?: ProgramCallCopy
  /** #4452 §2.2: the /schedule details-step spot (a server-rendered <Spot>), or nothing. */
  detailsSlot?: ReactNode
  /** Stable registry key; the route is only a friendly alias. */
  schedulerKey?: string
  /** #4640: render the canonical scheduler inside its parent form card. */
  embedded?: boolean
  /** #4640: secure POST-only handoff; props take precedence over legacy query params. */
  handoffToken?: string
  /** #4640: preserves attribution without putting an id in the URL. */
  formSubmissionId?: string
  /** #4640: lets the form remember the one final confirmation across refresh. */
  onBooked?: (booking: Confirmed) => void
  /** #4238: the form's business ICP (site_public_form after_submit.icp) for the booked nudge. */
  businessIcp?: string
  /** #4847 S3: a flow's Booking step carries the details already given (never re-asked). Answers ride with the booking as qualify answers. */
  carried?: { name?: string; email?: string; phone?: string; business?: string; icp?: string; social_platform?: string; social_handle?: string; answers?: Record<string, string> }
  /** #4847 S3: the flow already asked its questions; the scheduler's own question step is skipped. */
  skipQualify?: boolean
  /** #4847 S3: open on the details form (the person pressed Change before). */
  startEditing?: boolean
  /** #4847 S3: show the summary as "Booking for <name>" with Change. */
  bookingFor?: boolean
  /** @internal #4640 presentation adapter; the canonical scheduler still owns all behaviour. */
  embeddedState?: ComponentType<EmbeddedScheduleStateProps>
}

export function ScheduleClient({
  audience = 'host',
  cities = [SOMEWHERE_ELSE],
  copy,
  detailsSlot = null,
  schedulerKey: routeSchedulerKey,
  embedded = false,
  handoffToken: handoffTokenProp,
  formSubmissionId: formSubmissionIdProp,
  onBooked,
  embeddedState,
  businessIcp,
  carried,
  skipQualify = false,
  startEditing = false,
  bookingFor = false,
}: ScheduleClientProps = {}) {
  const EmbeddedState = embeddedState as ComponentType<EmbeddedScheduleStateProps>
  const params = useSearchParams()
  const isHost = audience === 'host'
  const schedulerKey = (routeSchedulerKey || params.get('profile') || (audience === 'creator' ? 'creator-call' : audience === 'local' ? 'local-call' : 'host-demo')).slice(0, 48)
  const initialHandoffToken = (handoffTokenProp ?? params.get('handoff') ?? '').slice(0, 80)
  const [activeHandoffToken, setActiveHandoffToken] = useState(initialHandoffToken)
  const formSubmissionId = (formSubmissionIdProp ?? params.get('form_submission_id') ?? '').slice(0, 80) || undefined
  // No live city could be read: "Somewhere else" and a free-text city, so nobody is blocked.
  const cityFallback = !cities.some((c) => c !== SOMEWHERE_ELSE)
  const reportUrl = (params.get('report_url') ?? '').slice(0, 500)
  const source = (params.get('source') ?? 'direct').slice(0, 40)
  // #4571 W4: a host card's own scheduler link carries `for`; nothing on the page changes.
  const scheduleFor = isHost ? scheduleTokenFrom(params.get('for')) : undefined
  const presetIcp = icpFromParam(params.get('icp'))
  const ids = useId()

  const [phase, setPhase] = useState<Phase>('loading')
  // #4847 S19.14 to S19.17: a host answers the questions first; the answer says which
  // scheduler to show (their grade's) or, for C, the walkthrough. Never a grade.
  const [qualify, setQualify] = useState<'asking' | 'walkthrough' | 'done'>(isHost && !scheduleFor && !skipQualify ? 'asking' : 'done')
  const [slotKey, setSlotKey] = useState(schedulerKey)
  const [walkthroughUrl, setWalkthroughUrl] = useState('')
  const [talkKey, setTalkKey] = useState('')
  const [qualifyAnswers, setQualifyAnswers] = useState<Record<string, string>>(carried?.answers ?? {})
  const [slots, setSlots] = useState<BookingSlot[]>([])
  const [durationMinutes, setDurationMinutes] = useState(20)
  // #4820: the window's end (null from an older function) and the shown month.
  const [horizonEnd, setHorizonEnd] = useState<string | null>(null)
  const [month, setMonth] = useState<string>(() => dayKey(new Date()).slice(0, 7))
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null)
  const selectedRef = useRef<string | null>(null)
  selectedRef.current = selectedDayKey
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null)
  const [name, setName] = useState(carried?.name ?? params.get('name') ?? '')
  const [email, setEmail] = useState(carried?.email ?? params.get('email') ?? '')
  const [icp, setIcp] = useState<string>(carried?.icp || presetIcp)
  const [socialPlatform, setSocialPlatform] = useState<string>(carried?.social_platform || 'instagram')
  const [socialHandle, setSocialHandle] = useState(carried?.social_handle ?? '')
  const [venue, setVenue] = useState((carried?.business ?? params.get('venue') ?? '').slice(0, 120))
  const [website, setWebsite] = useState('')
  const [city, setCity] = useState(cityFallback ? SOMEWHERE_ELSE : '')
  const [cityOther, setCityOther] = useState('')
  const [makes, setMakes] = useState('')
  const [workUrl, setWorkUrl] = useState('')
  const [firstPlace, setFirstPlace] = useState('')
  // #4452 §4.6 / #4640: a phone required for every call, plus the optional,
  // unticked consent box (Q-A1-2).
  const [phone, setPhone] = useState(carried?.phone ?? '')
  const [phoneTouched, setPhoneTouched] = useState(false)
  const [phoneServer, setPhoneServer] = useState(false)
  const [consent, setConsent] = useState(false)
  // #4820 guests: the rows (closed while empty), which rows were left once,
  // and the server's list-level refusal.
  const [guests, setGuests] = useState<string[]>([])
  const [guestTouched, setGuestTouched] = useState<boolean[]>([])
  const [guestServer, setGuestServer] = useState(false)
  const guestsRef = useRef<HTMLDivElement>(null)
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({})
  const [serverField, setServerField] = useState<Field | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<Confirmed | null>(null)
  // #4847 S3: a flow carries the details it already has; only a missing required one opens the form.
  // #4847 S6: a flow's booking (bookingFor, with its response) carries name, email, phone and business; the host type
  // may be left for the server to fill from the card's Books as, and the social is optional there.
  const flowBooking = bookingFor && Boolean(formSubmissionId)
  // #4847 final gate 3 P1-F4-2: a Creators or Locals booking always opens on its own questions (city, social, what
  // they make), which About you never asks; the name, email, phone and social it carried are filled in.
  const carriedComplete = Boolean(carried?.name && carried.email && carried.phone && (isHost ? (flowBooking ? carried.business : (carried.icp && carried.social_handle)) : false))
  const [editingDetails, setEditingDetails] = useState(embedded && !initialHandoffToken && (!carried || !carriedComplete || startEditing))
  const [securityCheck, setSecurityCheck] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const securityRef = useRef<HTMLDivElement>(null)
  const pickerRef = useRef<HTMLHeadingElement>(null)
  const timesRef = useRef<HTMLDivElement>(null)
  const doneRef = useRef<HTMLHeadingElement>(null)

  // Load the availability window. `keep` preserves the current day selection on
  // a post-conflict refresh (only the taken slot drops out).
  async function load(keep = false, key = slotKey) {
    if (!keep) setPhase('loading')
    const res = await fetchBookingCalendar(key)
    if (!res.ok || res.slots.length === 0) {
      setPhase('unavailable')
      if (embedded) captureMarketing('form_scheduler_problem', { reason: 'unavailable' })
      return
    }
    setSlots(res.slots)
    setDurationMinutes(res.durationMinutes)
    setHorizonEnd(res.horizonEnd)
    // #4820: the first load chooses the first open day and shows its month.
    // A refresh (slot_taken, daily_cap_reached) keeps the shown month and the
    // chosen day; a day that lost every time moves to the next open day on or
    // after it, turning the page when that day is in a later month.
    const open = [...new Set(res.slots.map((sl) => dayKey(new Date(sl.start))))].sort()
    const current = selectedRef.current
    const pick = !keep || !current ? open[0] : open.find((k) => k >= current) ?? null
    setSelectedDayKey(pick ?? null)
    if (pick && (!keep || monthOf(pick) !== monthOf(current ?? pick))) setMonth(monthOf(pick))
    setPhase('ready')
  }

  // #4847 retest P3: sent here by a flow the server refused (?flows=off): what they typed in its About you is kept in
  // this tab for a moment (never in the address); use it once, so nobody types their details twice.
  useEffect(() => {
    if (params.get('flows') !== 'off') return
    let store: Storage | null = null
    try { store = window.sessionStorage } catch { store = null }
    const c = takeFlowsOffCarry(store, Date.now())
    if (!c) return
    if (c.name) setName((v) => v || c.name)
    if (c.email) setEmail((v) => v || c.email)
    if (c.phone) setPhone((v) => v || c.phone)
    if (c.business) setVenue((v) => v || c.business)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    captureMarketing('tool_book_view', { audience, source, venue: venue || undefined, icp: presetIcp || undefined })
    void (async () => {
      if (embedded && formSubmissionId) {
        try {
          const saved = JSON.parse(window.sessionStorage.getItem(`mingla:booking:${formSubmissionId}`) ?? 'null') as Confirmed | null
          if (saved && typeof saved.start === 'string' && Number.isFinite(Date.parse(saved.start)) && typeof saved.email === 'string') {
            setName(saved.name ?? '')
            setEmail(saved.email)
            setPhone(saved.phone ?? '')
            setConfirmed(saved)
            setPhase('done')
            return
          }
        } catch {
          // Tab storage is an enhancement; the server replay remains authoritative.
        }
      }
      if (activeHandoffToken) {
        const { hydrateBookingHandoff } = await import('@/lib/booking-handoff')
        const hydrated = await hydrateBookingHandoff(activeHandoffToken, schedulerKey, [setName, setEmail, setPhone, setIcp, setSocialPlatform, setSocialHandle, setVenue, setWebsite, setCity, setMakes, setFirstPlace])
        if (embedded && hydrated.status !== 'hydrated') {
          setActiveHandoffToken('')
          setEditingDetails(true)
          setSecurityCheck(false)
          if (hydrated.status === 'expired') {
            setError('For your security, please confirm your email and phone.')
          }
        } else if (embedded) {
          const required = ['name', 'email', 'phone', 'icp', 'social_handle']
          if (required.some((key) => !hydrated.filled.includes(key))) setEditingDetails(true)
        }
      } else if (embedded) {
        captureMarketing('form_scheduler_problem', { reason: 'no_handoff' })
      }
      await load()
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const days = useMemo<Day[]>(() => {
    const map = new Map<string, Day>()
    for (const s of slots) {
      const date = new Date(s.start)
      const key = dayKey(date)
      const entry = map.get(key)
      if (entry) entry.slots.push(s)
      else map.set(key, { key, date, slots: [s] })
    }
    return [...map.values()]
  }, [slots])
  const openDays = useMemo(() => new Map(days.map((d) => [d.key, d.slots.length])), [days])
  const todayKey = dayKey(new Date())
  const lastDay = lastPickerDay(horizonEnd, days.map((d) => d.key), todayKey)

  useEffect(() => {
    if (phase === 'done') doneRef.current?.focus()
  }, [phase])

  useEffect(() => {
    if (embedded && phase === 'ready' && !editingDetails) pickerRef.current?.focus()
  }, [editingDetails, embedded, phase])

  const selectedDay = days.find((d) => d.key === selectedDayKey) ?? null
  // The city a program call books with: the chosen live city, or what they
  // typed when no live city could be read ("Somewhere else" when blank).
  const bookedCity = cityFallback ? cityOther.trim() || SOMEWHERE_ELSE : city
  const errors: Partial<Record<Field, string>> = isHost
    ? flowBookingErrors(bookingErrors({ name, email, icp, socialPlatform, socialHandle, venue, website }), flowBooking, icp, socialHandle)
    : programBookingErrors({ audience, name, email, city: bookedCity, socialPlatform, socialHandle, makes, workUrl, firstPlace })
  const phoneOk = /^\s*\+/.test(phone) && /^[1-9]\d{6,14}$/.test(phone.replace(/\D/g, ''))
  const phoneMessage = (phoneTouched || phoneServer) && !phoneOk ? 'That number looks short. Start with your country code, like +234.' : undefined
  const valid = Object.keys(errors).length === 0 && phoneOk
  const fieldOrder = FIELD_ORDER[audience]

  const message = (field: Field): string | undefined => {
    if (serverField === field) return errors[field] ?? SERVER_MESSAGE[field]
    return touched[field] ? errors[field] : undefined
  }
  const touch = (field: Field) => setTouched((t) => (t[field] ? t : { ...t, [field]: true }))
  const clearServer = (field: Field) => setServerField((f) => (f === field ? null : f))
  const focusField = (field: Field | 'phone') =>
    window.requestAnimationFrame(() => (securityRef.current ?? formRef.current)?.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus())

  function showDetailErrors(): boolean {
    if (valid) return false
    setTouched(Object.fromEntries(fieldOrder.map((f) => [f, true])))
    setPhoneTouched(true)
    const first = fieldOrder.find((f) => errors[f])
    const invalidField = first ?? (!phoneOk ? 'phone' : null)
    if (embedded && !editingDetails) {
      setSecurityCheck(false)
      setEditingDetails(true)
      if (invalidField) window.setTimeout(() => focusField(invalidField), 0)
    } else if (invalidField) {
      focusField(invalidField)
    }
    return true
  }

  function saveDetails() {
    if (showDetailErrors()) return
    setEditingDetails(false)
    setSecurityCheck(false)
    setError(null)
  }

  const guestMsgs = guestErrors(guests, email)
  const guestsBad = guestMsgs.some(Boolean)
  const focusGuest = () =>
    window.requestAnimationFrame(() => guestsRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())

  async function confirm() {
    if (!selectedSlot || phase === 'confirming') return
    if (showDetailErrors()) return
    if (guestsBad) {
      setGuestTouched(guests.map(() => true))
      focusGuest()
      return
    }
    setPhase('confirming')
    setError(null)
    setServerField(null)
    captureMarketing('schedule_details_submitted', isHost ? { audience, icp, source } : { audience, source })
    // #4452 §4.6: every audience sends its ad context (ads-gated inside) and its landing UTM.
    const adContext = marketingAdContext()
    const bookingInput: Parameters<typeof bookCall>[0] = {
      start: selectedSlot,
      name: name.trim(),
      email: email.trim(),
      // #3601 — always sent. It is never empty (defaults to 'direct'), and the
      // backend maps 'direct' and absent to the same shared-scheduler-link label.
      source,
      time_zone: bookerTimeZone(),
      phone: phone.trim(),
      scheduler_key: slotKey,
      ...(Object.keys(qualifyAnswers).length ? { qualify_answers: qualifyAnswers } : {}),
      ...(activeHandoffToken ? { handoff_token: activeHandoffToken } : {}),
      utm: sessionUtm(),
      ...(formSubmissionId ? { form_submission_id: formSubmissionId } : {}),
      ...(consent ? { marketing_consent: true, consent_text: 'Send me occasional emails from Mingla. Unsubscribe anytime.' } : {}),
      ...(adContext ? { ad: adContext } : {}),
      // #4820: trimmed, lower-case, empty rows and repeats dropped; absent when none.
      ...(guestPayload(guests) ? { guest_emails: guestPayload(guests) } : {}),
      ...(isHost
        ? {
            // #4847 S6: a flow booking may send an empty host type and social (the server fills the host type from Books as).
            icp,
            social_platform: socialPlatform,
            social_handle: socialHandle.trim(),
            venue: venue.trim() || undefined,
            website: website.trim() || undefined,
            report_url: reportUrl || undefined,
            ...(scheduleFor ? { for: scheduleFor } : {}),
            // #4238 W3-3: the host lead's ad context (ads-gated inside).
            ...(adContext ? { ad: adContext } : {}),
          }
        : {
            audience,
            city: bookedCity,
            social_platform: socialPlatform,
            social_handle: socialHandle.trim(),
            ...(audience === 'creator'
              ? { makes, work_url: workUrl.trim() || undefined }
              : { first_place: firstPlace.trim() || undefined }),
          }),
    }
    let res = await bookCall(bookingInput)
    if (!res.ok && res.error === 'booking_in_progress' && embedded) {
      await new Promise((resolve) => window.setTimeout(resolve, 2000))
      res = await bookCall(bookingInput)
    }
    if (res.ok) {
      captureMarketing('tool_book_confirmed', {
        audience,
        source,
        venue: isHost ? venue.trim() || undefined : undefined,
        icp: isHost ? icp : undefined,
        social_platform: socialPlatform,
        start: res.start,
        // #4820 O-4: a number only, never an address.
        guest_count: res.guests,
      })
      // #4339 round B: a confirmed Host booking is the lead GA4 counts, by ICP.
      // A Creators or Locals call is never a Host lead, and the governed GA4
      // schema (@mingla/search-measurement) has no creator or local audience,
      // so it is recorded in PostHog only (tool_book_confirmed, by audience).
      const leadIcp = isHost ? landingIcp(icp) : null
      if (leadIcp && !formSubmissionId) {
        captureSearchMeasurement('generate_lead', { audience: 'host', page_family: 'host_pillar', icp: leadIcp, action_state: 'succeeded' })
      }
      // #4238 W3-3 / #4452: the browser twins of the server's labelled Lead and booked call (ads on only).
      // #4452: the pixel helpers load on booking, not with the page (the #4339 first-load budget).
      if (res.lead_event_id || res.goal_event_id) {
        const leadId = res.lead_event_id
        const goalId = res.goal_event_id
        void import('@/lib/marketing-pixels').then(({ fireMarketingGoal, fireMarketingLead }) => {
          if (leadId && !formSubmissionId) fireMarketingLead(audience, leadId)
          if (goalId) fireMarketingGoal(audience, goalId)
        })
      }
      const booked = { start: res.start, email: email.trim(), meet_url: res.meet_url, name: name.trim(), phone: phone.trim(), guestCount: res.guests }
      setConfirmed(booked)
      setActiveHandoffToken('')
      setPhase('done')
      if (embedded && formSubmissionId) {
        try { window.sessionStorage.setItem(`mingla:booking:${formSubmissionId}`, JSON.stringify(booked)) } catch { /* storage off */ }
      }
      onBooked?.(booked)
      return
    }
    if (res.error === 'slot_taken') {
      setError('That time was just taken. Here are the latest openings.')
      setSelectedSlot(null)
      void load(true) // refresh so the taken slot drops out
      return
    }
    // #4743: the team's calls for that day filled up while they chose; the
    // reload drops the day. The hand-off token is kept, as for slot_taken.
    if (res.error === 'daily_cap_reached') {
      setError(DAY_FULL)
      setSelectedSlot(null)
      void load(true)
      return
    }
    if (res.error === 'booking_unconfigured') {
      setPhase('unavailable')
      if (embedded) captureMarketing('form_scheduler_problem', { reason: 'unavailable' })
      return
    }
    if (res.error === 'calendar_unavailable' && embedded) {
      setPhase('unavailable')
      captureMarketing('form_scheduler_problem', { reason: 'unavailable' })
      return
    }
    if (res.error === 'handoff_expired' && embedded) {
      setActiveHandoffToken('')
      const retained = Boolean(name.trim() && email.trim() && phone.trim() && icp && socialHandle.trim())
      setEditingDetails(!retained)
      setSecurityCheck(retained)
      setPhase('ready')
      setError('For your security, please confirm your email and phone.')
      return
    }
    if (res.error === 'booking_in_progress' && embedded) {
      setPhase('ready')
      setError('No connection. Your time is held on this page. Try again.')
      return
    }
    setPhase('ready')
    // #4820 G-7/G-8: one of the guests could not be invited; the time stays chosen.
    if (res.error === 'validation' && res.field === 'guests') {
      setGuestServer(true)
      window.requestAnimationFrame(() => guestsRef.current?.querySelector<HTMLElement>('[data-guest-server]')?.focus())
      return
    }
    // #4820: the settings changed while they chose (hours, horizon, notice).
    if (res.error === 'validation' && res.field === 'start') {
      setError('That time is no longer available. Here are the latest openings.')
      setSelectedSlot(null)
      void load(true)
      return
    }
    // #4847 final gate 3 P1-F4-2: a refused detail is never silent. An embedded booking shows its details (they may be
    // folded away as the summary), marks the field the server named, says so, and moves focus to it.
    const showRefused = (field: Field | 'phone') => {
      if (embedded && !editingDetails) {
        setSecurityCheck(false)
        setEditingDetails(true)
        setError('Check the detail marked below, then book.')
        window.setTimeout(() => focusField(field), 0)
      } else {
        focusField(field)
      }
    }
    if (res.error === 'validation' && res.field === 'phone') {
      setPhoneServer(true)
      showRefused('phone')
      return
    }
    if (res.error === 'validation' && res.field && (fieldOrder as readonly string[]).includes(res.field)) {
      const field = res.field as Field
      setServerField(field)
      showRefused(field)
      return
    }
    setError(res.error === 'network' && embedded ? 'No connection. Your time is held on this page. Try again.' : 'That didn’t go through. Try again, or email us.')
  }

  const describe = (field: Field) => {
    const text = message(field)
    return {
      'data-field': field,
      'aria-invalid': text ? true : undefined,
      'aria-describedby': text ? `${ids}-${field}-err` : undefined,
      onBlur: () => touch(field),
    } as const
  }
  const fieldError = (field: Field) => {
    const text = message(field)
    return text ? (
      <small className="err" id={`${ids}-${field}-err`}>
        {text}
      </small>
    ) : null
  }

  // #4820 guests: "Add people to the invite", up to 5 rows. Closed while empty.
  const guestsOpen = guests.length > 0
  const focusGuestRow = (index: number) =>
    window.requestAnimationFrame(() => guestsRef.current?.querySelector<HTMLInputElement>(`[data-guest="${index}"]`)?.focus())
  const guestsBlock = (
    <div ref={guestsRef} className={`field full gst-wrap${embedded ? ' embedded-guests' : ''}`} data-schedule-guests="">
      {!guestsOpen ? (
        <button
          type="button"
          className="btn soft"
          data-guests-open=""
          onClick={() => { setGuests(['']); setGuestTouched([false]); setGuestServer(false); focusGuestRow(0) }}
        >
          <Plus aria-hidden="true" /> Add people to the invite
        </button>
      ) : (
        <fieldset className="gst">
          <legend>People to invite <span className="opt">(optional)</span></legend>
          <p className="ghint">Each guest gets the calendar invite with the video link.</p>
          {guests.map((value, index) => {
            const msg = guestTouched[index] ? guestMsgs[index] : undefined
            return (
              <div className="gr" key={index}>
                <div className="grow">
                  <div className="field">
                    <label htmlFor={`${ids}-guest-${index}`}>Guest {index + 1} email</label>
                    <input
                      id={`${ids}-guest-${index}`}
                      data-guest={index}
                      type="email"
                      inputMode="email"
                      autoComplete="off"
                      maxLength={254}
                      value={value}
                      aria-invalid={msg ? true : undefined}
                      aria-describedby={msg ? `${ids}-guest-${index}-err` : undefined}
                      onChange={(e) => {
                        const v = e.target.value
                        setGuests((g) => g.map((x, j) => (j === index ? v : x)))
                        setGuestServer(false)
                      }}
                      onBlur={() => setGuestTouched((t) => t.map((x, j) => (j === index ? true : x)))}
                    />
                  </div>
                  <button
                    type="button"
                    className="gx"
                    aria-label={`Remove guest ${index + 1}`}
                    onClick={() => {
                      const left = guests.filter((_, j) => j !== index)
                      setGuests(left)
                      setGuestTouched((t) => t.filter((_, j) => j !== index))
                      setGuestServer(false)
                      if (left.length) focusGuestRow(Math.min(index, left.length - 1))
                      else window.requestAnimationFrame(() => guestsRef.current?.querySelector<HTMLElement>('[data-guests-open]')?.focus())
                    }}
                  >
                    <X aria-hidden="true" />
                  </button>
                </div>
                {msg ? <small className="err" id={`${ids}-guest-${index}-err`}>{msg}</small> : null}
              </div>
            )
          })}
          {guestServer ? <p className="err gl" role="alert" tabIndex={-1} data-guest-server="">{GUEST_MESSAGES.server}</p> : null}
          {guests.length < MAX_GUESTS ? (
            <button
              type="button"
              className="btn soft"
              data-guests-add=""
              onClick={() => { setGuests((g) => [...g, '']); setGuestTouched((t) => [...t, false]); setGuestServer(false); focusGuestRow(guests.length) }}
            >
              <Plus aria-hidden="true" /> Add another
            </button>
          ) : (
            <p className="gcap" role="status">{GUEST_MESSAGES.cap}</p>
          )}
        </fieldset>
      )}
    </div>
  )

  const firstName = name.trim().split(/\s+/)[0] || 'there'
  const hostTypeLabel = BOOKING_ICPS.find((option) => option.value === icp)?.label ?? icp
  // #4820 rework: the zone's name on the chosen day (daylight or standard time).
  const localZone = zoneNameAt(selectedDay?.date ?? new Date()) ?? bookerTimeZone() ?? 'your local time'
  const embeddedSummaryData = (canEdit: boolean, includeSlot = false): EmbeddedSummaryData => ({
    name,
    email,
    phone,
    // #4847 final gate 3 P1-F4-2: a Creators or Locals booking is about the person, not a business.
    business: isHost ? `${venue || 'Your business'}${hostTypeLabel ? ` · ${hostTypeLabel}` : ''}` : [bookedCity === SOMEWHERE_ELSE ? '' : bookedCity, CREATOR_MAKES.find((m) => m.value === makes)?.label ?? ''].filter(Boolean).join(' · '),
    choice: includeSlot && selectedSlot ? `${compactDayFmt.format(new Date(selectedSlot))} · ${timeFmt.format(new Date(selectedSlot))}` : null,
    canEdit,
    bookingFor,
    onEdit: canEdit ? () => { setSecurityCheck(false); setEditingDetails(true) } : undefined,
  })
  const embeddedSummary = (canEdit: boolean, includeSlot = false) => <EmbeddedState kind="summary" summary={embeddedSummaryData(canEdit, includeSlot)} />

  let panel: ReactNode
  if (phase === 'loading') {
    // #4820: a skeleton the size of the month calendar, so nothing jumps.
    const skeleton = (
      <div className="sched-skel" role="status" aria-live="polite">
        <p className="h6">Finding open times…</p>
        <div className="pick" aria-hidden="true">
          <div>
            <div className="sk sk-title" />
            <div className="sk sk-pills" />
            <div className="skg">{Array.from({ length: 35 }, (_, i) => <div className="sk" key={i} />)}</div>
          </div>
          <div>
            <div className="sk sk-head" />
            <div className="sks">{Array.from({ length: 9 }, (_, i) => <div className="sk" key={i} />)}</div>
          </div>
        </div>
      </div>
    )
    panel = embedded ? <><EmbeddedState kind="loading" />{skeleton}</> : skeleton
  } else if (phase === 'unavailable') {
    panel = embedded ? <EmbeddedState kind="unavailable" firstName={firstName} phone={phone} summary={embeddedSummaryData(true)} onRetry={() => void load()} /> : (
      <div className="sched-state">
        <h2 className="h3">Let’s find a time by email.</h2>
        <p className="muted">
          Online booking is taking a break right now. Email us and we’ll get a call on the calendar within the day.
        </p>
        <a className="btn ink" href={CALL_MAILTO}>
          <Mail aria-hidden="true" /> Email us to book
        </a>
      </div>
    )
  } else if (phase === 'confirming' && embedded && selectedSlot) {
    const when = new Date(selectedSlot)
    panel = <EmbeddedState kind="confirming" title={`Booking ${compactDayFmt.format(when)} at ${timeFmt.format(when)}…`} summary={embeddedSummaryData(false, true)} />
  } else if (phase === 'done' && confirmed) {
    const when = new Date(confirmed.start)
    const zone = (embedded ? longZoneFmt : zoneFmt).formatToParts(when).find((part) => part.type === 'timeZoneName')?.value ?? ''
    const bookedFirst = (confirmed.name || name).trim().split(/\s+/)[0] || 'there'
    panel = embedded ? <EmbeddedState kind="done" icon={<Check />} firstName={bookedFirst} when={`${compactDayFmt.format(when)}, ${timeFmt.format(when)} ${zone}`} durationMinutes={durationMinutes} email={confirmed.email} phone={confirmed.phone || phone} guestLine={guestLine(confirmed.guestCount ?? 0)} headingRef={doneRef} audience={audience} formIcp={businessIcp} handoffIcp={icp || undefined} /> : (
      <div className="done" data-schedule-done="">
        <div className="tick" aria-hidden="true">
          <Check />
        </div>
        <h2 className="h3" ref={doneRef} tabIndex={-1}>
          You’re booked.
        </h2>
        <p className="muted">
          {dayKeyFmt.format(when)} at {timeFmt.format(when)}. The invite, with a video link, is on its way to{' '}
          <b>{confirmed.email}</b>.
        </p>
        {guestLine(confirmed.guestCount ?? 0) ? <p className="muted" data-guest-line="">{guestLine(confirmed.guestCount ?? 0)}</p> : null}
        {isHost || !copy ? (
          <div className="row">
            {confirmed.meet_url ? (
              <a className="btn ink" href={confirmed.meet_url} target="_blank" rel="noopener noreferrer">
                Join the video call
              </a>
            ) : null}
            <Link className="btn soft" href="/host">
              Back to Mingla Host
            </Link>
          </div>
        ) : (
          <>
            <p className="muted done-next">{copy.next}</p>
            <div className="row">
              <ExplorerHandoffButton location={copy.handoff} className="btn cta">
                Get Mingla
              </ExplorerHandoffButton>
              <Link className="btn soft" href={copy.back.href}>
                {copy.back.label}
              </Link>
            </div>
          </>
        )}
      </div>
    )
  } else {
    panel = (
      <div data-pick="" className={embedded ? 'embedded-picker' : undefined}>
        {embedded ? (
          <EmbeddedState kind="intro" editing={editingDetails} firstName={firstName} durationMinutes={durationMinutes} headingId={`${ids}-embedded-title`} headingRef={pickerRef} audience={audience} />
        ) : null}
        {error ? <p role="alert" className="sched-error">{error}</p> : null}
        {embedded && !editingDetails && !securityCheck && !selectedSlot ? embeddedSummary(true) : null}
        {embedded && securityCheck ? (
          <div ref={securityRef}>
            <EmbeddedState kind="security" name={name} email={email} phone={phone} onEmail={setEmail} onPhone={(value) => { setPhone(value); setPhoneServer(false) }} />
          </div>
        ) : null}
        <div className="embedded-times pick" hidden={embedded && editingDetails}>
          <div>
            <h2 className="h6" id={`${ids}-days`}>Choose a day</h2>
            <BookingMonthPicker
              openDays={openDays}
              today={todayKey}
              lastDay={lastDay}
              selected={selectedDay?.key ?? null}
              month={month}
              onMonth={setMonth}
              emptyActionId={`${ids}-goto`}
              onSelect={(k) => {
                setSelectedDayKey(k)
                setSelectedSlot(null)
                if (k) {
                  setError(null)
                  // Phone: bring the times into view when they sit below the fold.
                  window.requestAnimationFrame(() => {
                    const t = timesRef.current
                    if (t && t.getBoundingClientRect().top > window.innerHeight - 80) {
                      t.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
                    }
                  })
                }
              }}
            />
          </div>
          <div className="times" ref={timesRef}>
            {selectedDay ? (
              <>
                <h2 className="h6" id={`${ids}-times`}>{embedded ? 'Choose a time' : `${dayKeyFmt.format(selectedDay.date)} · your time zone · ${durationMinutes} min`}</h2>
                {embedded ? <p className="embedded-zone">Times in your time zone ({localZone}).</p> : null}
                <div data-schedule-slots="" key={selectedDay.key} className="fade">
                  {TIME_GROUPS.map(([label, inGroup]) => {
                    const group = selectedDay.slots.filter((s) => inGroup(new Date(s.start).getHours()))
                    if (!group.length) return null
                    return (
                      <div key={label}>
                        <p className="tg" id={`${ids}-${label}`}>{label}</p>
                        <div className="slots" role="group" aria-labelledby={`${ids}-times ${ids}-${label}`}>
                          {group.map((s) => {
                            const active = s.start === selectedSlot
                            return (
                              <button
                                key={s.start}
                                type="button"
                                className={active ? 'on' : undefined}
                                aria-pressed={active}
                                onClick={() => {
                                  setSelectedSlot(s.start)
                                  // #4339 round B: the time is chosen (no personal detail).
                                  captureMarketing('schedule_slot_selected', { audience, icp: isHost ? presetIcp || null : null, source })
                                  setError(null)
                                }}
                              >
                                {timeFmt.format(new Date(s.start))}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </>
            ) : (
              (() => {
                // #4820: a month with no open days.
                const monthName = monthNameFmt.format(fromKey(`${month}-01`))
                const lastOfMonth = dayKey(new Date(fromKey(`${month}-01`).getFullYear(), fromKey(`${month}-01`).getMonth() + 1, 0))
                const next = nextOpenAfter(openDays, lastOfMonth)
                return (
                  <div className="fade" data-schedule-empty="">
                    <h2 className="h6" id={`${ids}-times`}>{monthName}</h2>
                    <div className="empt">
                      <h3>No times in {monthName}.</h3>
                      <p className="muted">
                        {next
                          ? `Every call this month is taken. The next open day is ${dayKeyFmt.format(fromKey(next))}.`
                          : 'There are no more openings in the booking window. Email us and we’ll find a time.'}
                      </p>
                      {next ? (
                        <button type="button" className="btn soft" id={`${ids}-goto`} onClick={() => { setMonth(monthOf(next)); setSelectedDayKey(next); setSelectedSlot(null) }}>
                          Go to {compactDayFmt.format(fromKey(next))} <ArrowRight aria-hidden="true" />
                        </button>
                      ) : (
                        <a className="btn ink" id={`${ids}-goto`} href={CALL_MAILTO}>
                          <Mail aria-hidden="true" /> Email us to book
                        </a>
                      )}
                    </div>
                  </div>
                )
              })()
            )}
          </div>
        </div>
        {embedded && !editingDetails && !securityCheck && selectedSlot ? embeddedSummary(true, true) : null}
        {embedded && !editingDetails && selectedSlot ? guestsBlock : null}

        {(embedded ? editingDetails : selectedSlot) ? (
          <form ref={formRef} className={`sform on${embedded ? ' embedded-details' : ''}`} noValidate onSubmit={(event) => { event.preventDefault(); if (embedded) saveDetails(); else void confirm() }} data-schedule-form="">
            <div className="field">
              <label htmlFor={`${ids}-name`}>
                Your name <span className="req" aria-hidden="true">*</span>
              </label>
              <input
                id={`${ids}-name`}
                required
                autoComplete="name"
                placeholder="Your name"
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
                {...describe('name')}
              />
              {fieldError('name')}
            </div>
            <div className="field">
              <label htmlFor={`${ids}-email`}>
                Your email <span className="req" aria-hidden="true">*</span>
              </label>
              <input
                id={`${ids}-email`}
                type="email"
                inputMode="email"
                required
                autoComplete="email"
                placeholder={isHost ? 'you@yourplace.com' : 'you@email.com'}
                value={email}
                maxLength={254}
                onChange={(e) => setEmail(e.target.value)}
                {...describe('email')}
              />
              {fieldError('email')}
            </div>
            {embedded ? null : guestsBlock}
            <div className="field">
              <label htmlFor={`${ids}-phone`}>
                Your phone <span className="req" aria-hidden="true">*</span>
              </label>
              <input
                id={`${ids}-phone`}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="+234 801 234 5678"
                value={phone}
                maxLength={24}
                data-field="phone"
                required
                aria-invalid={phoneMessage ? true : undefined}
                onBlur={() => setPhoneTouched(true)}
                onChange={(e) => { setPhone(e.target.value); setPhoneServer(false) }}
              />
              {phoneMessage ? <p className="err" role="alert">{phoneMessage}</p> : null}
            </div>
            {isHost ? (
              embedded && icp && !errors.icp && serverField !== 'icp' ? null : <div className="field full">
                <label htmlFor={`${ids}-icp`}>
                  What do you run? <span className="req" aria-hidden="true">*</span>
                </label>
                <select
                  id={`${ids}-icp`}
                  required
                  value={icp}
                  onChange={(e) => {
                    setIcp(e.target.value)
                    touch('icp')
                    clearServer('icp')
                  }}
                  {...describe('icp')}
                >
                  <option value="">Choose one</option>
                  {BOOKING_ICPS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {fieldError('icp')}
              </div>
            ) : (
              <div className="field full">
                <label htmlFor={`${ids}-city`}>
                  Your city <span className="req" aria-hidden="true">*</span>
                </label>
                <select
                  id={`${ids}-city`}
                  required
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value)
                    touch('city')
                    clearServer('city')
                  }}
                  {...describe('city')}
                  data-schedule-city=""
                >
                  {cityFallback ? null : <option value="">Choose your city</option>}
                  {cities.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                {cityFallback ? (
                  <input
                    aria-label="Which city?"
                    placeholder="Which city? (optional)"
                    value={cityOther}
                    maxLength={80}
                    onChange={(e) => {
                      setCityOther(e.target.value)
                      clearServer('city')
                    }}
                    data-schedule-city-other=""
                  />
                ) : null}
                {audience === 'local' ? (
                  <small className="hint">
                    Locals open city by city, with up to three per city.
                  </small>
                ) : null}
                {fieldError('city')}
              </div>
            )}
            {!embedded || !socialHandle || Boolean(errors.social) || serverField === 'social' ? <div className="field full">
              <label htmlFor={`${ids}-social`}>
                {isHost ? 'Where can we see your business online?' : 'Your main social'} <span className="req" aria-hidden="true">*</span>
              </label>
              <div className="soc">
                <select
                  aria-label="Platform"
                  value={socialPlatform}
                  onChange={(e) => {
                    setSocialPlatform(e.target.value)
                    clearServer('social')
                  }}
                  data-schedule-platform=""
                >
                  {SOCIAL_PLATFORMS.filter((p) => isHost || p.value !== 'website').map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <input
                  id={`${ids}-social`}
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={socialPlatform === 'website' ? 'yourplace.com' : isHost ? '@yourplace' : '@yourhandle'}
                  value={socialHandle}
                  maxLength={300}
                  onChange={(e) => {
                    setSocialHandle(e.target.value)
                    clearServer('social')
                  }}
                  {...describe('social')}
                />
              </div>
              {audience === 'creator' ? <small className="hint">We look at your work before the call.</small> : null}
              {fieldError('social')}
            </div> : null}
            {isHost ? (
              <>
                <div className="field">
                  <label htmlFor={`${ids}-venue`}>Place or brand name</label>
                  <input
                    id={`${ids}-venue`}
                    placeholder="Optional"
                    value={venue}
                    maxLength={120}
                    onChange={(e) => setVenue(e.target.value)}
                  />
                </div>
                {!embedded || Boolean(errors.website) || serverField === 'website' ? <div className="field">
                  <label htmlFor={`${ids}-website`}>Website</label>
                  <input
                    id={`${ids}-website`}
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    placeholder="Optional"
                    value={website}
                    maxLength={300}
                    onChange={(e) => {
                      setWebsite(e.target.value)
                      clearServer('website')
                    }}
                    {...describe('website')}
                  />
                  {fieldError('website')}
                </div> : null}
              </>
            ) : audience === 'creator' ? (
              <>
                <fieldset
                  className="field full seg-f"
                  data-field="makes"
                  aria-invalid={message('makes') ? true : undefined}
                  aria-describedby={message('makes') ? `${ids}-makes-err` : undefined}
                  tabIndex={-1}
                >
                  <legend>
                    What do you make? <span className="req" aria-hidden="true">*</span>
                  </legend>
                  <div className="seg" role="radiogroup" aria-required="true" data-schedule-makes="">
                    {CREATOR_MAKES.map((m) => (
                      <label key={m.value}>
                        <input
                          type="radio"
                          name={`${ids}-makes`}
                          value={m.value}
                          checked={makes === m.value}
                          onChange={() => {
                            setMakes(m.value)
                            touch('makes')
                            clearServer('makes')
                          }}
                        />
                        <span>{m.label}</span>
                      </label>
                    ))}
                  </div>
                  {fieldError('makes')}
                </fieldset>
                <div className="field full">
                  <label htmlFor={`${ids}-work`}>Link to your best work</label>
                  <input
                    id={`${ids}-work`}
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    placeholder="Optional · a reel, a post or a portfolio"
                    value={workUrl}
                    maxLength={300}
                    onChange={(e) => {
                      setWorkUrl(e.target.value)
                      clearServer('work_url')
                    }}
                    {...describe('work_url')}
                  />
                  {fieldError('work_url')}
                </div>
              </>
            ) : (
              <div className="field full">
                <label htmlFor={`${ids}-first`}>A place you’d review first</label>
                <input
                  id={`${ids}-first`}
                  placeholder="Optional · a place in your city"
                  value={firstPlace}
                  maxLength={120}
                  onChange={(e) => {
                    setFirstPlace(e.target.value)
                    clearServer('first_place')
                  }}
                  {...describe('first_place')}
                />
                {fieldError('first_place')}
              </div>
            )}
            {/* #4452 Q-A1-2: optional, never pre-ticked; the same words the forms use. */}
            {!embedded ? <label className="field full consent-box">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />{' '}
              Send me occasional emails from Mingla. Unsubscribe anytime.
            </label> : null}
            {/* #4452 §2.2: extra questions from a form go in the details step. */}
            {detailsSlot}
            <button className="btn ink full" type="submit" disabled={phase === 'confirming'} data-schedule-save-details={embedded ? '' : undefined} data-schedule-confirm={embedded ? undefined : ''}>
              {embedded ? 'Save details' : phase === 'confirming' ? 'Booking…' : `Confirm ${timeFmt.format(new Date(selectedSlot as string))}`}
              {embedded || phase === 'confirming' ? null : <ArrowRight aria-hidden="true" />}
            </button>
          </form>
        ) : null}

        {embedded && selectedSlot && !editingDetails ? (
          <button className="btn ink embedded-book" type="button" onClick={() => void confirm()} data-schedule-confirm="">
            Confirm booking <ArrowRight aria-hidden="true" />
          </button>
        ) : null}

      </div>
    )
  }

  // #4847 S19.14: the questions step (or the walkthrough for C) comes before the time picker.
  if (isHost && qualify !== 'done' && phase !== 'done' && phase !== 'confirming') {
    panel = qualify === 'walkthrough' ? (
      <Walkthrough url={walkthroughUrl} onTalk={() => { setSlotKey(talkKey); setQualify('done'); void load(false, talkKey) }} />
    ) : (
      <QualifyStep icp={icp} onIcp={setIcp} formSubmissionId={formSubmissionId}
        onDone={(next, answers) => {
          setQualifyAnswers(answers)
          if (next.kind === 'walkthrough') { setWalkthroughUrl(next.url); setTalkKey(next.talk_scheduler_key); setQualify('walkthrough'); return }
          setQualify('done')
          if (next.scheduler_key && next.scheduler_key !== slotKey) { setSlotKey(next.scheduler_key); void load(false, next.scheduler_key) }
        }} />
    )
  }

  if (embedded) {
    return (
      <div className="embedded-scheduler" data-embedded-scheduler="" aria-live="polite" aria-busy={phase === 'loading' || phase === 'confirming'}>
        <div className="panel">{panel}</div>
      </div>
    )
  }

  return (
    <section className="sec dark sched-sec" aria-labelledby={`${ids}-title`}>
      <div className="wrap sched">
        {isHost || !copy ? (
          <div>
            <h1 className="sched-title" id={`${ids}-title`}>
              Grab 20 minutes <em>with Mingla.</em>
            </h1>
            <p className="lead">Pick a time. You’ll get a calendar invite with a video link.</p>
          </div>
        ) : (
          <div>
            <span className="pill aud">{copy.pill}</span>
            <h1 className="sched-title" id={`${ids}-title`}>
              Talk to the <em>{copy.team}</em>
            </h1>
            <p className="lead">{copy.lead}</p>
            <ul className="covers">
              {copy.covers.map((line, index) => (
                <li key={line}>
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  {line}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="panel">{panel}</div>
      </div>
    </section>
  )
}

/**
 * #4847 S6: a flow's own booking (S4b) needs no host type (the server fills it from the card's Books as) and no social;
 * when either is given it is still checked. Every other booking keeps every rule.
 */
export function flowBookingErrors<K extends string>(errors: Partial<Record<K, string>>, flowBooking: boolean, icp: string, socialHandle: string): Partial<Record<K, string>> {
  if (!flowBooking) return errors
  const out = { ...errors } as Record<string, string>
  if (!icp) delete out.icp
  if (!socialHandle.trim()) delete out.social
  return out as Partial<Record<K, string>>
}
