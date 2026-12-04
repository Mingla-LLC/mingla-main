/**
 * #3729 — VenueFloorCanvas: the ONE floor renderer for the public venue page,
 * the Explorer booking sheet, the Host floor editor and the Host live floor.
 *
 * The room, landmarks, tables and chairs are drawn with react-native-svg in
 * plan units (1000 wide). On top sits a layer of real buttons, one per table,
 * that carries the table's name, seat badge and state word in fixed px (label
 * style A) and is at least 44 x 44 px however small the drawn table is, so
 * taps and screen readers work the same on web and native.
 *
 * The renderer is gesture-free: the Host editor wraps each table's button
 * (`wrapTable`) with its own gestures; guests only tap.
 */
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, Ellipse, G, Line, Path, Pattern, Rect, Text as SvgText } from "react-native-svg";

import type { FloorColors } from "./floorColors";
import { layoutTableLabels, nameWidth, SMALL_TABLE_PX, type TableLabel } from "./floorLabels";
import { chairLayout } from "./floorChairs";
import {
  coveredBounds,
  LANDMARK_LABEL,
  PLAN_WIDTH,
  roomHeight,
  type FloorRoom,
  type Landmark,
  type PlanBox,
  type TableShape,
} from "./floorRoom";

export type FloorTableState =
  // guest
  | "free"
  | "yours"
  | "combine"
  | "taken"
  | "wrong_size"
  | "staff"
  // host live floor
  | "live_free"
  | "booked"
  | "seated"
  | "pending"
  | "next"
  // host editor / seating mode
  | "plain"
  | "warn"
  | "fit"
  | "dim";

export interface FloorCanvasTable {
  id: string;
  name: string;
  shape: TableShape;
  box: PlanBox;
  seats: number;
  state: FloorTableState;
  /** The state word drawn in a pill under the table (null: no word). */
  word: string | null;
  accessibilityLabel: string;
  /** Position in a group of chosen tables ("Yours · 2"). */
  order?: number | null;
  /** Taps do nothing (taken, staff choose, wrong size). */
  disabled?: boolean;
}

export interface HitFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  /** px per plan unit. */
  scale: number;
}

export interface VenueFloorCanvasProps {
  room: FloorRoom;
  tables: readonly FloorCanvasTable[];
  colors: FloorColors;
  selectedId?: string | null;
  /** The table being dragged (drawn lifted: bigger, with a shadow). */
  liftedId?: string | null;
  onPressTable?: (id: string) => void;
  onPressLandmark?: (id: string) => void;
  /** The editor's gesture wrapper around a table's button. */
  wrapTable?: (table: FloorCanvasTable, child: React.ReactElement, frame: HitFrame) => React.ReactElement;
  wrapLandmark?: (landmark: Landmark, child: React.ReactElement, frame: HitFrame) => React.ReactElement;
  /** Dotted lines between tables of one booking / one group. */
  links?: ReadonlyArray<readonly [string, string]>;
  showGrid?: boolean;
  showChairs?: boolean;
  /** Fixed drawing width in px (tests, the editor); measured otherwise. */
  width?: number;
  accessibilityLabel?: string;
  testID?: string;
  /** Prefix for each table / landmark button's testID (defaults to testID). */
  itemTestIDPrefix?: string;
}

/** Every table hit area is at least this big (px), centred on the table. */
export const MIN_HIT = 44;
export { SMALL_TABLE_PX };

interface TableLook {
  fill: string;
  stroke: string;
  strokeWidth: number;
  dash?: string;
  hatch: boolean;
  chair: string;
}

function tableLook(state: FloorTableState, c: FloorColors): TableLook {
  switch (state) {
    case "free":
      return { fill: c.tableFill, stroke: c.accent, strokeWidth: 5, hatch: false, chair: c.chairFree };
    case "yours":
      return { fill: c.accent, stroke: c.accent, strokeWidth: 5, hatch: false, chair: c.chairFree };
    case "combine":
      return { fill: c.tableFill, stroke: c.accent, strokeWidth: 4, dash: "22 10", hatch: false, chair: c.chairFree };
    case "taken":
      return { fill: c.muted, stroke: c.muted, strokeWidth: 0, hatch: true, chair: c.chair };
    case "staff":
      return { fill: c.muted, stroke: c.inkMuted, strokeWidth: 4, dash: "4 8", hatch: false, chair: c.chair };
    case "wrong_size":
      return { fill: c.roomFill, stroke: c.inkMuted, strokeWidth: 3.5, dash: "14 10", hatch: false, chair: c.chair };
    case "booked":
      return { fill: c.live.bookedTint, stroke: c.live.booked, strokeWidth: 5, hatch: false, chair: c.chair };
    case "seated":
      return { fill: c.live.seatedTint, stroke: c.live.seated, strokeWidth: 5, hatch: false, chair: c.chair };
    case "pending":
      return { fill: c.live.pendingTint, stroke: c.live.pending, strokeWidth: 4, dash: "14 10", hatch: false, chair: c.chair };
    case "warn":
      return { fill: c.live.pendingTint, stroke: c.live.pending, strokeWidth: 5, dash: "14 10", hatch: false, chair: c.chair };
    case "fit":
      return { fill: c.tableFill, stroke: c.ink, strokeWidth: 5, hatch: false, chair: c.chairFree };
    case "dim":
      return { fill: c.muted, stroke: c.inkMuted, strokeWidth: 3, dash: "4 8", hatch: false, chair: c.chair };
    case "next":
      return { fill: c.tableFill, stroke: c.inkMuted, strokeWidth: 4, dash: "8 6", hatch: false, chair: c.chair };
    case "live_free":
    case "plain":
    default:
      return { fill: c.tableFill, stroke: c.wall, strokeWidth: 3, hatch: false, chair: c.chair };
  }
}

function TableBody({ shape, w, h, look, hatchId }: { shape: TableShape; w: number; h: number; look: TableLook; hatchId: string }): React.ReactElement {
  const common = {
    fill: look.fill,
    stroke: look.strokeWidth > 0 ? look.stroke : "none",
    strokeWidth: look.strokeWidth,
    strokeDasharray: look.dash,
  };
  const body =
    shape === "round" || shape === "high_top" ? (
      <Ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} {...common} />
    ) : (
      <Rect x={0} y={0} width={w} height={h} rx={shape === "sofa" ? 18 : shape === "booth" ? 12 : 10} {...common} />
    );
  const hatch = look.hatch ? (
    shape === "round" || shape === "high_top" ? (
      <Ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} fill={`url(#${hatchId})`} />
    ) : (
      <Rect x={0} y={0} width={w} height={h} rx={10} fill={`url(#${hatchId})`} />
    )
  ) : null;
  return (
    <>
      {body}
      {hatch}
    </>
  );
}

function LandmarkShape({ l, c }: { l: Landmark; c: FloorColors }): React.ReactElement {
  const { w, h } = l;
  const label = LANDMARK_LABEL[l.kind];
  const fontSize = Math.max(22, Math.min(32, h * 0.45));
  let art: React.ReactElement;
  switch (l.kind) {
    case "bar":
      art = (
        <>
          <Rect x={0} y={0} width={w} height={h} rx={10} fill={c.landmark} stroke={c.wall} strokeWidth={3} />
          {Array.from({ length: Math.max(2, Math.floor(w / 40)) }, (_, k) => (
            <Circle key={k} cx={20 + k * 40} cy={10} r={5} fill={c.landmarkInk} opacity={0.5} />
          ))}
        </>
      );
      break;
    case "stage":
      art = (
        <>
          <Rect x={0} y={0} width={w} height={h} rx={8} fill={c.landmark} stroke={c.wall} strokeWidth={3} />
          {Array.from({ length: Math.max(1, Math.floor((w + h) / 40)) }, (_, k) => (
            <Line key={k} x1={k * 40} y1={0} x2={k * 40 - h} y2={h} stroke={c.hatch} strokeWidth={3} />
          ))}
        </>
      );
      break;
    case "door":
      art = (
        <>
          <Rect x={0} y={0} width={w} height={h} fill={c.roomFill} />
          <Path d={`M 0 ${h} A ${w} ${w} 0 0 1 ${w} ${h - w}`} stroke={c.inkMuted} strokeWidth={3} strokeDasharray="8 6" fill="none" />
        </>
      );
      break;
    case "window":
      art = (
        <>
          <Rect x={0} y={0} width={w} height={h} fill={c.landmark} stroke={c.wall} strokeWidth={3} />
          <Line x1={0} y1={h / 2} x2={w} y2={h / 2} stroke={c.wall} strokeWidth={2} />
        </>
      );
      break;
    case "dance_floor":
      art = (
        <>
          <Rect x={0} y={0} width={w} height={h} rx={8} fill={c.landmark} stroke={c.wall} strokeWidth={3} />
          <Rect x={0} y={0} width={w / 2} height={h / 2} fill={c.muted} />
          <Rect x={w / 2} y={h / 2} width={w / 2} height={h / 2} fill={c.muted} />
        </>
      );
      break;
    case "kitchen":
    default:
      art = (
        <>
          <Rect x={0} y={0} width={w} height={h} rx={8} fill={c.landmark} stroke={c.wall} strokeWidth={3} />
          <Line x1={0} y1={0} x2={w} y2={h} stroke={c.hatch} strokeWidth={2} />
          <Line x1={w} y1={0} x2={0} y2={h} stroke={c.hatch} strokeWidth={2} />
        </>
      );
  }
  return (
    <G transform={`translate(${l.x} ${l.y}) rotate(${l.rotation} ${w / 2} ${h / 2})`}>
      {art}
      {w >= 60 && h >= 20 ? (
        <SvgText x={w / 2} y={h / 2 + fontSize / 3} fontSize={fontSize} fontWeight="600" fill={c.landmarkInk} textAnchor="middle">
          {label}
        </SvgText>
      ) : null}
    </G>
  );
}

function RoomOutline({ room, height, c }: { room: FloorRoom; height: number; c: FloorColors }): React.ReactElement {
  const inset = 4;
  if (room.shape === "round") {
    return <Ellipse cx={PLAN_WIDTH / 2} cy={height / 2} rx={PLAN_WIDTH / 2 - inset} ry={height / 2 - inset} fill={c.roomFill} stroke={c.wall} strokeWidth={8} />;
  }
  if (room.shape === "l_shape") {
    const cutW = PLAN_WIDTH * 0.42;
    const cutH = height * 0.42;
    const r = PLAN_WIDTH - inset;
    const b = height - inset;
    const d = `M ${inset} ${inset} L ${r - cutW} ${inset} L ${r - cutW} ${cutH} L ${r} ${cutH} L ${r} ${b} L ${inset} ${b} Z`;
    return <Path d={d} fill={c.roomFill} stroke={c.wall} strokeWidth={8} strokeLinejoin="round" />;
  }
  return <Rect x={inset} y={inset} width={PLAN_WIDTH - inset * 2} height={height - inset * 2} rx={22} fill={c.roomFill} stroke={c.wall} strokeWidth={8} />;
}

function PersonGlyph({ color }: { color: string }): React.ReactElement {
  return (
    <Svg width={9} height={10} viewBox="0 0 9 10">
      <Circle cx={4.5} cy={2.6} r={2.3} fill={color} />
      <Path d="M0.5 10 C0.5 6.6 2.3 5.4 4.5 5.4 C6.7 5.4 8.5 6.6 8.5 10 Z" fill={color} />
    </Svg>
  );
}

let canvasCount = 0;

export function VenueFloorCanvas({
  room,
  tables,
  colors: c,
  selectedId = null,
  liftedId = null,
  onPressTable,
  onPressLandmark,
  wrapTable,
  wrapLandmark,
  links = [],
  showGrid = false,
  showChairs = true,
  width: fixedWidth,
  accessibilityLabel = "Floor plan",
  testID = "venue-floor-canvas",
  itemTestIDPrefix,
}: VenueFloorCanvasProps): React.ReactElement {
  const itemPrefix = itemTestIDPrefix ?? testID;
  const [measured, setMeasured] = useState(0);
  const [hatchId] = useState(() => {
    canvasCount += 1;
    return `floor-hatch-${canvasCount}`;
  });
  const onLayout = (e: LayoutChangeEvent): void => {
    if (fixedWidth !== undefined) return;
    const w = e.nativeEvent.layout.width;
    if (Math.abs(w - measured) > 0.5) setMeasured(w);
  };
  const width = fixedWidth ?? measured;
  const planH = roomHeight(room.shape);
  const scale = width / PLAN_WIDTH;
  const height = planH * scale;
  const byId = new Map(tables.map((t) => [t.id, t]));
  const labels = useMemo(
    () =>
      width > 0
        ? layoutTableLabels(
            tables.map((t) => ({ id: t.id, name: t.name, box: t.box, seats: t.seats, word: t.word })),
            scale,
            width,
            height,
            room.landmarks,
          )
        : new Map<string, TableLabel>(),
    [tables, scale, width, height, room.landmarks],
  );
  // Fallback b: tables shown as a numbered marker are listed, in full, under the map.
  const markerRows = tables
    .flatMap((t) => {
      const m = labels.get(t.id)?.marker;
      return m == null ? [] : [{ id: t.id, n: m.n, text: [t.name, t.word].filter((x) => x !== null && x.length > 0).join(" · ") }];
    })
    .sort((a, b) => a.n - b.n);
  const centre = (t: FloorCanvasTable): { x: number; y: number } => ({ x: t.box.x + t.box.w / 2, y: t.box.y + t.box.h / 2 });
  // The lifted table draws last (on top).
  const ordered = liftedId === null ? tables : [...tables.filter((t) => t.id !== liftedId), ...tables.filter((t) => t.id === liftedId)];

  return (
    <View onLayout={onLayout} style={fixedWidth !== undefined ? { width: fixedWidth } : styles.measure} testID={testID}>
      {width > 0 ? (
        <View style={{ width, height }} accessibilityLabel={accessibilityLabel}>
          <Svg width={width} height={height} viewBox={`0 0 ${PLAN_WIDTH} ${planH}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Defs>
              <Pattern id={hatchId} patternUnits="userSpaceOnUse" width={16} height={16} patternTransform="rotate(45)">
                <Line x1={0} y1={0} x2={0} y2={16} stroke={c.hatch} strokeWidth={6} />
              </Pattern>
            </Defs>
            <Rect x={0} y={0} width={PLAN_WIDTH} height={planH} fill={c.page} />
            <RoomOutline room={room} height={planH} c={c} />
            {showGrid
              ? Array.from({ length: Math.floor(PLAN_WIDTH / 50) - 1 }, (_, k) => (
                  <Line key={`gx${k}`} x1={(k + 1) * 50} y1={8} x2={(k + 1) * 50} y2={planH - 8} stroke={c.grid} strokeWidth={2} />
                )).concat(
                  Array.from({ length: Math.floor(planH / 50) - 1 }, (_, k) => (
                    <Line key={`gy${k}`} x1={8} y1={(k + 1) * 50} x2={PLAN_WIDTH - 8} y2={(k + 1) * 50} stroke={c.grid} strokeWidth={2} />
                  )),
                )
              : null}
            {room.landmarks.map((l) => (
              <LandmarkShape key={l.id} l={l} c={c} />
            ))}
            {links.map(([a, b], i) => {
              const ta = byId.get(a);
              const tb = byId.get(b);
              if (ta === undefined || tb === undefined) return null;
              const pa = centre(ta);
              const pb = centre(tb);
              return <Line key={`link${i}`} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y} stroke={tableLook(ta.state, c).stroke} strokeWidth={4} strokeDasharray="4 10" strokeLinecap="round" />;
            })}
            {ordered.map((t) => {
              const look = tableLook(t.state, c);
              const lifted = t.id === liftedId;
              const { w, h } = t.box;
              const layout = showChairs ? chairLayout(t.shape, t.box, t.seats) : { chairs: [], benches: [] };
              const lift = lifted ? ` translate(${w / 2} ${h / 2}) scale(1.04) translate(${-w / 2} ${-h / 2})` : "";
              return (
                <G key={t.id} transform={`translate(${t.box.x} ${t.box.y}) rotate(${t.box.rotation} ${w / 2} ${h / 2})${lift}`}>
                  {lifted ? <Rect x={6} y={10} width={w} height={h} rx={14} fill={c.ink} opacity={0.18} /> : null}
                  {layout.benches.map((b, i) => (
                    <Rect key={`b${i}`} x={b.x} y={b.y} width={b.w} height={b.h} rx={8} fill={look.chair} />
                  ))}
                  {layout.chairs.map((ch, i) =>
                    ch.kind === "stool" ? (
                      <Circle key={`c${i}`} cx={ch.x} cy={ch.y} r={9} fill={look.chair} />
                    ) : (
                      <Rect
                        key={`c${i}`}
                        x={ch.x - 11}
                        y={ch.y - 9}
                        width={22}
                        height={18}
                        rx={6}
                        fill={look.chair}
                        transform={`rotate(${ch.facing} ${ch.x} ${ch.y})`}
                      />
                    ),
                  )}
                  <TableBody shape={t.shape} w={w} h={h} look={look} hatchId={hatchId} />
                  {selectedId === t.id ? (
                    t.shape === "round" || t.shape === "high_top" ? (
                      <Ellipse cx={w / 2} cy={h / 2} rx={w / 2 + 10} ry={h / 2 + 10} fill="none" stroke={c.ring} strokeWidth={6} />
                    ) : (
                      <Rect x={-10} y={-10} width={w + 20} height={h + 20} rx={16} fill="none" stroke={c.ring} strokeWidth={6} />
                    )
                  ) : null}
                </G>
              );
            })}
            {tables.map((t) => {
              const ld = labels.get(t.id)?.leader;
              if (ld === undefined || ld === null) return null;
              return (
                <Line key={`lead-${t.id}`} x1={ld.x1 / scale} y1={ld.y1 / scale} x2={ld.x2 / scale} y2={ld.y2 / scale} stroke={c.inkMuted} strokeWidth={2 / scale} strokeLinecap="round" />
              );
            })}
          </Svg>
          {room.landmarks.map((l) => {
            if (onPressLandmark === undefined) return null;
            const cb = coveredBounds(l);
            const frame: HitFrame = {
              left: cb.left * scale,
              top: cb.top * scale,
              width: Math.max(MIN_HIT, (cb.right - cb.left) * scale),
              height: Math.max(MIN_HIT, (cb.bottom - cb.top) * scale),
              scale,
            };
            const child = (
              <Pressable
                key={l.id}
                onPress={() => onPressLandmark(l.id)}
                accessibilityRole="button"
                accessibilityLabel={LANDMARK_LABEL[l.kind]}
                style={[styles.hit, { left: frame.left, top: frame.top, width: frame.width, height: frame.height }]}
                testID={`${itemPrefix}-landmark-${l.id}`}
              />
            );
            return wrapLandmark !== undefined ? <React.Fragment key={l.id}>{wrapLandmark(l, child, frame)}</React.Fragment> : child;
          })}
          {ordered.map((t) => {
            const cb = coveredBounds(t.box);
            const dw = (cb.right - cb.left) * scale;
            const dh = (cb.bottom - cb.top) * scale;
            const cx = ((cb.left + cb.right) / 2) * scale;
            const cy = ((cb.top + cb.bottom) / 2) * scale;
            const hw = Math.max(MIN_HIT, dw);
            const hh = Math.max(MIN_HIT, dh);
            const frame: HitFrame = { left: cx - hw / 2, top: cy - hh / 2, width: hw, height: hh, scale };
            const lab = labels.get(t.id);
            const nameInside = lab?.nameInside ?? false;
            const onAccent = t.state === "yours";
            const lifted = t.id === liftedId;
            // Label rects are in map px; the button's children are positioned from the button's own corner.
            const rel = (r: { left: number; top: number }): { left: number; top: number } => ({ left: r.left - frame.left, top: r.top - frame.top });
            const disabled = t.disabled === true || onPressTable === undefined;
            const child = (
              <Pressable
                key={t.id}
                onPress={!disabled ? () => onPressTable?.(t.id) : undefined}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={t.accessibilityLabel}
                accessibilityState={{ selected: t.state === "yours" || selectedId === t.id, disabled: t.disabled === true }}
                style={[styles.hit, { left: frame.left, top: frame.top, width: hw, height: hh }, lifted ? [styles.lifted, { shadowColor: c.ink }] : null]}
                testID={`${itemPrefix}-table-${t.id}`}
              >
                {nameInside ? (
                  <Text numberOfLines={1} ellipsizeMode="clip" allowFontScaling={false} style={[styles.name, { color: onAccent ? c.accentInk : c.ink, width: nameWidth(t.name) }]}>
                    {t.name}
                  </Text>
                ) : null}
                {lab?.marker != null ? (
                  <View
                    pointerEvents="none"
                    style={[styles.marker, { ...rel(lab.marker.rect), width: lab.marker.rect.width, height: lab.marker.rect.height, backgroundColor: c.plate, borderColor: onAccent ? c.accentInk : c.plateBorder }]}
                    testID={`${itemPrefix}-marker-${t.id}`}
                  >
                    <Text allowFontScaling={false} style={[styles.markerText, { color: c.ink }]}>
                      {lab.marker.n}
                    </Text>
                  </View>
                ) : null}
                {lab?.badge != null && t.seats > 0 ? (
                  <View
                    pointerEvents="none"
                    style={[
                      styles.badge,
                      { ...rel(lab.badge), backgroundColor: onAccent ? c.accent : c.plate, borderColor: onAccent ? c.accentInk : c.plateBorder },
                    ]}
                  >
                    <PersonGlyph color={onAccent ? c.accentInk : c.inkMuted} />
                    <Text allowFontScaling={false} style={[styles.badgeText, { color: onAccent ? c.accentInk : c.ink }]}>
                      {t.seats}
                    </Text>
                  </View>
                ) : null}
                {lab?.pill != null ? (
                  <View
                    pointerEvents="none"
                    style={[
                      styles.pill,
                      {
                        ...rel(lab.pill),
                        width: lab.pill.width,
                        height: lab.pill.height,
                        borderRadius: lab.stacked ? 8 : 10,
                        backgroundColor: onAccent ? c.accent : c.plate,
                        borderColor: onAccent ? c.accent : c.plateBorder,
                        borderStyle: t.state === "wrong_size" ? "dashed" : "solid",
                      },
                    ]}
                  >
                    {lab.pillLines.map((line, i) => (
                      <Text
                        key={i}
                        numberOfLines={1}
                        ellipsizeMode="clip"
                        allowFontScaling={false}
                        style={[styles.pillText, { color: onAccent ? c.accentInk : t.state === "wrong_size" ? c.inkMuted : c.ink }]}
                        testID={`${itemPrefix}-pill-${t.id}`}
                      >
                        {line}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </Pressable>
            );
            return wrapTable !== undefined ? <React.Fragment key={t.id}>{wrapTable(t, child, frame)}</React.Fragment> : child;
          })}
        </View>
      ) : (
        <View style={styles.placeholder} />
      )}
      {markerRows.length > 0 ? (
        <View style={styles.markerList} accessibilityLabel="Numbered tables on the map" testID={`${testID}-markers`}>
          {markerRows.map((r) => (
            <View key={r.id} style={styles.markerRow} accessible accessibilityLabel={`${r.n}: ${r.text}`} testID={`${testID}-markers-${r.id}`}>
              <View style={[styles.marker, styles.markerInline, { backgroundColor: c.plate, borderColor: c.plateBorder }]}>
                <Text style={[styles.markerText, { color: c.ink }]}>{r.n}</Text>
              </View>
              <Text style={[styles.markerRowText, { color: c.ink }]}>{r.text}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export interface FloorLegendItem {
  state: FloorTableState;
  label: string;
}

/** The legend: every state as a swatch AND a word. */
export function VenueFloorLegend({ items, colors, textColor }: { items: readonly FloorLegendItem[]; colors: FloorColors; textColor?: string }): React.ReactElement {
  return (
    <View style={styles.legend} accessibilityLabel={`Legend: ${items.map((i) => i.label).join(", ")}`}>
      {items.map((i) => {
        const look = tableLook(i.state, colors);
        return (
          <View key={i.label} style={styles.legendItem}>
            <Svg width={18} height={18} viewBox="0 0 18 18">
              <Rect
                x={2}
                y={2}
                width={14}
                height={14}
                rx={4}
                fill={look.fill}
                stroke={look.strokeWidth > 0 ? look.stroke : colors.hatch}
                strokeWidth={2}
                strokeDasharray={look.dash !== undefined ? "3 2" : undefined}
              />
            </Svg>
            <Text style={[styles.legendText, { color: textColor ?? colors.inkMuted }]}>{i.label}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  measure: { width: "100%" },
  placeholder: { height: 220 },
  hit: { position: "absolute", alignItems: "center", justifyContent: "center", overflow: "visible" },
  lifted: { transform: [{ scale: 1.04 }], shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 8 }, elevation: 8 },
  name: { fontSize: 13, lineHeight: 16, fontWeight: "700", textAlign: "center" },
  badge: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 4,
    height: 16,
    borderRadius: 8,
    borderWidth: 1,
  },
  badgeText: { fontSize: 11, lineHeight: 13, fontWeight: "700" },
  pill: {
    position: "absolute",
    paddingHorizontal: 6,
    alignItems: "center",
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: "center",
  },
  pillText: { fontSize: 11, lineHeight: 14, fontWeight: "600" },
  marker: { position: "absolute", alignItems: "center", justifyContent: "center", borderRadius: 9, borderWidth: 1 },
  markerInline: { position: "relative", minWidth: 18, height: 18, paddingHorizontal: 3 },
  markerText: { fontSize: 11, lineHeight: 13, fontWeight: "700" },
  markerList: { gap: 4, paddingTop: 8 },
  markerRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 22 },
  markerRowText: { fontSize: 13, lineHeight: 18, fontWeight: "600", flexShrink: 1 },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "center" },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  legendText: { fontSize: 13, lineHeight: 18 },
});
