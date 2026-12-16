'use client'

// #4847 S10: after a free-tool report, the follow-on flow the tool names in Admin (Flows › Where it shows). Shown only
// when the server offers one (Flows on, the flow live, the person's card not marked Do not contact). The button makes
// the card's link at the moment it is pressed, so About you opens prefilled and masked, with "Not you?".

import { useEffect, useState } from 'react'
import { captureMarketing } from '@/components/marketing/marketing-capture'
import { fetchToolFollowOn } from '@/lib/growth-tools-submit'
import { Offer, type ReportTool } from './ReportShell'

export function ToolFollowOn({ tool, runId, token }: { tool: ReportTool; runId: string; token: string }) {
  const [available, setAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    if (!runId || !token) return
    fetchToolFollowOn(runId, token, false).then((r) => { if (alive) setAvailable(r.available) })
    return () => { alive = false }
  }, [runId, token])

  if (!available) return null
  const open = async () => {
    setBusy(true)
    setFailed(false)
    const r = await fetchToolFollowOn(runId, token, true)
    if (r.url) {
      captureMarketing('tool_follow_on_click', { tool, run_id: runId })
      window.location.assign(r.url)
      return
    }
    setBusy(false)
    setFailed(true)
  }
  return (
    <div data-tool-follow-on="">
      <Offer title="Want a hand with the next step?" body="Answer a few quick questions and we will show you what to do next. Your details are already filled in.">
        <button type="button" className="a1" disabled={busy} aria-busy={busy} onClick={() => void open()} style={{ whiteSpace: 'nowrap' }}>
          {busy ? 'Opening…' : 'Continue'}
        </button>
      </Offer>
      {failed ? <p role="alert" className="text-sm text-text-muted">That did not open. Try again in a moment.</p> : null}
    </div>
  )
}
