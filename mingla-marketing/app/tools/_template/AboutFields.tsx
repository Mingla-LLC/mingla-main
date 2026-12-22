'use client'

// #4847 M60 (G-3): "About your business", shared by the tool page's gate (app/tools/_preview/PreviewGate.tsx, before
// the email) and the full-report page (ReportAboutStep, when the email came from a page without it). The host type
// (pre-selected), only the questions the tool did not answer (its pre-fills show as "From your report") and the city.
// "Somewhere else" still unlocks the report. The server checks it again (tool_about_save).
import { useEffect, useMemo, useState } from 'react'
// The fields' own styles (the tool tokens and the form fields), so every page that shows them draws them the same.
import './tools.css'
import '@/components/forms/forms.css'
import type { GrowthToolsError } from '@/lib/growth-tools-transport'
import type { ToolAbout, ToolAboutAnswers } from '@/lib/growth-tools-submit'

export type AboutLoader = (icp?: string) => Promise<{ ok: true; about: ToolAbout } | { ok: false; error: GrowthToolsError }>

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

/** The About step's state, loaded with `loader` (the gate by run id, or the report by its emailed token). */
export function useToolAbout(loader: AboutLoader, key: string) {
  const [about, setAbout] = useState<ToolAbout | null>(null)
  const [error, setError] = useState(false)
  const [icp, setIcp] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [country, setCountry] = useState('')
  const [city, setCity] = useState('')
  const load = (nextIcp?: string) => {
    setError(false)
    void loader(nextIcp).then((r) => {
      if (!r.ok) { setError(true); return }
      setAbout(r.about)
      setIcp(r.about.icp ?? '')
      setAnswers(r.about.prefill ?? {})
      if (!nextIcp) {
        setCountry(r.about.city ? (r.about.cities.find((c) => c.id === r.about.city)?.country ?? '') : (r.about.country ?? ''))
        setCity(r.about.city ?? '')
      }
    })
  }
  useEffect(() => { load() }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const missing = useMemo(() => aboutMissing(about, icp, answers, country, city), [about, icp, answers, country, city])
  /** The answers as the server takes them (region_id null = "Somewhere else"). */
  const value: ToolAboutAnswers = {
    icp, answers, country: country && country !== 'elsewhere' ? country : null, region_id: country === 'elsewhere' ? null : city || null,
  }
  return { about, error, icp, setIcp, answers, setAnswers, country, setCountry, city, setCity, load, missing, value }
}

export type ToolAboutState = ReturnType<typeof useToolAbout>

export function AboutFieldset({ s, idPrefix }: { s: ToolAboutState; idPrefix: string }) {
  const cities = (s.about?.cities ?? []).filter((c) => c.country === s.country)
  return (
    <fieldset data-tool-about="" style={{ display: 'grid', gap: 12, border: 0, padding: 0, margin: 0 }}>
      <legend className="tp-mono" style={{ marginBottom: 4 }}>About your business</legend>
      <p className="fk-help" style={{ margin: 0 }}>Three quick answers and your full report is yours.</p>
      {s.error ? (
        <p role="alert" className="fk-error">We couldn&rsquo;t load these questions. <button type="button" className="tp-link" onClick={() => s.load()}>Try again</button></p>
      ) : !s.about ? (
        <p className="fk-help" aria-busy="true">Loading…</p>
      ) : (
        <>
          <div className="fk-field">
            <label className="fk-label" htmlFor={`${idPrefix}-icp`}>What do you run?</label>
            <select id={`${idPrefix}-icp`} className="fk-input" value={s.icp} onChange={(e) => { s.setIcp(e.target.value); s.load(e.target.value) }}>
              <option value="">Pick one</option>
              {s.about.icp_choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </div>
          {s.about.questions.map((q) => (
            <div className="fk-field" key={q.key} data-about-question={q.key}>
              <label className="fk-label" htmlFor={`${idPrefix}-q-${q.key}`}>{q.wording}{s.about?.prefill[q.key] ? <span className="tp-mono" style={{ marginLeft: 8 }}>From your report</span> : null}</label>
              <select id={`${idPrefix}-q-${q.key}`} className="fk-input" value={s.answers[q.key] ?? ''} onChange={(e) => s.setAnswers((a) => ({ ...a, [q.key]: e.target.value }))}>
                <option value="">Pick one</option>
                {q.answers.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
              </select>
            </div>
          ))}
          <div className="fk-field">
            <label className="fk-label" htmlFor={`${idPrefix}-country`}>Country</label>
            <select id={`${idPrefix}-country`} className="fk-input" value={s.country} onChange={(e) => { s.setCountry(e.target.value); s.setCity('') }}>
              <option value="">Pick one</option>
              {countryChoices(s.about.cities).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          {s.country && s.country !== 'elsewhere' ? (
            <div className="fk-field">
              <label className="fk-label" htmlFor={`${idPrefix}-city`}>City</label>
              <select id={`${idPrefix}-city`} className="fk-input" value={s.city} onChange={(e) => s.setCity(e.target.value)}>
                <option value="">Pick one</option>
                {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          ) : null}
        </>
      )}
    </fieldset>
  )
}
