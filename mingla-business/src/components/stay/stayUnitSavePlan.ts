import type {
  StayInventoryBasis,
  StayOfferingKind,
  StayOfferingRecord,
  StayUnitNamingMode,
} from "../../types/stayInventory";

/**
 * #4691 — how a room or place's inventory shape is written.
 *
 * The database allows named units only on `exclusive_units`
 * (`stay_named_inventory_requires_exclusive_units`), and `replace_units` only
 * on an offering that is already exclusive + named. The editor used to send
 * `pooled_units` for every room and never changed the shape of an existing
 * one, so no hotel could ever name its rooms (and so never got room QR codes).
 */
export function inventoryBasisFor(input: {
  kind: StayOfferingKind;
  named: boolean;
  sharedCapacity: boolean;
}): StayInventoryBasis {
  if (input.kind === "room") {
    return input.named ? "exclusive_units" : "pooled_units";
  }
  return input.sharedCapacity ? "shared_capacity" : "exclusive_units";
}

/** Names of the units that still exist (archived ones are history). */
export function activeUnitNames(offering: StayOfferingRecord): string[] {
  return (offering.units ?? [])
    .filter((unit) => unit.status !== "archived")
    .map((unit) => unit.name);
}

export interface StayUnitSavePlan {
  /** Shape fields for `update_offering`, or null when nothing changes. */
  shapePatch: {
    inventoryBasis: StayInventoryBasis;
    unitNamingMode: StayUnitNamingMode;
    quantity: number;
  } | null;
  /** The full unit list for `replace_units`, or null to leave units alone. */
  replaceUnits: string[] | null;
  /**
   * `replace_units` must run BEFORE the shape patch when units are being
   * removed: the database refuses a quantity below the active unit count and
   * refuses leaving "named" while active units remain.
   */
  unitsFirst: boolean;
}

const sameNames = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((name, index) => name === b[index]);

/**
 * Plans the shape writes for an EXISTING offering.
 *
 * - `replace_units` only runs when the names really changed. Since #4691 the
 *   server keeps every room whose name stays (same id, same QR code), archives
 *   only the names taken away and adds the new ones; it still runs only on a
 *   real change, so saving a price never touches a room.
 * - Named units set the count: quantity = number of names.
 */
export function planStayUnitSave(input: {
  existing: StayOfferingRecord;
  named: boolean;
  names: readonly string[];
  quantity: number;
  sharedCapacity: boolean;
}): StayUnitSavePlan {
  const { existing, named, names } = input;
  if (input.sharedCapacity || existing.inventory_basis === "shared_capacity") {
    return { shapePatch: null, replaceUnits: null, unitsFirst: false };
  }
  const wasNamed = existing.unit_naming_mode === "named";
  const current = activeUnitNames(existing);
  const inventoryBasis =
    existing.kind === "room"
      ? inventoryBasisFor({ kind: "room", named, sharedCapacity: false })
      : existing.inventory_basis;
  const unitNamingMode: StayUnitNamingMode = named ? "named" : "interchangeable";
  const quantity = named ? names.length : input.quantity;
  const shapeChanged =
    inventoryBasis !== existing.inventory_basis ||
    unitNamingMode !== existing.unit_naming_mode ||
    quantity !== existing.quantity;

  let replaceUnits: string[] | null = null;
  if (named && !sameNames(current, names)) replaceUnits = [...names];
  if (!named && wasNamed && current.length > 0) replaceUnits = [];

  const unitsFirst =
    replaceUnits !== null &&
    ((!named && wasNamed) ||
      (named && wasNamed && quantity < (existing.quantity ?? 0)));

  return {
    shapePatch: shapeChanged ? { inventoryBasis, unitNamingMode, quantity } : null,
    replaceUnits,
    unitsFirst,
  };
}
