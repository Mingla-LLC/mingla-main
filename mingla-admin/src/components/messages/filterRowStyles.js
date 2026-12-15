// Issue #4847 — the inbox filter row the WhatsApp and Email lists share: one segmented control, then chips, always on
// ONE line. Tight padding keeps it inside a ~280px list column; if it still does not fit, the row scrolls sideways
// with no visible scrollbar (globals.css .admin-control-scroll). It never wraps, and every button stays one line.
// The row's small vertical padding leaves room for the focus ring, which overflow would otherwise clip.
import { FOCUS } from "../work/WorkKit";

export const FILTER_ROW = "admin-control-scroll -mx-0.5 flex flex-nowrap items-center gap-1 overflow-x-auto px-0.5 py-1";
export const FILTER_SEGMENT = "flex shrink-0 rounded-lg border-[1.5px] border-[var(--a-rule)] p-0.5";

export function filterSegmentClass(on) {
  return `inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] font-semibold ${on ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-text2)]"} ${FOCUS}`;
}

export function filterChipClass(on) {
  return `min-h-8 shrink-0 whitespace-nowrap rounded-full border px-2 text-[12px] font-semibold ${on ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)]"} ${FOCUS}`;
}
