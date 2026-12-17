'use client'

// #4847 retest P1-C - the flow renderer (About you, questions, Route, the booking step, hand-offs) loads as its
// own chunk. /schedule, /schedule/creators, /schedule/locals and /apply/<slug> render it only while their flow is
// served (Flows switched on, the flow in use); otherwise they show the old page. A static import put the whole
// renderer in every visit's first-load JavaScript and broke the #4339 130 kB budget (166 kB against main's 123 kB).
// Server-rendered HTML is unchanged (next/dynamic renders on the server too); only the script arrives after first
// load, as components/site-blocks/lazy-islands.tsx does for the booking calendar.
import dynamic from 'next/dynamic'

export const LazyFlowOwnPage = dynamic(() => import('@/app/apply/[slug]/flow-page').then((m) => m.FlowOwnPage))
export const LazyMovedFormClient = dynamic(() => import('@/app/apply/[slug]/moved-form-client').then((m) => m.MovedFormClient))
