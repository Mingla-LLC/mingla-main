// #4847 final test P0-2 and P1-2 - one address for a flow, and where a visitor goes when a flow is not in use.
//
// A flow is addressed by its key: /apply/<flow key> (Admin's "Send a flow" link and a tool report's follow-on link,
// both with ?t=<token> and an optional ?ep=<entry point>). What that address opens, in order:
//   1. a form page slug (the form or flow's own page, or an old slug that moves to the current one), as before;
//   2. a flow served now (Flows on and the flow uses it): the flow, right here, so the token in the address is read;
//   3. a flow that lives on a coded page (/schedule, /schedule/creators, /schedule/locals) and is not served now: that
//      page, which is the old booking page while the flow is off (it needs no token), so the link never 404s;
//   4. (retest 2 P3-3) a form moved to Flows (the content marks it `moved`) whose switch-over has not reached this page yet (its flow is in use on the
//      server, which offers the link at once, but the page's content is up to 30 s old): the form itself, as it was
//      served until now, so the link never 404s while the cache catches up;
//   5. nothing (the 404).
// Pure: no fetch, no React (resolveApplyAddress is handed its two reads).
import type { PublicForm, SiteContent } from '@/lib/site-pages/model'
import { isFlowForm, type FlowFormLike } from './model'

/** The /schedule flow (made by the Flows move, M56). */
export const SCHEDULE_FLOW_KEY = 'book-a-call-website'

/** The Creators and Locals call flows (M56), shown on /schedule/creators and /schedule/locals. */
export const PROGRAM_FLOW_KEY = { creator: 'creators-call', local: 'locals-call' } as const

/** A flow whose home is a coded page, and that page. Off, the page is the old booking page. */
// The keys are written out (they equal PROGRAM_FLOW_KEY's, tested): a minified `x.local` property read looks like an
// internal host name to the #4339 built-output check.
export const FLOW_HOME_PAGES: Readonly<Record<string, string>> = Object.freeze({
  [SCHEDULE_FLOW_KEY]: '/schedule',
  'creators-call': '/schedule/creators',
  'locals-call': '/schedule/locals',
})

/** The query a page asks for when the server said the flow is not in use: the page shows its old booking page. */
export const FLOW_OFF_PARAM = 'flows'
export const FLOW_OFF_VALUE = 'off'

/** True when the address asks for the old page (the server refused the flow a moment ago). */
export function flowOffRequested(search: Record<string, string | string[] | undefined> | null | undefined): boolean {
  const v = search?.[FLOW_OFF_PARAM]
  return (Array.isArray(v) ? v[0] : v) === FLOW_OFF_VALUE
}

/** The flow with this key that is served now (Flows on and in use), or null. */
export function servedFlow(content: SiteContent, key: string): PublicForm | null {
  return Object.values(content.forms).find((f) => f.key === key && isFlowForm(f as unknown as FlowFormLike)) ?? null
}

export type ApplyAddress =
  | { form: PublicForm }
  | { redirect: string } // another /apply slug (an old slug moves to the current one)
  | { page: string } // a flow's coded home page, while the flow is not served
  | null

/** What /apply/<slug> opens. */
export function applyAddress(content: SiteContent, slug: string): ApplyAddress {
  const hit = content.form_pages[slug]
  if (hit) {
    if (hit.current_slug && hit.current_slug !== slug) return { redirect: hit.current_slug }
    const form = content.forms[hit.form_id]
    return form ? { form } : null
  }
  const flow = servedFlow(content, slug)
  if (flow) return { form: flow }
  const home = FLOW_HOME_PAGES[slug]
  if (home) return { page: home }
  const form = Object.values(content.forms).find((f) => f.key === slug && f.moved === true)
  return form ? { form } : null
}

/**
 * #4847 final gate 3 P3-F4-6: an address that opened a form the content marks as moved to Flows (step 4 above, or its
 * own slug): its switch-over may be under way, so the page reads the content again past the cache before it renders.
 */
export function inSwitchOver(a: ApplyAddress): boolean {
  return a !== null && 'form' in a && a.form.moved === true && !isFlowForm(a.form as unknown as FlowFormLike)
}

/**
 * What /apply/<slug> opens, read through the short cache and, only for a form in its switch-over, once more past it:
 * the flow when the server serves it now (Send works), else what the cache said.
 */
export async function resolveApplyAddress(slug: string, read: { cached: () => Promise<SiteContent>; now: () => Promise<SiteContent | null> }): Promise<ApplyAddress> {
  const cached = applyAddress(await read.cached(), slug)
  if (!inSwitchOver(cached)) return cached
  const now = await read.now()
  return now ? applyAddress(now, slug) ?? cached : cached
}

/**
 * Where a visitor goes when the server says this flow is not in use (Flows was switched off after the page was made):
 * the flow's coded home with its old booking page asked for, or null when the flow has no old page.
 */
export function flowClosedFallback(flowKey: string): string | null {
  const home = FLOW_HOME_PAGES[flowKey]
  return home ? `${home}?${FLOW_OFF_PARAM}=${FLOW_OFF_VALUE}` : null
}
