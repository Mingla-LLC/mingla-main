// #4452 §2.6 — what /apply/<slug> (and its thanks and booked pages) stands for:
// the current slug's form, a redirect from an old slug, or nothing (the 404).
// #4847 final test P0-2: a flow is also addressed by its key (lib/flows/address.ts), and the content is the
// short-lived read of the flow pages (P1-2), so switching Flows on or off reaches these pages within seconds.
import { flowPagesContent } from '@/lib/site-pages/content'
import { applyAddress, type ApplyAddress } from '@/lib/flows/address'

export async function resolveApplySlug(slug: string): Promise<ApplyAddress> {
  return applyAddress(await flowPagesContent(), slug)
}
