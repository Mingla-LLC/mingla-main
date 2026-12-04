/**
 * #4490 P5-3 / #3729 — the guest's table choice as pure data, one owner for
 * the public venue page (mingla-business) and the Explorer app (app-mobile):
 *  - the guest table map row (`pg_venue_available_tables`) and its read;
 *  - the word and accessible label on each table (never colour alone);
 *  - table groups (#3729): seats must cover the party and every table must
 *    be needed; staff-choose, taken and wrong-size tables can't be added;
 *  - the hold and minimum-spend lines shown before paying (display only:
 *    what is charged is always the server preview's total);
 *  - every table refusal in words, and the one query key for the map.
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

const SHAPES = ["round", "rect", "booth", "sofa", "high_top"] as const;
const STATUSES: readonly GuestTableStatus[] = ["free", "taken", "not_pickable", "not_fit", "combine"];
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** One map row. An unknown status reads as taken (never pickable by mistake). */
export function mapGuestTableRow(raw: unknown): GuestTableOption | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const ids = strs(r.table_ids);
  if (ids.length === 0) return null;
  const shape = SHAPES.find((s) => s === r.shape) ?? "rect";
  const status = STATUSES.find((s) => s === r.status) ?? "taken";
  return {
    kind: r.option_kind === "join" ? "join" : "table",
    tableIds: ids,
    names: strs(r.names),
    spaceId: typeof r.space_id === "string" ? r.space_id : null,
    spaceName: typeof r.space_name === "string" ? r.space_name : null,
    capacity: num(r.capacity) ?? 0,
    shape,
    planX: num(r.plan_x),
    planY: num(r.plan_y),
    planW: num(r.plan_w),
    planH: num(r.plan_h),
    rotation: num(r.plan_rotation) ?? 0,
    status,
    minSpendMinor: num(r.min_spend_minor) ?? 0,
    holdPerGuestMinor: num(r.hold_minor_per_guest),
    holdMinor: num(r.hold_minor),
  };
}

/** The smallest Supabase-client surface the read needs (each app passes its own client). */
export interface GuestTablesRpcClient {
  rpc: (name: string, params: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
}

export interface GuestTablesInput {
  venueId: string;
  date: string;
  partySize: number;
  slotStartUtc: string;
  spaceId: string | null;
}

/** The guest table map for one time. Throws `tables_request_failed` on any error. */
export async function fetchGuestTables(client: GuestTablesRpcClient, input: GuestTablesInput): Promise<GuestTableOption[]> {
  const { data, error } = await client.rpc("pg_venue_available_tables", {
    p_venue_id: input.venueId,
    p_date: input.date,
    p_party_size: input.partySize,
    p_slot_start: input.slotStartUtc,
    p_space_id: input.spaceId,
  });
  if (error !== null && error !== undefined) throw new Error("tables_request_failed");
  return (Array.isArray(data) ? data : []).map(mapGuestTableRow).filter((o): o is GuestTableOption => o !== null);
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

/** The word on a table (and its list row). `order` numbers a table in a group. */
export function tableWord(option: GuestTableOption, selected: boolean, order: number | null = null): string {
  if (selected) return order !== null ? `Yours · ${order}` : "Yours";
  switch (option.status) {
    case "free":
      return `Seats ${option.capacity}`;
    case "combine":
      return "Add to group";
    case "taken":
      return "Taken";
    case "not_pickable":
      return "Staff choose";
    case "not_fit":
    default:
      return "Wrong size";
  }
}

export function tableA11y(option: GuestTableOption, selected: boolean, money: (m: number) => string): string {
  const name = option.names.join(" and ");
  const parts = [`${name}, seats ${option.capacity}`];
  if (selected) parts.push("your table");
  else if (option.status === "free") parts.push("free");
  else if (option.status === "combine") parts.push("too small alone, add it to a group of tables");
  else if (option.status === "taken") parts.push("taken at this time");
  else if (option.status === "not_pickable") parts.push("the venue chooses this table");
  else parts.push("doesn't fit your party");
  if (option.minSpendMinor > 0) parts.push(`spend at least ${money(option.minSpendMinor)}`);
  if (option.holdPerGuestMinor !== null && option.holdPerGuestMinor > 0) {
    parts.push(`${money(option.holdPerGuestMinor)} a guest to hold it`);
  } else if (option.holdMinor !== null && option.holdMinor > 0) {
    parts.push(`${money(option.holdMinor)} to hold this table`);
  }
  return parts.join(", ");
}

// ---------------------------------------------------------------- groups

export interface GroupSummary {
  count: number;
  seats: number;
  /** Seats still needed (0 once covered). */
  needed: number;
  covered: boolean;
  /** Covered AND every table needed: Continue may be enabled. */
  ready: boolean;
}

/** Seats of the chosen single tables (a preset pair counts its own capacity). */
export function groupSummary(chosen: readonly GuestTableOption[], party: number): GroupSummary {
  const seats = chosen.reduce((sum, o) => sum + Math.max(0, o.capacity), 0);
  const smallest = chosen.reduce((m, o) => Math.min(m, o.capacity), Number.POSITIVE_INFINITY);
  const covered = chosen.length > 0 && seats >= party;
  const everyNeeded = chosen.length <= 1 || seats - smallest < party;
  return { count: chosen.length, seats, needed: Math.max(0, party - seats), covered, ready: covered && everyNeeded };
}

/** "2 tables · seats 4 of 4", "1 table · seats 2 of 6". */
export function groupLine(summary: GroupSummary, party: number): string {
  return `${summary.count} ${summary.count === 1 ? "table" : "tables"} · seats ${summary.seats} of ${party}`;
}

/** "Add a table: 2 more seats needed". */
export function neededLine(summary: GroupSummary): string | null {
  if (summary.needed <= 0) return null;
  return `Add a table: ${summary.needed} more ${summary.needed === 1 ? "seat" : "seats"} needed`;
}

export type PickTapResult =
  | { kind: "select"; ids: string[] }
  | { kind: "refuse"; message: string }
  | { kind: "none" };

/**
 * What tapping a table does to the guest's choice (ordered single-table ids):
 *  - a chosen table is removed;
 *  - a free table that seats the party alone replaces the whole choice;
 *  - an "Add to group" table joins the group unless the seats are already
 *    covered ("You have enough seats…") or it would make a chosen table
 *    unneeded ("With T3 you won't need M1…");
 *  - taken, staff-choose and wrong-size tables do nothing (their word says why).
 */
export function tapTable(
  option: GuestTableOption,
  chosenIds: readonly string[],
  options: readonly GuestTableOption[],
  party: number,
): PickTapResult {
  const id = option.tableIds[0];
  if (id === undefined || option.kind !== "table") return { kind: "none" };
  if (chosenIds.includes(id)) return { kind: "select", ids: chosenIds.filter((x) => x !== id) };
  if (option.status === "free") return { kind: "select", ids: [id] };
  if (option.status !== "combine") return { kind: "none" };
  const singles = chosenSingles(chosenIds, options);
  const current = groupSummary(singles, party);
  // A whole-party table already chosen gives way to a group start.
  if (singles.length === 1 && singles[0]?.status === "free") return { kind: "select", ids: [id] };
  if (current.covered) return { kind: "refuse", message: "You have enough seats. Remove a table to swap." };
  const next = [...singles, option];
  const seats = next.reduce((s, o) => s + o.capacity, 0);
  const smallest = [...next].sort((a, b) => a.capacity - b.capacity)[0];
  if (smallest !== undefined && seats - smallest.capacity >= party && smallest !== option) {
    const added = option.names[0] ?? "this table";
    const drop = smallest.names[0] ?? "a table";
    return { kind: "refuse", message: `With ${added} you won't need ${drop}. Remove ${drop} first.` };
  }
  return { kind: "select", ids: [...chosenIds, id] };
}

/** The single-table rows for the chosen ids, in the order chosen. */
export function chosenSingles(chosenIds: readonly string[], options: readonly GuestTableOption[]): GuestTableOption[] {
  const out: GuestTableOption[] = [];
  for (const id of chosenIds) {
    const o = options.find((x) => x.kind === "table" && x.tableIds[0] === id);
    if (o !== undefined) out.push(o);
  }
  return out;
}

/**
 * The chosen tables that are no longer free on a refreshed map (the race at
 * confirm). The rest of the choice is kept.
 */
export function lostTables(chosenIds: readonly string[], options: readonly GuestTableOption[]): GuestTableOption[] {
  return chosenSingles(chosenIds, options).filter((o) => o.status !== "free" && o.status !== "combine");
}

/** "T5 was just booked. Pick another table to make up 2 seats, or change your tables." */
export function lostTablesPrompt(lost: readonly GuestTableOption[], seatsNeeded: number): string {
  const names = lost.map((o) => o.names[0] ?? "A table");
  const who = names.length <= 1 ? (names[0] ?? "A table") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const verb = names.length > 1 ? "were" : "was";
  return seatsNeeded > 0
    ? `${who} ${verb} just booked. Pick another table to make up ${seatsNeeded} ${seatsNeeded === 1 ? "seat" : "seats"}, or change your tables.`
    : `${who} ${verb} just booked. Pick another table, or change your tables.`;
}

// ---------------------------------------------------------------- money

export interface PickMoneyLines {
  /** "₦5,000 a guest holds it and comes off your bill." */
  hold: string | null;
  /** "Spend at least ₦80,000 on food and drinks." */
  minSpend: string | null;
  /** "₦20,000 to hold it for 4" / "₦20,000 to hold these tables". */
  holdTotal: string | null;
}

/**
 * The money lines for the guest's choice (rule 4 for several tables: minimum
 * spends and flat holds add up; a per-guest hold is the highest rate x party,
 * once). One option (a table or a preset pair) uses the server's own numbers.
 */
export function pickMoneyLines(
  chosen: GuestTableOption | readonly GuestTableOption[] | null,
  party: number,
  money: (m: number) => string,
): PickMoneyLines {
  const list: readonly GuestTableOption[] = chosen === null ? [] : Array.isArray(chosen) ? chosen : [chosen as GuestTableOption];
  if (list.length === 0) return { hold: null, minSpend: null, holdTotal: null };
  if (list.length === 1) {
    const option = list[0] as GuestTableOption;
    const per = option.holdPerGuestMinor;
    const total = option.holdMinor ?? (per !== null ? per * party : null);
    return {
      hold:
        per !== null && per > 0
          ? `${money(per)} a guest holds it and comes off your bill.`
          : total !== null && total > 0
            ? "Comes off your bill."
            : null,
      holdTotal:
        total !== null && total > 0
          ? per !== null && per > 0
            ? `${money(total)} to hold it for ${party}`
            : option.kind === "join"
              ? `${money(total)} to hold these tables`
              : `${money(total)} to hold this table`
          : null,
      minSpend: option.minSpendMinor > 0 ? `Spend at least ${money(option.minSpendMinor)} on food and drinks. It's settled at the venue.` : null,
    };
  }
  const perRates = list.map((o) => o.holdPerGuestMinor).filter((r): r is number => r !== null && r > 0);
  const topRate = perRates.length > 0 ? Math.max(...perRates) : null;
  const flat = list
    .filter((o) => !(o.holdPerGuestMinor !== null && o.holdPerGuestMinor > 0))
    .reduce((s, o) => s + (o.holdMinor !== null && o.holdMinor > 0 ? o.holdMinor : 0), 0);
  const total = (topRate !== null ? topRate * party : 0) + flat;
  const minSpend = list.reduce((s, o) => s + Math.max(0, o.minSpendMinor), 0);
  return {
    hold:
      topRate !== null && flat === 0
        ? `${money(topRate)} a guest holds them and comes off your bill.`
        : total > 0
          ? "Comes off your bill."
          : null,
    holdTotal: total > 0 ? `${money(total)} to hold these tables` : null,
    minSpend: minSpend > 0 ? `Spend at least ${money(minSpend)} on food and drinks. It's settled at the venue.` : null,
  };
}

/** "B1 + B2 · seats 8" for a joined pair; the table name otherwise. */
export function optionTitle(option: GuestTableOption): string {
  return option.kind === "join" ? `${option.names.join(" + ")} · joined, seats ${option.capacity}` : option.names[0] ?? "Table";
}

/** "T1 + T2" for a group, the title for one option. */
export function choiceTitle(chosen: readonly GuestTableOption[]): string {
  if (chosen.length === 1 && chosen[0] !== undefined) return optionTitle(chosen[0]);
  return chosen.map((o) => o.names[0] ?? "Table").join(" + ");
}

/** Plain words for every table refusal the guest can meet (null: not a table code). */
export function tableGuestErrorCopy(code: string): string | null {
  switch (code) {
    case "table_taken":
      return "Someone just took that table. Pick another, or choose Any table.";
    case "table_not_pickable":
      return "The venue chooses that table. Pick another, or choose Any table.";
    case "table_pick_unavailable":
      return "Picking a table isn't open right now. Choose Any table instead.";
    case "table_not_fit":
      return "That table doesn't fit your party. Pick a bigger table.";
    case "table_not_found":
      return "That table isn't available any more. Pick another.";
    case "table_pick_required":
      return "Your group needs a few tables together at this time. Choose Pick my table and pick them on the floor.";
    case "table_ids_invalid":
    case "space_id_invalid":
      return "That choice isn't valid any more. Pick again.";
    case "large_party_not_needed":
      return "A table fits your party, so you can book it straight away.";
    case "tables_request_failed":
      return "We couldn't load the tables. Try again.";
    default:
      return null;
  }
}

/** Codes that send the guest back to the table step with a refreshed map. */
export const TABLE_RACE_CODES: readonly string[] = ["table_taken", "table_not_pickable", "table_not_found"];

// ---------------------------------------------------------------- the choice

/** The guest's current table choice, read against the live map. */
export interface TableChoice {
  /** Ids sent to the server, first chosen first. */
  tableIds: string[];
  /** The rows the money lines are read from: one preset pair, or the chosen singles. */
  options: GuestTableOption[];
  title: string;
  names: string[];
  seats: number;
  spaceNames: string[];
  hasHold: boolean;
  /** Every chosen table is still free, the seats cover the party and every table is needed. */
  ready: boolean;
}

export function tableChoice(chosenIds: readonly string[], options: readonly GuestTableOption[], party: number): TableChoice | null {
  if (chosenIds.length === 0) return null;
  const sorted = [...chosenIds].sort().join("+");
  const pair = chosenIds.length > 1 ? options.find((o) => o.kind === "join" && optionKey(o) === sorted) : undefined;
  const singles = chosenSingles(chosenIds, options);
  const rows = pair !== undefined ? [pair] : singles;
  if (rows.length === 0) return null;
  const allThere = pair !== undefined || singles.length === chosenIds.length;
  const free =
    pair !== undefined
      ? pair.status === "free"
      : singles.every((o) => o.status === "free" || (singles.length > 1 && o.status === "combine"));
  const summary = groupSummary(singles.length > 0 ? singles : rows, party);
  const names = pair !== undefined ? pair.names : singles.map((o) => o.names[0] ?? "Table");
  const spaceNames = [...new Set(singles.map((o) => o.spaceName).filter((n): n is string => n !== null))];
  return {
    tableIds: [...chosenIds],
    options: rows,
    title: pair !== undefined ? optionTitle(pair) : choiceTitle(singles),
    names,
    seats: pair !== undefined ? pair.capacity : summary.seats,
    spaceNames,
    hasHold: rows.some((o) => (o.holdMinor !== null && o.holdMinor > 0) || (o.holdPerGuestMinor !== null && o.holdPerGuestMinor > 0)),
    ready: allThere && free && (pair !== undefined ? pair.capacity >= party : summary.ready),
  };
}
