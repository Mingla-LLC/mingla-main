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
import { optionKey, type GuestTableOption } from "./guestTableCopy";
import { guestReservationFailureCopy as depositFailureCopy } from "../venueGuestReservationErrorCopy";
import { tableGuestErrorCopy } from "../venueTableErrorCopy";

// Re-exported so Explorer and the guest chunk keep ONE import path; the eager
// web bar imports guestTableCopy directly and never loads this file.
export * from "./guestTableCopy";
export { tableGuestErrorCopy } from "../venueTableErrorCopy";

/**
 * #3729 — every guest reservation refusal in words, table refusals included
 * (Explorer and the guest chunk). The eager web bar reads only the deposit
 * words (venueGuestReservationErrorCopy.ts) and loads the table words on intent.
 */
export function guestReservationFailureCopy(errorCode: string): string | null {
  return tableGuestErrorCopy(errorCode) ?? depositFailureCopy(errorCode);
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
