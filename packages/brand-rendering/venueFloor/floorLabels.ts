/**
 * #3729 — label layout for the one floor renderer (label style A), as pure data.
 *
 * Style A: the table's name sits inside the table when it fits; otherwise a
 * pill carrying the name (and the state word) is placed beside the table on a
 * thin leader line. The seat badge sits on a corner of the table.
 *
 * Placement is HARD-constrained (a candidate that breaks a rule is never
 * drawn, whatever it would cost):
 *  - a pill never touches another pill, a seat badge, a marker or any table's
 *    body, and stays inside the map;
 *  - a pill reads as its own table's: its centre is nearer its own table
 *    than any other, or a leader line ties it to its table and it keeps
 *    8 px clear of every other table;
 *  - a leader line never crosses another table's body, a pill, a seat badge or
 *    a marker, and stays inside the map (both ends are inside it);
 *  - a seat badge never touches another table's body or another label.
 *
 * When no legal spot exists, the table falls back, deterministically:
 *  0. (not a fallback) a small table's pill may stack: name over state word;
 *  a. the state word is dropped (the table's fill and ring still show the
 *     state): a name-inside table then needs no pill, a small table tries a
 *     name-only pill;
 *  b. a numbered marker is drawn on the table, and the legend under the map
 *     lists "number · name · state" (VenueFloorCanvas renders that list).
 * Nothing is ever drawn on top of something else, no name is ever cut, and
 * every table keeps its 44 px button and its full accessibility label.
 *
 * Text widths use a per-character model that is an upper bound for the
 * platform system fonts (SF Pro, Roboto, Segoe UI, Helvetica, Arial) at the
 * sizes and weights the canvas draws, so a pill is never narrower than its
 * text. The canvas draws map labels at fixed px (no font scaling); the list
 * under the map and the accessibility labels carry the user's text size.
 *
 * Everything is in px of the drawn map (origin top-left of the map).
 */

import { coveredBounds, type PlanBox } from "./floorRoom";

export interface PxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LabelTableInput {
  id: string;
  name: string;
  box: PlanBox;
  seats: number;
  /** The state word shown in the pill (null: none). */
  word: string | null;
}

export interface TableMarker {
  /** 1-based number shown on the table and in the legend under the map. */
  n: number;
  rect: PxRect;
}

export type LeaderLine = { x1: number; y1: number; x2: number; y2: number };

export interface TableLabel {
  id: string;
  /** The name is drawn inside the table (otherwise it is in the pill or the marker legend). */
  nameInside: boolean;
  /** Seat badge rect, or null when the table is small or no corner is clear. */
  badge: PxRect | null;
  /** Name / state pill, or null when the table needs none (or fell back). */
  pill: PxRect | null;
  /** The exact text the pill carries ("" when there is no pill); a stacked pill joins its lines with " · ". */
  pillText: string;
  /** The pill is stacked: name on the first line, state word on the second. */
  stacked: boolean;
  /** The pill's lines as drawn: one line, or [name, word] when stacked. */
  pillLines: string[];
  /** Leader line from the table edge to the pill (px), when the pill is not touching. */
  leader: LeaderLine | null;
  /** The state word had no legal spot and is not drawn on the map (fallback a or b). */
  wordHidden: boolean;
  /** Fallback b: a numbered marker on the table, listed in the legend under the map. */
  marker: TableMarker | null;
}

/** A table drawn smaller than this (px) on its short side moves its name into a pill... */
export const SMALL_TABLE_PX = 36;
/** ...unless it is long (a bench, sofa or long table keeps its name inside). */
export const LONG_TABLE_PX = 60;

function isSmall(box: PlanBox, scale: number): boolean {
  return Math.min(box.w, box.h) * scale < SMALL_TABLE_PX && Math.max(box.w, box.h) * scale < LONG_TABLE_PX;
}

/** Name inside the table: 13 px, weight 700. */
export const NAME_FONT_PX = 13;
/** Pill text: 11 px, weight 600. */
export const PILL_FONT_PX = 11;
export const PILL_HEIGHT = 20;
/** A stacked pill: the name on one line, the state word under it. */
export const STACKED_PILL_HEIGHT = 34;
/** Pill horizontal padding and border, each side (px). */
export const PILL_PAD_X = 6;
export const PILL_BORDER = 1;
export const BADGE_HEIGHT = 16;
export const MARKER_SIZE = 18;
/** Marker number: 11 px, weight 700. */
export const MARKER_FONT_PX = 11;
/** How far chairs and benches reach past a table's body (plan units). */
export const CHAIR_REACH = 32;
/** A name inside a table keeps this much room around it (px, total). */
const NAME_PAD_PX = 8;

/**
 * Advance width of one character in em: the widest of SF Pro, Helvetica,
 * Helvetica Neue, Arial, Segoe UI and Roboto at weight 700 (Chrome measureText,
 * 4 Dec 2026), plus about 6%, so it is an upper bound at weights 600 and 700.
 */
function charEm(ch: string): number {
  if ("MWmw@%&".includes(ch)) return 1.06;
  if ("iljI!|.,:;'`".includes(ch)) return 0.42;
  if (ch === " " || ch === "·" || ch === "•") return 0.36;
  if ("ftr-()[]/".includes(ch)) return 0.48;
  if (ch >= "0" && ch <= "9") return 0.7;
  if (ch >= "A" && ch <= "Z") return 0.82;
  if (ch >= "a" && ch <= "z") return 0.65;
  // Accents, other scripts, symbols, emoji: more than a full em.
  return 1.15;
}

/** Upper-bound width (px) of `text` drawn at `fontPx` in a bold system font. */
export function textWidth(text: string, fontPx: number): number {
  let em = 0;
  for (const ch of text) em += charEm(ch);
  return Math.ceil(em * fontPx) + 1;
}

/** Pill width: the text's upper-bound width plus padding and border on both sides. */
export function pillWidth(text: string): number {
  return textWidth(text, PILL_FONT_PX) + 2 * (PILL_PAD_X + PILL_BORDER);
}

/** Width of a stacked pill (the longer of its two lines). */
export function stackedPillWidth(name: string, word: string): number {
  return Math.max(pillWidth(name), pillWidth(word));
}

/** Width of a table name drawn inside the table (13 px bold). */
export function nameWidth(name: string): number {
  return textWidth(name, NAME_FONT_PX);
}

export function badgeWidth(seats: number): number {
  // 1 px border + 4 px padding each side, a 9 px glyph, a 2 px gap, the digits at 11 px bold.
  return 2 * (1 + 4) + 9 + 2 + textWidth(String(Math.round(seats)), 11);
}

export function markerWidth(n: number): number {
  return Math.max(MARKER_SIZE, textWidth(String(n), MARKER_FONT_PX) + 8);
}

export function pillText(name: string | null, word: string | null): string {
  return [name, word].filter((x): x is string => x !== null && x.length > 0).join(" · ");
}

export function rectsIntersect(a: PxRect, b: PxRect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

function overlapArea(a: PxRect, b: PxRect): number {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Gap between two rects (0 when they touch or overlap). */
export function rectGap(a: PxRect, b: PxRect): number {
  const dx = Math.max(0, b.left - (a.left + a.width), a.left - (b.left + b.width));
  const dy = Math.max(0, b.top - (a.top + a.height), a.top - (b.top + b.height));
  return Math.hypot(dx, dy);
}

/** Distance from the centre of `label` to the nearest point of `body`. */
export function centreDistance(label: PxRect, body: PxRect): number {
  const x = label.left + label.width / 2;
  const y = label.top + label.height / 2;
  const dx = Math.max(body.left - x, 0, x - (body.left + body.width));
  const dy = Math.max(body.top - y, 0, y - (body.top + body.height));
  return Math.hypot(dx, dy);
}

function inflate(r: PxRect, m: number): PxRect {
  return { left: r.left - m, top: r.top - m, width: r.width + 2 * m, height: r.height + 2 * m };
}

/** Does the segment (x1,y1)-(x2,y2) pass through the inside of `r`? (Liang-Barsky clipping) */
export function segmentHitsRect(x1: number, y1: number, x2: number, y2: number, r: PxRect): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - r.left, r.left + r.width - x1, y1 - r.top, r.top + r.height - y1];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 4; i += 1) {
    const pi = p[i] as number;
    const qi = q[i] as number;
    if (pi === 0) {
      if (qi <= 0) return false;
    } else {
      const t = qi / pi;
      if (pi < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t1 - t0 > 1e-6;
}

export function bodyRect(box: PlanBox, scale: number): PxRect {
  const cb = coveredBounds(box);
  return { left: cb.left * scale, top: cb.top * scale, width: (cb.right - cb.left) * scale, height: (cb.bottom - cb.top) * scale };
}

function footprintRect(box: PlanBox, scale: number): PxRect {
  return inflate(bodyRect(box, scale), CHAIR_REACH * scale);
}

function insideMap(r: PxRect, mapW: number, mapH: number): boolean {
  return r.left >= 0 && r.top >= 0 && r.left + r.width <= mapW + 1e-6 && r.top + r.height <= mapH + 1e-6;
}

function clampRect(r: PxRect, mapW: number, mapH: number): PxRect {
  return {
    left: Math.max(0, Math.min(r.left, mapW - r.width)),
    top: Math.max(0, Math.min(r.top, mapH - r.height)),
    width: r.width,
    height: r.height,
  };
}

/** Gaps (px) between a table and its pill that are tried, nearest first. */
const PILL_GAPS = [3, 8, 14, 22, 32, 44, 58, 74, 92, 112, 136];
/** Below the table reads best, then above, then the sides. */
const SIDE_COST = { below: 0, above: 4, right: 6, left: 6 } as const;
/** A pill this close to its table needs no leader line. */
const TOUCH_PX = 4;
/** A pill tied by a leader keeps at least this far from other tables (px). */
const ATTACH_CLEAR = 8;
/** Clearance kept between a leader line and anything it passes (px). */
const LEADER_CLEAR = 1;

interface Candidate {
  rect: PxRect;
  cost: number;
}

/** Candidate pill rects of size (w, h) around a body, cheapest first. */
function pillCandidates(body: PxRect, w: number, h: number, mapW: number, mapH: number): Candidate[] {
  const out: Candidate[] = [];
  const cx = body.left + body.width / 2;
  const cy = body.top + body.height / 2;
  const right = body.left + body.width;
  const bottom = body.top + body.height;
  for (const d of PILL_GAPS) {
    // Centred, shifted by quarter widths, or flush with either edge of the table.
    const lefts = [0, -0.25, 0.25, -0.5, 0.5, -0.75, 0.75, -1, 1].map((s) => ({ left: cx - w / 2 + s * w, slide: Math.abs(s) * 8 }));
    lefts.push({ left: body.left, slide: 3 }, { left: right - w, slide: 3 });
    for (const { left, slide } of lefts) {
      out.push({ rect: { left, top: bottom + d, width: w, height: h }, cost: d + SIDE_COST.below + slide });
      out.push({ rect: { left, top: body.top - d - h, width: w, height: h }, cost: d + SIDE_COST.above + slide });
    }
    for (const s of [0, -1, 1, -2, 2]) {
      const top = cy - h / 2 + s * h;
      out.push({ rect: { left: right + d, top, width: w, height: h }, cost: d + SIDE_COST.right + Math.abs(s) * 6 });
      out.push({ rect: { left: body.left - d - w, top, width: w, height: h }, cost: d + SIDE_COST.left + Math.abs(s) * 6 });
    }
  }
  // A spot pushed back inside the map is a candidate of its own, checked like any other.
  const pushed = out.filter((c) => !insideMap(c.rect, mapW, mapH)).map((c) => ({ rect: clampRect(c.rect, mapW, mapH), cost: c.cost + 3 }));
  return [...out, ...pushed].sort((a, b) => a.cost - b.cost || a.rect.top - b.rect.top || a.rect.left - b.rect.left);
}

function leaderFor(body: PxRect, pill: PxRect): LeaderLine | null {
  if (rectGap(body, pill) <= TOUCH_PX) return null;
  const bc = { x: body.left + body.width / 2, y: body.top + body.height / 2 };
  const pc = { x: pill.left + pill.width / 2, y: pill.top + pill.height / 2 };
  const sx = Math.max(body.left, Math.min(pc.x, body.left + body.width));
  const sy = Math.max(body.top, Math.min(pc.y, body.top + body.height));
  const ex = Math.max(pill.left, Math.min(bc.x, pill.left + pill.width));
  const ey = Math.max(pill.top, Math.min(bc.y, pill.top + pill.height));
  return { x1: sx, y1: sy, x2: ex, y2: ey };
}

function readingOrder(a: LabelTableInput, b: LabelTableInput): number {
  return a.box.y - b.box.y || a.box.x - b.box.x || (a.id < b.id ? -1 : 1);
}

/**
 * Lay out every table's labels on a map `mapW` x `mapH` px wide, `scale` px per
 * plan unit. Deterministic: a fixed set of table orders (reading order, small
 * tables first, right to left, bottom to top) is laid out, and the one with
 * the fewest markers, then the fewest hidden words, then the shortest leaders
 * wins (the first order breaks ties). Markers are numbered in reading order.
 */
export function layoutTableLabels(
  tables: readonly LabelTableInput[],
  scale: number,
  mapW: number,
  mapH: number,
  /** Landmarks (bar, door, stage...) in plan units: pills avoid them where they can (soft). */
  landmarks: readonly PlanBox[] = [],
): Map<string, TableLabel> {
  // A landmark's own label can spill past a thin landmark (a window strip), so keep 8 px around it.
  const marks = landmarks.map((l) => inflate(bodyRect(l, scale), 8));
  const reading = [...tables].sort(readingOrder);
  const smallFirst = [...reading].sort((a, b) => Number(isSmall(b.box, scale)) - Number(isSmall(a.box, scale)));
  const rightToLeft = [...tables].sort((a, b) => b.box.x - a.box.x || readingOrder(a, b));
  const bottomUp = [...reading].reverse();
  let best: { labels: Map<string, TableLabel>; score: number } | null = null;
  for (const order of [reading, smallFirst, rightToLeft, bottomUp]) {
    const got = layoutInOrder(order, scale, mapW, mapH, marks);
    if (best === null || got.score < best.score) best = got;
  }
  const labels = best?.labels ?? new Map<string, TableLabel>();
  // Number the markers in reading order, so the legend under the map reads top to bottom.
  let n = 0;
  for (const t of reading) {
    const l = labels.get(t.id);
    if (l?.marker != null) {
      n += 1;
      labels.set(t.id, { ...l, marker: { n, rect: l.marker.rect } });
    }
  }
  return labels;
}

function layoutInOrder(
  order: readonly LabelTableInput[],
  scale: number,
  mapW: number,
  mapH: number,
  marks: readonly PxRect[],
): { labels: Map<string, TableLabel>; score: number } {
  const bodies = new Map(order.map((t) => [t.id, bodyRect(t.box, scale)]));
  const prints = new Map(order.map((t) => [t.id, footprintRect(t.box, scale)]));
  /** Every label drawn so far (badges, pills, markers). */
  const placed: PxRect[] = [];
  const leaders: LeaderLine[] = [];
  const result = new Map<string, TableLabel>();

  // Pass 1: seat badges, on the first corner clear of other tables and labels (none if no corner is).
  const badges = new Map<string, PxRect | null>();
  for (const t of order) {
    const body = bodies.get(t.id) as PxRect;
    if (isSmall(t.box, scale) || t.seats <= 0) {
      badges.set(t.id, null);
      continue;
    }
    const w = badgeWidth(t.seats);
    const right = body.left + body.width;
    const bottom = body.top + body.height;
    const corners: PxRect[] = [
      { left: right - 14, top: body.top - 8, width: w, height: BADGE_HEIGHT },
      { left: body.left - w + 14, top: body.top - 8, width: w, height: BADGE_HEIGHT },
      { left: right - 14, top: bottom - 8, width: w, height: BADGE_HEIGHT },
      { left: body.left - w + 14, top: bottom - 8, width: w, height: BADGE_HEIGHT },
    ].map((r) => clampRect(r, mapW, mapH));
    const clear = corners.find(
      (r) => insideMap(r, mapW, mapH) && ![...bodies].some(([id, b]) => id !== t.id && rectsIntersect(r, b)) && !placed.some((p) => rectsIntersect(r, p)),
    );
    badges.set(t.id, clear ?? null);
    if (clear !== undefined) placed.push(clear);
  }

  const pillLegal = (id: string, r: PxRect): boolean => {
    if (!insideMap(r, mapW, mapH)) return false;
    for (const b of bodies.values()) if (rectsIntersect(r, b)) return false;
    for (const p of placed) if (rectsIntersect(r, p)) return false;
    for (const l of leaders) if (segmentHitsRect(l.x1, l.y1, l.x2, l.y2, inflate(r, LEADER_CLEAR))) return false;
    return true;
  };
  /**
   * The pill must read as its own table's: its centre is nearer its own table
   * than any other, or a leader line ties it to its table and it keeps clear
   * of every other table by at least ATTACH_CLEAR px.
   */
  const attributable = (id: string, r: PxRect, leader: LeaderLine | null): boolean => {
    const own = centreDistance(r, bodies.get(id) as PxRect);
    let nearest = true;
    for (const [oid, b] of bodies) if (oid !== id && centreDistance(r, b) <= own) nearest = false;
    if (nearest) return true;
    if (leader === null) return false;
    for (const [oid, b] of bodies) if (oid !== id && rectGap(r, b) < ATTACH_CLEAR) return false;
    return true;
  };
  const leaderLegal = (id: string, l: LeaderLine): boolean => {
    for (const [oid, b] of bodies) if (oid !== id && segmentHitsRect(l.x1, l.y1, l.x2, l.y2, inflate(b, LEADER_CLEAR))) return false;
    for (const p of placed) if (segmentHitsRect(l.x1, l.y1, l.x2, l.y2, inflate(p, LEADER_CLEAR))) return false;
    return true;
  };
  const tryPill = (t: LabelTableInput, w: number, h: number): { rect: PxRect; leader: LeaderLine | null; cost: number } | null => {
    const body = bodies.get(t.id) as PxRect;
    let best: { rect: PxRect; leader: LeaderLine | null; cost: number } | null = null;
    for (const c of pillCandidates(body, w, h, mapW, mapH)) {
      if (best !== null && c.cost >= best.cost) break;
      if (!pillLegal(t.id, c.rect)) continue;
      const leader = leaderFor(body, c.rect);
      if (leader !== null && !leaderLegal(t.id, leader)) continue;
      if (!attributable(t.id, c.rect, leader)) continue;
      // Soft: rather not sit on other tables' chairs.
      let soft = 0;
      for (const [oid, f] of prints) if (oid !== t.id) soft += overlapArea(c.rect, f) * 0.02;
      for (const m of marks) soft += overlapArea(c.rect, m) * 0.25;
      if (best === null || c.cost + soft < best.cost) best = { rect: c.rect, leader, cost: c.cost + soft };
    }
    return best;
  };
  let score = 0;

  // Pass 2: pills, then the fallbacks.
  let markers = 0;
  for (const t of order) {
    const body = bodies.get(t.id) as PxRect;
    const nameInside = !isSmall(t.box, scale) && nameWidth(t.name) + NAME_PAD_PX <= body.width && body.height >= 18;
    const word = t.word !== null && t.word.length > 0 ? t.word : null;
    let label: TableLabel = { id: t.id, nameInside, badge: badges.get(t.id) ?? null, pill: null, pillText: "", stacked: false, pillLines: [], leader: null, wordHidden: false, marker: null };
    // In order: one line; stacked (name over word, style A for small tables); then without the word (fallback a).
    const attempts: Array<{ text: string; lines: string[]; w: number; h: number; stacked: boolean; wordHidden: boolean }> = [];
    const full = pillText(nameInside ? null : t.name, word);
    if (full.length > 0) attempts.push({ text: full, lines: [full], w: pillWidth(full), h: PILL_HEIGHT, stacked: false, wordHidden: false });
    if (word !== null && !nameInside) {
      attempts.push({ text: full, lines: [t.name, word], w: stackedPillWidth(t.name, word), h: STACKED_PILL_HEIGHT, stacked: true, wordHidden: false });
      attempts.push({ text: t.name, lines: [t.name], w: pillWidth(t.name), h: PILL_HEIGHT, stacked: false, wordHidden: true });
    }
    let done = full.length === 0;
    for (const a of attempts) {
      const got = tryPill(t, a.w, a.h);
      if (got === null) continue;
      label = { ...label, pill: got.rect, pillText: a.text, stacked: a.stacked, pillLines: a.lines, leader: got.leader, wordHidden: a.wordHidden };
      score += got.cost + (a.wordHidden ? 100_000 : 0) + (a.stacked ? 20 : 0);
      placed.push(got.rect);
      if (got.leader !== null) leaders.push(got.leader);
      done = true;
      break;
    }
    if (!done && nameInside) {
      // Fallback a: the name is already on the table, and its fill shows the state.
      label = { ...label, wordHidden: true };
      score += 100_000;
      done = true;
    }
    if (!done) {
      // Fallback b: a numbered marker on the table, listed under the map.
      markers += 1;
      score += 10_000_000;
      // Sized for the largest number on this map, so renumbering never changes its size.
      const w = markerWidth(order.length);
      const rect = clampRect({ left: body.left + body.width / 2 - w / 2, top: body.top + body.height / 2 - MARKER_SIZE / 2, width: w, height: MARKER_SIZE }, mapW, mapH);
      label = { ...label, wordHidden: word !== null, marker: { n: markers, rect } };
      placed.push(rect);
    }
    result.set(t.id, label);
  }
  return { labels: result, score };
}
