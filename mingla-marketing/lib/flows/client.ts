// #4847 S3 — the page side of forms-submit action "flow" (S2's flows_step). One POST per step.
// The server answers only the next step ({id, type}), the ending, a hand-off token and the
// response id: never a grade, a score or a Route. The page renders whatever next step it gets.

export type FlowOutcome =
  | { ok: true; responseId: string | null; next: { id: string; type: string | null } | null; ending: string | null; leadEventId: string | null; handoffToken: string | null }
  | { ok: false; kind: 'network' | 'validation' | 'form_changed' | 'form_closed' | 'paused' | 'rate_limited' | 'server'; detail?: string; field?: string }

export const FLOW_FAILURE_COPY: Record<Exclude<FlowOutcome, { ok: true }>['kind'], string> = {
  network: 'No connection. Your answers are kept here. Try again',
  validation: 'Some answers need a fix. Check them and try again',
  form_changed: 'This page was just updated. Reload it to continue',
  form_closed: 'This page is closed. Head back to the Mingla site',
  paused: 'This page is paused for a few minutes. Try again soon',
  rate_limited: 'Too many tries from this connection. Try again in a few minutes',
  server: "We couldn't save that. Try again",
}

const STEP_ID = /^[a-z][a-z0-9_]{0,39}$/

export function flowOutcomeFor(status: number, body: Record<string, unknown> | null): FlowOutcome {
  if (status === 200 && body?.ok === true) {
    const n = body.next_step
    const next = typeof n === 'object' && n !== null && typeof (n as Record<string, unknown>).id === 'string' && STEP_ID.test((n as Record<string, string>).id)
      ? { id: (n as Record<string, string>).id, type: typeof (n as Record<string, unknown>).type === 'string' ? ((n as Record<string, string>).type) : null }
      : null
    return {
      ok: true,
      responseId: typeof body.response_id === 'string' ? body.response_id : null,
      next,
      ending: typeof body.ending === 'string' && STEP_ID.test(body.ending) ? body.ending : null,
      leadEventId: typeof body.lead_event_id === 'string' ? body.lead_event_id : null,
      handoffToken: typeof body.handoff_token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.handoff_token) ? body.handoff_token : null,
    }
  }
  const error = String(body?.error ?? '')
  // #4847 final gate 3: the server names the answer it refused (a contact key or a field key), so the page marks it.
  if (status === 400) {
    const field = typeof body?.field === 'string' && STEP_ID.test(body.field) ? body.field : undefined
    return field ? { ok: false, kind: 'validation', field } : { ok: false, kind: 'validation' }
  }
  if (status === 409) return { ok: false, kind: 'form_changed' }
  if (status === 410) return { ok: false, kind: error === 'flow_paused' ? 'paused' : 'form_closed' }
  if (status === 429) return { ok: false, kind: 'rate_limited' }
  if (status === 503 || error === 'paused') return { ok: false, kind: 'paused' }
  return { ok: false, kind: 'server' }
}

export interface FlowContact { name?: string | null; email?: string | null; phone_e164?: string | null; phone_country?: string | null }

export interface FlowBodyInput {
  op: 'step' | 'save'
  formId: string
  responseKey: string
  stepId: string
  stepKind?: string
  contact?: FlowContact
  answers?: Record<string, unknown>
  priorAnswers?: Record<string, unknown>
  path?: string[]
  entryPoint: string | null
  entryPointId?: string | null
  token?: string | null
  openedAt: number
  honeypot: string
  consent?: boolean
  consentText?: string
  bookingKey?: string | null
  stepAction?: 'next' | 'handoff' | null
  isTest?: boolean
  // Browser facts, passed in so the builder stays pure and testable.
  facts: { pageUrl?: string; referrer?: string; utm: Record<string, string | undefined>; timeZone?: string; ad: Record<string, unknown> | null; now: number }
}

/** The forms-submit body for one flow step. Contact is trimmed; empty values are left out. */
export function flowBody(i: FlowBodyInput): Record<string, unknown> {
  const contact: Record<string, string> = {}
  for (const [k, v] of Object.entries(i.contact ?? {})) if (typeof v === 'string' && v.trim() !== '') contact[k] = v.trim()
  return {
    action: 'flow',
    op: i.op,
    form_id: i.formId,
    response_key: i.responseKey,
    step_id: i.stepId,
    ...(i.stepKind ? { step_kind: i.stepKind } : {}),
    contact,
    answers: i.answers ?? {},
    ...(i.priorAnswers && Object.keys(i.priorAnswers).length ? { prior_answers: i.priorAnswers } : {}),
    ...(i.path && i.path.length ? { path: i.path } : {}),
    entry_point: i.entryPoint ?? undefined,
    entry_point_id: i.entryPointId ?? undefined,
    ...(i.token ? { token: i.token } : {}),
    page_url: i.facts.pageUrl,
    referrer: i.facts.referrer,
    utm: i.facts.utm,
    time_zone: i.facts.timeZone,
    ad: i.facts.ad ?? undefined,
    hp: i.honeypot,
    t_open_ms: i.facts.now - i.openedAt,
    ...(i.consent ? { consent: true, consent_text: i.consentText } : {}),
    ...(i.bookingKey ? { booking_key: i.bookingKey } : {}),
    ...(i.stepAction ? { step_action: i.stepAction } : {}),
    ...(i.isTest ? { is_test: true } : {}),
  }
}
