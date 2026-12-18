// #4847 retest P3 — a card changed stage from its side panel (Book it for them, a demo linked), so the Work board's
// column for it is out of date. The side panel's pipeline reader is not the board's, so the panel says so here and
// the board re-reads at once (a quiet refresh, the same as after a drag), instead of on its next 60-second poll.
// Pure module, no React.
const listeners = new Set();

/** Tell every board showing this pipeline ("hosts" | "creators") to re-read. */
export function notifyBoardChanged(pipeline) {
  for (const fn of [...listeners]) {
    try { fn(pipeline); } catch (err) { console.error("[boardSignal] a listener failed", err); }
  }
}

/** Listen for changes; returns the unsubscribe. */
export function subscribeBoardChanged(fn) {
  if (typeof fn !== "function") return () => {};
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
