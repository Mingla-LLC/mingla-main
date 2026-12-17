// #4847 S3 — the public side of a Flow (forms.kind = 'flow'): the published version's steps as the
// page reads them, the entry point's own version of the words and the {placeholders}. Pure: no
// imports, no I/O, so Node tests load it directly.
//
// The shape is the flow/1 snapshot S1 stores (steps, design, entry_points, tracking). The public
// projection (site_public_content) carries it on the form as `flow`, with a graded step's
// question wording and answer labels but NEVER points, cut-offs or a grade (I-4847-FLOW-NO-SCORE-
// TO-VISITOR). The grade and Route are decided on the server; this file never computes either.

export const ENTRY_KINDS = [
  'own_page', 'website_block', 'popup', 'outreach_link', 'ad', 'qr', 'tool_report', 'host_app', 'call', 'agent',
] as const
export type EntryKind = typeof ENTRY_KINDS[number]

export const HANDOFF_TARGETS = ['host_app', 'host_web', 'explorer_app', 'link'] as const
export type HandoffTarget = typeof HANDOFF_TARGETS[number]

export interface FlowChoiceQuestion { key: string; wording: string; answers: Array<{ key: string; label: string }> }
export interface FlowChoice { icp: string; label: string; questions: FlowChoiceQuestion[] }

export type DetailsKey = 'whatsapp' | 'email' | 'name' | 'business' | 'city' | 'social'
export interface FlowDetailsField { key: DetailsKey; label?: string; required?: boolean }

// #4847 S9: ONE shape for About you's fields: objects { key, required?, label? } with key in DETAILS_KEYS, exactly what the
// server's public projection (flows_public_definition) keeps. A draft saved by the older Admin held plain strings and
// "brand"; those read the same way here and in Admin (legacy), so nothing already saved goes missing.
export const DETAILS_KEYS: readonly DetailsKey[] = ['whatsapp', 'email', 'name', 'business', 'city', 'social']
const DETAILS_REQUIRED_BY_DEFAULT: Record<DetailsKey, boolean> = { whatsapp: true, email: true, name: true, business: false, city: false, social: false }
export function detailFieldsOf(raw: unknown): FlowDetailsField[] {
  const out: FlowDetailsField[] = []
  for (const f of Array.isArray(raw) ? raw : []) {
    const o = typeof f === 'string' ? { key: f } : f && typeof f === 'object' ? (f as { key?: unknown; label?: unknown; required?: unknown }) : null
    if (!o || typeof o.key !== 'string') continue
    const key = (o.key === 'brand' ? 'business' : o.key) as DetailsKey
    if (!DETAILS_KEYS.includes(key) || out.some((x) => x.key === key)) continue
    const field: FlowDetailsField = { key }
    if (typeof o.label === 'string') field.label = o.label
    if (typeof o.required === 'boolean') field.required = o.required
    else if (typeof f === 'string') field.required = DETAILS_REQUIRED_BY_DEFAULT[key]
    out.push(field)
  }
  return out
}

export interface FlowButtonTo { next?: string; link?: string; handoff?: HandoffTarget }
export interface FlowBlock {
  type: 'heading' | 'text' | 'video' | 'list' | 'button'
  text?: string
  em?: string
  items?: string[]
  src?: string
  poster?: string
  caption?: string
  label?: string
  to?: FlowButtonTo
}

interface Base { id: string; next?: string | null; title?: string; lead?: string }
export interface DetailsStep extends Base {
  type: 'details'
  fields?: FlowDetailsField[]
  send?: string
  /** #4847 S6: a form moved to Flows asks its own fields here (same order, words and rules as the form). */
  form_fields?: Array<Record<string, unknown> & { key: string; type: string; label: string; required: boolean }>
  save_as_they_type?: boolean
}
export interface QuestionsStep extends Base {
  type: 'questions'
  mode: 'graded' | 'plain'
  question_set_id?: string
  question_set_version?: string | number
  /** #4847 S4b: the scheduler host type this question set's host type books as. */
  books_as?: string
  /** Graded and asking "What do you run?" first, or fixed to one host type. */
  choices?: FlowChoice[]
  /** Graded with one host type, or plain: the questions themselves. */
  questions?: Array<{ key: string; wording: string; answers?: Array<{ key: string; label: string }>; type?: 'single' | 'short' | 'long'; required?: boolean }>
}
export interface RouteStep extends Base { type: 'route' }
export interface BookingStep extends Base {
  type: 'booking'
  calendar_key: string
  /** The booked page's "watch before the call" video and the button after it. */
  watch?: { src: string; poster?: string; caption?: string }
  setup_label?: string
  /** #4847 S6: a moved form's booking host type (its booking_defaults.icp). */
  books_as?: string
}
export interface PageStep extends Base { type: 'page'; blocks?: FlowBlock[] }
export interface HandoffStep extends Base { type: 'handoff'; target: HandoffTarget; label?: string; link?: string }
export type FlowStep = DetailsStep | QuestionsStep | RouteStep | BookingStep | PageStep | HandoffStep

export interface EntryVersion { head?: string; em?: string; photo_url?: string | null; reasons?: string[]; lead?: string }
export interface FlowEntry { id: string; kind: EntryKind; slug?: string; version?: EntryVersion }

export interface FlowDefinition {
  schema: 'flow/1'
  steps: FlowStep[]
  design: Record<string, unknown>
  entry_points: FlowEntry[]
  tracking: Record<string, unknown>
}

export interface FlowFormLike {
  id: string
  key: string
  name: string
  version: number
  audience: 'host' | 'creator' | 'local'
  kind?: string
  flow?: unknown
  design?: Record<string, unknown>
  own_page?: Record<string, unknown>
  [k: string]: unknown
}

const STEP_TYPES = ['details', 'questions', 'route', 'booking', 'page', 'handoff'] as const
const ID_RE = /^[a-z][a-z0-9_]{0,39}$/

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** A flow's published definition from the public form, or null when it is not a usable flow. */
export function flowOf(form: FlowFormLike | null | undefined): FlowDefinition | null {
  if (!form || form.kind !== 'flow' || !isObj(form.flow)) return null
  const f = form.flow
  if (f.schema !== 'flow/1' || !Array.isArray(f.steps) || f.steps.length === 0 || f.steps.length > 40) return null
  const seen = new Set<string>()
  for (const s of f.steps) {
    if (!isObj(s) || typeof s.id !== 'string' || !ID_RE.test(s.id) || seen.has(s.id)) return null
    if (!(STEP_TYPES as readonly string[]).includes(String(s.type))) return null
    seen.add(s.id)
  }
  return {
    schema: 'flow/1',
    steps: f.steps as FlowStep[],
    design: isObj(f.design) ? f.design : {},
    entry_points: Array.isArray(f.entry_points) ? (f.entry_points as unknown[]).filter(isObj).map((e) => e as unknown as FlowEntry) : [],
    tracking: isObj(f.tracking) ? f.tracking : {},
  }
}

export function isFlowForm(form: FlowFormLike | null | undefined): boolean {
  return flowOf(form) !== null
}

export function stepById(flow: FlowDefinition, id: string | null | undefined): FlowStep | null {
  if (!id) return null
  return flow.steps.find((s) => s.id === id) ?? null
}

/** The first step a visitor sees: the first one that is not a Route (Route runs on the server). */
export function firstStep(flow: FlowDefinition): FlowStep {
  return flow.steps.find((s) => s.type !== 'route') ?? flow.steps[0]
}

export type Placement = 'inline' | 'popup' | 'form_page' | 'book_call_details'

/** The entry point kind a placement stands for on the server. */
export function entryKindFor(placement: Placement, opts: { token?: boolean; ep?: string | null; flow?: FlowDefinition; adClick?: boolean } = {}): EntryKind {
  const named = opts.ep && opts.flow ? opts.flow.entry_points.find((e) => e.id === opts.ep) : null
  if (named) return named.kind
  if (opts.token) return 'outreach_link'
  if (opts.adClick) return 'ad'
  return placement === 'popup' ? 'popup' : placement === 'inline' ? 'website_block' : 'own_page'
}

/** The entry point whose own words apply: the named one (?ep=), else the placement's, else none. */
export function entryFor(flow: FlowDefinition, kind: EntryKind, ep?: string | null): FlowEntry | null {
  if (ep) {
    const named = flow.entry_points.find((e) => e.id === ep)
    if (named) return named
  }
  return flow.entry_points.find((e) => e.kind === kind) ?? null
}

// ---------------------------------------------------------------------------
// {placeholders}: {business}, {first name}, {city}, each with a fallback.
// ---------------------------------------------------------------------------
export interface PlaceholderValues { business?: string | null; first_name?: string | null; city?: string | null }
export const PLACEHOLDER_FALLBACKS: Required<{ [K in keyof PlaceholderValues]: string }> = {
  business: 'your business',
  first_name: 'there',
  city: 'your city',
}

const TOKEN_RE = /\{\s*(business|first[ _]name|city)\s*\}/gi

/** Fill {business}, {first name} and {city}. An empty or missing value uses the fallback, never a hole. */
export function fillPlaceholders(
  text: string,
  values: PlaceholderValues,
  fallbacks: Partial<PlaceholderValues> = {},
): string {
  return text.replace(TOKEN_RE, (_m, raw: string) => {
    const key = raw.toLowerCase().replace(/[ ]/g, '_') as keyof PlaceholderValues
    const v = (values[key] ?? '').toString().trim()
    if (v) return v
    const f = (fallbacks[key] ?? '').toString().trim()
    return f || PLACEHOLDER_FALLBACKS[key]
  })
}

export function firstNameOf(name: string | null | undefined): string | null {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? ''
  return first.length >= 1 ? first : null
}

/** The design the page renders: the flow's design with the entry point's own version on top. */
export function designFor(flow: FlowDefinition, entry: FlowEntry | null): Record<string, unknown> {
  const out: Record<string, unknown> = { ...flow.design }
  const v = entry?.version
  if (!v) return out
  if (typeof v.head === 'string') out.head = v.head
  if (typeof v.em === 'string') out.em = v.em
  if (v.photo_url !== undefined) out.photo_url = v.photo_url
  if (Array.isArray(v.reasons)) out.reasons = v.reasons
  return out
}

/** Where a page button goes, or null when it goes nowhere (a dead button is never drawn). */
export function buttonTarget(flow: FlowDefinition, block: FlowBlock): { kind: 'next'; step: string } | { kind: 'handoff'; target: HandoffTarget } | { kind: 'link'; href: string; sameSite: boolean } | null {
  if (block.type !== 'button' || !block.to) return null
  if (block.to.next && stepById(flow, block.to.next)) return { kind: 'next', step: block.to.next }
  if (block.to.handoff && (HANDOFF_TARGETS as readonly string[]).includes(block.to.handoff)) return { kind: 'handoff', target: block.to.handoff }
  if (block.to.link && /^https:\/\/[^\s]{3,}$/.test(block.to.link) && block.to.link.length <= 500) {
    const own = siteRelative(block.to.link)
    return own ? { kind: 'link', href: own, sameSite: true } : { kind: 'link', href: block.to.link, sameSite: false }
  }
  return null
}

/** Mingla's own website: a saved link there is opened on the site the visitor is on (final test P3). */
const OWN_SITE_HOSTS = ['usemingla.com', 'www.usemingla.com']

/** The path of a link on Mingla's own website (kept with its query and anchor), else null. */
export function siteRelative(href: string): string | null {
  try {
    const u = new URL(href)
    if (u.protocol !== 'https:' || !OWN_SITE_HOSTS.includes(u.hostname)) return null
    // Always one leading slash: a path that starts with more slashes (or backslashes) stays on this site.
    return `/${u.pathname.replace(/^[/\\]+/, '')}${u.search}${u.hash}`
  } catch {
    return null
  }
}

/**
 * #4847 retest P1-E: the words over a moved form's card and in its tab title. The form's own page words first, then
 * its design title; a tool follow-up form (made for the free tools' report follow-on) says what its follow-on block
 * said. Never the form's internal name ("Free tool follow-ups: Venue grader"); null when there are no words.
 */
export const TOOL_FOLLOW_ON_WORDS = Object.freeze({
  h: 'Want a hand with the next step?',
  lead: 'Answer a few quick questions and we will show you what to do next.',
})
const TOOL_FOLLOW_UP_KEY = /^tool-(?:venues|events|trips|experiences)-followups$/

export function movedFormWords(form: { key: string; own_page?: Record<string, unknown> | null }, designTitle: string): { h: string | null; em: string | null; lead: string | null } {
  const own = (form.own_page ?? {}) as Record<string, unknown>
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)
  const tool = TOOL_FOLLOW_UP_KEY.test(form.key)
  return {
    h: text(own.h) ?? text(designTitle) ?? (tool ? TOOL_FOLLOW_ON_WORDS.h : null),
    em: text(own.em),
    lead: text(own.lead) ?? (tool ? TOOL_FOLLOW_ON_WORDS.lead : null),
  }
}

/** #4847 S6: a flow that is a form moved to Flows: its About you asks the form's own fields. */
export function movedFormStep(step: FlowStep | null | undefined): DetailsStep | null {
  return step && step.type === 'details' && Array.isArray(step.form_fields) && step.form_fields.length > 0 ? step : null
}

export function isMovedForm(flow: FlowDefinition | null): boolean {
  return flow !== null && movedFormStep(firstStep(flow)) !== null
}

/**
 * #4847 S6 (REVIEW S3 decision 5): typed personal data never rides in a flow page's address. Attribution stays (utm,
 * click ids, ep, the link token); name, email, phone, business and the like are dropped. Returns the cleaned search
 * string, or null when nothing had to go.
 */
export const PERSONAL_PARAMS = ['name', 'first_name', 'last_name', 'email', 'phone', 'whatsapp', 'venue', 'business', 'website', 'social', 'handle'] as const

export function withoutPersonalParams(search: string): string | null {
  const p = new URLSearchParams(search)
  let changed = false
  for (const k of [...p.keys()]) {
    if ((PERSONAL_PARAMS as readonly string[]).includes(k.toLowerCase())) { p.delete(k); changed = true }
  }
  if (!changed) return null
  const out = p.toString()
  return out ? `?${out}` : ''
}
