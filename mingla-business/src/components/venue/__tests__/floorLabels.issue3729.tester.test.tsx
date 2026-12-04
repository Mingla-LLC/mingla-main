/**
 * #3729 retest (tester's adversarial test, committed by the implementor at
 * L3 with the hard-placement fix) — label layout on the REAL Lantern Room
 * coordinates (production venue_tables, read 2026-12-04).
 *
 * Map widths: buyer web at a 390 px window draws the map at 324 px; Explorer
 * (native) at 390 px is about 330 to 340 px; the host editor on a phone about
 * 358 px; buyer web at 1280 px is about 578 to 600 px. A sweep over every
 * width from 280 to 720 px backs those spot checks up.
 *
 * MINGLA-INVARIANT: I-3729-FLOOR-LABELS-HARD | issue #3729 | layoutTableLabels never returns a pill on a pill, badge or marker, a pill or badge on any table body, a pill that reads as another table's (centre nearer another table without a leader, or hugging another table), a leader line through another table, pill, badge or marker, or anything outside the map; pill widths are an upper bound of the rendered text, so a table name is never cut.
 *
 * FAILS-ON-REVERT: at a8c692c6e4 (cost-based placement, 6.3 px per character)
 * this fails pillWidth("M3"), Main room at 324 px (pill H1 on pill M2, five
 * leader crossings) and Terrace at 324 px (leader T2 crosses pill T1).
 */
import React from "react";
import { beforeAll, describe, expect, it } from "@jest/globals";
import {
  bodyRect,
  centreDistance,
  rectGap,
  layoutTableLabels,
  pillText,
  pillWidth,
  rectsIntersect,
  segmentHitsRect,
  stackedPillWidth,
  textWidth,
  type LabelTableInput,
  type PxRect,
} from "@mingla/brand-rendering/venueFloor/floorLabels";
import { roomHeight } from "@mingla/brand-rendering/venueFloor/floorRoom";
import { warmFloorChunk } from "./warmFloorChunk";
import { FloorMap, type FloorMapTable } from "../features/floor/FloorMap";

beforeAll(warmFloorChunk);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T = (id: string, x: number, y: number, w: number, h: number, seats: number, word: string | null): LabelTableInput => ({ id, name: id, seats, word, box: { x, y, w, h, rotation: 0 } });
// Main room, party 4, M1 + M2 chosen (the shot-04 state).
const MAIN_GROUP: LabelTableInput[] = [
  T("H1", 880, 40, 60, 60, 2, "Not needed"),
  T("M1", 640, 40, 80, 80, 2, "Yours · 1"),
  T("M2", 760, 40, 80, 80, 2, "Yours · 2"),
  T("M3", 520, 160, 120, 90, 4, null),
  T("M4", 760, 160, 180, 80, 6, null),
  T("M5", 40, 280, 120, 90, 4, null),
  T("M6", 280, 280, 230, 90, 8, "Staff choose"),
];
// Main room, party 4, nothing chosen yet (the shot-10 state).
const MAIN_PARTY4: LabelTableInput[] = MAIN_GROUP.map((t) => ({ ...t, word: t.id === "M6" ? "Staff choose" : ["H1", "M1", "M2"].includes(t.id) ? "Add to group" : null }));
// Main room, party 14, M4 + M3 chosen with T4 (the shot-06b state).
const MAIN_PARTY14: LabelTableInput[] = MAIN_GROUP.map((t) => ({
  ...t,
  word: t.id === "M4" ? "Yours · 1" : t.id === "M3" ? "Yours · 2" : t.id === "M6" ? "Staff choose" : "Not needed",
}));
const TERRACE: LabelTableInput[] = [
  T("T1", 520, 40, 80, 80, 2, "Add to group"),
  T("T2", 640, 40, 80, 80, 2, "Add to group"),
  T("T3", 760, 40, 120, 90, 4, null),
  T("T4", 40, 160, 150, 90, 6, null),
];
const TERRACE_PARTY14: LabelTableInput[] = TERRACE.map((t) => ({ ...t, word: t.id === "T4" ? "Yours · 3" : "Not needed" }));
// Host editor: every table carries its seat line ("2 seats").
const HOST_MAIN: LabelTableInput[] = MAIN_GROUP.map((t) => ({ ...t, word: `${t.seats} seats` }));
const HOST_TERRACE: LabelTableInput[] = TERRACE.map((t) => ({ ...t, word: `${t.seats} seats` }));

const segHits = (l: { x1: number; y1: number; x2: number; y2: number }, r: PxRect): boolean => segmentHitsRect(l.x1, l.y1, l.x2, l.y2, r);

function problems(tables: LabelTableInput[], mapW: number, shape: "rect" | "wide"): string[] {
  const scale = mapW / 1000;
  const mapH = roomHeight(shape) * scale;
  const labels = layoutTableLabels(tables, scale, mapW, mapH);
  const out: string[] = [];
  const rects: Array<{ key: string; owner: string; kind: "pill" | "badge" | "marker"; r: PxRect }> = [];
  for (const t of tables) {
    const l = labels.get(t.id);
    if (l === undefined) {
      out.push(`no label for ${t.id}`);
      continue;
    }
    if (l.pill !== null) rects.push({ key: `pill ${t.id}`, owner: t.id, kind: "pill", r: l.pill });
    if (l.badge !== null) rects.push({ key: `badge ${t.id}`, owner: t.id, kind: "badge", r: l.badge });
    if (l.marker !== null) rects.push({ key: `marker ${t.id}`, owner: t.id, kind: "marker", r: l.marker.rect });
    // The name is shown somewhere, in full: inside, in the pill, or on a marker listed under the map.
    const shown = l.nameInside || l.pillLines[0] === t.name || l.pillLines[0]?.startsWith(`${t.name} · `) === true || l.marker !== null;
    if (l.stacked && (l.pillLines.length !== 2 || l.pillLines[0] !== t.name || l.pillLines[1] !== t.word)) out.push(`stacked pill ${t.id} lines wrong`);
    if (!shown) out.push(`name ${t.id} not shown`);
    const need = l.stacked && t.word !== null ? stackedPillWidth(t.name, t.word) : pillWidth(l.pillText);
    if (l.pill !== null && l.pill.width < need) out.push(`pill ${t.id} narrower than its text`);
    if (l.pill !== null && !l.wordHidden && t.word !== null && l.pillText !== pillText(l.nameInside ? null : t.name, t.word)) out.push(`pill ${t.id} text changed`);
  }
  for (const a of rects) {
    if (a.r.left < -0.001 || a.r.top < -0.001 || a.r.left + a.r.width > mapW + 0.001 || a.r.top + a.r.height > mapH + 0.001) out.push(`${a.key} off the map`);
    for (const t of tables) {
      if (a.kind !== "pill" && t.id === a.owner) continue; // badges and markers sit on their own table
      if (rectsIntersect(a.r, bodyRect(t.box, scale))) out.push(`${a.key} on table ${t.id}`);
    }
    if (a.kind === "pill") {
      const own = centreDistance(a.r, bodyRect((tables.find((t) => t.id === a.owner) as LabelTableInput).box, scale));
      const tied = labels.get(a.owner)?.leader != null;
      for (const t of tables) {
        if (t.id === a.owner) continue;
        const other = bodyRect(t.box, scale);
        // Untied pills must be nearest their own table; tied pills keep 8 px clear of every other table.
        if (!tied && centreDistance(a.r, other) <= own) out.push(`${a.key} nearer table ${t.id}`);
        if (tied && centreDistance(a.r, other) <= own && rectGap(a.r, other) < 8) out.push(`${a.key} hugs table ${t.id}`);
      }
    }
  }
  for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) if (rectsIntersect(rects[i].r, rects[j].r)) out.push(`${rects[i].key} on ${rects[j].key}`);
  for (const t of tables) {
    const l = labels.get(t.id);
    if (l === undefined || l.leader === null) continue;
    const ld = l.leader;
    for (const p of [
      [ld.x1, ld.y1],
      [ld.x2, ld.y2],
    ] as const)
      if (p[0] < 0 || p[1] < 0 || p[0] > mapW || p[1] > mapH) out.push(`leader ${t.id} off the map`);
    for (const o of tables) if (o.id !== t.id && segHits(ld, bodyRect(o.box, scale))) out.push(`leader ${t.id} crosses table ${o.id}`);
    for (const r of rects) if (r.owner !== t.id && segHits(ld, r.r)) out.push(`leader ${t.id} crosses ${r.key}`);
  }
  return out;
}

describe("#3729 retest: labels on the real Lantern Room plan", () => {
  it("a two-character name pill is wide enough for the name (11 px bold + 6 px padding each side + border)", () => {
    // Rendered in Chrome: "M3" needs 20 px of text inside 2 x 6 px padding and a 1 px border each side = 34 px.
    expect(pillWidth("M3")).toBeGreaterThanOrEqual(34);
    expect(textWidth("M3", 11)).toBeGreaterThanOrEqual(20);
  });
  it("the width model is an upper bound of the rendered text (Chrome measureText, system font stack, 4 Dec 2026)", () => {
    // Measured widths (px) at 11 px weight 700 and 13 px weight 700 with the RN web stack
    // (-apple-system, system-ui, Segoe UI, Roboto, Helvetica, Arial). Weight 600 is narrower still.
    const at11: Array<[string, number]> = [
      ["M3", 17.5], ["H1", 14.4], ["Not needed", 64.4], ["Yours · 2", 48.5], ["Staff choose", 71.0], ["Add to group", 72.4],
      ["H1 · Not needed", 88.4], ["M2 · Yours · 2", 75.4], ["Wrong size", 61.8], ["Taken", 32.8], ["2 seats", 40.4], ["Overlaps", 49.8],
      ["2 to 4 guests", 72.8], ["MWmw", 40.3], ["abcdefghijklmnopqrstuvwxyz", 165.5], ["ABCDEFGHIJKLMNOPQRSTUVWXYZ", 204.7], ["0123456789", 72.3],
    ];
    for (const [s, px] of at11) expect([s, textWidth(s, 11) >= px]).toEqual([s, true]);
    for (const [s, px] of [["M3", 20.3], ["H1", 16.7], ["Not needed", 74.5]] as const) expect([s, textWidth(s, 13) >= px]).toEqual([s, true]);
  });
  // 324: buyer web at 390. 336: Explorer at 390. 358: host editor on a phone. 578 / 600: buyer web at 1280.
  for (const w of [324, 336, 358, 578, 600]) {
    it(`Main room, party 4 with M1 + M2: no overlap, no crossing, nothing cut at ${w} px`, () => {
      expect(problems(MAIN_GROUP, w, "rect")).toEqual([]);
    });
    it(`Main room, party 4: clean at ${w} px`, () => {
      expect(problems(MAIN_PARTY4, w, "rect")).toEqual([]);
    });
    it(`Main room, party 14: clean at ${w} px`, () => {
      expect(problems(MAIN_PARTY14, w, "rect")).toEqual([]);
    });
    it(`Terrace, party 4: clean at ${w} px`, () => {
      expect(problems(TERRACE, w, "wide")).toEqual([]);
    });
    it(`Terrace, party 14: clean at ${w} px`, () => {
      expect(problems(TERRACE_PARTY14, w, "wide")).toEqual([]);
    });
    it(`host editor seat pills: clean, and M2's pill is nearer M2 than M1 at ${w} px`, () => {
      expect(problems(HOST_MAIN, w, "rect")).toEqual([]);
      expect(problems(HOST_TERRACE, w, "wide")).toEqual([]);
    });
  }
  it("every width from 280 to 720 px is clean for every state", () => {
    const bad: string[] = [];
    for (let w = 280; w <= 720; w += 2) {
      for (const [name, tables, shape] of [
        ["main-group", MAIN_GROUP, "rect"],
        ["main-4", MAIN_PARTY4, "rect"],
        ["main-14", MAIN_PARTY14, "rect"],
        ["terrace", TERRACE, "wide"],
        ["terrace-14", TERRACE_PARTY14, "wide"],
        ["host-main", HOST_MAIN, "rect"],
        ["host-terrace", HOST_TERRACE, "wide"],
      ] as const) {
        for (const p of problems([...tables], w, shape)) bad.push(`${name} @${w}: ${p}`);
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });
  it("at desktop widths every state word is shown (no fallback needed)", () => {
    // At 578 px H1 (top-right corner, 23 px from M2, 35 px above M4) has no legal spot for
    // "H1 · Not needed", so it shows "H1" and its fill carries the state (fallback a).
    for (const w of [600, 720]) {
      for (const [tables, shape] of [
        [MAIN_GROUP, "rect"],
        [MAIN_PARTY14, "rect"],
        [TERRACE_PARTY14, "wide"],
      ] as const) {
        const labels = layoutTableLabels(tables, w / 1000, w, roomHeight(shape) * (w / 1000));
        for (const t of tables) expect([w, t.id, labels.get(t.id)?.wordHidden, labels.get(t.id)?.marker]).toEqual([w, t.id, false, null]);
      }
    }
  });
});

describe("#3729 retest: the host editor map draws what the layout returns, in full", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const TR = require("react-test-renderer") as {
    act: (cb: () => void) => void;
    create: (el: React.ReactElement) => { root: { findAll: (p: (n: { props: Record<string, unknown>; type: unknown }) => boolean) => Array<{ props: Record<string, unknown> }>; findByProps: (p: Record<string, unknown>) => { props: Record<string, unknown> } } };
  };
  const tables: FloorMapTable[] = HOST_MAIN.map((t) => ({
    id: t.id,
    name: t.name,
    shape: t.id === "H1" ? "high_top" : t.box.w === t.box.h ? "round" : "rect",
    box: t.box,
    seats: t.seats,
    word: t.word ?? "",
    tone: "free",
    accessibilityLabel: `${t.name}, ${t.seats} seats`,
  }));
  const render = (width: number): ReturnType<typeof TR.create> => {
    let tree!: ReturnType<typeof TR.create>;
    TR.act(() => {
      tree = TR.create(<FloorMap room={{ shape: "rect", landmarks: [] }} tables={tables} selectedId={null} onSelect={() => undefined} editing width={width} />);
    });
    return tree;
  };
  for (const width of [324, 358, 600]) {
    it(`at ${width} px: map text never scales or ellipsizes, pills are as wide as their text, every table keeps its full label`, () => {
      const tree = render(width);
      const texts = tree.root.findAll((n) => typeof n.type !== "string" && typeof n.props.children !== "undefined" && n.props.allowFontScaling === false);
      expect(texts.length).toBeGreaterThan(0);
      for (const tx of texts) {
        if (tx.props.numberOfLines !== undefined) expect(tx.props.ellipsizeMode).toBe("clip");
      }
      for (const t of tables) {
        expect(tree.root.findByProps({ testID: `floor-table-${t.id}` }).props.accessibilityLabel).toContain(`${t.name}, ${t.seats} seats`);
      }
      const labels = layoutTableLabels(HOST_MAIN, width / 1000, width, roomHeight("rect") * (width / 1000));
      for (const t of HOST_MAIN) {
        const l = labels.get(t.id);
        if (l?.marker != null) {
          // Fallback b: the legend under the map names the table and its state in full.
          const row = tree.root.findByProps({ testID: `floor-map-markers-${t.id}` });
          expect(row.props.accessibilityLabel).toBe(`${l.marker.n}: ${t.name} · ${t.word}`);
        }
      }
    });
  }
  it("at 324 px H1 has no legal pill spot and is drawn as numbered marker 1, listed under the map", () => {
    const tree = render(324);
    expect(tree.root.findByProps({ testID: "floor-marker-H1" })).toBeDefined();
    expect(tree.root.findByProps({ testID: "floor-map-markers-H1" }).props.accessibilityLabel).toBe("1: H1 · 2 seats");
  });
});
