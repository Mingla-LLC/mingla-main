/**
 * #3729 — the chair and bench rule around a table. Only the floor canvas draws
 * chairs, so this lives apart from floorRoom.ts (read by the Host editor's
 * eager-side model) and ships in the on-intent Guest venue chunk.
 */
import type { TableShape } from "./floorRoom";

// ---------------------------------------------------------------- chairs

export interface ChairSpot {
  /** Centre, plan units, relative to the table's top-left corner. */
  x: number;
  y: number;
  /** Degrees the chair faces (towards the table). */
  facing: number;
  kind: "chair" | "stool" | "cushion";
}

export interface BenchSpot {
  /** A bench / sofa back, plan units relative to the table's top-left. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * #3729 — the chair-and-bench rule (design §9):
 *  - round and high top: n seats evenly from 12 o'clock, 20 units out, facing
 *    the centre (high tops use stools);
 *  - rect: ceil(n/2) along the top, the rest along the bottom;
 *  - booth: a back bench with ceil(n/2) cushions, floor(n/2) chairs on the
 *    open side;
 *  - sofa: an L bench (back plus left end) with cushions split by side length.
 * Up to 16 seats are drawn; bigger tables show their count instead.
 */
export function chairLayout(
  shape: TableShape,
  box: { w: number; h: number },
  seats: number,
): { chairs: ChairSpot[]; benches: BenchSpot[] } {
  const n = Math.max(0, Math.min(16, Math.round(seats)));
  if (n === 0) return { chairs: [], benches: [] };
  const gap = 20;
  if (shape === "round" || shape === "high_top") {
    const r = Math.max(box.w, box.h) / 2 + gap;
    const chairs = Array.from({ length: n }, (_, k): ChairSpot => {
      const a = (k / n) * Math.PI * 2 - Math.PI / 2;
      return {
        x: box.w / 2 + Math.cos(a) * r,
        y: box.h / 2 + Math.sin(a) * r,
        facing: (a * 180) / Math.PI + 90,
        kind: shape === "high_top" ? "stool" : "chair",
      };
    });
    return { chairs, benches: [] };
  }
  if (shape === "booth") {
    const back = Math.ceil(n / 2);
    const front = n - back;
    const benches: BenchSpot[] = [{ x: 0, y: -gap - 10, w: box.w, h: 20 }];
    const chairs: ChairSpot[] = [
      ...Array.from({ length: back }, (_, k): ChairSpot => ({ x: ((k + 0.5) * box.w) / back, y: -gap, facing: 180, kind: "cushion" })),
      ...Array.from({ length: front }, (_, k): ChairSpot => ({ x: ((k + 0.5) * box.w) / front, y: box.h + gap, facing: 0, kind: "chair" })),
    ];
    return { chairs, benches };
  }
  if (shape === "sofa") {
    const backLen = box.w;
    const sideLen = box.h;
    const onBack = Math.max(1, Math.round((n * backLen) / (backLen + sideLen)));
    const onSide = n - onBack;
    const benches: BenchSpot[] = [
      { x: -gap - 10, y: -gap - 10, w: box.w + gap + 10, h: 20 },
      { x: -gap - 10, y: -gap - 10, w: 20, h: box.h + gap + 10 },
    ];
    const chairs: ChairSpot[] = [
      ...Array.from({ length: onBack }, (_, k): ChairSpot => ({ x: ((k + 0.5) * box.w) / onBack, y: -gap, facing: 180, kind: "cushion" })),
      ...Array.from({ length: onSide }, (_, k): ChairSpot => ({ x: -gap, y: ((k + 0.5) * box.h) / onSide, facing: 90, kind: "cushion" })),
    ];
    return { chairs, benches };
  }
  const top = Math.ceil(n / 2);
  const bottom = n - top;
  return {
    chairs: [
      ...Array.from({ length: top }, (_, k): ChairSpot => ({ x: ((k + 0.5) * box.w) / top, y: -gap, facing: 180, kind: "chair" })),
      ...Array.from({ length: bottom }, (_, k): ChairSpot => ({ x: ((k + 0.5) * box.w) / bottom, y: box.h + gap, facing: 0, kind: "chair" })),
    ],
    benches: [],
  };
}

/** Seat dots around a table (plan units, centres): the chair rule's centres. */
export function seatDots(shape: TableShape, box: { w: number; h: number }, seats: number): Array<{ x: number; y: number }> {
  return chairLayout(shape, box, seats).chairs.map((c) => ({ x: c.x, y: c.y }));
}

