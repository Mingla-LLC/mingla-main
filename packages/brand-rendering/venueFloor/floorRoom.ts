/**
 * #4490 P5-2 / #3729 — the floor plan's room (shape, landmarks, plan units), a
 * table's default size and where its chairs stand, as pure data. Moved from
 * mingla-business (#3729) so the one floor renderer (VenueFloorCanvas) and
 * every surface that draws a floor (public venue page, Explorer, the Host
 * editor and live floor) read one owner.
 */

export function normaliseRotation(deg: number): number {
  const r = Math.round(deg) % 360;
  return r < 0 ? r + 360 : r;
}

/** One decimal place (plan units). */
export function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export const PLAN_WIDTH = 1000;

export type TableShape = "round" | "rect" | "booth" | "sofa" | "high_top";
export const TABLE_SHAPES: readonly TableShape[] = ["round", "rect", "booth", "sofa", "high_top"];

export const SHAPE_LABEL: Readonly<Record<TableShape, string>> = {
  round: "Round",
  rect: "Square",
  booth: "Booth",
  sofa: "Sofa",
  high_top: "High top",
};

export type RoomShape = "rect" | "wide" | "square" | "l_shape" | "round";
export const ROOM_SHAPES: ReadonlyArray<{ key: RoomShape; label: string }> = [
  { key: "rect", label: "Rectangle" },
  { key: "wide", label: "Long room" },
  { key: "square", label: "Square" },
  { key: "l_shape", label: "L-shape" },
  { key: "round", label: "Round" },
];

export type LandmarkKind = "bar" | "stage" | "door" | "kitchen" | "window" | "dance_floor";
export const LANDMARK_LABEL: Readonly<Record<LandmarkKind, string>> = {
  bar: "Bar",
  stage: "Stage",
  door: "Door",
  kitchen: "Kitchen",
  window: "Windows",
  dance_floor: "Dance floor",
};
export const LANDMARK_KINDS: readonly LandmarkKind[] = ["bar", "stage", "door", "kitchen", "window", "dance_floor"];

export interface PlanBox {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

export interface Landmark extends PlanBox {
  id: string;
  kind: LandmarkKind;
}

export interface FloorRoom {
  shape: RoomShape;
  landmarks: Landmark[];
}

export const DEFAULT_ROOM: FloorRoom = { shape: "rect", landmarks: [] };

/** Width / height of the room. */
export function roomAspect(shape: RoomShape): number {
  switch (shape) {
    case "wide":
      return 16 / 9;
    case "square":
    case "round":
      return 1;
    case "l_shape":
    case "rect":
    default:
      return 4 / 3;
  }
}

/** Plan units tall (the width is always 1000). */
export function roomHeight(shape: RoomShape): number {
  return Math.round(PLAN_WIDTH / roomAspect(shape));
}

/** Read `plan_shape.room` defensively (anything unknown = the default room). */
export function parseRoom(planShape: unknown): FloorRoom {
  if (planShape === null || typeof planShape !== "object") return { ...DEFAULT_ROOM, landmarks: [] };
  const room = (planShape as Record<string, unknown>).room;
  if (room === null || typeof room !== "object") return { ...DEFAULT_ROOM, landmarks: [] };
  const r = room as Record<string, unknown>;
  const shape = ROOM_SHAPES.some((s) => s.key === r.shape) ? (r.shape as RoomShape) : "rect";
  const landmarks: Landmark[] = [];
  if (Array.isArray(r.landmarks)) {
    for (const raw of r.landmarks.slice(0, 12)) {
      if (raw === null || typeof raw !== "object") continue;
      const l = raw as Record<string, unknown>;
      const kind = LANDMARK_KINDS.includes(l.kind as LandmarkKind) ? (l.kind as LandmarkKind) : null;
      const box = boxFrom(l);
      if (kind === null || box === null) continue;
      landmarks.push({ id: typeof l.id === "string" && l.id.length > 0 ? l.id : `lm-${landmarks.length + 1}`, kind, ...box });
    }
  }
  return { shape, landmarks };
}

function boxFrom(v: Record<string, unknown>): PlanBox | null {
  const n = (k: string): number | null => (typeof v[k] === "number" && Number.isFinite(v[k] as number) ? (v[k] as number) : null);
  const x = n("x");
  const y = n("y");
  const w = n("w");
  const h = n("h");
  if (x === null || y === null || w === null || h === null) return null;
  return { x, y, w, h, rotation: normaliseRotation(n("rotation") ?? 0) };
}

/** The room as it is saved inside `plan_shape` (the site plan's keys are kept). */
export function roomPlanShape(existing: unknown, room: FloorRoom): Record<string, unknown> {
  const base =
    existing !== null && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  // The server's space check needs x / y / w / h numbers. A space that is not
  // on the site plan yet gets a zero-size box, which the site plan reads as
  // "not on the plan" (`mapPlanShape`), so its own arranging is untouched.
  for (const key of ["x", "y", "w", "h"] as const) {
    if (typeof base[key] !== "number") base[key] = 0;
  }
  base.room = {
    shape: room.shape,
    landmarks: room.landmarks.map((l) => ({
      id: l.id,
      kind: l.kind,
      x: round1(l.x),
      y: round1(l.y),
      w: round1(l.w),
      h: round1(l.h),
      rotation: l.rotation,
    })),
  };
  return base;
}

// ---------------------------------------------------------------- tables

/** The size a new table of this shape and seats starts at (plan units). */
export function defaultTableSize(shape: TableShape, seats: number): { w: number; h: number } {
  const s = Math.max(1, Math.min(100, seats));
  switch (shape) {
    case "round": {
      const d = Math.min(220, 60 + s * 10);
      return { w: d, h: d };
    }
    case "high_top": {
      const d = Math.min(120, 50 + s * 5);
      return { w: d, h: d };
    }
    case "booth":
      return { w: Math.min(320, 90 + s * 15), h: 80 };
    case "sofa":
      return { w: Math.min(360, 110 + s * 15), h: 90 };
    case "rect":
    default:
      return { w: Math.min(320, 60 + s * 15), h: s <= 2 ? 70 : 90 };
  }
}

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

/** The box a table really covers once rotated (axis-aligned bounds). */
export function coveredBounds(p: PlanBox): { left: number; top: number; right: number; bottom: number } {
  const rad = (normaliseRotation(p.rotation) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const w = p.w * cos + p.h * sin;
  const h = p.w * sin + p.h * cos;
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  return { left: cx - w / 2, top: cy - h / 2, right: cx + w / 2, bottom: cy + h / 2 };
}
