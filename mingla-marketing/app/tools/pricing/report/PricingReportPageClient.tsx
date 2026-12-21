'use client'
// ISSUE-1006 — fetches the token-verified full pricing audit and renders it ungated.

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { fetchPricingReport, type PricingReport } from '@/lib/growth-tools-submit'
import { PricingReportView } from '../PricingReportView'
import { ReportLinkInvalid, ReportLoading } from '../../_template/ReportShell'
import { ToolFollowOn } from '../../_template/ToolFollowOn'
import { ReportAboutStep } from '../../_template/ReportAboutStep'

type State =
  | { phase: 'loading' }
  | { phase: 'ready'; report: PricingReport; runId: string }
  | { phase: 'error' }
  // #4847 M60 (G-3): the server holds the full report until "About your business" is saved.
  | { phase: 'about' }

export function PricingReportPageClient() {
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
    fetchPricingReport(id, token).then((res) => {
      if (!alive) return
      setState(res.ok ? { phase: 'ready', report: res.report, runId: id } : res.error === 'about_required' ? { phase: 'about' } : { phase: 'error' })
    })
    return () => {
      alive = false
    }
  }, [id, token, reload])

  if (state.phase === 'loading') return <ReportLoading what="audit" />
  if (state.phase === 'about') return <ReportAboutStep runId={id} token={token} onDone={() => { setState({ phase: 'loading' }); setReload((n) => n + 1) }} />
  if (state.phase === 'error') {
    return <ReportLinkInvalid tool="experiences" back="Back to the audit" body="Audit links are private and can expire. Run the audit again to get a fresh one emailed to you." />
  }

  return (
    <>
      <PricingReportView report={state.report} runId={state.runId} />
      {/* #4847 S10: the tool's follow-on flow, when one is offered. */}
      <ToolFollowOn tool="experiences" runId={state.runId} token={token} />
    </>
  )
}
