/**
 * #4691 — hotels can name their rooms (Room 101 … Room 120), which is what
 * creates one room-service QR code per room.
 *
 * Before the fix the editor sent `pooled_units` for every room and never
 * changed the shape of an existing room, so the database refused the names
 * (`stay_named_inventory_requires_exclusive_units` on create,
 * `stay_named_unit_not_allowed` on edit). Each block below feeds the pre-fix
 * shape through the same assertion as a positive control.
 *
 * Runs under the default node/ts-jest config (the required business jest
 * suite), with no render harness.
 */

import { stayMutationCopy } from "../stayMutationCopy";
import { readFileSync } from "fs";
import { join } from "path";

import type { StayOfferingRecord } from "../../../types/stayInventory";
import {
  activeUnitNames,
  inventoryBasisFor,
  planStayUnitSave,
} from "../stayUnitSavePlan";

const roomNames = (prefix: string, from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, index) => `${prefix} ${from + index}`);

const offering = (
  overrides: Partial<StayOfferingRecord> = {},
): StayOfferingRecord =>
  ({
    id: "offering-1",
    kind: "room",
    name: "Deluxe Lagoon Room",
    description: "Lagoon view",
    confirmation_mode: "request",
    inventory_basis: "pooled_units",
    unit_naming_mode: "interchangeable",
    quantity: 20,
    min_guests: 1,
    max_guests: 2,
    access_scope: "public",
    status: "live",
    version: 13,
    units: [],
    ...overrides,
  }) as StayOfferingRecord;

/** Mirrors the database rule the old editor broke. */
const databaseAcceptsNames = (basis: string, mode: string): boolean =>
  mode === "interchangeable" || basis === "exclusive_units";

describe("#4691 named rooms are exclusive units", () => {
  it("creates a named room as exclusive_units, which the database accepts", () => {
    const basis = inventoryBasisFor({ kind: "room", named: true, sharedCapacity: false });
    expect(basis).toBe("exclusive_units");
    expect(databaseAcceptsNames(basis, "named")).toBe(true);
    // Positive control: the pre-fix editor always sent pooled_units for rooms.
    expect(databaseAcceptsNames("pooled_units", "named")).toBe(false);
  });

  it("keeps unnamed rooms pooled and places unchanged", () => {
    expect(inventoryBasisFor({ kind: "room", named: false, sharedCapacity: false })).toBe("pooled_units");
    expect(inventoryBasisFor({ kind: "place", named: true, sharedCapacity: false })).toBe("exclusive_units");
    expect(inventoryBasisFor({ kind: "place", named: false, sharedCapacity: true })).toBe("shared_capacity");
  });
});

describe("#4691 switching an existing room type to named rooms", () => {
  it("switches the shape first, then adds Room 101–120 (the demo resort's 20 rooms)", () => {
    const names = roomNames("Room", 101, 120);
    const plan = planStayUnitSave({
      existing: offering(),
      named: true,
      names,
      quantity: 20,
      sharedCapacity: false,
    });
    expect(plan.shapePatch).toEqual({
      inventoryBasis: "exclusive_units",
      unitNamingMode: "named",
      quantity: 20,
    });
    expect(plan.replaceUnits).toEqual(names);
    // The shape must change before replace_units, which only accepts an
    // offering that is already exclusive + named.
    expect(plan.unitsFirst).toBe(false);
    expect(
      databaseAcceptsNames(plan.shapePatch!.inventoryBasis, plan.shapePatch!.unitNamingMode),
    ).toBe(true);
  });

  it("sets the count to the number of names (Suite 1–8 on an 8-suite type)", () => {
    const plan = planStayUnitSave({
      existing: offering({ name: "Lagoon Suite", quantity: 8 }),
      named: true,
      names: roomNames("Suite", 1, 8),
      quantity: 8,
      sharedCapacity: false,
    });
    expect(plan.shapePatch?.quantity).toBe(8);
    expect(plan.replaceUnits).toHaveLength(8);
  });

  it("grows the count before adding a 21st room, and removes rooms before shrinking", () => {
    const named = offering({
      inventory_basis: "exclusive_units",
      unit_naming_mode: "named",
      units: roomNames("Room", 101, 120).map((name, index) => ({
        id: `unit-${index}`,
        name,
        status: "active",
        version: 1,
      })),
    });
    const grow = planStayUnitSave({
      existing: named,
      named: true,
      names: roomNames("Room", 101, 121),
      quantity: 21,
      sharedCapacity: false,
    });
    expect(grow.shapePatch?.quantity).toBe(21);
    expect(grow.unitsFirst).toBe(false);

    const shrink = planStayUnitSave({
      existing: named,
      named: true,
      names: roomNames("Room", 101, 110),
      quantity: 10,
      sharedCapacity: false,
    });
    expect(shrink.shapePatch?.quantity).toBe(10);
    expect(shrink.unitsFirst).toBe(true);
  });

  it("switching back to 'Any one will do' archives the names first", () => {
    const plan = planStayUnitSave({
      existing: offering({
        inventory_basis: "exclusive_units",
        unit_naming_mode: "named",
        quantity: 2,
        units: [
          { id: "a", name: "Room 101", status: "active", version: 1 },
          { id: "b", name: "Room 102", status: "active", version: 1 },
        ],
      }),
      named: false,
      names: [],
      quantity: 2,
      sharedCapacity: false,
    });
    expect(plan.replaceUnits).toEqual([]);
    expect(plan.unitsFirst).toBe(true);
    expect(plan.shapePatch).toEqual({
      inventoryBasis: "pooled_units",
      unitNamingMode: "interchangeable",
      quantity: 2,
    });
  });
});

describe("#4691 saving without changing names keeps the rooms and their QR codes", () => {
  const named = offering({
    inventory_basis: "exclusive_units",
    unit_naming_mode: "named",
    quantity: 2,
    units: [
      { id: "old", name: "Room 99", status: "archived", version: 2 },
      { id: "a", name: "Room 101", status: "active", version: 1 },
      { id: "b", name: "Room 102", status: "active", version: 1 },
    ],
  });

  it("loads only active names, never archived history", () => {
    expect(activeUnitNames(named)).toEqual(["Room 101", "Room 102"]);
  });

  it("does not call replace_units (which would mint new rooms and kill printed QR codes)", () => {
    const plan = planStayUnitSave({
      existing: named,
      named: true,
      names: ["Room 101", "Room 102"],
      quantity: 2,
      sharedCapacity: false,
    });
    expect(plan.replaceUnits).toBeNull();
    expect(plan.shapePatch).toBeNull();
  });
});

describe("#4691 the editor uses the plan", () => {
  const source = readFileSync(join(__dirname, "..", "StayInventoryManager.tsx"), "utf8");

  it("creates offerings through inventoryBasisFor instead of hard-coded pooled_units", () => {
    expect(source).toContain("inventoryBasis: inventoryBasisFor({");
    expect(source).not.toMatch(/kind === "room"\s*\?\s*"pooled_units"/);
  });

  it("sends the shape patch with update_offering and no longer replaces units on every save", () => {
    expect(source).toContain("...(unitPlan?.shapePatch ?? {})");
    expect(source).not.toContain("if (canManageInventory && namedUnitsActive) {");
  });

  it("explains the two new refusals in plain words", () => {
    // #4718 — the editor's refusal copy moved to `stayMutationCopy.ts`; the
    // editor still routes every save error through it.
    expect(source).toContain("const mutationCopy = stayMutationCopy;");
    expect(stayMutationCopy(new Error("stay_inventory_has_bookings"))).toMatch(
      /upcoming bookings/,
    );
    expect(stayMutationCopy(new Error("stay_room_count_below_bookings"))).toMatch(
      /already booked/,
    );
  });
});
