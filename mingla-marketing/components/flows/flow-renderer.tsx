'use client'

// #4847 S3 — the Flow renderer: a published flow (forms.kind = 'flow') as steps on /apply/<slug>,
// a Website pages block and a pop-up. It reuses the Forms field kit (components/forms/form-renderer:
// FieldShell, TextField, PhoneField), the qualifier answer cards, the unfinished-answers saver and
// notice, the embedded scheduler and the app hand-off. It decides nothing: every step is posted to
// the server (forms-submit action "flow") and the page shows whatever next step comes back. It
// never sees, computes or shows a score or grade (I-4847-FLOW-NO-SCORE-TO-VISITOR).
import { Fragment, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FieldShell, FormRenderer, PhoneField, TextField, useTypedBeforeHydration, type FieldProps, type FlowStepContact, type RendererForm } from '@/components/forms/form-renderer'
import { SuccessScreen } from '@/components/forms/success-screen'
import { CardChoices } from '@/components/forms/qualifier-block'
import { EmbeddedScheduleIsland as ScheduleClient } from '@/components/forms/embedded-schedule-island'
import { formEvent } from '@/components/forms/form-events'
import { validateAnswers, type AnswerResult, type FormDefinition, type FormField } from '@/lib/forms/contract'
import { CONTACT_TYPES, SAVE_NOTICE, createUnfinishedSaver, isPrivateFormPage, type UnfinishedSaver } from '@/lib/forms/unfinished'
import { formPageKey } from '@/lib/forms/page-visit'
import { sessionUtm } from '@/lib/forms/utm'
import type { FormContext } from '@/lib/forms/events'
import { detectClientPlatform } from '@/lib/device-platform'
import { readLandingCampaign } from '@/lib/landing-campaign'
import { isMarketingAdsOn } from '@/components/marketing/marketing-capture'
import { fireMarketingLead } from '@/lib/marketing-pixels'
import { fetchPrefill, postFlow, postNotYou } from '@/lib/flows/browser'
import { FLOW_FAILURE_COPY, type FlowOutcome } from '@/lib/flows/client'
import { flowHandoff } from '@/lib/flows/handoff'
import { flowClosedFallback } from '@/lib/flows/address'
import { openExternal } from '@/lib/open-external'
import {
  buttonTarget, detailFieldsOf, entryFor, entryKindFor, fillPlaceholders, firstNameOf, firstStep, flowOf, isMovedForm, movedFormStep, stepById, withoutPersonalParams,
  type BookingStep, type DetailsStep, type FlowBlock, type FlowChoice, type FlowDefinition, type FlowEntry,
  type FlowFormLike, type HandoffStep, type HandoffTarget, type PageStep, type Placement, type PlaceholderValues, type QuestionsStep,
} from '@/lib/flows/model'
import { cleanToken, greetingFrom, isMasked, movedFieldsWithPrefill, type PrefillCard } from '@/lib/flows/prefill'
import { keepFlowsOffCarry } from '@/lib/flows/carry'
import { readSocial } from '@/lib/flows/social'
import { fireFlowLeadOnce } from '@/lib/flows/tracking'
import { markFlowReady, takeEarlySubmit } from '@/lib/flows/early-submit'
import { refusedFieldKey, refusedFieldMessage, type StepProblem } from '@/lib/flows/refused'
import './flows.css'

type Answers = Record<string, unknown>
type Step = FlowDefinition['steps'][number]

export interface FlowRendererProps {
  form: FlowFormLike
  placement: Placement
  spotKey?: string | null
  blockId?: string | null
  /** The entry point's own version of the words (?ep=<id> on a link) is read from the URL when absent. */
  entryId?: string | null
  /** Builder preview: nothing is sent, the steps move by their own links. */
  preview?: boolean
  /** Words and prefill facts for the chrome around the card (own page headline). */
  onFacts?: (facts: PlaceholderValues & { prefill: PrefillCard | null }) => void
  onEntry?: (entry: FlowEntry | null) => void
  /** #4847 final gate 3 P1-F4-2: a Creators or Locals booking step's city list (every live Mingla city, from the server page). */
  cities?: readonly string[]
}

function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// About you
// ---------------------------------------------------------------------------
const FIELD_ORDER = ['whatsapp', 'email', 'name', 'business', 'city', 'social'] as const

function detailsFields(step: DetailsStep, audience: string, card: PrefillCard | null, vals: PlaceholderValues): FormField[] {
  const chosen = detailFieldsOf(step.fields)
  const wanted = chosen.length ? chosen : [{ key: 'whatsapp' as const }, { key: 'email' as const }, { key: 'name' as const }, { key: 'business' as const }]
  const byKey = new Map(wanted.map((f) => [f.key, f]))
  const hint = (v: string | undefined) => (v ? `On your link: ${v}. Type it to confirm.` : undefined)
  const fields: FormField[] = []
  for (const key of FIELD_ORDER) {
    const w = byKey.get(key)
    if (!w) continue
    const required = w.required !== false
    if (key === 'whatsapp') fields.push({ key, type: 'phone', label: w.label ?? 'WhatsApp number', required, help: hint(card?.masked.phone) })
    else if (key === 'email') fields.push({ key, type: 'email', label: w.label ?? 'Email', required, placeholder: card?.masked.email, help: card?.masked.email ? hint(card.masked.email) : undefined })
    // Final gate 3 P1-F4-3: a link that carries a known card already names the person (the server agrees: flows_step).
    else if (key === 'name') fields.push({ key, type: 'name', label: w.label ?? 'Your name', required: required && !card, placeholder: card?.masked.name })
    else if (key === 'business') fields.push({ key, type: 'short', label: w.label ?? (audience === 'host' ? 'Business or brand name' : 'What you do'), required, placeholder: vals.business ?? undefined })
    else if (key === 'city') fields.push({ key, type: 'short', label: w.label ?? 'City', required: w.required === true })
    else fields.push({ key, type: 'short', label: w.label ?? 'Instagram or website', required: w.required === true })
  }
  return fields
}

function HandleField({ field, answers, showErrors, onValue, saved, serverError = null }: { field: FormField; answers: React.MutableRefObject<Answers>; showErrors: boolean; onValue: (k: string, v: unknown) => void; saved: boolean; serverError?: string | null }) {
  const id = `fk-${field.key}`
  const [value, setValue] = useState(() => String(answers.current[field.key] ?? ''))
  const [touched, setTouched] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  // #4847 retest 2 P3-4: what was typed before the page's code arrived is kept.
  useTypedBeforeHydration(input, value, (typed) => { setValue(typed); onValue(field.key, typed) })
  const read = value.trim() === '' ? null : readSocial(value)
  const bad = (touched || showErrors) && ((value.trim() === '' && field.required) || (read !== null && !read.ok))
  const message = (bad ? (value.trim() === '' ? 'Add your @handle or link.' : read && !read.ok ? read.message : null) : null) ?? serverError
  return (
    <FieldShell field={field} error={message} id={id} saved={saved}>
      <input ref={input} id={id} className="fk-input" value={value} maxLength={300} autoCapitalize="none" autoCorrect="off" spellCheck={false}
        placeholder="@yourname or yourplace.com" aria-invalid={message ? true : undefined}
        onBlur={() => setTouched(true)} onChange={(e) => { setValue(e.target.value); onValue(field.key, e.target.value) }} />
    </FieldShell>
  )
}

/**
 * #4847 final gate 3 P1-F4-1: About you's own check. The contact and text fields go through the forms contract with
 * only their own answers; the Instagram or website answer (`social`, not a contract field) is checked by its own rule
 * (readSocial). Every problem counted is a field on the page, so "N answers need a fix" always marks N fields.
 */
export function detailsProblems(def: FormDefinition, fields: readonly FormField[], answers: Answers, day: string): { res: AnswerResult; errors: Array<{ key: string; code: string }> } {
  const own: Answers = {}
  for (const f of def.fields) if (f.key in answers) own[f.key] = answers[f.key]
  const res = validateAnswers(def, own, day)
  const shown = new Set(fields.map((f) => f.key))
  const errors = res.errors.filter((e) => shown.has(e.key))
  const social = fields.find((f) => f.key === 'social')
  const raw = typeof answers.social === 'string' ? answers.social : ''
  if (social && (raw.trim() === '' ? social.required : !readSocial(raw).ok)) errors.push({ key: 'social', code: raw.trim() === '' ? 'required' : 'invalid' })
  return { res, errors }
}

interface DetailsSubmit { contact: { name: string | null; email: string; phone_e164: string | null; phone_country: string | null }; answers: Answers; consent: boolean }

function DetailsView(props: {
  step: DetailsStep; form: FlowFormLike; card: PrefillCard | null; vals: PlaceholderValues; sending: boolean; failure: string | null
  honeypot: React.RefObject<HTMLInputElement | null>; onNotYou: () => void; onSubmit: (v: DetailsSubmit) => void
  onSave: (partial: DetailsSubmit['contact'], at: string) => Promise<boolean>; onStarted: (first: string) => void; onError: (n: number) => void
  entryLabel: string; send: string
  /** #4847 final gate 3: the answer the server refused (a contact key or a field key); a new object per refusal. */
  refused?: { field: string } | null
}) {
  const { step, form, card } = props
  const fields = useMemo(() => detailsFields(step, form.audience, card, props.vals), [step, form.audience, card, props.vals])
  const def = useMemo<FormDefinition>(() => ({
    v: 1, audience: form.audience, fields: fields.filter((f) => f.key !== 'social'), ads: { lead_on: true, goal: 'none' }, routing: { card: { on: false } },
  }), [fields, form.audience])
  const answers = useRef<Answers>({})
  const [showErrors, setShowErrors] = useState(false)
  const [errorCount, setErrorCount] = useState(0)
  const [serverErr, setServerErr] = useState<Readonly<Record<string, string>>>({})
  const [localFailure, setLocalFailure] = useState<string | null>(null)
  const [saved, setSaved] = useState<ReadonlySet<string>>(() => new Set())
  const saver = useRef<UnfinishedSaver | null>(null)
  const lastField = useRef<string>('whatsapp')
  const started = useRef(false)
  const liveRef = useRef(true)
  const contactOf = useCallback((): DetailsSubmit['contact'] => {
    const { res } = detailsProblems(def, fields, answers.current, today())
    const rawEmail = typeof answers.current.email === 'string' ? answers.current.email.trim() : ''
    return { name: res.name ?? (typeof answers.current.name === 'string' && answers.current.name.trim().length >= 2 ? answers.current.name.trim() : null), email: res.email ?? rawEmail, phone_e164: res.phone_e164, phone_country: res.phone_country }
  }, [def, fields])
  // #4847 final gate 3: the server refused one answer: mark that field and go to it; one it cannot place reads as a line.
  useEffect(() => {
    if (!props.refused) return
    const key = refusedFieldKey(fields, props.refused.field)
    if (!key) { setLocalFailure(FLOW_FAILURE_COPY.validation); return }
    setServerErr({ [key]: refusedFieldMessage(fields.find((f) => f.key === key), answers.current[key]) })
    setShowErrors(true)
    setErrorCount(1)
    document.getElementById(`fk-${key}`)?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.refused])
  useEffect(() => {
    liveRef.current = true
    const s = createUnfinishedSaver({
      send: () => {
        if ((props.honeypot.current?.value ?? '') !== '') return
        if (isPrivateFormPage(window.location.pathname, window.location.search)) return
        const c = contactOf()
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) && !c.phone_e164) return
        const keys = new Set<string>()
        if (c.email) keys.add('email')
        if (c.phone_e164) keys.add('whatsapp')
        if (c.name) keys.add('name')
        void props.onSave(c, lastField.current).then((ok) => { if (ok && liveRef.current) setSaved((prev) => new Set([...prev, ...keys])) })
      },
    })
    saver.current = s
    return () => { liveRef.current = false; s.cancel(); if (saver.current === s) saver.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactOf])
  const onValue = useCallback((key: string, value: unknown) => {
    if (value === null || value === undefined || value === '') delete answers.current[key]
    else answers.current[key] = value
    setServerErr((prev) => { if (!(key in prev)) return prev; const n = { ...prev }; delete n[key]; return n })
    if (!started.current) { started.current = true; props.onStarted(key) }
    lastField.current = key
    setSaved((prev) => { if (!prev.has(key)) return prev; const n = new Set(prev); n.delete(key); return n })
    saver.current?.schedule()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const submit = () => {
    if (props.sending) return
    setShowErrors(true)
    setLocalFailure(null)
    const { errors } = detailsProblems(def, fields, answers.current, today())
    const socialRaw = typeof answers.current.social === 'string' ? answers.current.social : ''
    if (errors.length > 0) {
      setErrorCount(errors.length)
      props.onError(errors.length)
      document.getElementById(`fk-${errors[0].key}`)?.focus()
      return
    }
    setErrorCount(0)
    setServerErr({})
    saver.current?.cancel()
    const out: Answers = {}
    const biz = typeof answers.current.business === 'string' ? answers.current.business.trim() : ''
    if (biz) out.business = biz
    const city = typeof answers.current.city === 'string' ? answers.current.city.trim() : ''
    if (city) out.city = city
    const soc = socialRaw.trim() ? readSocial(socialRaw) : null
    if (soc && soc.ok) out.social = soc.value
    const c = contactOf()
    props.onSubmit({ contact: { name: c.name, email: c.email, phone_e164: c.phone_e164, phone_country: c.phone_country }, answers: out, consent: false })
  }
  // #4847 retest 2 P3-4: a Continue tapped before this code arrived was held (lib/flows/early-submit): it goes on now.
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (takeEarlySubmit(formRef.current)) submit()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const contactKeys = new Set<string>(CONTACT_TYPES as readonly string[])
  const lastContact = [...fields].reverse().find((f) => f.key === 'whatsapp' || f.key === 'email' || f.key === 'name' || contactKeys.has(f.type))?.key
  return (
    // method="dialog": a submit before the page's code arrives does nothing (never a reload that loses what was typed).
    <form ref={formRef} method="dialog" className="fk-form fl-form" noValidate onBlur={() => saver.current?.flush()} onSubmit={(e) => { e.preventDefault(); submit() }} data-flow-step="details">
      <p className="fl-eyebrow">Step 1 · About you</p>
      <h2 className="fl-h">{step.title ?? 'First, who are we talking to?'}</h2>
      <p className="fl-lead">{step.lead ?? 'So we can set things up in your name.'}</p>
      {card ? (
        <p className="fl-from" role="status">
          <span className="fl-chip" data-prefill-chip="">✓ {card.source_label}</span>{' '}
          <button type="button" className="fk-link" data-not-you="" onClick={props.onNotYou}>Not you?</button>
        </p>
      ) : null}
      {showErrors && errorCount > 0 ? <p className="fk-summary" role="alert">{errorCount} answer{errorCount === 1 ? '' : 's'} need{errorCount === 1 ? 's' : ''} a fix below.</p> : null}
      <div className="fk-fields">
        {fields.map((f) => {
          const p: FieldProps = { field: f, def, answers, showErrors, onValue: (k, v) => onValue(k, v), phoneCountryHint: null, saved: saved.has(f.key), serverError: serverErr[f.key] ?? null }
          const el = f.key === 'whatsapp' ? <PhoneField key={f.key} {...p} />
            : f.key === 'email' ? <TextField key={f.key} {...p} kind="email" />
            : f.key === 'name' ? <TextField key={f.key} {...p} kind="name" />
            : f.key === 'business' || f.key === 'city' ? <TextField key={f.key} {...p} kind="short" />
            : <HandleField key={f.key} field={f} answers={answers} showErrors={showErrors} onValue={onValue} saved={false} serverError={serverErr[f.key] ?? null} />
          return f.key === lastContact ? (
            <Fragment key={f.key}>
              {el}
              <p className="fk-save-note" data-save-notice="">{SAVE_NOTICE} <a href="/privacy-policy">Privacy policy</a></p>
            </Fragment>
          ) : el
        })}
      </div>
      <div className="fk-hp" aria-hidden="true">
        <label>Leave this empty <input ref={props.honeypot} tabIndex={-1} autoComplete="off" name="website_url" aria-hidden="true" /></label>
      </div>
      {props.failure ?? localFailure ? <p className="fk-failure" role="alert">{props.failure ?? localFailure}</p> : null}
      <div className="fk-actions">
        <button type="submit" className="fk-send" disabled={props.sending} aria-busy={props.sending}>{props.sending ? 'Saving…' : props.send}</button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Questions (graded or plain). The score is never shown: nothing here ever receives one.
// ---------------------------------------------------------------------------
type QuestionLite = { key: string; wording: string; answers?: Array<{ key: string; label: string }>; type?: 'single' | 'short' | 'long'; required?: boolean }

export function choicesOf(step: QuestionsStep): FlowChoice[] {
  if (step.choices?.length) return step.choices
  return [{ icp: '', label: '', questions: (step.questions ?? []).map((q) => ({ key: q.key, wording: q.wording, answers: q.answers ?? [] })) }]
}

function QuestionsView(props: { step: QuestionsStep; sending: boolean; failure: string | null; stepsOnPhone: boolean; onSubmit: (answers: Answers) => void; onStep: (n: number, of: number) => void }) {
  const { step } = props
  const choices = useMemo(() => choicesOf(step), [step])
  const asking = choices.length > 1
  const [icp, setIcp] = useState<string | null>(() => (choices.length === 1 ? choices[0].icp : null))
  const [ans, setAns] = useState<Record<string, string>>({})
  const [at, setAt] = useState(0)
  const [showErrors, setShowErrors] = useState(false)
  const chosen = choices.find((c) => c.icp === icp) ?? null
  const plainMeta = useMemo(() => new Map((step.questions ?? []).map((q) => [q.key, q as QuestionLite])), [step])
  const questions: QuestionLite[] = chosen ? chosen.questions.map((q) => ({ ...(plainMeta.get(q.key) ?? {}), ...q })) : []
  const [phone, setPhone] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 859px)')
    const on = () => setPhone(mq.matches)
    on(); mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  const paged = props.stepsOnPhone && phone && questions.length > 1
  const missing = (q: QuestionLite) => q.required !== false && (ans[q.key] ?? '').trim() === ''
  const shown = paged ? questions.slice(at, at + 1) : questions
  const last = !paged || at >= questions.length - 1
  const pickIcp = (k: string) => { setIcp(k); setAns({}); setAt(0) }
  const go = () => {
    if (!chosen) { setShowErrors(true); return }
    if (paged && !last) {
      if (missing(questions[at])) { setShowErrors(true); return }
      setShowErrors(false); setAt(at + 1); props.onStep(at + 2, questions.length); return
    }
    if (questions.some(missing)) { setShowErrors(true); return }
    props.onSubmit({ ...(asking && icp ? { icp } : {}), ...ans })
  }
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (takeEarlySubmit(formRef.current)) go()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <form ref={formRef} method="dialog" className="fk-form fl-form" noValidate onSubmit={(e) => { e.preventDefault(); go() }} data-flow-step="questions" data-qpaged={paged ? `${at + 1}/${questions.length}` : undefined}>
      <p className="fl-eyebrow">{paged ? `Question ${at + 1} of ${questions.length}` : 'Step 2 · A few quick taps'}</p>
      <h2 className="fl-h">{step.title ?? 'A few quick taps'}</h2>
      {step.lead ? <p className="fl-lead">{step.lead}</p> : <p className="fl-lead">Your answers show you the right next step.</p>}
      <div className="fk-fields">
        {asking ? (
          <div className="fk-q">
            <p className="fk-label" id="fl-icp">What do you run?</p>
            <CardChoices id="fl-icp-first" labelledBy="fl-icp" testKey="icp" options={choices.map((c) => ({ key: c.icp, label: c.label }))} value={icp} onPick={pickIcp} />
            {showErrors && !icp ? <p className="fk-error" role="alert"><span aria-hidden="true">!</span> Pick what you run.</p> : null}
          </div>
        ) : null}
        {shown.map((q, n) => {
          const opts = q.answers ?? []
          const bad = showErrors && missing(q)
          return (
            <div className={`fk-q fl-q${bad ? ' fk-bad' : ''}`} key={q.key} data-question={q.key}>
              <p className="fk-label" id={`fl-${q.key}`}>{(paged ? at : n) + 1}. {q.wording}{q.required === false ? <span className="fk-opt"> (optional)</span> : null}</p>
              {opts.length > 0 ? (
                <div className="fl-opts"><CardChoices id={n === 0 && !asking ? 'fl-first' : undefined} labelledBy={`fl-${q.key}`} testKey={q.key} options={opts} value={ans[q.key] ?? null} onPick={(k) => setAns((a) => ({ ...a, [q.key]: k }))} /></div>
              ) : (
                <input id={`fl-in-${q.key}`} className="fk-input" aria-labelledby={`fl-${q.key}`} maxLength={q.type === 'long' ? 1000 : 200} value={ans[q.key] ?? ''} onChange={(e) => setAns((a) => ({ ...a, [q.key]: e.target.value }))} />
              )}
              {bad ? <p className="fk-error" role="alert"><span aria-hidden="true">!</span> Pick one to continue.</p> : null}
            </div>
          )
        })}
      </div>
      {props.failure ? <p className="fk-failure" role="alert">{props.failure}</p> : null}
      <div className="fk-actions">
        {paged && at > 0 ? <button type="button" className="fk-link" onClick={() => { setShowErrors(false); setAt(at - 1) }}>Back</button> : null}
        <button type="submit" className="fk-send" disabled={props.sending} aria-busy={props.sending}>{props.sending ? 'Saving…' : 'Continue'}</button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Page blocks
// ---------------------------------------------------------------------------
function PageBlocks(props: { flow: FlowDefinition; blocks: FlowBlock[]; vals: PlaceholderValues; fallbacks: Partial<PlaceholderValues>; busy: boolean; onNext: (step: string) => void; onHandoff: (t: HandoffTarget, link?: string) => void }) {
  const fill = (t: string | undefined) => fillPlaceholders(t ?? '', props.vals, props.fallbacks)
  let buttonDrawn = false
  return (
    <div className="fl-blocks">
      {props.blocks.map((b, i) => {
        if (b.type === 'heading') return <h2 className="fl-h" key={i}>{fill(b.text)} {b.em ? <em>{fill(b.em)}</em> : null}</h2>
        if (b.type === 'text') return <p className="fl-lead" key={i}>{fill(b.text)}</p>
        if (b.type === 'list') return <ul className="fl-list" key={i}>{(b.items ?? []).map((it) => <li key={it}><span aria-hidden="true">✓</span> {fill(it)}</li>)}</ul>
        if (b.type === 'video' && b.src && /^https:\/\//.test(b.src)) {
          return (
            <figure className="fl-video" key={i}>
              <video controls playsInline preload="none" poster={b.poster && /^https:\/\//.test(b.poster) ? b.poster : undefined} src={b.src} aria-label={fill(b.caption) || 'Video'} />
              {b.caption ? <figcaption>{fill(b.caption)}</figcaption> : null}
            </figure>
          )
        }
        if (b.type === 'button' && !buttonDrawn) {
          const to = buttonTarget(props.flow, b)
          if (!to) return null
          buttonDrawn = true
          const label = fill(b.label) || 'Continue'
          // final test P3: a link on Mingla's own site opens here (relative, so a preview or staging site stays itself).
          if (to.kind === 'link' && to.sameSite) return <a key={i} className="fk-send fl-btn" href={to.href}>{label}</a>
          if (to.kind === 'link') return <a key={i} className="fk-send fl-btn" href={to.href} target="_blank" rel="noopener noreferrer">{label}</a>
          return (
            <button key={i} type="button" className="fk-send fl-btn" disabled={props.busy} aria-busy={props.busy}
              onClick={() => (to.kind === 'next' ? props.onNext(to.step) : props.onHandoff(to.target))}>{label}</button>
          )
        }
        return null
      })}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Booking: the existing scheduler with the details carried.
// ---------------------------------------------------------------------------
const BOOKING_ICPS = ['events', 'trips', 'experiences', 'restaurants', 'hotels', 'art', 'play', 'other']

export interface CarriedDetails { name: string; email: string; phone: string; business: string; icp: string; social: string; answers: Record<string, string>; booksAs?: string }

/**
 * #4847 S6 (S4b hand-over): the booking host type a flow books as: what they said they run, else the step's own Books as
 * (a moved form), else the graded question set's Books as; empty lets the server fill it from the card.
 */
export function bookingIcpFor(c: CarriedDetails, step: { books_as?: string }): string {
  if (BOOKING_ICPS.includes(c.icp)) return c.icp
  if (step.books_as && BOOKING_ICPS.includes(step.books_as)) return step.books_as
  if (c.booksAs && BOOKING_ICPS.includes(c.booksAs)) return c.booksAs
  return ''
}

/**
 * #4847 final gate 3 P1-F4-2: the Instagram or website from About you, as the scheduler's platform and handle. A handle
 * is Instagram's; a profile link keeps its platform; any other link is a website, which a Creators or Locals call does
 * not take as its social (they are asked for one instead).
 */
const SOCIAL_HOSTS: Readonly<Record<string, string>> = {
  'instagram.com': 'instagram', 'tiktok.com': 'tiktok', 'facebook.com': 'facebook', 'fb.com': 'facebook', 'x.com': 'x',
  'twitter.com': 'x', 'youtube.com': 'youtube', 'linkedin.com': 'linkedin',
}
export function bookingSocialOf(social: string, audience: string): { platform: string; handle: string } {
  const v = social.trim()
  if (!v) return { platform: 'instagram', handle: '' }
  if (v.startsWith('@')) return { platform: 'instagram', handle: v.slice(1) }
  let platform = 'website'
  try { platform = SOCIAL_HOSTS[new URL(v).hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, '')] ?? 'website' } catch { return { platform: 'instagram', handle: '' } }
  if (platform === 'website' && audience !== 'host') return { platform: 'instagram', handle: '' }
  return { platform, handle: v }
}

/** #4847 final gate 3 P1-F4-2: the scheduler's audience is the flow's own (host, creator or local), never host by default. */
export function bookingAudienceOf(audience: string): 'host' | 'creator' | 'local' {
  return audience === 'creator' || audience === 'local' ? audience : 'host'
}

function BookingView(props: { step: BookingStep; form: FlowFormLike; responseId: string | null; carried: CarriedDetails; cities?: readonly string[]; onBooked: (key: string) => void }) {
  const c = props.carried
  const audience = bookingAudienceOf(props.form.audience)
  const icp = audience === 'host' ? bookingIcpFor(c, props.step) : ''
  const social = bookingSocialOf(c.social, audience)
  return (
    <div className="fl-booking" data-flow-step="booking">
      <Suspense fallback={<div className="fk-scheduler-loading" role="status"><span className="spin" aria-hidden="true" /><h2>Loading times…</h2></div>}>
        <ScheduleClient
          embedded
          audience={audience}
          {...(audience !== 'host' && props.cities?.length ? { cities: props.cities } : {})}
          schedulerKey={props.step.calendar_key}
          formSubmissionId={props.responseId ?? undefined}
          carried={{ name: c.name, email: c.email, phone: c.phone, business: c.business, icp, social_platform: social.platform, social_handle: social.handle, answers: c.answers }}
          skipQualify
          bookingFor
          businessIcp={icp || undefined}
          onBooked={(b: { start: string }) => props.onBooked(`${props.step.calendar_key}:${b.start}`)}
        />
      </Suspense>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------
export function FlowRenderer({ form, placement, spotKey, blockId, entryId, preview = false, onFacts, onEntry, cities }: FlowRendererProps) {
  const flow = useMemo(() => flowOf(form), [form])
  const [stepId, setStepId] = useState<string | null>(() => (flow ? firstStep(flow).id : null))
  const [ended, setEnded] = useState(false)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // #4847 final gate 3: the answer the server refused on About you (marked on its field, never a bare summary).
  const [refused, setRefused] = useState<{ field: string } | null>(null)
  const [responseId, setResponseId] = useState<string | null>(null)
  const [handoffToken, setHandoffToken] = useState<string | null>(null)
  const [card, setCard] = useState<PrefillCard | null>(null)
  const [vals, setVals] = useState<PlaceholderValues>({})
  const [booked, setBooked] = useState(false)
  const [fromForm, setFromForm] = useState(false)
  const [carried, setCarried] = useState<CarriedDetails>({ name: '', email: '', phone: '', business: '', icp: '', social: '', answers: {} })
  const key = useRef('')
  const token = useRef<string | null>(null)
  const ep = useRef<string | null>(null)
  const entry = useRef<FlowEntry | null>(null)
  const kind = useRef<string>('own_page')
  const openedAt = useRef(0)
  const path = useRef<string[]>([])
  const prior = useRef<Answers>({})
  const honeypot = useRef<HTMLInputElement>(null)
  const viewed = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const ctx = useMemo<FormContext>(() => ({ form_key: form.key, form_version: form.version, label: form.audience, placement, spot: spotKey ?? null }), [form, placement, spotKey])

  // #4847 final gate 3 P3-F4-5: a layout effect, so the response key, the entry and the link token are set before any
  // step's own effect runs (a Continue held before the code arrived goes on from its step's mount effect).
  useLayoutEffect(() => {
    if (!flow) return
    const params = new URLSearchParams(window.location.search)
    // REVIEW S3 decision 5: typed personal data never rides in the address (attribution stays).
    const cleaned = withoutPersonalParams(window.location.search)
    if (cleaned !== null && !preview) {
      try { window.history.replaceState(window.history.state, '', `${window.location.pathname}${cleaned}${window.location.hash}`) } catch { /* history off */ }
    }
    ep.current = entryId ?? (params.get('ep') && /^[a-z][a-z0-9_]{0,39}$/.test(params.get('ep') as string) ? params.get('ep') : null)
    token.current = cleanToken(params.get('t') ?? params.get('token'))
    const adClick = readLandingCampaign(isMarketingAdsOn()).clickId !== null
    kind.current = entryKindFor(placement, { token: token.current !== null, ep: ep.current, flow, adClick })
    entry.current = entryFor(flow, kind.current as never, ep.current)
    onEntry?.(entry.current)
    key.current = placement === 'form_page' ? formPageKey(form.id) : crypto.randomUUID()
    // #4847 final gate 3 P3-F4-5: the time on the page counts from when the page opened (its HTML is there from the
    // first paint, and people type before the code arrives), not from when the code mounted; a pop-up counts from now.
    openedAt.current = placement !== 'popup' && typeof performance !== 'undefined' && performance.timeOrigin > 0 ? Math.min(Date.now(), Math.round(performance.timeOrigin)) : Date.now()
    if (token.current && !preview) {
      void fetchPrefill(form.id, token.current).then((c) => {
        if (!c) return
        setCard(c)
        const first = greetingFrom(c)
        setVals((v) => ({ ...v, first_name: v.first_name ?? first, business: v.business ?? c.masked.business ?? null }))
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow, form.id])

  useEffect(() => { onFacts?.({ ...vals, prefill: card }) }, [vals, card, onFacts])
  // #4847 retest 2 P3-4: the flow's code is here; its own forms answer every submit from now on.
  useEffect(() => { markFlowReady(rootRef.current) })

  useEffect(() => {
    // A moved form's own renderer sends form_viewed, as it always did (never twice).
    if (!flow || viewed.current || movedFormStep(firstStep(flow))) return
    const el = rootRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | null = null
    const io = new IntersectionObserver(([e]) => {
      if (viewed.current) return
      if (e.intersectionRatio >= 0.5) timer = timer ?? setTimeout(() => { viewed.current = true; formEvent('form_viewed', ctx); io.disconnect() }, 1000)
      else if (timer) { clearTimeout(timer); timer = null }
    }, { threshold: [0, 0.5, 1] })
    io.observe(el)
    return () => { io.disconnect(); if (timer) clearTimeout(timer) }
  }, [flow, ctx])

  const post = useCallback(async (s: Step, extra: { op?: 'step' | 'save'; contact?: Parameters<typeof postFlow>[0]['contact']; answers?: Answers; stepAction?: 'next' | 'handoff'; bookingKey?: string; consent?: boolean; consentText?: string }): Promise<FlowOutcome> => {
    return postFlow({
      op: extra.op ?? 'step', formId: form.id, responseKey: key.current, stepId: s.id, stepKind: s.type, contact: extra.contact,
      answers: extra.answers, priorAnswers: prior.current, path: path.current, entryPoint: kind.current, entryPointId: entry.current?.id ?? ep.current,
      token: token.current, openedAt: openedAt.current, honeypot: honeypot.current?.value ?? '', bookingKey: extra.bookingKey ?? null,
      stepAction: extra.stepAction ?? null, isTest: false, consent: extra.consent, consentText: extra.consentText,
    })
  }, [form.id])

  const land = useCallback((from: Step, o: Extract<FlowOutcome, { ok: true }>): boolean => {
    if (!flow) return false
    if (o.responseId) setResponseId(o.responseId)
    if (o.handoffToken) setHandoffToken(o.handoffToken)
    path.current = [...path.current.filter((x) => x !== from.id), from.id]
    if (o.next && stepById(flow, o.next.id) && stepById(flow, o.next.id)?.type !== 'route') {
      setStepId(o.next.id)
      setEnded(o.ending === o.next.id)
      rootRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
      return true
    }
    if (o.ending) { setEnded(true); return true }
    return false
  }, [flow])

  const fail = (o: Extract<FlowOutcome, { ok: false }>, sent?: { contact?: { name?: string | null; email?: string | null; phone_e164?: string | null }; answers?: Answers }) => {
    formEvent('form_submit_failed', ctx, { reason: o.kind })
    // #4847 final test P1-2: Flows was switched off after this page was made. A flow with an old booking page sends
    // the visitor there (it works without Flows); a moved form asks for a reload (it comes back as the form). Never
    // a dead end.
    if (o.kind === 'form_closed' && !preview) {
      const to = flowClosedFallback(form.key)
      if (to) {
        // #4847 retest P3: what they typed goes with them in this tab (lib/flows/carry.ts), never in the address.
        let store: Storage | null = null
        try { store = window.sessionStorage } catch { store = null }
        const biz = typeof sent?.answers?.business === 'string' ? sent.answers.business : ''
        keepFlowsOffCarry(store, { name: sent?.contact?.name ?? carried.name, email: sent?.contact?.email || carried.email, phone: sent?.contact?.phone_e164 ?? carried.phone, business: biz || carried.business }, Date.now())
        window.location.assign(to)
        return
      }
      if (flow && isMovedForm(flow)) { setFailure(FLOW_FAILURE_COPY.form_changed); return }
    }
    if (o.kind === 'validation' && o.field) { setRefused({ field: o.field }); return }
    setFailure(FLOW_FAILURE_COPY[o.kind])
  }

  /** In a builder preview nothing is sent: the step's own link, or the first path of a Route, moves on. */
  const previewNext = (from: Step): string | null => {
    if (!flow) return null
    let n = (from as { next?: string | null }).next ?? null
    for (let hops = 0; n && hops < 8; hops++) {
      const s = stepById(flow, n)
      if (s?.type !== 'route') return n
      n = ((s as unknown as { paths?: Array<{ next?: string }> }).paths?.[0]?.next) ?? null
    }
    return n
  }

  const advance = useCallback(async (from: Step, extra: Parameters<typeof post>[1]) => {
    if (sending || !flow) return
    setFailure(null)
    setRefused(null)
    if (preview) {
      const n = previewNext(from)
      if (n) setStepId(n); else setEnded(true)
      return
    }
    setSending(true)
    const o = await post(from, extra)
    setSending(false)
    if (!o.ok) { fail(o, extra); return }
    if (!land(from, o)) setFailure(FLOW_FAILURE_COPY.server)
    return o
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sending, flow, preview, post, land])

  if (!flow || !stepId) return <div className="fl-root"><p className="fl-lead">This page isn&rsquo;t ready yet.</p><a className="fk-send fl-btn" href="/">Back to Mingla</a></div>
  const step = stepById(flow, stepId)
  if (!step) return null
  const fallbacks = ((flow.design as { placeholder_fallbacks?: Partial<PlaceholderValues> }).placeholder_fallbacks ?? {})
  const design = flow.design as { phone_steps?: boolean; send?: string; hand_label?: string }

  const doHandoff = async (target: HandoffTarget, link?: string, from: Step = step) => {
    let tk = handoffToken
    if (!tk && !preview && responseId) {
      setSending(true)
      const o = await post(from, { stepAction: 'handoff' })
      setSending(false)
      if (o.ok && o.handoffToken) { tk = o.handoffToken; setHandoffToken(o.handoffToken) }
    }
    const h = flowHandoff(target, { platform: detectClientPlatform(), campaign: readLandingCampaign(isMarketingAdsOn()), token: tk, link: link ?? null })
    if (!h) { setFailure("That link isn't ready yet. Try again in a minute"); return }
    formEvent('next_step', ctx, { choice: target })
    if (h.newTab) openExternal(h.href)
    else window.location.assign(h.href)
  }

  const submitDetails = async (v: DetailsSubmit) => {
    setCarried((c) => ({ ...c, name: v.contact.name ?? c.name, email: v.contact.email, phone: v.contact.phone_e164 ?? c.phone, business: String(v.answers.business ?? c.business), social: String(v.answers.social ?? c.social) }))
    setVals((x) => ({ ...x, first_name: firstNameOf(v.contact.name) ?? x.first_name ?? null, business: (v.answers.business as string | undefined) ?? x.business ?? null }))
    prior.current = { ...prior.current }
    const o = await advance(step, { contact: v.contact, answers: v.answers })
    if (o && o.ok) {
      formEvent('form_submitted', ctx, { deduped: false })
      try { window.localStorage.setItem(`mingla:form-done:${form.id}`, String(Date.now())) } catch { /* storage off */ }
      // One Lead per response, with the server's id; ads off in the privacy strip means nothing fires.
      fireFlowLeadOnce(o.responseId, o.leadEventId, form.audience, {
        fire: (l, id) => fireMarketingLead(l, id),
        store: { get: (k) => { try { return window.sessionStorage.getItem(k) } catch { return null } }, set: (k, val) => window.sessionStorage.setItem(k, val) },
      })
    }
  }

  /** #4847 S6: a moved form's About you: its own fields; the flow takes the answers and sends the one Lead. */
  const submitFormStep = async (answers: Answers, c: FlowStepContact): Promise<StepProblem> => {
    if (sending) return FLOW_FAILURE_COPY.server
    const text = (k: string) => (typeof answers[k] === 'string' ? (answers[k] as string).trim() : '')
    setCarried((x) => ({ ...x, name: c.name ?? x.name, email: c.email, phone: c.phone_e164 ?? x.phone, business: text('business') || text('venue') || text('brand') || x.business }))
    setVals((x) => ({ ...x, first_name: c.first_name ?? x.first_name ?? null, business: text('business') || text('venue') || x.business || null }))
    setFailure(null)
    setSending(true)
    const o = await post(step, { contact: { name: c.name, email: c.email, phone_e164: c.phone_e164, phone_country: c.phone_country }, answers, consent: c.consent, consentText: c.consent_text })
    setSending(false)
    // #4847 final gate 3: a refused answer goes back to the form with its field, so the form marks it.
    if (!o.ok) return o.kind === 'validation' && o.field ? { message: FLOW_FAILURE_COPY.validation, field: o.field } : FLOW_FAILURE_COPY[o.kind]
    if (!land(step, o)) return FLOW_FAILURE_COPY.server
    setFromForm(true)
    fireFlowLeadOnce(o.responseId, o.leadEventId, form.audience, {
      fire: (l, id) => fireMarketingLead(l, id),
      store: { get: (k) => { try { return window.sessionStorage.getItem(k) } catch { return null } }, set: (k, val) => window.sessionStorage.setItem(k, val) },
    })
    return null
  }

  const submitQuestions = async (answers: Answers) => {
    prior.current = { ...prior.current, [step.id]: answers }
    const qs = step as QuestionsStep
    setCarried((c) => ({ ...c, icp: typeof answers.icp === 'string' ? answers.icp : c.icp, booksAs: qs.mode === 'graded' && qs.books_as ? qs.books_as : c.booksAs, answers: Object.fromEntries(Object.entries(answers).filter(([, v]) => typeof v === 'string')) as Record<string, string> }))
    await advance(step, { answers })
  }

  const notYou = () => { if (!preview) void postNotYou(form.id, token.current); token.current = null; setCard(null); setVals((v) => ({ ...v, first_name: null, business: null })); formEvent('next_step', ctx, { choice: 'not_you' }) }

  let body: React.ReactNode = null
  const moved = movedFormStep(step)
  if (moved) {
    const nextType = stepById(flow, moved.next ?? null)?.type
    const rf: RendererForm = {
      // #4847 retest P1-E: a link's masked details show on the moved form's own fields, as on a flow's About you.
      id: form.id, key: form.key, version: form.version, audience: form.audience, fields: movedFieldsWithPrefill(moved.form_fields as unknown as RendererForm['fields'], card),
      design: flow.design, slug: typeof form.slug === 'string' ? form.slug : null, preview,
      capture: moved.save_as_they_type ? { unfinished: true } : undefined,
    }
    body = (
      <div data-flow-step="details" data-moved-form="">
        {card ? (
          <p className="fl-from" role="status">
            <span className="fl-chip" data-prefill-chip="">✓ {card.source_label}</span>{' '}
            <button type="button" className="fk-link" data-not-you="" onClick={notYou}>Not you?</button>
          </p>
        ) : null}
        <FormRenderer form={rf} placement={placement} spotKey={spotKey} blockId={blockId}
          sendLabel={placement === 'form_page' ? (nextType === 'booking' ? 'Send and pick a time' : 'Send application') : (design.send || 'Send')}
          onDone={() => { if (preview) { const n = previewNext(step); setFromForm(true); if (n) setStepId(n); else setEnded(true) } }}
          onSubmitAnswers={preview ? undefined : submitFormStep}
          onSaveContact={preview ? undefined : async (c) => {
            const o = await postFlow({ op: 'save', formId: form.id, responseKey: key.current, stepId: step.id, stepKind: 'details', contact: { name: c.name, email: c.email, phone_e164: c.phone_e164, phone_country: c.phone_country }, entryPoint: kind.current, entryPointId: entry.current?.id ?? null, token: token.current, openedAt: openedAt.current, honeypot: '', path: path.current, answers: {} })
            return o.ok
          }} />
      </div>
    )
  } else if (step.type === 'page' && fromForm && (step as PageStep).blocks?.length === 0) {
    // A moved form's thank-you ending: the form's own success screen, as before.
    body = <div data-flow-step="page" data-ending=""><SuccessScreen audience={form.audience} firstName={vals.first_name ?? null} submissionId={responseId ?? ''} booking={null} /></div>
  } else if (step.type === 'details') {
    body = (
      <DetailsView step={step} form={form} card={card} vals={vals} sending={sending} failure={failure} refused={refused} honeypot={honeypot} entryLabel={kind.current} send={design.send || 'Continue'}
        onNotYou={notYou} onSubmit={(v) => void submitDetails(v)} onStarted={(k) => formEvent('form_started', ctx, { first_field: k })} onError={(n) => formEvent('form_error', ctx, { fields: '', count: n, source: 'client' })}
        onSave={async (c, at) => {
          if (preview) return false
          const o = await postFlow({ op: 'save', formId: form.id, responseKey: key.current, stepId: step.id, stepKind: 'details', contact: c, entryPoint: kind.current, entryPointId: entry.current?.id ?? null, token: token.current, openedAt: openedAt.current, honeypot: '', path: path.current, answers: { last_field: at } })
          return o.ok
        }} />
    )
  } else if (step.type === 'questions') {
    // #4847 retest 2 P3-1: keyed by the step, so one questions step's answers (the plain "What do you run?" icp) never
    // carry into the next questions step's answers (a graded question set) when React reuses the component.
    body = <QuestionsView key={step.id} step={step} sending={sending} failure={failure} stepsOnPhone={design.phone_steps === true || placement === 'form_page'} onSubmit={(a) => void submitQuestions(a)} onStep={(n, of) => formEvent('form_step', ctx, { step: n, of })} />
  } else if (step.type === 'booking') {
    body = (
      <>
        <BookingView step={step} form={form} responseId={responseId} carried={carried} cities={cities}
          onBooked={(bk) => { setBooked(true); void advance(step, { bookingKey: bk }) }} />
        {booked ? <BookedExtras step={step} flow={flow} name={carried.name} business={carried.business} onSetup={() => void doHandoff('host_app', undefined, step)} audience={form.audience} /> : null}
      </>
    )
  } else if (step.type === 'handoff') {
    const h = step as HandoffStep
    body = (
      <div className="fl-page" data-flow-step="handoff">
        <h2 className="fl-h">{fillPlaceholders(h.title ?? 'You’re all set, {first name}.', vals, fallbacks)}</h2>
        <p className="fl-lead">{fillPlaceholders(h.lead ?? 'Open Mingla Host and we’ll carry on from here.', vals, fallbacks)}</p>
        {failure ? <p className="fk-failure" role="alert">{failure}</p> : null}
        <button type="button" className="fk-send fl-btn" disabled={sending} aria-busy={sending} onClick={() => void doHandoff(h.target, h.link, h)}>{h.label ?? (h.target === 'explorer_app' ? 'Open Mingla' : 'Open Mingla Host')}</button>
      </div>
    )
  } else if (step.type === 'page') {
    const p = step as PageStep
    body = (
      <div className="fl-page" data-flow-step="page" data-ending={ended ? '' : undefined}>
        <PageBlocks flow={flow} blocks={p.blocks ?? []} vals={vals} fallbacks={fallbacks} busy={sending} onNext={(to) => void advance(p, { stepAction: 'next' }).then(() => void to)} onHandoff={(t) => void doHandoff(t, undefined, p)} />
        {failure ? <p className="fk-failure" role="alert">{failure}</p> : null}
        {(p.blocks ?? []).every((b) => b.type !== 'button' || buttonTarget(flow, b) === null) ? <a className="fk-link fl-back" href="/">Back to Mingla</a> : null}
      </div>
    )
  } else {
    body = <div className="fl-page"><p className="fl-lead">Something changed on this page.</p><a className="fk-send fl-btn" href="/">Back to Mingla</a></div>
  }
  return <div ref={rootRef} className="fl-root" data-flow={form.key} data-step={step.type} data-block={blockId ?? undefined}>{body}</div>
}

function BookedExtras({ step, flow, name, business, onSetup, audience }: { step: BookingStep; flow: FlowDefinition; name: string; business: string; onSetup: () => void; audience: string }) {
  const watch = step.watch
  const label = step.setup_label ?? `Set up ${business || 'your page'}`
  void flow; void name
  return (
    <div className="fl-booked-extras" data-booked-extras="">
      {watch && /^https:\/\//.test(watch.src) ? (
        <figure className="fl-video">
          <video controls playsInline preload="none" poster={watch.poster} src={watch.src} aria-label={watch.caption ?? 'Watch before the call'} />
          <figcaption>{watch.caption ?? 'Watch before the call'}</figcaption>
        </figure>
      ) : null}
      {audience === 'host' ? (<>
        <p className="fl-lead">Set up {business || 'your page'} now, and the call builds on a real page.</p>
        <button type="button" className="fk-send fl-btn" onClick={onSetup}>{label}</button>
      </>) : null}
    </div>
  )
}
