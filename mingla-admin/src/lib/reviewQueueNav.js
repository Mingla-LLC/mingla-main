// #4847 (Seth, 16 Dec): moving through Work › Review without closing the card panel.
//
// Work › Review publishes the list it shows (in its order, for its batch, filters and page) here; a card opened
// from that list reads it to show "‹ Previous · Reviewing 3 of 25 · Next ›" and, after Confirm, to open the next
// card that still needs review in the same panel. The order only resets when the list's key (batch, filters,
// page) changes: a refresh after a review keeps a reviewed card in its place (marked reviewed) so Previous still
// reaches it, and adds any new rows at the end.
import { useSyncExternalStore } from "react";

const EMPTY = { key: "", rows: [], page: 0, pages: 1, label: "", open: null, nextPage: null };
let state = EMPTY;
const listeners = new Set();
const emit = (next) => { state = next; for (const l of listeners) l(); };

/** Merge a fresh page of rows into the order already shown (same key), or start again (new key). */
export function mergeQueue(prev, key, fresh) {
  const incoming = (fresh || []).map((r) => ({ id: r.record_id, pipeline: r.pipeline, name: r.name || "", reviewed: r.review_state === "reviewed" }));
  if (!prev || prev.key !== key) return incoming;
  const byId = new Map(incoming.map((r) => [r.id, r]));
  const kept = prev.rows.map((r) => {
    const n = byId.get(r.id);
    return n ? { ...n, reviewed: n.reviewed || r.reviewed } : { ...r, reviewed: true };
  });
  const seen = new Set(kept.map((r) => r.id));
  return [...kept, ...incoming.filter((r) => !seen.has(r.id))];
}

/** The card a step away from `id` (delta -1 or +1), or null at either end or when `id` is not in the list. */
export function queueStep(rows, id, delta) {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0) return null;
  return rows[at + delta] || null;
}

/** After `id` is reviewed: the next card still needing review after it, else the first one before it, else null. */
export function nextToReview(rows, id) {
  const at = rows.findIndex((r) => r.id === id);
  const after = rows.slice(at + 1).find((r) => !r.reviewed && r.id !== id);
  return after || rows.slice(0, Math.max(at, 0)).find((r) => !r.reviewed && r.id !== id) || null;
}

export const reviewQueue = {
  get state() { return state; },
  /** Work › Review: publish what the list shows. `open(row, fromId)` opens a row in place of the card `fromId`. */
  publish({ key, rows, page = 0, pages = 1, label = "", open = null, nextPage = null }) {
    emit({ key, rows: mergeQueue(state, key, rows), page, pages, label, open, nextPage });
  },
  markReviewed(id, reviewed = true) {
    if (!state.rows.some((r) => r.id === id)) return;
    emit({ ...state, rows: state.rows.map((r) => (r.id === id ? { ...r, reviewed } : r)) });
  },
  clear() { emit(EMPTY); },
};

const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
export function useReviewQueue() {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
