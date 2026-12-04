/**
 * #3729 tester rework (D-1..D-4) — label layout on phone and desktop maps, the
 * host "large parties" ceiling, the move hint, and "Place them" spacing.
 *
 * MINGLA-INVARIANT: I-3729-FLOOR-LABELS-CLEAR | issue #3729 | table labels (name pills, seat badges) are placed by layoutTableLabels in packages/brand-rendering/venueFloor/floorLabels.ts: inside the map, never on another label or any table's body.
 *
 * FAILS-ON-REVERT (seen): the old canvas put every small table's pill straight
 * under it; M1, M2 and H1 at 390 px then overlap, failing "no label rectangles
 * intersect".
 */
import React from "react";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Platform } from "react-native";

import { bodyRect, layoutTableLabels, rectsIntersect, type LabelTableInput, type PxRect } from "@mingla/brand-rendering/venueFloor/floorLabels";
import { defaultTableSize, roomHeight, type PlanBox, type TableShape } from "@mingla/brand-rendering/venueFloor/floorRoom";
import { warmFloorChunk } from "./warmFloorChunk";
import { FloorMap, type FloorMapTable } from "../features/floor/FloorMap";
import { coveredBounds, groupPartyMaxOf, largePartyHint, placeUnplaced, ROOM_MARGIN, TABLE_GAP } from "../features/floor/floorModel";

beforeAll(warmFloorChunk);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Fx = { id: string; name: string; shape: TableShape; seats: number; x: number; y: number; word: string | null; pickable?: boolean };
const sized = (f: Fx): LabelTableInput => {
  const size = defaultTableSize(f.shape, f.seats);
  return { id: f.id, name: f.name, seats: f.seats, word: f.word, box: { x: f.x, y: f.y, ...size, rotation: 0 } };
};
// Lantern Room: Main room (two-tops about 120 units apart, as in the tester's repro) and Terrace.
const MAIN: Fx[] = [
  { id: "m1", name: "M1", shape: "round", seats: 2, x: 120, y: 120, word: "Add to group" },
  { id: "m2", name: "M2", shape: "round", seats: 2, x: 240, y: 120, word: "Add to group" },
  { id: "h1", name: "H1", shape: "high_top", seats: 2, x: 360, y: 130, word: "Add to group" },
  { id: "m3", name: "M3", shape: "rect", seats: 4, x: 120, y: 300, word: null },
  { id: "m4", name: "M4", shape: "booth", seats: 6, x: 320, y: 300, word: "Yours · 2" },
  { id: "m5", name: "M5", shape: "rect", seats: 4, x: 640, y: 120, word: null },
  { id: "m6", name: "M6", shape: "sofa", seats: 8, x: 560, y: 340, word: "Staff choose" },
];
const TERRACE: Fx[] = [
  { id: "t1", name: "T1", shape: "round", seats: 2, x: 100, y: 100, word: "Add to group" },
  { id: "t2", name: "T2", shape: "round", seats: 2, x: 220, y: 100, word: "Taken" },
  { id: "t3", name: "T3", shape: "rect", seats: 4, x: 420, y: 130, word: null },
  { id: "t4", name: "T4", shape: "rect", seats: 6, x: 640, y: 330, word: "Yours · 3" },
];

function checkMap(fixture: Fx[], mapW: number): void {
  const scale = mapW / 1000;
  const mapH = roomHeight("rect") * scale;
  const inputs = fixture.map(sized);
  const labels = layoutTableLabels(inputs, scale, mapW, mapH);
  const bodies = inputs.map((t) => ({ id: t.id, rect: bodyRect(t.box, scale) }));
  const items: Array<{ key: string; owner: string; rect: PxRect }> = [];
  for (const t of inputs) {
    const l = labels.get(t.id);
    expect(l).toBeDefined();
    if (l?.badge) items.push({ key: `${t.id} badge`, owner: t.id, rect: l.badge });
    if (l?.pill) items.push({ key: `${t.id} pill`, owner: t.id, rect: l.pill });
    // A pill is needed when the name is not inside or there is a state word.
    expect(l?.pill !== null || (l?.nameInside === true && t.word === null)).toBe(true);
  }
  for (const it of items) {
    // inside the map
    expect(it.rect.left).toBeGreaterThanOrEqual(0);
    expect(it.rect.top).toBeGreaterThanOrEqual(0);
    expect(it.rect.left + it.rect.width).toBeLessThanOrEqual(mapW + 0.001);
    expect(it.rect.top + it.rect.height).toBeLessThanOrEqual(mapH + 0.001);
    // never on any table's body (its own or a neighbour's)
    for (const b of bodies) {
      if (it.key.endsWith("badge") && b.id === it.owner) continue; // the badge sits on its own table's corner
      expect([it.key, b.id, rectsIntersect(it.rect, b.rect)]).toEqual([it.key, b.id, false]);
    }
  }
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      expect([items[i].key, items[j].key, rectsIntersect(items[i].rect, items[j].rect)]).toEqual([items[i].key, items[j].key, false]);
    }
  }
}

describe("#3729 D-1 label layout (style A)", () => {
  for (const w of [390, 1280]) {
    it(`Main room labels never overlap each other or a table at ${w} px`, () => checkMap(MAIN, w));
    it(`Terrace labels never overlap each other or a table at ${w} px`, () => checkMap(TERRACE, w));
  }
  it("puts the name inside a table that fits it and in a pill when it does not", () => {
    const inputs = MAIN.map(sized);
    const phone = layoutTableLabels(inputs, 0.39, 390, 292.5);
    const desk = layoutTableLabels(inputs, 1.28, 1280, 960);
    expect(phone.get("m1")?.nameInside).toBe(false);
    expect(phone.get("m1")?.pill).not.toBeNull();
    expect(phone.get("m6")?.nameInside).toBe(true);
    expect(desk.get("m1")?.nameInside).toBe(true);
  });
  it("is deterministic", () => {
    const inputs = MAIN.map(sized);
    const a = [...layoutTableLabels(inputs, 0.39, 390, 292.5).values()];
    const b = [...layoutTableLabels([...inputs].reverse(), 0.39, 390, 292.5).values()].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(b).toEqual([...a].sort((x, y) => (x.id < y.id ? -1 : 1)));
  });
});

describe("#3729 D-2 the host's group ceiling", () => {
  const rows = [...MAIN, ...TERRACE].map((f) => {
    const size = defaultTableSize(f.shape, f.seats);
    void size;
    return { capacity: f.seats, maxParty: null, guestPickable: f.id !== "m6", reservationPolicy: "reservable", isActive: true };
  });
  it("is the sum of the guest-pickable seats (34 for Lantern Room), null with Pick a table off", () => {
    expect(groupPartyMaxOf(rows, true)).toBe(34);
    expect(groupPartyMaxOf(rows, false)).toBeNull();
  });
  it("skips inactive and walk-in tables, honours max party, caps at 100", () => {
    expect(groupPartyMaxOf([{ capacity: 8, maxParty: 6, guestPickable: true, reservationPolicy: "reservable", isActive: true }, { capacity: 4, maxParty: null, guestPickable: true, reservationPolicy: "walk_in_only", isActive: true }, { capacity: 4, maxParty: null, guestPickable: true, reservationPolicy: "reservable", isActive: false }], true)).toBe(6);
    expect(groupPartyMaxOf(Array.from({ length: 30 }, () => ({ capacity: 10, maxParty: null, guestPickable: true, reservationPolicy: "reservable", isActive: true })), true)).toBe(100);
  });
  it("names the group ceiling, not the largest table", () => {
    const line = largePartyHint(34, true);
    expect(line).toContain("up to 34");
    expect(line).not.toMatch(/largest table/);
    expect(largePartyHint(8, false)).toMatch(/largest table \(8\)/);
  });
});

describe("#3729 D-3 move hint only while Arrange is on", () => {
  const tables: FloorMapTable[] = [
    { id: "a", name: "B1", shape: "round", box: { x: 100, y: 100, w: 100, h: 100, rotation: 0 }, seats: 4, word: "Free", tone: "free", accessibilityLabel: "B1, 4 seats, Free" },
  ];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const TR = require("react-test-renderer") as { act: (cb: () => void) => void; create: (el: React.ReactElement) => { root: { findByProps: (p: Record<string, unknown>) => { props: Record<string, unknown> } } } };
  const labelFor = (os: "web" | "ios", arrange: boolean): string => {
    const prev = Platform.OS;
    (Platform as { OS: string }).OS = os;
    try {
      let tree!: ReturnType<typeof TR.create>;
      TR.act(() => {
        tree = TR.create(<FloorMap room={{ shape: "rect", landmarks: [] }} tables={tables} selectedId={null} onSelect={() => undefined} editing arrange={arrange} width={600} />);
      });
      return String(tree.root.findByProps({ testID: "floor-table-a" }).props.accessibilityLabel);
    } finally {
      (Platform as { OS: string }).OS = prev;
    }
  };
  it("web with Arrange off does not say hold and drag", () => {
    expect(labelFor("web", false)).not.toMatch(/Hold and drag/);
    expect(labelFor("web", false)).toMatch(/Arrange tables/);
  });
  it("web and native with Arrange on say hold and drag", () => {
    expect(labelFor("web", true)).toMatch(/Hold and drag/);
    expect(labelFor("ios", true)).toMatch(/Hold and drag/);
  });
});

describe("#3729 D-4 Place them leaves a gap", () => {
  it("keeps every placed table TABLE_GAP apart and inside the room", () => {
    const unplaced = [...MAIN, ...TERRACE.slice(0, 2)].map((f) => ({ id: f.id, shape: f.shape, capacity: f.seats }));
    const placed = placeUnplaced({}, [], "rect", unplaced);
    const ids = Object.keys(placed);
    expect(ids).toHaveLength(unplaced.length);
    const h = roomHeight("rect");
    for (const id of ids) {
      const c = coveredBounds(placed[id] as PlanBox);
      expect(c.left).toBeGreaterThanOrEqual(ROOM_MARGIN);
      expect(c.top).toBeGreaterThanOrEqual(ROOM_MARGIN);
      expect(c.right).toBeLessThanOrEqual(1000 - ROOM_MARGIN);
      expect(c.bottom).toBeLessThanOrEqual(h - ROOM_MARGIN);
    }
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = coveredBounds(placed[ids[i]] as PlanBox);
        const b = coveredBounds(placed[ids[j]] as PlanBox);
        const gapX = Math.max(b.left - a.right, a.left - b.right);
        const gapY = Math.max(b.top - a.bottom, a.top - b.bottom);
        expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(TABLE_GAP);
      }
    }
  });
});
