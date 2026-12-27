/**
 * #4931 — this device's own changes to the Host list, noted in its ledger
 * (businessInbox). Only the notifications screen makes them, so they load with it
 * and stay out of the web boot chunk.
 */
import type { InboxLedger, InboxRow } from "./businessInbox";

type Ledger<Row extends InboxRow> = InboxLedger<Row>;

export function removing<Row extends InboxRow>(ledger: Ledger<Row>, ids: readonly string[]): void {
  for (const id of ids) ledger.removed.set(id, { tick: ++ledger.tick, pending: true });
}

export function removalDone<Row extends InboxRow>(ledger: Ledger<Row>, ids: readonly string[]): void {
  for (const id of ids) {
    ledger.removed.set(id, { tick: ++ledger.tick, pending: false, confirmed: ledger.removed.get(id)?.confirmed });
  }
}

/** The removal failed or was undone: these rows are back. */
export function back<Row extends InboxRow>(ledger: Ledger<Row>, rows: readonly Row[]): void {
  for (const row of rows) {
    ledger.removed.delete(row.id);
    ledger.live.set(row.id, { tick: ++ledger.tick, row });
  }
}

export function reading<Row extends InboxRow>(ledger: Ledger<Row>, ids: readonly string[]): void {
  for (const id of ids) ledger.read.set(id, { tick: ++ledger.tick, pending: true });
}

export function readDone<Row extends InboxRow>(ledger: Ledger<Row>, ids: readonly string[], ok: boolean): void {
  for (const id of ids) {
    if (ok) ledger.read.set(id, { tick: ++ledger.tick, pending: false });
    else ledger.read.delete(id);
  }
}
