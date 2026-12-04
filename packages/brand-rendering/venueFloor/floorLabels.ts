/**
 * #3729 — label layout for the one floor renderer (label style A), as pure data.
 *
 * Style A: the table's name sits inside the table when it fits; otherwise a
 * pill carrying the name (and the state word) is placed beside the table on a
 * thin leader line. Every label is placed with collision avoidance against the
 * other labels and every table, and is clamped inside the map. The seat badge
 * sits on the table's top-right edge, and moves to another corner when that
 * corner is covered by a neighbouring table.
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

export interface TableLabel {
  id: string;
  /** The name is drawn inside the table (otherwise it is in the pill). */
  nameInside: boolean;
  /** Seat badge rect, or null when the table is too small to carry one. */
  badge: PxRect | null;
  /** Name / state pill, or null when the table needs none. */
  pill: PxRect | null;
  /** Leader line from the table edge to the pill (px), when the pill is not touching. */
  leader: { x1: number; y1: number; x2: number; y2: number } | null;
}

/** A table drawn smaller than this (px) on its short side moves its name into a pill... */
export const SMALL_TABLE_PX = 36;
/** ...unless it is long (a bench, sofa or long table keeps its name inside). */
export const LONG_TABLE_PX = 60;

function isSmall(box: PlanBox, scale: number): boolean {
  return Math.min(box.w, box.h) * scale < SMALL_TABLE_PX && Math.max(box.w, box.h) * scale < LONG_TABLE_PX;
}
export const NAME_FONT_PX = 13;
export const PILL_FONT_PX = 11;
export const PILL_HEIGHT = 20;
export const BADGE_HEIGHT = 16;
/** How far chairs and benches reach past a table's body (plan units). */
export const CHAIR_REACH = 32;

const NAME_CHAR_PX = 7.6;
const PILL_CHAR_PX = 6.3;
const PILL_PAD_PX = 14;
const NAME_PAD_PX = 8;

export function pillWidth(text: string): number {
  return Math.ceil(text.length * PILL_CHAR_PX + PILL_PAD_PX);
}

export function badgeWidth(seats: number): number {
  return 24 + String(Math.round(seats)).length * 7;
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

export function bodyRect(box: PlanBox, scale: number): PxRect {
  const cb = coveredBounds(box);
  return { left: cb.left * scale, top: cb.top * scale, width: (cb.right - cb.left) * scale, height: (cb.bottom - cb.top) * scale };
}

function footprintRect(box: PlanBox, scale: number): PxRect {
  const b = bodyRect(box, scale);
  const m = CHAIR_REACH * scale;
  return { left: b.left - m, top: b.top - m, width: b.width + 2 * m, height: b.height + 2 * m };
}

function clampRect(r: PxRect, mapW: number, mapH: number): PxRect {
  return {
    left: Math.max(0, Math.min(r.left, mapW - r.width)),
    top: Math.max(0, Math.min(r.top, mapH - r.height)),
    width: r.width,
    height: r.height,
  };
}

const BODY_COST = 1_000_000;
const LABEL_COST = 100_000;
const FOOTPRINT_COST = 1;

/** Candidate rects of size (w, h) around a body, nearest first. */
function ringCandidates(body: PxRect, w: number, h: number): Array<{ rect: PxRect; ring: number }> {
  const out: Array<{ rect: PxRect; ring: number }> = [];
  const cx = body.left + body.width / 2;
  const cy = body.top + body.height / 2;
  const right = body.left + body.width;
  const bottom = body.top + body.height;
  [2, 16, 32, 52, 76].forEach((d, ring) => {
    out.push(
      { rect: { left: cx - w / 2, top: bottom + d, width: w, height: h }, ring },
      { rect: { left: cx - w / 2, top: body.top - d - h, width: w, height: h }, ring },
      { rect: { left: right + d, top: cy - h / 2, width: w, height: h }, ring },
      { rect: { left: body.left - d - w, top: cy - h / 2, width: w, height: h }, ring },
      { rect: { left: right + d - 6, top: bottom + d, width: w, height: h }, ring },
      { rect: { left: body.left - d - w + 6, top: bottom + d, width: w, height: h }, ring },
      { rect: { left: right + d - 6, top: body.top - d - h, width: w, height: h }, ring },
      { rect: { left: body.left - d - w + 6, top: body.top - d - h, width: w, height: h }, ring },
    );
  });
  return out;
}

/**
 * Lay out every table's labels on a map `mapW` x `mapH` px wide, `scale` px per
 * plan unit. Deterministic: tables are handled top-to-bottom, left-to-right
 * (id breaks ties), so the same room always lays out the same way.
 */
export function layoutTableLabels(tables: readonly LabelTableInput[], scale: number, mapW: number, mapH: number): Map<string, TableLabel> {
  const order = [...tables].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x || (a.id < b.id ? -1 : 1));
  const bodies = new Map(order.map((t) => [t.id, bodyRect(t.box, scale)]));
  const prints = new Map(order.map((t) => [t.id, footprintRect(t.box, scale)]));
  const placed: PxRect[] = [];
  const result = new Map<string, TableLabel>();

  const cost = (rect: PxRect): number => {
    let c = 0;
    for (const b of bodies.values()) if (rectsIntersect(rect, b)) c += BODY_COST + overlapArea(rect, b);
    for (const p of placed) if (rectsIntersect(rect, p)) c += LABEL_COST + overlapArea(rect, p);
    for (const f of prints.values()) c += FOOTPRINT_COST * overlapArea(rect, f);
    return c;
  };

  // Pass 1: seat badges (anchored to the table, may hop corners).
  const badges = new Map<string, PxRect | null>();
  for (const t of order) {
    const body = bodies.get(t.id) as PxRect;
    const small = isSmall(t.box, scale);
    if (small || t.seats <= 0) {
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
    let best = corners[0];
    let bestCost = Infinity;
    for (const r of corners) {
      let c = 0;
      for (const [id, b] of bodies) if (id !== t.id && rectsIntersect(r, b)) c += BODY_COST;
      for (const p of placed) if (rectsIntersect(r, p)) c += LABEL_COST;
      if (c < bestCost) {
        bestCost = c;
        best = r;
      }
      if (c === 0) break;
    }
    badges.set(t.id, best);
    placed.push(best);
  }

  // Pass 2: pills (names that do not fit inside, and state words).
  for (const t of order) {
    const body = bodies.get(t.id) as PxRect;
    const small = isSmall(t.box, scale);
    const fits = !small && t.name.length * NAME_CHAR_PX + NAME_PAD_PX <= Math.max(body.width, 44);
    const nameInside = fits;
    const word = t.word !== null && t.word.length > 0 ? t.word : null;
    const text = pillText(nameInside ? null : t.name, word);
    let pill: PxRect | null = null;
    let leader: TableLabel["leader"] = null;
    if (text.length > 0) {
      const w = pillWidth(text);
      let bestCost = Infinity;
      let bestRing = 0;
      for (const { rect, ring } of ringCandidates(body, w, PILL_HEIGHT)) {
        const r = clampRect(rect, mapW, mapH);
        const c = cost(r);
        if (c < bestCost) {
          bestCost = c;
          pill = r;
          bestRing = ring;
        }
        if (c === 0) break;
      }
      if (pill !== null && bestRing > 0) {
        const bc = { x: body.left + body.width / 2, y: body.top + body.height / 2 };
        const pc = { x: pill.left + pill.width / 2, y: pill.top + pill.height / 2 };
        // From the table's edge nearest the pill to the pill's nearest edge.
        const sx = Math.max(body.left, Math.min(pc.x, body.left + body.width));
        const sy = Math.max(body.top, Math.min(pc.y, body.top + body.height));
        const ex = Math.max(pill.left, Math.min(bc.x, pill.left + pill.width));
        const ey = Math.max(pill.top, Math.min(bc.y, pill.top + pill.height));
        leader = { x1: sx, y1: sy, x2: ex, y2: ey };
      }
      if (pill !== null) placed.push(pill);
    }
    result.set(t.id, { id: t.id, nameInside, badge: badges.get(t.id) ?? null, pill, leader });
  }
  return result;
}
