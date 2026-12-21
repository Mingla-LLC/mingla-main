'use client'
// ISSUE-1004 — fetches the token-verified full event report and renders it ungated.

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { fetchEventReport, type EventReport } from '@/lib/growth-tools-submit'
import { EventReportView } from '../EventReportView'
import { ReportLinkInvalid, ReportLoading } from '../../_template/ReportShell'
import { ToolFollowOn } from '../../_template/ToolFollowOn'
import { ReportAboutStep } from '../../_template/ReportAboutStep'

type State =
  | { phase: 'loading' }
  | { phase: 'ready'; report: EventReport; runId: string }
  | { phase: 'error' }
  // #4847 M60 (G-3): the server holds the full report until "About your business" is saved.
  | { phase: 'about' }

export function EventReportPageClient() {
  const params = useSearchParams()
  const id = params.get('id') ?? ''
  const token = params.get('t') ?? ''
  const [state, setState] = useState<State>({ phase: 'loading' })
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    if (!id || !token) {
      setState({ phase: 'error' })
      return
    }
    fetchEventReport(id, token).then((res) => {
      if (!alive) return
      setState(res.ok ? { phase: 'ready', report: res.report, runId: id } : res.error === 'about_required' ? { phase: 'about' } : { phase: 'error' })
    })
    return () => {
      alive = false
    }
  }, [id, token, reload])

  if (state.phase === 'loading') return <ReportLoading what="forecast" />
  if (state.phase === 'about') return <ReportAboutStep runId={id} token={token} onDone={() => { setState({ phase: 'loading' }); setReload((n) => n + 1) }} />
  if (state.phase === 'error') {
    return <ReportLinkInvalid tool="events" back="Back to the predictor" body="Report links are private and can expire. Run the predictor again to get a fresh report emailed to you." />
  }

  return (
    <>
      <EventReportView report={state.report} runId={state.runId} />
      {/* #4847 S10: the tool's follow-on flow, when one is offered. */}
      <ToolFollowOn tool="events" runId={state.runId} token={token} />
    </>
  )
}
