// #4339 Creators and Locals calls (Seth approved, 9 Nov) — the server half of
// /schedule/creators and /schedule/locals: "Your city" is every live Mingla
// city, read at request time (lib/schedule-cities.ts liveCityOptions).
//
// The booking itself is the /schedule flow (app/schedule/ScheduleClient.tsx)
// with its `audience` prop; the page is noindex like /schedule.

import { Suspense } from 'react'
import { connection } from 'next/server'
import { LazyScheduleClient as ScheduleClient } from '@/components/site-blocks/lazy-islands'
import { SitePage } from '@/components/site/site-page'
import type { ProgramAudience } from '@/lib/booking-social'
import { liveCityOptions } from '@/lib/schedule-cities'
import { PROGRAM_CALL_COPY } from '@/lib/program-call-copy'
import { flowPagesContent } from '@/lib/site-pages/content'
import { LazyFlowOwnPage as FlowOwnPage } from '@/components/flows/lazy'
import { type FlowFormLike } from '@/lib/flows/model'
import { PROGRAM_FLOW_KEY, servedFlow } from '@/lib/flows/address'

/**
 * #4847 S6: the flow switch for the program calls. While the flow with PROGRAM_FLOW_KEY[audience] is served, the page
 * renders it. Final test P1-2: read from the short-lived flow pages content; `flowsOff` (?flows=off, sent by the flow
 * when the server says it is no longer in use) shows the old page at once.
 */
const PROGRAM_TERMS: Record<ProgramAudience, { href: string; label: string }> = {
  creator: { href: '/creator-agreement', label: 'Creator terms' },
  local: { href: '/local-agreement', label: 'Local agreement' },
}

export async function ProgramCallPage({ audience, flowsOff = false }: { audience: ProgramAudience; flowsOff?: boolean }) {
  // Request time, never the build: the live list is the database's.
  await connection()
  const cities = await liveCityOptions()
  const flowForm = flowsOff ? null : servedFlow(await flowPagesContent(), PROGRAM_FLOW_KEY[audience])
  if (flowForm) {
    return (
      <SitePage surface="explorer">
        {/* #4847 final gate 3 P1-F4-2: the booking step asks the city from the same live list as the old page. */}
        <FlowOwnPage form={flowForm as unknown as FlowFormLike} media={null} terms={PROGRAM_TERMS[audience]} cities={cities} />
      </SitePage>
    )
  }
  // The brand faces are applied by each route's page (#3548: a page owns its font emission).
  return (
    <SitePage surface="explorer">
      <Suspense fallback={<ProgramCallSkeleton audience={audience} />}>
        <ScheduleClient audience={audience} schedulerKey={audience === 'creator' ? 'creator-call' : 'local-call'} cities={cities} copy={PROGRAM_CALL_COPY[audience]} />
      </Suspense>
    </SitePage>
  )
}

function ProgramCallSkeleton({ audience }: { audience: ProgramAudience }) {
  return (
    <section className="sec dark sched-sec">
      <div className="wrap sched">
        <div>
          <h1 className="sched-title">
            Talk to the <em>{audience === 'creator' ? 'Creators team.' : 'Locals team.'}</em>
          </h1>
        </div>
        <div className="panel">
          <div className="sched-state" role="status">
            <span className="spin" aria-hidden="true" />
            <p className="muted">Loading…</p>
          </div>
        </div>
      </div>
    </section>
  )
}
