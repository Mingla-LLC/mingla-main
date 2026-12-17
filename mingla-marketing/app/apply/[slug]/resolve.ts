// #4452 §2.6 — what /apply/<slug> (and its thanks and booked pages) stands for:
// the current slug's form, a redirect from an old slug, or nothing (the 404).
// #4847 final test P0-2: a flow is also addressed by its key (lib/flows/address.ts), and the content is the
// short-lived read of the flow pages (P1-2), so switching Flows on or off reaches these pages within seconds.
// #4847 final gate 4 P2-F5-1: a plain visit reads only that cached content. Only a moved form's page reopened with
// ?switched=1 (its Send was refused because its flow is in use now) reads that one form now (movedFormNow: one row,
// shared for a few seconds), so the page shows the flow and Send works.
import { flowPagesContent, movedFormNow } from '@/lib/site-pages/content'
import { resolveApplyAddress, switchedRequested, type ApplyAddress } from '@/lib/flows/address'

type Search = Record<string, string | string[] | undefined>

export async function resolveApplySlug(slug: string, search?: Search | null): Promise<ApplyAddress> {
  return resolveApplyAddress(slug, { cached: flowPagesContent, now: movedFormNow }, switchedRequested(search))
}
