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
  // #4847 retest P1-D: the block sits under the report's <article>, so it carries the report's own scope (.rp) and
  // section frame (.rsec: 34px sides, 16px at phone width) for the offer card's styles, and Continue is the tools'
  // one-line solid button (.tp-go), not the action bar's white .a1, which is only styled inside that bar.
  return (
    <section className="rp" data-tool-follow-on="">
      <div className="rsec" style={{ paddingTop: 0 }}>
        <Offer title="Want a hand with the next step?" body="Answer a few quick questions and we will show you what to do next. Your details are already filled in.">
          <button type="button" className="tp-go" disabled={busy} aria-busy={busy} onClick={() => void open()} style={{ whiteSpace: 'nowrap' }}>
            {busy ? 'Opening…' : 'Continue'}
          </button>
        </Offer>
        {failed ? <p role="alert" className="lede">That did not open. Try again in a moment.</p> : null}
      </div>
    </section>
  )
}
