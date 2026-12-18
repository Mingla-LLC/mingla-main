'use client'
// #4847 U10: the qualifier block on a form. The public form data carries each ICP's live rubric questions (wording,
// answer keys and labels; never points or a grade). Ask mode asks "What do you run?" first; fixed mode has one ICP.
// The page sends {icp, answers} (fixed: {answers}); the server scores them against the rubric. One tap per answer,
// the same answer cards as a single choice, arrow keys move within a question.
import { useState } from 'react'
import type { FormField } from '@/lib/forms/contract'

export interface QualifierChoice {
  icp: string
  label: string
  questions: Array<{ key: string; wording: string; answers: Array<{ key: string; label: string }> }>
}
export type QualifierFormField = FormField & { qualifier?: { choices?: QualifierChoice[] } }
export interface QualifierValue { icp?: string | null; answers?: Record<string, string> }

export function CardChoices({ id, labelledBy, options, value, onPick, testKey }: {
  id?: string; labelledBy: string; options: Array<{ key: string; label: string }>; value: string | null; onPick: (key: string) => void; testKey: string
}) {
  return (
    <div className="fk-cards" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map((o, i) => (
        <button
          key={o.key}
          id={i === 0 ? id : undefined}
          type="button"
          role="radio"
          aria-checked={value === o.key}
          className={value === o.key ? 'on' : undefined}
          data-qualifier-answer={`${testKey}:${o.key}`}
          onClick={() => onPick(o.key)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); onPick(options[(i + 1) % options.length].key) }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); onPick(options[(i - 1 + options.length) % options.length].key) }
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function QualifierBlock({ id, fieldKey, choices, fixed, fixedIcp, initial, onChange }: {
  id: string; fieldKey: string; choices: QualifierChoice[]; fixed: boolean; fixedIcp: string | null; initial?: QualifierValue
  onChange: (value: QualifierValue) => void
}) {
  const [icp, setIcp] = useState<string | null>(() => (fixed ? fixedIcp : initial?.icp ?? (choices.length === 1 ? choices[0].icp : null)))
  const [ans, setAns] = useState<Record<string, string>>(() => initial?.answers ?? {})
  const send = (nextIcp: string | null, nextAns: Record<string, string>) => onChange(fixed ? { answers: nextAns } : { icp: nextIcp, answers: nextAns })
  const chosen = choices.find((c) => c.icp === icp) ?? null
  if (choices.length === 0) return <p className="fk-help" id={id}>These questions are not ready yet.</p>
  const asking = !fixed && choices.length > 1
  return (
    <div className="fk-qualifier" data-qualifier={fieldKey}>
      {asking ? (
        <div className="fk-q">
          <p className="fk-label" id={`${id}-icp`}>What do you run?</p>
          <CardChoices id={id} labelledBy={`${id}-icp`} testKey="icp" options={choices.map((c) => ({ key: c.icp, label: c.label }))} value={icp}
            onPick={(k) => { setIcp(k); setAns({}); send(k, {}) }} />
        </div>
      ) : null}
      {chosen?.questions.map((q, n) => (
        <div className="fk-q" key={q.key} data-question={q.key}>
          <p className="fk-label" id={`${id}-${q.key}`}>{q.wording}</p>
          <CardChoices id={!asking && n === 0 ? id : undefined} labelledBy={`${id}-${q.key}`} testKey={q.key} options={q.answers}
            value={ans[q.key] ?? null} onPick={(k) => { const next = { ...ans, [q.key]: k }; setAns(next); send(icp, next) }} />
        </div>
      ))}
    </div>
  )
}
