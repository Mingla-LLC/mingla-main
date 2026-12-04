/**
 * #4490 P5-2 / #3729 — FloorMap (`fl-live`, `fl-seat`, `fl-edit`, `ph-floor`):
 * the Host's floor, drawn by the ONE shared renderer (VenueFloorCanvas) in
 * Business tokens, with the Host's gestures around it.
 *
 * Every table is a labelled button that carries its state as a WORD ("Free",
 * "Seated", "Booked", "Fits 8", "Taken"), never colour alone. Moving a table
 * follows the gesture contract in floorGestures.ts: the page always scrolls;
 * on touch a table lifts only in Arrange mode after a 300 ms hold; a mouse
 * drags straight away; the editor's buttons and keys move it with no gesture.
 */
import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector, type PanGesture, type PinchGesture, type SimultaneousGesture } from "react-native-gesture-handler";
import type {
  FloorCanvasTable,
  FloorTableState,
  HitFrame,
} from "@mingla/brand-rendering/venueFloor/VenueFloorCanvas";
import { loadVenueGuestScreens } from "../../guest/venueGuestOwner";
import type { FloorColors } from "@mingla/brand-rendering/venueFloor/floorColors";

import { color } from "../../../../constants/designSystem";
import { HapticFeedback } from "../../../../utils/hapticFeedback";
import { movedPastSlop, LIFT_HOLD_MS, tableLiftGesture, webPointerStart, webTouchAction, type GestureApi } from "./floorGestures";
import type { FloorRoom, Landmark, PlanBox, TableShape } from "./floorModel";

// #3729 — the shared floor renderer lives in the ONE Guest venue chunk and loads
// when a floor is opened (web export hoists a module two lazy chunks share into
// the eager `__common` boot payload). Honest loading state, never a dead tap.
const VenueFloorCanvas = React.lazy(async () => ({
  default: (await loadVenueGuestScreens()).VenueFloorCanvas,
}));
const VenueFloorLegend = React.lazy(async () => ({
  default: (await loadVenueGuestScreens()).VenueFloorLegend,
}));
const FloorLoading = (): React.ReactElement => (
  <View accessibilityRole="progressbar" accessibilityLabel="Loading the floor plan" style={styles.loading}>
    <ActivityIndicator />
  </View>
);

export type FloorTableTone = "free" | "booked" | "seated" | "pending" | "next" | "fit" | "dim" | "plain";

export interface FloorMapTable {
  id: string;
  name: string;
  shape: TableShape;
  box: PlanBox;
  seats: number;
  /** The word drawn under the name ("Free", "Seated", "4 seats"). */
  word: string;
  tone: FloorTableTone;
  accessibilityLabel: string;
}

export interface FloorMapProps {
  room: FloorRoom;
  tables: readonly FloorMapTable[];
  selectedId: string | null;
  onSelect?: (id: string) => void;
  /** The host may move things (a mouse drags straight away on the web). */
  editing?: boolean;
  /** #3729 — Arrange mode: on touch, a 300 ms hold lifts a table. */
  arrange?: boolean;
  onMove?: (kind: "table" | "landmark", id: string, box: PlanBox, final: boolean) => void;
  /** The editor's map zoom (1-3), so a drag follows the finger. */
  zoom?: number;
  /** Fixed drawing width (px) instead of measuring (tests, the editor). */
  width?: number;
  showSeats?: boolean;
  /** #3729 — dotted lines between the tables of one booking. */
  links?: ReadonlyArray<readonly [string, string]>;
  testID?: string;
}

/** Business tokens for the shared renderer (no orange on the floor). */
export const hostFloorColors: FloorColors = {
  page: color.canvas,
  roomFill: color.fill.inset,
  wall: color.lineStrong,
  grid: color.line,
  landmark: color.fill.tile,
  landmarkInk: color.text2,
  tableFill: color.fill.tile,
  ink: color.text1,
  inkMuted: color.text2,
  accent: color.textStrong,
  accentInk: color.canvas,
  accentText: color.textStrong,
  muted: color.fill.inset,
  hatch: color.lineStrong,
  chair: color.fill.handle,
  chairFree: color.fill.handle,
  ring: color.focus,
  plate: color.canvas,
  plateBorder: color.lineStrong,
  guide: color.info,
  live: {
    booked: color.info,
    bookedTint: color.infoTint,
    seated: color.success,
    seatedTint: color.successTint,
    pending: color.warning,
    pendingTint: color.warningTint,
  },
};

const TONE_STATE: Readonly<Record<FloorTableTone, FloorTableState>> = {
  free: "live_free",
  booked: "booked",
  seated: "seated",
  pending: "pending",
  next: "next",
  fit: "fit",
  dim: "dim",
  plain: "plain",
};

// The real gesture builders behind the contract's small interface.
const rngh: GestureApi<PanGesture, PinchGesture, SimultaneousGesture> = {
  Pan: () => Gesture.Pan(),
  Pinch: () => Gesture.Pinch(),
  Simultaneous: (a, b) => Gesture.Simultaneous(a, b),
};
export const floorGestureApi = rngh;

interface MoveTarget {
  kind: "table" | "landmark";
  id: string;
  box: PlanBox;
}

interface LiftProps {
  target: MoveTarget;
  unitsPerPx: number;
  arrange: boolean;
  onMove?: FloorMapProps["onMove"];
  onSelect?: (id: string) => void;
  setLifted: (id: string | null) => void;
  children: React.ReactElement;
}

/** Native Arrange: the lift gesture around one table's button. */
function NativeLift({ target, unitsPerPx, onMove, onSelect, setLifted, children }: LiftProps): React.ReactElement {
  const live = useRef({ target, unitsPerPx, onMove, onSelect });
  live.current = { target, unitsPerPx, onMove, onSelect };
  const gesture = useMemo(() => {
    const at = (dx: number, dy: number): PlanBox => {
      const { box } = live.current.target;
      return { ...box, x: box.x + dx * live.current.unitsPerPx, y: box.y + dy * live.current.unitsPerPx };
    };
    return tableLiftGesture(rngh, {
      onLift: () => {
        setLifted(live.current.target.id);
        live.current.onSelect?.(live.current.target.id);
        HapticFeedback.buttonPress();
      },
      onMove: (dx, dy) => live.current.onMove?.(live.current.target.kind, live.current.target.id, at(dx, dy), false),
      onDrop: (dx, dy) => {
        live.current.onMove?.(live.current.target.kind, live.current.target.id, at(dx, dy), true);
        setLifted(null);
      },
      onCancel: () => setLifted(null),
    });
  }, [setLifted]);
  return <GestureDetector gesture={gesture}>{children}</GestureDetector>;
}

/**
 * Web: pointer events on a zero-size wrapper (the button inside keeps its own
 * place). Mouse and pen drag straight away; touch lifts only in Arrange after
 * the hold; `touch-action` stays `pan-y`, so the page scrolls.
 */
function WebLift({ target, unitsPerPx, arrange, onMove, onSelect, setLifted, children }: LiftProps): React.ReactElement {
  const nodeRef = useRef<View | null>(null);
  const live = useRef({ target, unitsPerPx, arrange, onMove, onSelect });
  live.current = { target, unitsPerPx, arrange, onMove, onSelect };
  useEffect(() => {
    const node = nodeRef.current as unknown as HTMLElement | null;
    if (node === null || typeof node.addEventListener !== "function") return undefined;
    let start: { x: number; y: number; box: PlanBox } | null = null;
    let dragging = false;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    const at = (e: PointerEvent): PlanBox | null => {
      if (start === null) return null;
      const k = live.current.unitsPerPx;
      return { ...start.box, x: start.box.x + (e.clientX - start.x) * k, y: start.box.y + (e.clientY - start.y) * k };
    };
    // Only a lifted touch blocks the page scroll (non-passive, so it can).
    const blockScroll = (e: TouchEvent): void => {
      if (dragging) e.preventDefault();
    };
    const finish = (): void => {
      if (holdTimer !== null) clearTimeout(holdTimer);
      holdTimer = null;
      start = null;
      dragging = false;
      setLifted(null);
      window.removeEventListener("pointermove", onMoveEvt);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("touchmove", blockScroll);
    };
    const onMoveEvt = (e: PointerEvent): void => {
      if (start === null) return;
      if (!dragging) {
        if (e.pointerType === "touch") {
          // A move before the hold completes is a page scroll.
          if (movedPastSlop(e.clientX - start.x, e.clientY - start.y)) finish();
          return;
        }
        if (Math.abs(e.clientX - start.x) < 4 && Math.abs(e.clientY - start.y) < 4) return;
        dragging = true;
      }
      e.preventDefault();
      const b = at(e);
      if (b !== null) live.current.onMove?.(live.current.target.kind, live.current.target.id, b, false);
    };
    const onUp = (e: PointerEvent): void => {
      if (start !== null && dragging) {
        const b = at(e);
        if (b !== null) live.current.onMove?.(live.current.target.kind, live.current.target.id, b, true);
      }
      finish();
    };
    const onDown = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      const decision = webPointerStart(e.pointerType, live.current.arrange);
      if (decision === "ignore") return;
      start = { x: e.clientX, y: e.clientY, box: live.current.target.box };
      dragging = false;
      live.current.onSelect?.(live.current.target.id);
      window.addEventListener("pointermove", onMoveEvt);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", finish);
      if (decision === "hold") {
        window.addEventListener("touchmove", blockScroll, { passive: false });
        holdTimer = setTimeout(() => {
          if (start === null) return;
          dragging = true;
          setLifted(live.current.target.id);
        }, LIFT_HOLD_MS);
      }
    };
    node.style.touchAction = webTouchAction();
    node.style.cursor = "grab";
    node.addEventListener("pointerdown", onDown);
    return () => {
      node.removeEventListener("pointerdown", onDown);
      finish();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the live ref carries every changing input
  }, []);
  return (
    <View ref={nodeRef} style={styles.webWrap}>
      {children}
    </View>
  );
}

export function FloorMap({
  room,
  tables,
  selectedId,
  onSelect,
  editing = false,
  arrange = false,
  onMove,
  zoom = 1,
  width,
  showSeats = true,
  links,
  testID,
}: FloorMapProps): React.ReactElement {
  const [liftedId, setLifted] = useState<string | null>(null);
  const native = Platform.OS !== "web";
  const canvasTables: FloorCanvasTable[] = tables.map((t) => ({
    id: t.id,
    name: t.name,
    shape: t.shape,
    box: t.box,
    seats: t.seats,
    state: TONE_STATE[t.tone],
    word: t.word.length > 0 ? t.word : null,
    accessibilityLabel: editing
      ? `${t.accessibilityLabel}. ${arrange ? "Hold and drag to move, or use the arrow buttons" : "Use the arrow buttons, or turn on Arrange tables to drag"}`
      : t.accessibilityLabel,
  }));
  // Native: only Arrange attaches a gesture. Web: pointers decide (mouse now, touch after the hold).
  const movable = editing && (native ? arrange : true);
  const wrap = (target: MoveTarget, child: React.ReactElement, frame: HitFrame): React.ReactElement => {
    const unitsPerPx = frame.scale > 0 ? 1 / (frame.scale * Math.max(1, zoom)) : 0;
    const Lift = native ? NativeLift : WebLift;
    return (
      <Lift target={target} unitsPerPx={unitsPerPx} arrange={arrange} onMove={onMove} onSelect={onSelect} setLifted={setLifted}>
        {child}
      </Lift>
    );
  };
  return (
    <Suspense fallback={<FloorLoading />}>
    <VenueFloorCanvas
      room={room}
      tables={canvasTables}
      colors={hostFloorColors}
      selectedId={selectedId}
      liftedId={liftedId}
      onPressTable={onSelect}
      onPressLandmark={editing ? onSelect : undefined}
      wrapTable={movable ? (t, child, frame) => wrap({ kind: "table", id: t.id, box: t.box }, child, frame) : undefined}
      wrapLandmark={movable ? (l: Landmark, child, frame) => wrap({ kind: "landmark", id: l.id, box: l }, child, frame) : undefined}
      links={links}
      showGrid={editing && arrange}
      showChairs={showSeats}
      width={width}
      accessibilityLabel={editing ? (arrange ? "Floor plan, arranging tables" : "Floor plan, editing") : "Floor plan"}
      testID={testID ?? "floor-map"}
      itemTestIDPrefix="floor"
    />
    </Suspense>
  );
}

/** The legend: every state as a swatch AND a word. */
export function FloorLegend({ items }: { items: ReadonlyArray<{ tone: FloorTableTone; label: string }> }): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <VenueFloorLegend colors={hostFloorColors} textColor={color.text2} items={items.map((i) => ({ state: TONE_STATE[i.tone], label: i.label }))} />
    </Suspense>
  );
}

/** "Table 2 of 3 · with T4, T5" for one table of a booking that spans several. */
export function groupLineFor(tableId: string, group: ReadonlyArray<{ id: string; name: string }>): string | null {
  if (group.length < 2) return null;
  const i = group.findIndex((g) => g.id === tableId);
  if (i < 0) return null;
  return `Table ${i + 1} of ${group.length} · with ${group
    .filter((g) => g.id !== tableId)
    .map((g) => g.name)
    .join(", ")}`;
}

const styles = StyleSheet.create({
  loading: { minHeight: 160, alignItems: "center", justifyContent: "center" },
  webWrap: { position: "absolute", left: 0, top: 0, width: 0, height: 0, overflow: "visible" },
});
