// Issue #4847 P9 (Seth 11 Dec) — the Work filter row never wraps: the controls
// that fit are drawn in order and the rest fold behind one "Filters" button.
// Pure: widths in, how many fit out.

/**
 * `widths`: each control's width, in order. `room`: the row's width. `more`:
 * the Filters button's width (needed only when something folds). `gap`: the
 * space between controls. Returns how many leading controls to draw.
 */
export function fitCount(widths, room, more, gap = 6) {
  const list = Array.isArray(widths) ? widths.map((w) => Math.max(0, Number(w) || 0)) : [];
  const width = Math.max(0, Number(room) || 0);
  const total = list.reduce((sum, w, i) => sum + w + (i ? gap : 0), 0);
  if (total <= width) return list.length;
  const budget = width - (Math.max(0, Number(more) || 0) + gap);
  let used = 0;
  let n = 0;
  for (const w of list) {
    const next = used + (n ? gap : 0) + w;
    if (next > budget) break;
    used = next;
    n += 1;
  }
  return n;
}
