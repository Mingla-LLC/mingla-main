// #1003 [Venue Website Grader — growth tools, test cut] — client transport for
// the /tools surfaces.
//
// Thin, anon-safe POSTs to the public `growth-tools-run` + `growth-tools-gate`
// edge functions. The marketing app has NO Supabase client (no
// @supabase/supabase-js dependency), so this uses a raw `fetch` with the public
// anon key in the Authorization + apikey headers — mirroring the
// lib/unsubscribe-submit.ts transport pattern. The anon key is public by
// design: RLS denies anon writes and the edge fns write via the service role.
// The edge fns re-validate everything; this transport only shapes the calls.

import { readFollowOnAnswer } from './tool-follow-on'
import { visitorRegion } from './visitor-region'
import { postGrowthTools, type GrowthToolsError } from './growth-tools-transport'
import { fireBrowserHostLead, leadEventIdFrom, marketingAdContext } from './marketing-ad-context'
export type { GrowthToolsError } from './growth-tools-transport'

// ─── Report contract (growth-tools-run {action:'run'}) ──────────────────────

export interface GrowthToolsSearchResult {
  id: string
  name: string
  city: string
  website: string
  photo_url?: string
}

export type GraderScoreKey =
  | 'first_impression'
  | 'findability'
  | 'mobile'
  | 'menu_offers'
  | 'occasion_signal'

export interface GraderScores {
  overall: number
  grade: string
  first_impression: number
  findability: number
  mobile: number
  menu_offers: number
  occasion_signal: number
  /** One reason line per score key (same keys as the numeric scores). */
  reasons: Partial<Record<GraderScoreKey, string>>
}

export interface GraderFix {
  title: string
  why: string
  change: string
  impact?: 'high' | 'medium'
}

// ─── Depth fields (all optional — hide gracefully when absent) ──────────────

export type SignalStatus = 'pass' | 'warn' | 'fail'
export interface SiteSignal {
  key: string
  label: string
  status: SignalStatus
  detail?: string
}
export interface GraderPercentile {
  city: string
  better_than_pct: number
  sample: number
}
export interface GraderReviewThemes {
  praise: string[]
  complaints: string[]
}
export interface GraderHeadToHeadRow {
  dimension: string
  you: string
  them: string
  winner: 'you' | 'them' | 'tie'
}
export interface GraderHeadToHead {
  competitor: string
  rows: GraderHeadToHeadRow[]
}

// ─── Competition (optional on the report — may be absent) ───────────────────

export type GraderCompetitionEffort = 'this_week' | 'this_month' | 'project'

export interface GraderCompetitor {
  name: string
  city: string
  website: string | null
  mingla_score: number | null
  /** 1–3 bullets on what this competitor does better. */
  what_they_do_better: string[]
  evidence: string | null
}

export interface GraderOutrankMove {
  move: string
  why_it_works: string
  effort: GraderCompetitionEffort
}

/** Head-to-head block — absent when the backend found no competitors. */
export interface GraderCompetition {
  /** Up to 4 competitors. */
  competitors: GraderCompetitor[]
  your_rank_read: string
  /** 3–5 moves to outrank them. */
  outrank_playbook: GraderOutrankMove[]
}

export type GraderCompetitionSource = 'pool+grounded' | 'pool_only' | 'none'

export interface GraderReport {
  venue: { name: string; city: string; website: string }
  match: {
    found: boolean
    mingla_score?: number
    ai_read?: string
    photo_urls?: string[]
  }
  screenshot: {
    image_url?: string | null
    og_image_url?: string | null
    after_url?: string | null
  }
  site_signals?: { checks: SiteSignal[] }
  percentile?: GraderPercentile
  vibe_card: {
    vibes: string[]
    occasions: string[]
    signature_mention: string
  }
  scores: GraderScores
  google_listing: { lines: string[] }
  fixes: GraderFix[]
  rewritten_hero: { before_excerpt: string; after_copy: string }
  ai_read: string
  competition?: GraderCompetition
  review_themes?: GraderReviewThemes
  head_to_head?: GraderHeadToHead
  where_you_win?: string[]
  offer?: { per_person_from: string }
  meta?: { fetch_failed?: boolean; competition_source?: GraderCompetitionSource; generated_at?: string }
  followup?: ToolSituation
}

export interface GraderRunInput {
  name: string
  city: string
  /** "" only with the no-website follow-up (#4452 §6.2). */
  website: string
  place_id?: string
  /** #4452 §6.2: sent only when asked and answered, so the body is otherwise today's. */
  followup?: { found_via: 'instagram' | 'whatsapp' | 'google_only' }
}

/** #4452 §6.2/§6.9: the situation a report was run for (absent = today's report). */
export type ToolSituation =
  | { reason: 'no_website'; found_via: 'instagram' | 'whatsapp' | 'google_only' }
  | { reason: 'free_rsvp'; rsvp_goal: number; no_shows: 'lots' | 'few' }
  | { reason: 'group_over_15'; coach: boolean; rooms: 'twin' | 'single' }
  | { reason: 'free_today'; session_cost: number; deposit: 'probably' | 'not_sure' }

// ─── Result unions ──────────────────────────────────────────────────────────

export type GrowthToolsSearchResponse =
  | { ok: true; results: GrowthToolsSearchResult[] }
  | { ok: false; error: GrowthToolsError }

export type GrowthToolsRunResponse =
  | { ok: true; run_id: string; report?: GraderReport; preview?: ToolPreview }
  | { ok: false; error: GrowthToolsError }

export type GrowthToolsGateResponse =
  | { ok: true }
  | { ok: false; error: GrowthToolsError }

// ─── Transport ──────────────────────────────────────────────────────────────
// #4339: the transport lives in lib/growth-tools-transport.ts and Book a call
// in lib/booking-call.ts, so /schedule loads only what booking needs (the
// first-load budget); both are re-exported here unchanged.

export {
  bookCall,
  fetchBookingSlots,
  type BookCallInput,
  type BookingSlot,
} from './booking-call'

/** Typeahead search: {action:'search'} → up to a handful of place matches. */
export async function searchGrowthToolsPlaces(
  q: string,
  city?: string,
  signal?: AbortSignal,
): Promise<GrowthToolsSearchResponse> {
  const result = await postGrowthTools(
    'growth-tools-run',
    { action: 'search', q, ...(city ? { city } : {}) },
    signal,
  )
  if (!result.ok) return result
  const results =
    result.body && typeof result.body === 'object' && 'results' in result.body
      ? (result.body as { results?: GrowthToolsSearchResult[] }).results
      : undefined
  if (!Array.isArray(results)) return { ok: false, error: 'server' }
  return { ok: true, results }
}

/** #4452 §6.4: the preview allowlist the web lane returns (no fixes beyond the first, no plan lines). */
export type ToolPreview = Record<string, unknown>

/** The run itself: {action:'run'} → {run_id, report}. Slow (LLM) — no timeout here. */
export async function runVenueGrader(
  input: GraderRunInput,
  opts?: { pid?: string; utm?: Record<string, string>; signal?: AbortSignal },
): Promise<GrowthToolsRunResponse> {
  // The venue's own origin so the backend builds the "after" screenshot against
  // the right deployment (prod or this preview). Server-side validated.
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined
  const result = await postGrowthTools(
    'growth-tools-run',
    {
      action: 'run',
      input,
      ...(opts?.pid ? { pid: opts.pid } : {}),
      ...(opts?.utm && Object.keys(opts.utm).length > 0 ? { utm: opts.utm } : {}),
      ...(origin ? { origin } : {}),
    },
    opts?.signal,
  )
  if (!result.ok) return result
  // #4452 §6.4: the anonymous web lane answers {run_id, preview} (the full report comes by email).
  const body = result.body as { run_id?: string; report?: GraderReport; preview?: ToolPreview } | null
  if (!body || typeof body.run_id !== 'string' || (!body.report && !body.preview)) {
    return { ok: false, error: 'server' }
  }
  return { ok: true, run_id: body.run_id, report: body.report, preview: body.preview }
}

/** Storefront-render subset for the "after" homepage preview page. */
export interface VenuePreviewRender {
  name: string
  city: string
  tagline: string
  vibes: string[]
  occasions: string[]
  signature: string
  ai_read: string
  photos: string[]
}

/** Public render-data read for the redesigned-homepage preview (by run_id). */
export async function fetchVenuePreview(
  runId: string,
): Promise<{ ok: true; render: VenuePreviewRender } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-preview', { run_id: runId })
  if (!result.ok) return result
  const render =
    result.body && typeof result.body === 'object' && 'render' in result.body
      ? (result.body as { render?: VenuePreviewRender }).render
      : undefined
  if (!render || typeof render.name !== 'string') return { ok: false, error: 'server' }
  return { ok: true, render }
}

/** Email gate: {run_id, email} → {ok:true}. Sends a summary email with a
 *  tokenized link; does NOT unlock the page (the full report opens from email).
 *
 *  #4238 W3-3: the email is the host lead. The request carries the page's ad
 *  context (`ad`, ads-gated inside marketingAdContext); the server answers
 *  `lead_event_id` (`lead:tool:<id>`) and the browser Lead twin fires with it
 *  (ads on only), here, so all four tool pages send it the same way. */
/** #4847 M60 (G-3): the free tool's "About your business" step, as growth-tools-gate sends it. */
export interface ToolAboutQuestion { key: string; wording: string; answers: Array<{ key: string; label: string }> }
export interface ToolAbout {
  icp: string | null
  icp_choices: Array<{ id: string; label: string }>
  questions: ToolAboutQuestion[]
  prefill: Record<string, string>
  city: string | null
  country: string | null
  cities: Array<{ id: string; name: string; country: string }>
}
/** What the person answered: sent with the unlock (region_id null = "Somewhere else"). */
export interface ToolAboutAnswers { icp: string; answers: Record<string, string>; country: string | null; region_id: string | null }

/** {action:'about'} → the step for this report (the ICP's questions, pre-fills from the tool, the cities). */
export async function fetchToolAbout(run_id: string, icp?: string, signal?: AbortSignal): Promise<{ ok: true; about: ToolAbout } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-gate', { action: 'about', run_id, ...(icp ? { icp } : {}) }, signal)
  if (!result.ok) return result
  const b = result.body as Partial<ToolAbout> | null
  if (!b || !Array.isArray(b.questions) || !Array.isArray(b.icp_choices) || !Array.isArray(b.cities)) return { ok: false, error: 'server' }
  return { ok: true, about: { icp: b.icp ?? null, icp_choices: b.icp_choices, questions: b.questions, prefill: b.prefill ?? {}, city: b.city ?? null, country: b.country ?? null, cities: b.cities } }
}

export async function submitGrowthToolsGate(
  run_id: string,
  email: string,
  signal?: AbortSignal,
  /** #4452 Q-A1-2: "Also send me tips for hosts. Optional." — unticked by default. */
  marketingConsent = false,
  /** #4847 M60: "About your business"; the full report unlocks only with it. */
  about?: ToolAboutAnswers,
): Promise<GrowthToolsGateResponse> {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined
  const ad = marketingAdContext()
  // #4452 §6.9: with the tips box ticked, the follow-ups send at 10:00 in their own time zone.
  let timeZone: string | undefined
  if (marketingConsent) {
    try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined } catch { timeZone = undefined }
  }
  const result = await postGrowthTools(
    'growth-tools-gate',
    { run_id, email, ...(about ? { about } : {}), ...(origin ? { origin } : {}), ...(ad ? { ad } : {}), ...(marketingConsent ? { marketing_consent: true, ...(timeZone ? { time_zone: timeZone } : {}) } : {}) },
    signal,
  )
  if (!result.ok) return result
  const ok =
    result.body && typeof result.body === 'object' && 'ok' in result.body
      ? (result.body as { ok?: boolean }).ok
      : undefined
  if (ok !== true) return { ok: false, error: 'server' }
  void fireBrowserHostLead(leadEventIdFrom(result.body))
  return { ok: true }
}

/** #4847 M60 (G-3): the About step from the report link (the emailed token), for a report whose page sent no About. */
export async function fetchReportAbout(run_id: string, token: string, icp?: string): Promise<{ ok: true; about: ToolAbout } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-report', { action: 'about', run_id, token, ...(icp ? { icp } : {}) })
  if (!result.ok) return result
  const b = result.body as Partial<ToolAbout> | null
  if (!b || !Array.isArray(b.questions) || !Array.isArray(b.icp_choices) || !Array.isArray(b.cities)) return { ok: false, error: 'server' }
  return { ok: true, about: { icp: b.icp ?? null, icp_choices: b.icp_choices, questions: b.questions, prefill: b.prefill ?? {}, city: b.city ?? null, country: b.country ?? null, cities: b.cities } }
}

/** #4847 M60 (G-3): saves About from the report link; the server checks it and only then opens the report. */
export async function saveReportAbout(run_id: string, token: string, about: ToolAboutAnswers): Promise<{ ok: true } | { ok: false; missing: string[] }> {
  const result = await postGrowthTools('growth-tools-report', { action: 'about_save', run_id, token, about })
  if (result.ok) return { ok: true }
  const body = result.body as { missing?: unknown } | undefined
  return { ok: false, missing: Array.isArray(body?.missing) ? body.missing.filter((x): x is string => typeof x === 'string') : [] }
}

/** Token-gated full report (from the emailed link): {run_id, token} → {report}. #4847 M60: `about_required` until About is saved. */
export async function fetchFullReport(
  run_id: string,
  token: string,
): Promise<{ ok: true; report: GraderReport } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-report', { run_id, token })
  if (!result.ok) return result
  const report =
    result.body && typeof result.body === 'object' && 'report' in result.body
      ? (result.body as { report?: GraderReport }).report
      : undefined
  if (!report || typeof report.venue !== 'object') return { ok: false, error: 'server' }
  return { ok: true, report }
}

/**
 * #4847 S10: the follow-on flow this tool offers after its report. Asked only with the emailed report token, so the
 * link is for the person whose email it is. `issue: false` answers whether there is one; `issue: true` makes the
 * card's link (a relative /apply path with its token). Anything unexpected is "none".
 */
export async function fetchToolFollowOn(
  run_id: string,
  token: string,
  issue: boolean,
): Promise<{ available: boolean; url: string | null }> {
  const result = await postGrowthTools('growth-tools-report', { action: 'follow_on', run_id, token, issue })
  if (!result.ok) return { available: false, url: null }
  return readFollowOnAnswer(result.body)
}

/** Available call slots on seth@usemingla.com's calendar. */
// ─── Event Turnout Predictor (#1004) ─────────────────────────────────────────

export interface EventRunInput {
  title: string
  category: string
  city: string
  venue_name: string
  date: string // YYYY-MM-DD
  start_time: string // HH:MM
  indoor_outdoor: 'indoor' | 'outdoor' | 'mixed'
  ticket_price: number
  capacity: number
  budget: number
  audience_size: number | null
  lineup: string | null
  currency: string
  /** #4452 §6.2: "Free, RSVP only" answers; sent only when asked and answered. */
  followup?: { rsvp_goal: number; no_shows: 'lots' | 'few' }
}

export interface EventForecast {
  total_low: number
  total_high: number
  baseline_low: number
  baseline_high: number
  capacity: number
  pct_capacity_low: number
  pct_capacity_high: number
  confidence: 'low' | 'medium' | 'high'
  headline_read: string
}
export interface EventFreePlan {
  kind: 'free_budget'
  currency: string
  budget: number
  cpc: number
  cpc_source: 'researched' | 'estimated'
  benchmarks: { cpc: number; landing_to_rsvp_pct: number; show_rate_pct: number }
  clicks_low: number
  clicks_high: number
  attendees_low: number
  attendees_high: number
  cost_per_attendee_low: number | null
  cost_per_attendee_high: number | null
  read: string
}
export interface EventScenario {
  label: string
  budget: number
  ad_tickets: number
  revenue: number
  profit: number
  roas: number | null
  cost_per_ticket: number | null
  total_attendees: number
  pct_capacity: number
  recommended: boolean
}
export interface EventProfitPlan {
  kind: 'paid_optimized'
  currency: string
  ticket_price: number
  cpc: number
  cpc_source: 'researched' | 'estimated'
  benchmarks: { cpc: number; landing_to_ticket_pct: number; show_rate_pct: number }
  recommended_budget: number
  ad_tickets_low: number
  ad_tickets_high: number
  ad_attendees_low: number
  ad_attendees_high: number
  cost_per_ticket: number | null
  cost_pct_of_ticket: number | null
  ad_revenue: number
  ad_profit: number
  roas: number | null
  ads_worth_it: boolean
  scenarios?: EventScenario[]
  read: string
}
export type EventPlan = EventFreePlan | EventProfitPlan
export interface EventFactor {
  key?: string
  label: string
  status: 'help' | 'watch' | 'hurt'
  detail: string
}
export interface EventCompetitor {
  name: string
  platform: string
  date_note: string
  scale_note: string
}
export interface EventComparable {
  name: string
  city: string
  turnout_note: string
  source_note: string
}
export interface EventWeather {
  summary: string
  impact: string
  kind: 'forecast' | 'climate_normal' | 'seasonal'
}
export interface EventFix {
  title: string
  why: string
  change: string
  lift_note: string
  effort: 'this_week' | 'this_month' | 'project'
}
export interface EventListingPreview {
  title: string
  tagline: string
  vibe_tags: string[]
  why_go: string[]
  best_for: string[]
  cover_url?: string
}
export interface EventReport {
  event: {
    title: string
    category: string
    city: string
    venue_name: string
    date: string
    start_time: string
    indoor_outdoor: string
    ticket_price: number
    capacity: number
    currency: string
    audience_size: number | null
    lineup: string | null
  }
  forecast: EventForecast
  plan: EventPlan
  factors: EventFactor[]
  competitors: EventCompetitor[]
  comparables: EventComparable[]
  weather?: EventWeather
  demand_read: string
  fixes: EventFix[]
  listing_preview: EventListingPreview
  offer?: { per_person_from: string }
  narrative: string
  meta?: { generated_at?: string; model?: string; research_source?: 'grounded' | 'fallback' }
  /** #4452 §6.2/§6.9: the situation it was run for (absent = today's report). */
  followup?: ToolSituation
}

export type EventRunResponse =
  | { ok: true; run_id: string; report?: EventReport; preview?: ToolPreview }
  | { ok: false; error: GrowthToolsError }

/** City autocomplete for the event intake — validates the city against Google Places. */
export interface CitySuggestion {
  label: string
  city: string
  region: string
  country: string
}
export async function searchCities(
  q: string,
  signal?: AbortSignal,
): Promise<{ ok: true; cities: CitySuggestion[] } | { ok: false; error: GrowthToolsError }> {
  const region = visitorRegion()
  const result = await postGrowthTools('growth-tools-geocode', region ? { q, region } : { q }, signal)
  if (!result.ok) return result
  const cities =
    result.body && typeof result.body === 'object' && 'cities' in result.body
      ? (result.body as { cities?: CitySuggestion[] }).cities
      : undefined
  if (!Array.isArray(cities)) return { ok: false, error: 'server' }
  return { ok: true, cities }
}

/** The event forecast run: {action:'run', input} → {run_id, report}. Slow (LLM + search). */
export async function runEventPredictor(
  input: EventRunInput,
  opts?: { pid?: string; utm?: Record<string, string>; signal?: AbortSignal },
): Promise<EventRunResponse> {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined
  const result = await postGrowthTools(
    'growth-tools-events',
    {
      action: 'run',
      input,
      ...(opts?.pid ? { pid: opts.pid } : {}),
      ...(opts?.utm && Object.keys(opts.utm).length > 0 ? { utm: opts.utm } : {}),
      ...(origin ? { origin } : {}),
    },
    opts?.signal,
  )
  if (!result.ok) return result
  // #4452 §6.4: the anonymous web lane answers {run_id, preview} (the full report comes by email).
  const body = result.body as { run_id?: string; report?: EventReport; preview?: ToolPreview } | null
  if (!body || typeof body.run_id !== 'string' || (!body.report && !body.preview)) {
    return { ok: false, error: 'server' }
  }
  return { ok: true, run_id: body.run_id, report: body.report, preview: body.preview }
}

/** Token-gated full event report (from the emailed link): {run_id, token} → {report}. */
export async function fetchEventReport(
  run_id: string,
  token: string,
): Promise<{ ok: true; report: EventReport } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-report', { run_id, token })
  if (!result.ok) return result
  const report =
    result.body && typeof result.body === 'object' && 'report' in result.body
      ? (result.body as { report?: EventReport }).report
      : undefined
  if (!report || typeof report.event !== 'object') return { ok: false, error: 'server' }
  return { ok: true, report }
}

/** Public render-data for the "as a Mingla listing" event preview (by run_id). */
export interface EventPreviewRender {
  kind: 'event'
  title: string
  tagline: string
  city: string
  venue_name: string
  category: string
  date: string
  start_time: string
  vibe_tags: string[]
  why_go: string[]
  best_for: string[]
  cover_url?: string
  ticket_price?: number
  currency?: string
}
export async function fetchEventPreview(
  runId: string,
): Promise<{ ok: true; render: EventPreviewRender } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-preview', { run_id: runId })
  if (!result.ok) return result
  const render =
    result.body && typeof result.body === 'object' && 'render' in result.body
      ? (result.body as { render?: EventPreviewRender }).render
      : undefined
  if (!render || typeof render.title !== 'string') return { ok: false, error: 'server' }
  return { ok: true, render }
}

// ─── Quote Any Trip (#1005) ──────────────────────────────────────────────────

export type TripVibe = 'budget' | 'balanced' | 'luxury'

export interface TripRunInput {
  title: string
  destination: string
  departure: string
  start_date: string // YYYY-MM-DD
  nights: number
  group_size: number
  vibe: TripVibe
  vibe_note: string | null
  includes: { stay: boolean; activities: boolean; meals: boolean; transport: boolean }
  currency: string
  /** #4452 §6.2: groups of 16 or more; sent only when asked and answered. */
  followup?: { coach: boolean; rooms: 'twin' | 'single' }
}

export interface TripCostLine {
  key: string
  label: string
  per_person: number
  basis: string
}
export interface TripMarginTier {
  margin_pct: number
  price_per_person: number
  profit_per_person: number
  group_profit: number
  recommended: boolean
}
export interface TripScenario {
  label: string
  budget: number
  ad_bookings: number
  extra_profit: number
  cost_per_booking: number | null
  total_booked: number
  pct_full: number
  recommended: boolean
}
export interface TripPricingPlan {
  currency: string
  nights: number
  days: number
  group_size: number
  cost_lines: TripCostLine[]
  cost_per_person: number
  cost_per_person_low: number
  cost_per_person_high: number
  group_cost: number
  margin_tiers: TripMarginTier[]
  recommended_margin_pct: number
  recommended_price_per_person: number
  price_per_person_low: number
  price_per_person_high: number
  group_price: number
  profit_per_person: number
  group_profit: number
  comparable_price_pp: number | null
  price_vs_market: string
  organic_bookings_low: number
  organic_bookings_high: number
  cpc: number
  cpc_source: 'researched' | 'estimated'
  recommended_ad_budget: number
  ad_bookings_low: number
  ad_bookings_high: number
  ad_extra_profit: number
  ads_worth_it: boolean
  scenarios: TripScenario[]
  read: string
}
export interface TripItineraryDay {
  day: number
  title: string
  summary: string
  stay: string
  activities: string[]
}
export interface TripHotel {
  name: string
  area: string
  nightly_pp: number | null
  note: string
}
export interface TripActivity {
  name: string
  price_pp: number | null
  /** Badge: Must-see | Local favourite | Seasonal | Hidden gem | Adventure | Food & drink | Culture | Nature | Experience */
  tag: string
  /** Punchy one-line reason it's worth it. */
  why: string
  /** When it's best — season / time-of-day note. */
  best_time: string
}
export interface TripComparable {
  name: string
  operator: string
  price_pp: number | null
  note: string
}
export interface TripFactor {
  key?: string
  label: string
  status: 'help' | 'watch' | 'hurt'
  detail: string
}
export interface TripFix {
  title: string
  why: string
  change: string
  lift_note: string
  effort: 'this_week' | 'this_month' | 'project'
}
export interface TripListingPreview {
  title: string
  tagline: string
  vibe_tags: string[]
  why_go: string[]
  best_for: string[]
  included: string[]
  excluded: string[]
  cover_url?: string
}
export interface TripReport {
  trip: {
    title: string
    destination: string
    departure: string
    start_date: string
    nights: number
    days: number
    date_range: string
    group_size: number
    vibe: TripVibe
    vibe_note: string | null
    currency: string
  }
  headline_read: string
  cover_narrative: string
  confidence: 'low' | 'medium' | 'high'
  plan: TripPricingPlan
  itinerary: TripItineraryDay[]
  hotels: TripHotel[]
  activities: TripActivity[]
  comparables: TripComparable[]
  weather?: EventWeather
  season_note?: string
  demand_read: string
  factors: TripFactor[]
  fixes: TripFix[]
  listing_preview: TripListingPreview
  price_basis: { note: string; checked_on: string }
  offer?: { per_person_from: string }
  meta?: { generated_at?: string; model?: string; research_source?: 'grounded' | 'fallback' }
  /** #4452 §6.5: 'unpriced' when live prices did not come back (absent on older reports). */
  pricing_status?: 'priced' | 'unpriced'
  /** #4452 §6.2/§6.9: the situation it was run for (absent = today's report). */
  followup?: ToolSituation
}

export type TripRunResponse =
  | { ok: true; run_id: string; report?: TripReport; preview?: ToolPreview }
  | { ok: false; error: GrowthToolsError }

/** The trip quote run: {action:'run', input} → {run_id, report}. Slow (LLM + search). */
export async function runTripQuoter(
  input: TripRunInput,
  opts?: { pid?: string; utm?: Record<string, string>; signal?: AbortSignal },
): Promise<TripRunResponse> {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined
  const result = await postGrowthTools(
    'growth-tools-trips',
    {
      action: 'run',
      input,
      ...(opts?.pid ? { pid: opts.pid } : {}),
      ...(opts?.utm && Object.keys(opts.utm).length > 0 ? { utm: opts.utm } : {}),
      ...(origin ? { origin } : {}),
    },
    opts?.signal,
  )
  if (!result.ok) return result
  // #4452 §6.4: the anonymous web lane answers {run_id, preview} (the full report comes by email).
  const body = result.body as { run_id?: string; report?: TripReport; preview?: ToolPreview } | null
  if (!body || typeof body.run_id !== 'string' || (!body.report && !body.preview)) {
    return { ok: false, error: 'server' }
  }
  return { ok: true, run_id: body.run_id, report: body.report, preview: body.preview }
}

/** Token-gated full trip report (from the emailed link): {run_id, token} → {report}. */
export async function fetchTripReport(
  run_id: string,
  token: string,
): Promise<{ ok: true; report: TripReport } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-report', { run_id, token })
  if (!result.ok) return result
  const report =
    result.body && typeof result.body === 'object' && 'report' in result.body
      ? (result.body as { report?: TripReport }).report
      : undefined
  if (!report || typeof report.trip !== 'object') return { ok: false, error: 'server' }
  return { ok: true, report }
}

/** Public render-data for the "as a Mingla trip page" preview (by run_id). */
export interface TripPreviewRender {
  kind: 'trip'
  title: string
  tagline: string
  cover_url?: string
  destination: string
  departure: string
  date_range: string
  nights: number
  days: number
  group_size: number
  price_per_person: number
  currency: string
  vibe_tags: string[]
  why_go: string[]
  best_for: string[]
  included: string[]
  excluded: string[]
  itinerary: TripItineraryDay[]
  season_note?: string
  experiences?: Array<{ name: string; tag: string; why: string; best_time: string }>
}
export async function fetchTripPreview(
  runId: string,
): Promise<{ ok: true; render: TripPreviewRender } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-preview', { run_id: runId })
  if (!result.ok) return result
  const render =
    result.body && typeof result.body === 'object' && 'render' in result.body
      ? (result.body as { render?: TripPreviewRender }).render
      : undefined
  if (!render || typeof render.title !== 'string') return { ok: false, error: 'server' }
  return { ok: true, render }
}

// ─── The Undercharging Audit (#1006) ─────────────────────────────────────────

export interface PricingRunInput {
  description: string
  category: string
  city: string
  seats: number
  current_price: number
  events_per_month: number
  currency: string
  venue_cost: number | null
  materials_cost: number | null
  own_hours: number | null
  hourly_rate: number | null
  /** #4452 §6.2: "Free right now" answers; sent only when asked and answered. */
  followup?: { session_cost: number; deposit: 'probably' | 'not_sure' }
}

export interface PricingCostLine {
  key: string
  label: string
  per_event: number
  per_head: number
  basis: string
  estimated: boolean
}
export interface PricingComp {
  name: string
  price_pp: number | null
  note: string
  source_note: string
}
export interface PricingAudit {
  currency: string
  seats: number
  events_per_month: number
  current_price: number
  cost_lines: PricingCostLine[]
  total_cost_per_event: number
  cost_per_head: number
  time_value_per_event: number
  hourly_rate: number
  hourly_rate_source: 'yours' | 'researched' | 'estimated'
  own_hours: number
  own_hours_estimated: boolean
  revenue_per_event: number
  profit_per_event: number
  margin_per_head: number
  monthly_profit: number
  break_even_seats_now: number | null
  verdict: 'losing' | 'underpriced' | 'healthy'
  headline_amount: number
  comp_price_pp: number | null
  recommended_price: number
  recommended_margin_pct: number
  break_even_seats_rec: number | null
  monthly_upside: number
  extra_per_head: number
  read: string
}
export interface PricingFactor {
  key?: string
  label: string
  status: 'help' | 'watch' | 'hurt'
  detail: string
}
export interface PricingFix {
  title: string
  why: string
  change: string
  lift_note: string
  effort: 'this_week' | 'this_month' | 'project'
}
export interface PricingReport {
  experience: {
    description: string
    category: string
    city: string
    seats: number
    current_price: number
    events_per_month: number
    currency: string
  }
  headline_verdict: string
  narrative: string
  confidence: 'low' | 'medium' | 'high'
  premium_framing: string
  value_points: string[]
  audit: PricingAudit
  comps: PricingComp[]
  demand_read: string
  factors: PricingFactor[]
  fixes: PricingFix[]
  price_basis: { note: string; checked_on: string }
  offer?: { per_person_from: string }
  meta?: { generated_at?: string; model?: string; research_source?: 'grounded' | 'fallback' }
  /** #4452 §6.2/§6.9: the situation it was run for (absent = today's report). */
  followup?: ToolSituation
}

export type PricingRunResponse =
  | { ok: true; run_id: string; report?: PricingReport; preview?: ToolPreview }
  | { ok: false; error: GrowthToolsError }

/** The pricing audit run: {action:'run', input} → {run_id, report}. Slow (LLM + search). */
export async function runPricingAudit(
  input: PricingRunInput,
  opts?: { pid?: string; utm?: Record<string, string>; signal?: AbortSignal },
): Promise<PricingRunResponse> {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined
  const result = await postGrowthTools(
    'growth-tools-pricing',
    {
      action: 'run',
      input,
      ...(opts?.pid ? { pid: opts.pid } : {}),
      ...(opts?.utm && Object.keys(opts.utm).length > 0 ? { utm: opts.utm } : {}),
      ...(origin ? { origin } : {}),
    },
    opts?.signal,
  )
  if (!result.ok) return result
  // #4452 §6.4: the anonymous web lane answers {run_id, preview} (the full report comes by email).
  const body = result.body as { run_id?: string; report?: PricingReport; preview?: ToolPreview } | null
  if (!body || typeof body.run_id !== 'string' || (!body.report && !body.preview)) {
    return { ok: false, error: 'server' }
  }
  return { ok: true, run_id: body.run_id, report: body.report, preview: body.preview }
}

/** Token-gated full pricing audit (from the emailed link): {run_id, token} → {report}. */
export async function fetchPricingReport(
  run_id: string,
  token: string,
): Promise<{ ok: true; report: PricingReport } | { ok: false; error: GrowthToolsError }> {
  const result = await postGrowthTools('growth-tools-report', { run_id, token })
  if (!result.ok) return result
  const report =
    result.body && typeof result.body === 'object' && 'report' in result.body
      ? (result.body as { report?: PricingReport }).report
      : undefined
  if (!report || typeof report.experience !== 'object') return { ok: false, error: 'server' }
  return { ok: true, report }
}
