/**
 * #3729 — the table picker's tap rules and words: only the seat map and its
 * list read these, so they live apart from guestTables.ts (which the eager
 * reservation bar reads) and ship inside the on-intent Guest venue chunk.
 */
import { chosenSingles, groupSummary, type GroupSummary, type GuestTableOption } from "./guestTables";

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

