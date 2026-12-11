'use client'
// #4847 S19.14 to S19.17 (SC-29) — the scheduler's questions step, before the
// time picker: what they run (when the page does not know), then the rubric's
// questions, one tap each, all on one screen. It never shows a grade or a
// score. A failed check never blocks a booking: the page's own times show.
import { useEffect, useState } from 'react'
import { BOOKING_ICPS } from '@/lib/booking-social'
import { fetchQualify, qualifyCountry, type QualifyNext, type QualifyQuestion } from '@/lib/scheduler-qualify'

export interface QualifyStepProps {
  icp: string
  onIcp: (icp: string) => void
  formSubmissionId?: string
  onDone: (next: QualifyNext, answers: Record<string, string>) => void
}

export function QualifyStep({ icp, onIcp, formSubmissionId, onDone }: QualifyStepProps) {
  const [questions, setQuestions] = useState<QualifyQuestion[] | null>(null)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const country = qualifyCountry((() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return '' } })())

  async function ask(nextAnswers: Record<string, string>) {
    if (!icp) return
    setBusy(true)
    const res = await fetchQualify({ bookingIcp: icp, answers: nextAnswers, formSubmissionId, country })
    setBusy(false)
    if (!res.ok) { onDone({ kind: 'slots' }, nextAnswers); return }
    if (res.next) { onDone(res.next, { ...res.answers, ...nextAnswers }); return }
    // Nothing left to ask and no destination: the page's own times.
    if (res.questions.length === 0) { onDone({ kind: 'slots' }, nextAnswers); return }
    setQuestions(res.questions)
  }

  useEffect(() => {
    setQuestions(null)
    if (icp) void ask({})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [icp])

  const all = !!questions && questions.every((q) => answers[q.key])
  return (
    <section className="sched-qualify" data-schedule-qualify="" aria-labelledby="qualify-title">
      <h2 className="h3" id="qualify-title">A few quick questions</h2>
      <p className="muted">So the call is the right length for you. One tap each.</p>
      {!icp && (
        <fieldset className="q-block" data-qualify-icp="">
          <legend className="h6">What do you run?</legend>
          <div className="q-chips">
            {BOOKING_ICPS.map((o) => (
              <button key={o.value} type="button" className="q-chip" aria-pressed={false} onClick={() => onIcp(o.value)}>{o.label}</button>
            ))}
          </div>
        </fieldset>
      )}
      {icp && questions === null && <p className="muted" role="status">One moment…</p>}
      {questions?.map((q) => (
        <fieldset key={q.key} className="q-block" data-qualify-question={q.key}>
          <legend className="h6">{q.wording}</legend>
          <div className="q-chips">
            {q.answers.map((a) => (
              <button key={a.key} type="button" className="q-chip" aria-pressed={answers[q.key] === a.key} data-qualify-answer={`${q.key}:${a.key}`}
                onClick={() => setAnswers((cur) => ({ ...cur, [q.key]: a.key }))}>{a.label}</button>
            ))}
          </div>
        </fieldset>
      ))}
      {questions && questions.length > 0 && (
        <button type="button" className="btn ink" data-qualify-next="" disabled={!all || busy} onClick={() => void ask(answers)}>
          {busy ? 'One moment…' : 'See times'}
        </button>
      )}
    </section>
  )
}

/** C: the walkthrough first, Start free, and a small way to talk to someone anyway (Q13). */
export function Walkthrough({ url, onTalk }: { url: string; onTalk: () => void }) {
  return (
    <section className="sched-qualify" data-schedule-walkthrough="">
      <h2 className="h3">Start with the 4-minute walkthrough</h2>
      <p className="muted">It shows how hosts sell tickets and take bookings on Mingla. You can start free today.</p>
      <div className="q-actions">
        <a className="btn ink" href={url} data-walkthrough-link="">Watch the walkthrough</a>
        <a className="btn" href="https://usemingla.com/start">Start free</a>
      </div>
      <button type="button" className="linkish" data-talk-anyway="" onClick={onTalk}>Talk to someone anyway (15 minutes)</button>
    </section>
  )
}
