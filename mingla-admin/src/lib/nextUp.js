// Issue #4847 S1.1 — the Work badge's number from a work_next_up answer:
// my items due today or overdue, capped at 99 (never the open-card total).
// Pure module; hooks/useNextUp.js and a node test read it.
export function nextUpBadgeCount(data) {
  const n = Number(data?.count);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 99) : 0;
}

/** "12 min" up to an hour; past 60 minutes, whole hours ("6 h", never "368 min"). */
export function durationWords(minutes) {
  const m = Math.abs(Math.round(Number(minutes) || 0));
  return m <= 60 ? `${m} min` : `${Math.floor(m / 60)} h`;
}

/** S32.4: "Call by 10:15 · 12 min left", "Call by 10:15 · 6 h late". */
export function callByWords(due, now) {
  if (!due) return "";
  const t = new Date(due).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.round((t - now) / 60000);
  const at = new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return mins >= 0 ? `Call by ${at} · ${durationWords(mins)} left` : `Call by ${at} · ${durationWords(mins)} late`;
}
