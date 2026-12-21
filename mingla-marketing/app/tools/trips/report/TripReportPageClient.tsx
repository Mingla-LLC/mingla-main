'use client'
// ISSUE-1005 — fetches the token-verified full trip report and renders it ungated.

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { fetchTripReport, type TripReport } from '@/lib/growth-tools-submit'
import { TripReportView } from '../TripReportView'
import { ReportLinkInvalid, ReportLoading } from '../../_template/ReportShell'
import { ToolFollowOn } from '../../_template/ToolFollowOn'
import { ReportAboutStep } from '../../_template/ReportAboutStep'

type State =
  | { phase: 'loading' }
  | { phase: 'ready'; report: TripReport; runId: string }
  | { phase: 'error' }
  // #4847 M60 (G-3): the server holds the full report until "About your business" is saved.
  | { phase: 'about' }

export function TripReportPageClient() {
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
    fetchTripReport(id, token).then((res) => {
      if (!alive) return
      setState(res.ok ? { phase: 'ready', report: res.report, runId: id } : res.error === 'about_required' ? { phase: 'about' } : { phase: 'error' })
    })
    return () => {
      alive = false
    }
  }, [id, token, reload])

  if (state.phase === 'loading') return <ReportLoading what="quote" />
  if (state.phase === 'about') return <ReportAboutStep runId={id} token={token} onDone={() => { setState({ phase: 'loading' }); setReload((n) => n + 1) }} />
  if (state.phase === 'error') {
    return <ReportLinkInvalid tool="trips" back="Back to the quoter" body="Quote links are private and can expire. Run the quoter again to get a fresh quote emailed to you." />
  }

  return (
    <>
      <TripReportView report={state.report} runId={state.runId} />
      {/* #4847 S10: the tool's follow-on flow, when one is offered. */}
      <ToolFollowOn tool="trips" runId={state.runId} token={token} />
    </>
  )
}
