/**
 * #3729 — the part of the guest table choice the eager reservation bar and
 * the booking services read: the row type, the booking body, the query key,
 * the refusal words. Everything heavier (groups, money, the choice) lives in
 * guestTables.ts, which only the on-intent Guest venue chunk and Explorer load.
 */

export type GuestTableStatus = "free" | "taken" | "not_pickable" | "not_fit" | "combine";

export interface GuestTableOption {
  kind: "table" | "join";
  tableIds: string[];
  names: string[];
  spaceId: string | null;
  spaceName: string | null;
  capacity: number;
  shape: "round" | "rect" | "booth" | "sofa" | "high_top";
  planX: number | null;
  planY: number | null;
  planW: number | null;
  planH: number | null;
  rotation: number;
  status: GuestTableStatus;
  minSpendMinor: number;
  holdPerGuestMinor: number | null;
  holdMinor: number | null;
}

/**
 * #3729 — the booking body's table pick and area, only when present (web and
 * Explorer send the same shape to venue-reservation-create).
 */
export function tablePickBody(input: { tableIds?: readonly string[] | null; spaceId?: string | null }): {
  tableIds?: string[];
  spaceId?: string;
} {
  return {
    ...(input.tableIds != null && input.tableIds.length > 0 ? { tableIds: [...input.tableIds] } : {}),
    ...(input.spaceId != null && input.spaceId.length > 0 ? { spaceId: input.spaceId } : {}),
  };
}

/** #3729 — the one query key for the guest table map (web and Explorer). */
export const guestVenueTablesKeys = {
  all: ["guestVenueTables"] as const,
  slot: (venueId: string | null, date: string | null, partySize: number, slotStartUtc: string | null) =>
    ["guestVenueTables", venueId, date, partySize, slotStartUtc] as const,
};

export const optionKey = (o: Pick<GuestTableOption, "tableIds">): string => [...o.tableIds].sort().join("+");

/** Plain words for every table refusal the guest can meet (null: not a table code). One owner: venueGuestReservationErrorCopy.ts (self-contained for Deno). */
export { tableGuestErrorCopy } from "../venueGuestReservationErrorCopy";

/** Codes that send the guest back to the table step with a refreshed map. */
export const TABLE_RACE_CODES: readonly string[] = ["table_taken", "table_not_pickable", "table_not_found"];

