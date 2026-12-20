'use client'

// #4847 M60 (G-3): the report link asks "About your business" before the full report when the tool page sent no
// About (a page opened before the M60 deploy). The server answers about_required until tool_about_save accepts it,
// then returns the report; the graded card is made then (card_make_graded). Nothing of the report is in the page
// until the server sends it.
import { useState } from 'react'
import { fetchReportAbout, saveReportAbout } from '@/lib/growth-tools-submit'
import { AboutFieldset, useToolAbout } from './AboutFields'

export function ReportAboutStep({ runId, token, onDone }: { runId: string; token: string; onDone: () => void }) {
  const about = useToolAbout((nextIcp) => fetchReportAbout(runId, token, nextIcp), `${runId}:${token}`)
  const [state, setState] = useState<'idle' | 'saving' | 'incomplete' | 'error'>('idle')
  return (
    // The report page sits outside the tool page's .tp scope, so the step carries it: the --tp-* tokens (the filled
    // "Show my full report" button reads --tp-ink) and the paper background.
    <div className="tp" data-report-about-scope="" style={{ background: 'transparent', paddingTop: 24 }}>
    <div className="tp-card" data-report-about="" style={{ maxWidth: 560, margin: '0 auto' }}>
      <h2>One step <em>before your report.</em></h2>
      <form style={{ display: 'grid', gap: 14 }} onSubmit={async (e) => {
        e.preventDefault()
        if (about.missing.length > 0) { setState('incomplete'); return }
        setState('saving')
        const r = await saveReportAbout(runId, token, about.value)
        if (r.ok) { onDone(); return }
        setState(r.missing.length > 0 ? 'incomplete' : 'error')
      }}>
        <AboutFieldset s={about} idPrefix="ra" />
        <button type="submit" className="tp-go" disabled={state === 'saving'}>
          {state === 'saving' ? 'Opening…' : 'Show my full report'}
        </button>
        {state === 'incomplete' ? <p role="alert" className="fk-error">Answer the questions above to see your report.</p> : null}
        {state === 'error' ? <p role="alert" className="fk-error">We couldn&rsquo;t save that. Try again.</p> : null}
      </form>
    </div>
    </div>
  )
}
