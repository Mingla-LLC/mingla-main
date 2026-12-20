'use client'

// #4452 §6.4 — the gated preview the anonymous page shows. It renders ONLY the
// preview allowlist the server sent (the full report is never in the page):
// the headline, "Fix #1" and placeholder rows behind the blur, then the email
// step (with the optional, unticked tips box, Q-A1-2). The full report opens
// from the emailed link. #4452 §6.1: drawn as the left card of the paper tool
// page (design renderTools, result stage).
// #4847 M60 (G-3): "About your business" comes before the email: the host type (pre-selected), only the questions the
// tool did not answer (its pre-fills show as editable chips) and the city. The full report unlocks after it;
// "Somewhere else" still unlocks it.
import { useEffect, useMemo, useState } from 'react'
import { captureMarketing } from '@/components/marketing/marketing-capture'
import { fetchToolAbout, submitGrowthToolsGate, type ToolAbout, type ToolPreview } from '@/lib/growth-tools-submit'

export type PreviewTool = 'venues' | 'events' | 'trips' | 'experiences'

function get(o: ToolPreview, path: string[]): unknown {
  let v: unknown = o
  for (const k of path) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined
  return v
}
const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function money(n: number | null, currency: string): string {
  if (n === null) return ''
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency || 'USD', maximumFractionDigits: 0 }).format(n)
  } catch {
    return `${currency} ${Math.round(n)}`
  }
}

export function previewFacts(tool: PreviewTool, p: ToolPreview): { title: string; facts: Array<[string, string]>; unpriced: boolean } {
  if (tool === 'venues') {
    return { title: text(get(p, ['venue', 'name'])), unpriced: false, facts: [
      ['Score', `${text(get(p, ['scores', 'overall']))}`], ['Grade', text(get(p, ['scores', 'grade']))], ['Fixes', text(get(p, ['fix_count']))],
    ] }
  }
  if (tool === 'events') {
    return { title: text(get(p, ['event', 'title'])), unpriced: false, facts: [
      ['Turnout', `${text(get(p, ['forecast', 'low']))}–${text(get(p, ['forecast', 'high']))}`], ['Capacity', text(get(p, ['forecast', 'capacity']))],
    ] }
  }
  if (tool === 'trips') {
    const unpriced = get(p, ['pricing_status']) === 'unpriced'
    return { title: text(get(p, ['trip', 'title'])), unpriced, facts: unpriced
      ? [['Destination', text(get(p, ['trip', 'destination']))]]
      : [['Destination', text(get(p, ['trip', 'destination']))], ['Charge per person', money(num(get(p, ['plan', 'recommended_price_per_person'])), text(get(p, ['plan', 'currency'])))]] }
  }
  return { title: text(get(p, ['experience', 'description'])).slice(0, 80), unpriced: false, facts: [
    ['Now', money(num(get(p, ['current_price'])), text(get(p, ['currency'])))], ['Fair price', money(num(get(p, ['recommended_price'])), text(get(p, ['currency'])))],
  ] }
}

/** The preview's serif headline: the headline number and what it is (never "$0" for an unpriced trip). */
export function previewHeadline(tool: PreviewTool, p: ToolPreview): [string, string] | null {
  if (tool === 'venues') {
    const s = num(get(p, ['scores', 'overall']))
    return s === null ? null : [String(Math.round(s)), 'out of 100']
  }
  if (tool === 'events') {
    const lo = num(get(p, ['forecast', 'low']))
    const hi = num(get(p, ['forecast', 'high']))
    return lo === null || hi === null ? null : [`${lo}–${hi}`, 'people, likely']
  }
  if (tool === 'trips') {
    if (get(p, ['pricing_status']) === 'unpriced') return null
    const v = num(get(p, ['plan', 'recommended_price_per_person']))
    return v === null || v <= 0 ? null : [money(v, text(get(p, ['plan', 'currency']))), 'per person']
  }
  const rec = num(get(p, ['recommended_price']))
  return rec === null || rec <= 0 ? null : [money(rec, text(get(p, ['currency']))), 'a seat, your fair price']
}

/** #4847 M60 (Seth, 19 Dec): the countries of the one city list the server sent (live first), then "Somewhere else". */
export function countryChoices(cities: Array<{ country: string }>): Array<[string, string]> {
  const seen: string[] = []
  for (const c of cities) if (c?.country && !seen.includes(c.country)) seen.push(c.country)
  let names: Intl.DisplayNames | null = null
  try { names = new Intl.DisplayNames(['en'], { type: 'region' }) } catch { names = null }
  return [...seen.map((code): [string, string] => [code, names?.of(code) ?? code]), ['elsewhere', 'Somewhere else']]
}

/** What is still missing in the About step (an ICP, each question, a country and, outside "Somewhere else", a city). */
export function aboutMissing(about: ToolAbout | null, icp: string, answers: Record<string, string>, country: string, city: string): string[] {
  if (!about) return ['about']
  const out: string[] = []
  if (!icp) out.push('icp')
  for (const q of about.questions) if (!answers[q.key]) out.push(q.key)
  if (!country) out.push('country')
  else if (country !== 'elsewhere' && !city) out.push('city')
  return out
}

export function PreviewGate({ tool, preview, runId, onReset, resetLabel }: { tool: PreviewTool; preview: ToolPreview; runId: string; onReset: () => void; resetLabel: string }) {
  const [email, setEmail] = useState('')
  const [tips, setTips] = useState(false)
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error' | 'incomplete'>('idle')
  const [about, setAbout] = useState<ToolAbout | null>(null)
  const [aboutError, setAboutError] = useState(false)
  const [icp, setIcp] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [country, setCountry] = useState('')
  const [city, setCity] = useState('')
  const load = (nextIcp?: string) => {
    setAboutError(false)
    void fetchToolAbout(runId, nextIcp).then((r) => {
      if (!r.ok) { setAboutError(true); return }
      setAbout(r.about)
      setIcp(r.about.icp ?? '')
      setAnswers(r.about.prefill ?? {})
      if (!nextIcp) {
        setCountry(r.about.city ? (r.about.cities.find((c) => c.id === r.about.city)?.country ?? '') : (r.about.country ?? ''))
        setCity(r.about.city ?? '')
      }
    })
  }
  useEffect(() => { load() }, [runId]) // eslint-disable-line react-hooks/exhaustive-deps
  const missing = useMemo(() => aboutMissing(about, icp, answers, country, city), [about, icp, answers, country, city])
  const cities = (about?.cities ?? []).filter((c) => c.country === country)
  const { title, facts, unpriced } = previewFacts(tool, preview)
  const headline = previewHeadline(tool, preview)
  const fix = text(get(preview, ['first_fix', 'title']))
  return (
    <div className="tp-card" data-preview-gate={tool}>
      <button type="button" onClick={onReset} className="tp-link">{resetLabel}</button>
      <span className="tp-mono">Your preview{title ? ` · ${title}` : ''}</span>
      {unpriced ? (
        <>
          <h2>We couldn&rsquo;t price this trip <em>yet.</em></h2>
          <p className="fk-help">Live prices didn&rsquo;t come back; prices will follow when we can check them.</p>
        </>
      ) : headline ? (
        <h2>{headline[0]} <em>{headline[1]}</em></h2>
      ) : null}
      <dl className="tp-facts">
        {facts.filter(([, v]) => v.trim() !== '' && v.trim() !== '–').map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      {fix ? <p style={{ fontSize: 14, color: '#3f3d39' }}>Fix #1: <b>{fix}</b></p> : null}
      {/* Placeholder rows only: no real value sits behind the blur. */}
      <div className="tp-blur" aria-hidden="true">
        <div><i style={{ width: '46%' }} /><i style={{ width: '22%' }} /></div>
        <div><i style={{ width: '38%' }} /><i style={{ width: '26%' }} /></div>
      </div>
      {state === 'sent' ? (
        <p role="status" style={{ fontSize: 15 }}><b>Sent.</b> Your full report is in your inbox. The link works for 30 days.</p>
      ) : (
        <form style={{ display: 'grid', gap: 14 }} onSubmit={async (e) => {
          e.preventDefault()
          if (missing.length > 0) { setState('incomplete'); return }
          setState('sending')
          captureMarketing('tool_gate_email_submitted', { tool, run_id: runId })
          const r = await submitGrowthToolsGate(runId, email.trim(), undefined, tips, {
            icp, answers, country: country && country !== 'elsewhere' ? country : null, region_id: country === 'elsewhere' ? null : city || null,
          })
          setState(r.ok ? 'sent' : 'error')
        }}>
          <fieldset data-tool-about="" style={{ display: 'grid', gap: 12, border: 0, padding: 0, margin: 0 }}>
            <legend className="tp-mono" style={{ marginBottom: 4 }}>About your business</legend>
            <p className="fk-help" style={{ margin: 0 }}>Three quick answers and your full report is yours.</p>
            {aboutError ? (
              <p role="alert" className="fk-error">We couldn&rsquo;t load these questions. <button type="button" className="tp-link" onClick={() => load()}>Try again</button></p>
            ) : !about ? (
              <p className="fk-help" aria-busy="true">Loading…</p>
            ) : (
              <>
                <div className="fk-field">
                  <label className="fk-label" htmlFor="pg-icp">What do you run?</label>
                  <select id="pg-icp" className="fk-input" value={icp} onChange={(e) => { setIcp(e.target.value); load(e.target.value) }}>
                    <option value="">Pick one</option>
                    {about.icp_choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </div>
                {about.questions.map((q) => (
                  <div className="fk-field" key={q.key} data-about-question={q.key}>
                    <label className="fk-label" htmlFor={`pg-q-${q.key}`}>{q.wording}{about.prefill[q.key] ? <span className="tp-mono" style={{ marginLeft: 8 }}>From your report</span> : null}</label>
                    <select id={`pg-q-${q.key}`} className="fk-input" value={answers[q.key] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [q.key]: e.target.value }))}>
                      <option value="">Pick one</option>
                      {q.answers.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
                    </select>
                  </div>
                ))}
                <div className="fk-field">
                  <label className="fk-label" htmlFor="pg-country">Country</label>
                  <select id="pg-country" className="fk-input" value={country} onChange={(e) => { setCountry(e.target.value); setCity('') }}>
                    <option value="">Pick one</option>
                    {countryChoices(about.cities).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </div>
                {country && country !== 'elsewhere' ? (
                  <div className="fk-field">
                    <label className="fk-label" htmlFor="pg-city">City</label>
                    <select id="pg-city" className="fk-input" value={city} onChange={(e) => setCity(e.target.value)}>
                      <option value="">Pick one</option>
                      {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                ) : null}
              </>
            )}
          </fieldset>
          <div className="fk-field">
            <label className="fk-label" htmlFor="pg-email">{fix ? 'Where should we send the rest of your fixes?' : 'Where should we send your full report?'}</label>
            <input id="pg-email" className="fk-input" type="email" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <button type="button" role="checkbox" aria-checked={tips} className={`fk-consent${tips ? ' on' : ''}`} onClick={() => setTips((v) => !v)}>
            <span className="fk-tick" aria-hidden="true">{tips ? '✓' : ''}</span>
            <span>Also send me tips for hosts. Optional.</span>
          </button>
          <button type="submit" className="tp-go" disabled={state === 'sending'}>
            {state === 'sending' ? 'Sending…' : 'Send my full report'}
          </button>
          {state === 'incomplete' ? <p role="alert" className="fk-error">Answer the questions above to see your report.</p> : null}
          {state === 'error' ? <p role="alert" className="fk-error">We couldn&rsquo;t send it. Check the email and try again.</p> : null}
          <p className="tp-tiny">The full report opens from the link in your email.</p>
        </form>
      )}
    </div>
  )
}
