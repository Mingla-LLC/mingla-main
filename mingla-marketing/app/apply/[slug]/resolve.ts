// #4452 §2.6 — what /apply/<slug> (and its thanks and booked pages) stands for:
// the current slug's form, a redirect from an old slug, or nothing (the 404).
// #4847 final test P0-2: a flow is also addressed by its key (lib/flows/address.ts), and the content is the
// short-lived read of the flow pages (P1-2), so switching Flows on or off reaches these pages within seconds.
// #4847 final gate 3 P3-F4-6: a form the cached content marks as moved to Flows (its switch-over is under way) is read
// again past the cache, so the page shows what the server serves now: the flow once it is in use (Send works), the
// form until then.
import { flowPagesContent, flowPagesContentNow } from '@/lib/site-pages/content'
import { resolveApplyAddress, type ApplyAddress } from '@/lib/flows/address'

export async function resolveApplySlug(slug: string): Promise<ApplyAddress> {
  return resolveApplyAddress(slug, { cached: flowPagesContent, now: flowPagesContentNow })
}
