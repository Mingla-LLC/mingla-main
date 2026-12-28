/**
 * #4931 — what the server sends live, noted in the Host list's ledger
 * (businessInbox) and shown. Loads with the realtime chunk only, which keeps it
 * out of the web boot chunk: never import it from the bell or a screen.
 */
import type { QueryClient } from "@tanstack/react-query";

import {
  type InboxLedger,
  type InboxRow,
  asRead,
  heldRows,
  inboxKey,
  ledgerOf,
  newestFirst,
  placeOf,
  putIn,
  takeOut,
} from "./businessInbox";

/**
 * A row as the server sent it, live. Null when it must not show: it is gone, or
 * it is an echo from before this device removed it.
 */
export function arrived<Row extends InboxRow>(ledger: InboxLedger<Row>, row: Row): Row | null {
  if (placeOf(row) === "hidden") {
    gone(ledger, row.id);
    return null;
  }
  const removal = ledger.removed.get(row.id);
  if (removal) {
    if (removal.pending || !removal.confirmed) return null;
    // The removal reached us first, so this is newer: restored, or a new message on a shared row.
    ledger.removed.delete(row.id);
  }
  const shown = ledger.read.get(row.id)?.pending ? asRead(row) : row;
  ledger.live.set(row.id, { tick: ++ledger.tick, row: shown });
  return shown;
}

/** Deleted, removed elsewhere, or hidden. */
export function gone<Row extends InboxRow>(ledger: InboxLedger<Row>, id: string): void {
  ledger.live.delete(id);
  ledger.removed.set(id, { tick: ++ledger.tick, pending: ledger.removed.get(id)?.pending ?? false, confirmed: true });
}

/**
 * Rows the server changed. One that left comes back when it was restored on another
 * device or got a new message, but only within the part of the list that has loaded.
 */
export function patchRows<Row extends InboxRow>(queryClient: QueryClient, userId: string, rows: readonly Row[]): void {
  const ledger = ledgerOf<Row>(userId);
  const held = new Map(heldRows<Row>(queryClient, userId).map((n) => [n.id, n] as const));
  const { window } = ledger;
  // A team row that is not held may be about an unsent message: only the team read can tell.
  const loaded = (row: Row): boolean =>
    held.has(row.id) ||
    placeOf(row) === "news" ||
    (placeOf(row) === "list" && window !== null &&
      (window.complete || window.oldest === null || newestFirst(row, window.oldest) <= 0));
  const shown = rows.map((row) => arrived(ledger, row)).filter((row): row is Row => row !== null && loaded(row));
  takeOut(queryClient, userId, rows.filter((row) => placeOf(row) === "hidden").map((row) => row.id));
  putIn(queryClient, userId, shown);
  // The thing behind it was answered, or waits again: only the server can say which ("open" in useHostInbox).
  // Being read changes neither. The same change can come on both live paths, and an Undo brings many rows: one ask.
  if (shown.some((row) => placeOf(row) === "list" && about(row) !== about(held.get(row.id)))) {
    clearTimeout(asking);
    asking = setTimeout(() => void queryClient.invalidateQueries({ queryKey: [...inboxKey(userId), "open"] }), 100);
  }
}

let asking: ReturnType<typeof setTimeout> | undefined;
const about = (row: InboxRow | undefined): string | undefined => row && JSON.stringify(row.data ?? null);
