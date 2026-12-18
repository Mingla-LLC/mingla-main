'use client'

// #4847 retest P1-C - the flow renderer (About you, questions, Route, the booking step, hand-offs) loads as its
// own chunk. /schedule, /schedule/creators, /schedule/locals and /apply/<slug> render it only while their flow is
// served (Flows switched on, the flow in use); otherwise they show the old page. A static import put the whole
// renderer in every visit's first-load JavaScript and broke the #4339 130 kB budget (166 kB against main's 123 kB).
// Server-rendered HTML is unchanged (next/dynamic renders on the server too); only the script arrives after first
// load, as components/site-blocks/lazy-islands.tsx does for the booking calendar.
//
// #4847 retest 2 P3-4: while the chunk is on its way, a tap on Continue is held (lib/flows/early-submit.ts): no
// reload, nothing typed is lost, and the form continues as soon as its code mounts.
import dynamic from 'next/dynamic'
import { useEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { EARLY_SUBMIT_BOOT_SCRIPT, holdEarlySubmits } from '@/lib/flows/early-submit'

const FlowOwnPageChunk = dynamic(() => import('@/app/apply/[slug]/flow-page').then((m) => m.FlowOwnPage))
const MovedFormClientChunk = dynamic(() => import('@/app/apply/[slug]/moved-form-client').then((m) => m.MovedFormClient))

function HoldEarlySubmits({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    return holdEarlySubmits(window, { contains: (n) => n instanceof Node && el.contains(n) })
  }, [])
  // #4847 final gate 3 P3-F4-5: the boot script is in the server HTML, so a tap is held before any code arrives (the
  // effect above only takes over once React runs). The browser runs it once; React never re-runs an inline script.
  return (
    <div ref={ref} data-flow-lazy="" style={{ display: 'contents' }}>
      <script dangerouslySetInnerHTML={{ __html: EARLY_SUBMIT_BOOT_SCRIPT }} suppressHydrationWarning />
      {children}
    </div>
  )
}

export function LazyFlowOwnPage(props: ComponentProps<typeof FlowOwnPageChunk>) {
  return <HoldEarlySubmits><FlowOwnPageChunk {...props} /></HoldEarlySubmits>
}

export function LazyMovedFormClient(props: ComponentProps<typeof MovedFormClientChunk>) {
  return <HoldEarlySubmits><MovedFormClientChunk {...props} /></HoldEarlySubmits>
}
