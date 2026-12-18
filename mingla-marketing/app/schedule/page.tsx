// #1086 — standalone scheduling page at the top-level /schedule. Any lead funnel
// (grader report, homepage CTA, cold email, ad) points here to book a Mingla
// call. Reads ?venue / ?report_url / ?source (+ optional name/email prefill) on
// the client; the day → time → details → confirm flow is a client state machine.
//
// #4339 phase 3 — redesigned in the approved design (VIEWS.schedule): the site
// nav (Host surface), the dark booking section and the canonical footer, with
// the brand faces route-scoped here (#3548). `?icp=<slug>` from a Host landing
// page preselects "What do you run?".
// #4636: the booking section is the registry block `scheduler`.

import { SitePage } from '@/components/site/site-page'
import { Spot } from '@/components/site-blocks/spot'
import { SchedulerBlock } from '@/components/site-blocks/sections/scheduler-block'
import { publicNoindexMetadata } from '@/lib/search/metadata'
import { landingMono, landingSans, landingSerif } from '@/app/site-fonts'
import { flowPagesContent } from '@/lib/site-pages/content'
import { LazyFlowOwnPage as FlowOwnPage } from '@/components/flows/lazy'
import { type FlowFormLike } from '@/lib/flows/model'
import { SCHEDULE_FLOW_KEY, flowOffRequested, servedFlow } from '@/lib/flows/address'

/**
 * #4847 S3: the flow switch. While the /schedule flow (SCHEDULE_FLOW_KEY) is served, /schedule renders it
 * (About you, questions, Route on the server, the scheduler for grade A, a real page for B and C). Otherwise the
 * page below is exactly what it was.
 * #4847 final test P1-2: the switch is read from the short-lived flow pages content (seconds, not until the next
 * publish), and ?flows=off (sent by the flow when the server says it is no longer in use) shows the page below at once.
 */

export const metadata = publicNoindexMetadata('/schedule', {
  title: 'Book a call with Mingla',
  description: 'Grab 20 minutes with Mingla — pick a day and time that works for you.',
})

export const dynamic = 'force-dynamic'

export default async function SchedulePage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const flowForm = flowOffRequested(searchParams ? await searchParams : null) ? null : servedFlow(await flowPagesContent(), SCHEDULE_FLOW_KEY)
  if (flowForm) {
    return (
      <div className={`${landingSerif.variable} ${landingSans.variable} ${landingMono.variable}`}>
        <SitePage surface="host">
          <FlowOwnPage form={flowForm as unknown as FlowFormLike} media={null} terms={{ href: '/organiser-terms', label: 'Organiser terms' }} />
          <Spot page="schedule" id="before-footer" />
        </SitePage>
      </div>
    )
  }
  return (
    <div className={`${landingSerif.variable} ${landingSans.variable} ${landingMono.variable}`}>
      <SitePage surface="host">
        <SchedulerBlock />
        <Spot page="schedule" id="before-footer" />
      </SitePage>
    </div>
  )
}
