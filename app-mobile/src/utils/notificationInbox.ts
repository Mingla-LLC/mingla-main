/**
 * #4931 — how the Explorer bell's cached rows stay true while reads, live events
 * and this phone's own changes overlap.
 *
 * A read of the list takes time. Whatever happened after it started (a row
 * removed, read, or delivered live) is newer than its answer, so the answer is
 * corrected before it is shown. Without this, a refresh brings a removed row
 * back or loses one that just arrived.
 *
 * Pure: no React, no client. Runs under node:test.
 */
export interface InboxRow {
  id: string;
  type: string;
  created_at: string;
  is_read: boolean;
  read_at: string | null;
  /** Empty means the row stands alone and counts. */
  stack?: string | null;
  deleted_at?: string | null;
  in_app_suppressed_at?: string | null;
}

/** The first page, and each page after it. */
export const INBOX_PAGE = 50;
/** The most rows one read returns. */
export const INBOX_READ_MAX = 1000;
/** "From Mingla" opens to its latest rows only. */
export const NEWS_LIMIT = 20;
export const NEWS_STACK = 'mingla_news';

/** #4943 B13 — the types the Explorer list owns (the same filter as its reads). */
export function isExplorerNotificationType(type: string | null | undefined): boolean {
  const t = type ?? '';
  return !(t.startsWith('stripe.') || t.startsWith('business.') || t.startsWith('admin.'));
}

export type InboxPlace = 'list' | 'news' | 'hidden';

/** Where a row shows. The stack column decides, never the kind. */
export function placeOf(row: InboxRow): InboxPlace {
  if (!isExplorerNotificationType(row.type) || row.deleted_at || row.in_app_suppressed_at) return 'hidden';
  if (!row.stack) return 'list';
  return row.stack === NEWS_STACK ? 'news' : 'hidden';
}

export function newestFirst(a: Pick<InboxRow, 'id' | 'created_at'>, b: Pick<InboxRow, 'id' | 'created_at'>): number {
  const gap = Date.parse(b.created_at) - Date.parse(a.created_at);
  if (gap !== 0) return gap;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Add or replace rows by id, newest first. */
export function mergeRows<Row extends InboxRow>(held: Row[], rows: Row[]): Row[] {
  const byId = new Map(held.map((r) => [r.id, r] as const));
  for (const row of rows) byId.set(row.id, row);
  return [...byId.values()].sort(newestFirst);
}

interface Removal { tick: number; pending: boolean; confirmed: boolean }

export class InboxLedger<Row extends InboxRow> {
  private tick = 0;
  private removed = new Map<string, Removal>();
  private read = new Map<string, { tick: number; pending: boolean }>();
  private live = new Map<string, { tick: number; row: Row }>();
  /** How far the list has loaded without a gap. Null until the first read. */
  window: { size: number; oldest: { created_at: string; id: string } | null; complete: boolean } | null = null;

  private reads: number[] = [];

  /** Call before a read; pass what it returns to `reconcile` and then `finish`. */
  start(): number {
    this.reads.push(this.tick);
    return this.tick;
  }

  /** The read is over. After a whole read of the list, what is older than every open read is in the table. */
  finish(since: number, whole: boolean): void {
    const at = this.reads.indexOf(since);
    if (at >= 0) this.reads.splice(at, 1);
    if (!whole) return;
    const old = Math.min(since, ...this.reads);
    for (const [id, e] of this.removed) if (!e.pending && e.tick <= old) this.removed.delete(id);
    for (const [id, e] of this.read) if (!e.pending && e.tick <= old) this.read.delete(id);
    for (const [id, e] of this.live) if (e.tick <= old) this.live.delete(id);
  }

  private next(): number {
    this.tick += 1;
    return this.tick;
  }

  // ── this phone's own changes ──
  removing(ids: string[]): void {
    for (const id of ids) this.removed.set(id, { tick: this.next(), pending: true, confirmed: false });
  }

  removalDone(ids: string[]): void {
    for (const id of ids) {
      const entry = this.removed.get(id);
      this.removed.set(id, { tick: this.next(), pending: false, confirmed: entry?.confirmed ?? false });
    }
  }

  /** The removal failed or was undone: these rows are back. */
  back(rows: Row[]): void {
    for (const row of rows) {
      this.removed.delete(row.id);
      this.live.set(row.id, { tick: this.next(), row });
    }
  }

  reading(ids: string[]): void {
    for (const id of ids) this.read.set(id, { tick: this.next(), pending: true });
  }

  readDone(ids: string[], ok: boolean): void {
    for (const id of ids) {
      if (ok) this.read.set(id, { tick: this.next(), pending: false });
      else this.read.delete(id);
    }
  }

  // ── what the server says, live ──
  /**
   * A row as the server sent it. Returns it as it should show, or null when it
   * must not: it is gone, or it is an echo from before this phone removed it.
   */
  arrived(row: Row): Row | null {
    const removal = this.removed.get(row.id);
    if (placeOf(row) === 'hidden') {
      this.gone(row.id);
      return null;
    }
    if (removal) {
      if (removal.pending || !removal.confirmed) return null;
      // The removal reached us first, so this is newer: restored, or a new message on a shared row.
      this.removed.delete(row.id);
    }
    const reading = this.read.get(row.id);
    const shown = reading?.pending && !row.is_read ? asRead(row) : row;
    this.live.set(row.id, { tick: this.next(), row: shown });
    return shown;
  }

  /** Deleted, removed elsewhere, or hidden. */
  gone(id: string): void {
    const removal = this.removed.get(id);
    this.live.delete(id);
    this.removed.set(id, { tick: this.next(), pending: removal?.pending ?? false, confirmed: true });
  }

  // ── a read's answer ──
  /** `rows` was read from the table after `start()` returned `since`. */
  reconcile(rows: Row[], since: number, place: InboxPlace): Row[] {
    const newer = (entry: { tick: number; pending?: boolean }): boolean =>
      entry.pending === true || entry.tick > since;
    const arrivedSince: Row[] = [];
    for (const { tick, row } of this.live.values()) {
      if (tick > since && placeOf(row) === place) arrivedSince.push(row);
    }
    const kept = mergeRows(rows, arrivedSince).filter((row) => {
      const removal = this.removed.get(row.id);
      return !(removal && newer(removal));
    });
    return kept.map((row) => {
      const reading = this.read.get(row.id);
      if (row.is_read || !reading || !newer(reading)) return row;
      const live = this.live.get(row.id);
      return live && live.tick > reading.tick ? row : asRead(row);
    });
  }
}

export function asRead<Row extends InboxRow>(row: Row): Row {
  return row.is_read ? row : { ...row, is_read: true, read_at: row.read_at ?? new Date().toISOString() };
}

/** A request waiting for an answer. Its kind changes to a settled one once answered. */
export const REQUEST_KINDS = [
  'friend_request_received',
  'pair_request_received',
  'collaboration_invite_received',
] as const;

/** Money the person has to act on. It needs them until they open it. */
export const PAYMENT_KINDS = [
  'installment_reminder',
  'installment_pay_link',
  'installment_approval_required',
  'installment_payment_failed',
  'stay_payment_required',
  'venue_payment_required',
  'venue_balance_due',
  'venue_balance_overdue',
] as const;

export function isWaitingRequest(row: Pick<InboxRow, 'type'>): boolean {
  return (REQUEST_KINDS as readonly string[]).includes(row.type);
}

export function needsYou(row: Pick<InboxRow, 'type' | 'is_read'>): boolean {
  return isWaitingRequest(row) || (!row.is_read && (PAYMENT_KINDS as readonly string[]).includes(row.type));
}
