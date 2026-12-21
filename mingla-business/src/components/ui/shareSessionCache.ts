/**
 * #4969 — what the share sheet already prepared this session, so reopening the
 * same item shows its short link and poster on the first frame with no network
 * call. In memory only: cleared on a JS reload. A failed prepare is never
 * stored (only `rememberPreparedShare` is called, on success).
 */
import type { PreparedBusinessShare } from "../../services/contentShareAdapter";

export interface PreparedShareEntry {
  prepared: PreparedBusinessShare;
  preview: { facts: string; kind: string; status: string };
  preparedAt: number;
}

const entries = new Map<string, PreparedShareEntry>();

export function shareSessionKey(kind: string, url: string): string {
  return `${kind}:${url}`;
}

export function recallPreparedShare(kind: string, url: string): PreparedShareEntry | null {
  return entries.get(shareSessionKey(kind, url)) ?? null;
}

export function rememberPreparedShare(kind: string, url: string, entry: PreparedShareEntry): void {
  entries.set(shareSessionKey(kind, url), entry);
}

/** Test seam: the cache has no other reason to be emptied. */
export function clearPreparedShares(): void {
  entries.clear();
}
