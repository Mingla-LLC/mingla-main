/**
 * #3729 — the shared floor owner (@mingla/brand-rendering/venueFloor): the
 * guest table rules, money lines and refusal copy both apps read, the page
 * parser's room shapes, and the one renderer's tap targets and words.
 *
 * MINGLA-INVARIANT: I-3729-ONE-FLOOR-OWNER | issue #3729 | the guest table words, group rules, money lines and table refusal copy live only in packages/brand-rendering/venueFloor/guestTables.ts; Business and Explorer import them, and every table on the shared renderer is a labelled button at least 44 x 44 px whose state is a word, never colour alone.
 *
 * FAILS-ON-REVERT (seen): removing the table delegation from
 * guestReservationFailureCopy fails "Explorer and web say the same words";
 * dropping MIN_HIT from the canvas fails "every table hit area is >= 44 px".
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";

import { parsePublicVenueFeatures } from "@mingla/brand-rendering/venueFeatureRead";
import { guestReservationFailureCopy } from "@mingla/brand-rendering/venueGuestReservationErrorCopy";
import { chairLayout } from "@mingla/brand-rendering/venueFloor/floorChairs";
import {
  groupSummary,
  guestVenueTablesKeys,
  lostTables,
  lostTablesPrompt,
  pickMoneyLines,
  tableChoice,
  tableGuestErrorCopy,
  type GuestTableOption,
} from "@mingla/brand-rendering/venueFloor/guestTables";
import { groupLine, neededLine, tableWord, tapTable } from "@mingla/brand-rendering/venueFloor/guestTablePick";
import { mapGuestTableRow } from "@mingla/brand-rendering/venueFloor/guestTableRead";
import { VenueFloorCanvas, type FloorCanvasTable } from "@mingla/brand-rendering/venueFloor/VenueFloorCanvas";
import type { FloorColors } from "@mingla/brand-rendering/venueFloor/floorColors";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
interface Node {
  props: Record<string, unknown>;
}
interface Renderer {
  root: { findAll: (pred: (n: Node) => boolean) => Node[]; findByProps: (p: Record<string, unknown>) => Node };
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { act: (cb: () => void) => void; create: (el: React.ReactElement) => Renderer };

const naira = (minor: number): string => `₦${(minor / 100).toLocaleString("en-GB")}`;

function t(id: string, over: Partial<GuestTableOption> = {}): GuestTableOption {
  return {
    kind: "table",
    tableIds: [id],
    names: [id.toUpperCase()],
    spaceId: "main",
    spaceName: "Main room",
    capacity: 2,
    shape: "round",
    planX: 100,
    planY: 100,
    planW: 80,
    planH: 80,
    rotation: 0,
    status: "combine",
    minSpendMinor: 0,
    holdPerGuestMinor: null,
    holdMinor: null,
    ...over,
  };
}

describe("money lines (SC-4, SC-20)", () => {
  it("one table, per-guest hold ₦5,000, party 4: the spec's exact words", () => {
    const lines = pickMoneyLines(t("m4", { status: "free", capacity: 4, holdPerGuestMinor: 500000, holdMinor: 2000000 }), 4, naira);
    expect(lines.holdTotal).toBe("₦20,000 to hold it for 4");
    expect(lines.hold).toBe("₦5,000 a guest holds it and comes off your bill.");
  });
  it("two ₦50,000 minimum spends add up; two ₦10,000 flat holds add up", () => {
    const m = pickMoneyLines([t("m1", { minSpendMinor: 5000000 }), t("m2", { minSpendMinor: 5000000 })], 4, naira);
    expect(m.minSpend).toMatch(/^Spend at least ₦100,000/);
    const f = pickMoneyLines([t("p1", { holdMinor: 1000000 }), t("p2", { holdMinor: 1000000 })], 4, naira);
    expect(f.holdTotal).toBe("₦20,000 to hold these tables");
  });
  it("per-guest holds count the highest rate x party once", () => {
    const g = pickMoneyLines(
      [t("g1", { holdPerGuestMinor: 500000, holdMinor: 2000000 }), t("g2", { holdPerGuestMinor: 300000, holdMinor: 1200000 })],
      4,
      naira,
    );
    expect(g.holdTotal).toBe("₦20,000 to hold these tables");
    expect(g.hold).toBe("₦5,000 a guest holds them and comes off your bill.");
  });
  it("no hold and no minimum: no lines", () => {
    expect(pickMoneyLines([t("a"), t("b")], 4, naira)).toEqual({ hold: null, minSpend: null, holdTotal: null });
    expect(pickMoneyLines(null, 4, naira)).toEqual({ hold: null, minSpend: null, holdTotal: null });
  });
});

describe("table groups (SC-17, SC-18, SC-19)", () => {
  const map = [
    t("t1"),
    t("t2"),
    t("t3", { spaceId: "patio", spaceName: "Patio" }),
    t("m4", { status: "free", capacity: 4 }),
    t("s1", { status: "not_pickable" }),
    t("x1", { status: "taken" }),
  ];
  it("two two-tops for 4: both Yours, '2 tables · seats 4 of 4', ready", () => {
    let ids: string[] = [];
    for (const id of ["t1", "t2"]) {
      const r = tapTable(map.find((o) => o.tableIds[0] === id) as GuestTableOption, ids, map, 4);
      expect(r.kind).toBe("select");
      if (r.kind === "select") ids = r.ids;
    }
    expect(ids).toEqual(["t1", "t2"]);
    const summary = groupSummary(map.filter((o) => ids.includes(o.tableIds[0] ?? "")), 4);
    expect(groupLine(summary, 4)).toBe("2 tables · seats 4 of 4");
    expect(summary.ready).toBe(true);
    expect(tableChoice(ids, map, 4)?.ready).toBe(true);
  });
  it("one two-top for 4 is not enough: 'Add a table: 2 more seats needed', not ready", () => {
    const summary = groupSummary([t("t1")], 4);
    expect(neededLine(summary)).toBe("Add a table: 2 more seats needed");
    expect(tableChoice(["t1"], map, 4)?.ready).toBe(false);
  });
  it("a third table the party doesn't need is refused", () => {
    const r = tapTable(map[2] as GuestTableOption, ["t1", "t2"], map, 4);
    expect(r).toEqual({ kind: "refuse", message: "You have enough seats. Remove a table to swap." });
  });
  it("a party of 6 takes three two-tops across areas: '3 tables · seats 6 of 6'", () => {
    const ids = ["t1", "t2", "t3"];
    const summary = groupSummary(map.filter((o) => ids.includes(o.tableIds[0] ?? "")), 6);
    expect(groupLine(summary, 6)).toBe("3 tables · seats 6 of 6");
    expect(summary.ready).toBe(true);
  });
  it("staff-choose and taken tables can't be added, and say why", () => {
    expect(tapTable(map[4] as GuestTableOption, ["t1"], map, 4).kind).toBe("none");
    expect(tapTable(map[5] as GuestTableOption, ["t1"], map, 4).kind).toBe("none");
    expect(tableWord(map[4] as GuestTableOption, false)).toBe("Staff choose");
    expect(tableWord(map[5] as GuestTableOption, false)).toBe("Taken");
    expect(tableWord(map[0] as GuestTableOption, false)).toBe("Add to group");
  });
  it("a table that seats the party alone replaces the group", () => {
    expect(tapTable(map[3] as GuestTableOption, ["t1"], map, 4)).toEqual({ kind: "select", ids: ["m4"] });
  });
  it("the server's 'combine' maps to Add to group; an unknown status reads taken", () => {
    expect(mapGuestTableRow({ table_ids: ["a"], status: "combine", names: ["A"] })?.status).toBe("combine");
    expect(mapGuestTableRow({ table_ids: ["a"], status: "something_new", names: ["A"] })?.status).toBe("taken");
  });
});

describe("the race at confirm (SC-6 / SC-24)", () => {
  it("names the lost table, keeps the rest, and says how many seats are missing", () => {
    const refreshed = [t("t1"), t("t2", { status: "taken" }), t("t3")];
    const lost = lostTables(["t1", "t2"], refreshed);
    expect(lost.map((o) => o.names[0])).toEqual(["T2"]);
    expect(lostTablesPrompt(lost, 2)).toBe("T2 was just booked. Pick another table to make up 2 seats, or change your tables.");
  });
});

describe("one copy owner (Explorer and web say the same words)", () => {
  it("every table refusal has words, and the shared reservation copy delegates to it", () => {
    for (const code of ["table_taken", "table_not_pickable", "table_pick_unavailable", "table_not_fit", "table_not_found", "table_pick_required", "table_ids_invalid"]) {
      expect(tableGuestErrorCopy(code)).not.toBeNull();
      expect(guestReservationFailureCopy(code)).toBe(tableGuestErrorCopy(code));
    }
    expect(guestReservationFailureCopy("table_taken")).toBe("Someone just took that table. Pick another, or choose Any table.");
  });
  it("one query key for the guest map", () => {
    expect(guestVenueTablesKeys.slot("v", "2026-12-10", 4, "2026-12-10T18:00:00Z")).toEqual(["guestVenueTables", "v", "2026-12-10", 4, "2026-12-10T18:00:00Z"]);
  });
});

describe("the page parser (SC-9)", () => {
  it("keeps each space's planShape and the group party cap", () => {
    const parsed = parsePublicVenueFeatures({
      features: ["table_reservations"],
      spaces: [{ id: "s1", name: "Main", setting: "indoor", planShape: { room: { shape: "wide" } } }],
      tables: { partyMax: 4, groupPartyMax: 24, pickATable: true },
    });
    expect(parsed?.spaces[0]?.planShape).toEqual({ room: { shape: "wide" } });
    expect(parsed?.tables?.groupPartyMax).toBe(24);
  });
});

describe("chairs", () => {
  it("draw n chairs around a round table and split booths into bench + chairs", () => {
    expect(chairLayout("round", { w: 100, h: 100 }, 6).chairs).toHaveLength(6);
    const booth = chairLayout("booth", { w: 200, h: 80 }, 5);
    expect(booth.benches).toHaveLength(1);
    expect(booth.chairs.filter((c) => c.kind === "cushion")).toHaveLength(3);
    expect(chairLayout("high_top", { w: 60, h: 60 }, 2).chairs.every((c) => c.kind === "stool")).toBe(true);
  });
});

describe("the one renderer (SC-8, SC-16)", () => {
  const colors = new Proxy({}, { get: (_t, k) => (k === "live" ? { booked: "b", bookedTint: "bt", seated: "s", seatedTint: "st", pending: "p", pendingTint: "pt" } : String(k)) }) as FloorColors;
  const tables: FloorCanvasTable[] = [
    { id: "h1", name: "H1", shape: "high_top", box: { x: 100, y: 100, w: 60, h: 60, rotation: 0 }, seats: 2, state: "free", word: null, accessibilityLabel: "H1, seats 2, free" },
    { id: "t2", name: "T2", shape: "rect", box: { x: 300, y: 300, w: 90, h: 70, rotation: 45 }, seats: 4, state: "taken", word: "Taken", accessibilityLabel: "T2, seats 4, taken at this time", disabled: true },
    { id: "m4", name: "M4", shape: "round", box: { x: 600, y: 200, w: 120, h: 120, rotation: 0 }, seats: 6, state: "yours", word: "Yours", accessibilityLabel: "M4, seats 6, your table" },
  ];
  it("every table hit area is >= 44 px at 343 px wide, a labelled button; taken ones can't be pressed", () => {
    const onPress = jest.fn();
    let tree!: Renderer;
    TestRenderer.act(() => {
      tree = TestRenderer.create(<VenueFloorCanvas room={{ shape: "rect", landmarks: [] }} tables={tables} colors={colors} width={343} onPressTable={onPress} />);
    });
    for (const table of tables) {
      const node = tree.root.findByProps({ testID: `venue-floor-canvas-table-${table.id}` });
      const style = ([] as unknown[]).concat(node.props.style as unknown[]).flat(3).reduce<Record<string, unknown>>((acc, s) => ({ ...acc, ...(s as object) }), {});
      expect(Number(style.width)).toBeGreaterThanOrEqual(44);
      expect(Number(style.height)).toBeGreaterThanOrEqual(44);
      expect(node.props.accessibilityRole).toBe("button");
      expect(String(node.props.accessibilityLabel)).toBe(table.accessibilityLabel);
    }
    expect(tree.root.findByProps({ testID: "venue-floor-canvas-table-t2" }).props.disabled).toBe(true);
    TestRenderer.act(() => (tree.root.findByProps({ testID: "venue-floor-canvas-table-h1" }).props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledWith("h1");
  });
  it("each non-free state renders its word (never colour alone)", () => {
    let tree!: Renderer;
    TestRenderer.act(() => {
      tree = TestRenderer.create(<VenueFloorCanvas room={{ shape: "rect", landmarks: [] }} tables={tables} colors={colors} width={343} />);
    });
    const texts = tree.root.findAll((n) => typeof n.props.children === "string").map((n) => String(n.props.children));
    expect(texts.some((x) => x.includes("Taken"))).toBe(true);
    expect(texts.some((x) => x.includes("Yours"))).toBe(true);
    // A small table (H1 is ~21 px drawn) moves its name into the pill under it.
    expect(texts).toContain("H1");
  });
});
