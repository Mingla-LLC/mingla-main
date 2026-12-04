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
