// Issue #4847 S1.1 — the Work badge's number from a work_next_up answer:
// my items due today or overdue, capped at 99 (never the open-card total).
// Pure module; hooks/useNextUp.js and a node test read it.
export function nextUpBadgeCount(data) {
  const n = Number(data?.count);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 99) : 0;
}
