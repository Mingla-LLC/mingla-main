// #4847 S19.14 to S19.17 (SC-29) — the scheduler's questions step.
//
// Before the time picker a host answers the five grading questions (one tap
// each, money in naira or dollars by country). A visitor who came from a form
// is asked only what the form did not answer. growth-tools-book's `qualify`
// answers WHERE TO GO, never a grade: their grade's scheduler (A 30 minutes,
// B 20 minutes, as set in Admin › Grading), or for C the walkthrough, Start
// free and a small "Talk to someone anyway" 15-minute scheduler.
import { postGrowthTools } from '@/lib/growth-tools-transport'

export interface QualifyQuestion {
  key: string
  wording: string
  answers: Array<{ key: string; label: string }>
}

export type QualifyNext =
  | { kind: 'slots'; scheduler_key?: string | null }
  | { kind: 'walkthrough'; url: string; talk_scheduler_key: string }

export type QualifyResult =
  | { ok: true; questions: QualifyQuestion[]; next: QualifyNext | null; answers: Record<string, string> }
  | { ok: false }

const KEY = /^[a-z][a-z0-9_]{1,39}$/
const ANSWER = /^[a-z0-9_]{1,20}$/
const SCHED = /^[a-z0-9][a-z0-9-]{1,47}$/

/** The visitor's country for the money bands: a Nigeria or US time zone, else Nigeria. */
export function qualifyCountry(timeZone: string | undefined | null): 'NG' | 'US' {
  return typeof timeZone === 'string' && timeZone.startsWith('America/') ? 'US' : 'NG'
}

/** The server's answer, kept to what the page may use (a destination, never a grade). */
export function parseQualify(body: unknown): QualifyResult {
  if (!body || typeof body !== 'object') return { ok: false }
  const b = body as { questions?: unknown; next?: unknown; answers?: unknown }
  const questions: QualifyQuestion[] = (Array.isArray(b.questions) ? b.questions : [])
    .filter((q): q is QualifyQuestion => !!q && typeof q === 'object' && KEY.test(String((q as QualifyQuestion).key)) && typeof (q as QualifyQuestion).wording === 'string' && Array.isArray((q as QualifyQuestion).answers))
    .map((q) => ({ key: q.key, wording: q.wording.slice(0, 200), answers: q.answers.filter((a) => a && ANSWER.test(String(a.key)) && typeof a.label === 'string').map((a) => ({ key: a.key, label: a.label.slice(0, 80) })) }))
  const n = b.next as Record<string, unknown> | null
  let next: QualifyNext | null = null
  if (n && n.kind === 'slots') next = { kind: 'slots', scheduler_key: typeof n.scheduler_key === 'string' && SCHED.test(n.scheduler_key) ? n.scheduler_key : null }
  else if (n && n.kind === 'walkthrough' && typeof n.url === 'string' && /^https:\/\//.test(n.url)) {
    next = { kind: 'walkthrough', url: n.url, talk_scheduler_key: typeof n.talk_scheduler_key === 'string' && SCHED.test(n.talk_scheduler_key) ? n.talk_scheduler_key : 'host-talk-15' }
  }
  const answers: Record<string, string> = {}
  if (b.answers && typeof b.answers === 'object') {
    for (const [k, v] of Object.entries(b.answers as Record<string, unknown>)) if (KEY.test(k) && typeof v === 'string' && ANSWER.test(v)) answers[k] = v
  }
  return { ok: true, questions, next, answers }
}

export async function fetchQualify(input: { bookingIcp: string; answers: Record<string, string>; formSubmissionId?: string; country: 'NG' | 'US' }): Promise<QualifyResult> {
  const res = await postGrowthTools('growth-tools-book', {
    action: 'qualify',
    booking_icp: input.bookingIcp,
    answers: input.answers,
    ...(input.formSubmissionId ? { form_submission_id: input.formSubmissionId } : {}),
    country: input.country,
  })
  return res.ok ? parseQualify(res.body) : { ok: false }
}
