// #4339 Creators and Locals calls — Book a call with the Mingla Locals team.
// The /schedule booking flow with audience "local" (app/schedule/
// ProgramCallPage.tsx). Noindex like /schedule.

import { ProgramCallPage } from '../ProgramCallPage'
import { flowOffRequested } from '@/lib/flows/address'
import { publicNoindexMetadata } from '@/lib/search/metadata'
import { landingMono, landingSans, landingSerif } from '@/app/site-fonts'

export const metadata = publicNoindexMetadata('/schedule/locals', {
  title: 'Talk to the Mingla Locals team',
  description: 'Book 20 minutes on how the Mingla Locals monthly review works. You’ll get a calendar invite with a video link.',
})

// #4847 final test P1-2: ?flows=off shows the old page at once (the flow sends it when the server refuses it).
export default async function LocalCallPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const flowsOff = flowOffRequested(searchParams ? await searchParams : null)
  return (
    <div className={`${landingSerif.variable} ${landingSans.variable} ${landingMono.variable}`}>
      <ProgramCallPage audience="local" flowsOff={flowsOff} />
    </div>
  )
}
