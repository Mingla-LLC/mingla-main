/**
 * #4931 — how the Host list's cached rows stay true while reads, live events and
 * this device's own changes overlap.
 *
 * A read takes time. Whatever happened after it started (a row removed, read or
 * delivered live) is newer than its answer, so the answer is corrected before it
 * shows. Without this, a refresh brings a removed row back or loses a new one.
 *
 * On the web boot path (the bell reads the list): keep it small. Buttons, stacks
 * and every write live with the notifications screen (businessInboxWrites), and what
 * the server sends live with the realtime chunk (businessInboxLive).
 */
import type { QueryClient } from "@tanstack/react-query";

export interface InboxRow {
  id: string;
  type: string;
  created_at: string;
  read_at: string | null;
  deleted_at?: string | null;
  in_app_suppressed_at?: string | null;
  /** Empty: the row stands alone and counts. Otherwise the one row it sits in. */
  stack?: string | null;
  data?: unknown;
}

export type InboxPlace = "list" | "news" | "team" | "hidden";
type Cursor = { created_at: string; id: string };

/** The first page, and each page after it. */
export const INBOX_PAGE = 50;
/** The most rows one read returns. */
export const INBOX_READ_MAX = 1000;
/** "From Mingla" and "Mingla team" open to their latest rows only. */
export const GROUP_LIMIT = 20;

/** Where a row shows. The stack column decides, never the kind. */
export function placeOf(row: InboxRow): InboxPlace {
  if (row.deleted_at) return "hidden";
  // Staff rows are kept out of older app versions on purpose, so that mark is ignored for them.
  if (row.stack === "mingla_team") return "team";
  if (!/^(business|stripe)\./.test(row.type ?? "") || row.in_app_suppressed_at) return "hidden";
  return !row.stack ? "list" : row.stack === "mingla_news" ? "news" : "hidden";
}

export function newestFirst(a: Cursor, b: Cursor): number {
  return Date.parse(b.created_at) - Date.parse(a.created_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** Add or replace rows by id, newest first. */
export function mergeRows<Row extends InboxRow>(held: readonly Row[], rows: readonly Row[]): Row[] {
  const byId = new Map(held.map((r) => [r.id, r] as const));
  for (const row of rows) byId.set(row.id, row);
  return [...byId.values()].sort(newestFirst);
}

export function asRead<Row extends InboxRow>(row: Row): Row {
  return row.read_at ? row : { ...row, read_at: new Date().toISOString() };
}

interface Change { tick: number; pending: boolean; confirmed?: boolean }

export class InboxLedger<Row extends InboxRow> {
  private open: number[] = [];
  /** The rest is written by businessInboxWrites (this device) and businessInboxLive (the server). */
  tick = 0;
  readonly removed = new Map<string, Change>();
  readonly read = new Map<string, Change>();
  readonly live = new Map<string, { tick: number; row: Row }>();
  /** How far the list has loaded without a gap. Null until the first read. */
  window: { size: number; oldest: Cursor | null; complete: boolean } | null = null;

  constructor(readonly userId: string) {}

  /** Call before a read; pass what it returns to `reconcile`, then `finish`. */
  start(): number {
    this.open.push(this.tick);
    return this.tick;
  }

  /** After a whole read of the list, what is older than every open read is in the table. */
  finish(since: number, whole: boolean): void {
    const at = this.open.indexOf(since);
    if (at >= 0) this.open.splice(at, 1);
    if (!whole) return;
    const old = Math.min(since, ...this.open);
    for (const book of [this.removed, this.read]) {
      for (const [id, e] of book) if (!e.pending && e.tick <= old) book.delete(id);
    }
    for (const [id, e] of this.live) if (e.tick <= old) this.live.delete(id);
  }

  /** `rows` was read from the table after `start()` returned `since`. */
  reconcile(rows: readonly Row[], since: number, place: InboxPlace): Row[] {
    const newer = (e: Change | undefined): e is Change => e !== undefined && (e.pending || e.tick > since);
    const fresh = [...this.live.values()].filter((e) => e.tick > since && placeOf(e.row) === place).map((e) => e.row);
    return mergeRows(rows, fresh)
      .filter((row) => !newer(this.removed.get(row.id)))
      .map((row) => {
        const reading = this.read.get(row.id);
        if (row.read_at || !newer(reading)) return row;
        const live = this.live.get(row.id);
        return live && live.tick > reading.tick ? row : asRead(row);
      });
  }
}

// One per signed-in person: another person signing in starts a new one.
let book: InboxLedger<InboxRow> | null = null;

export function ledgerOf<Row extends InboxRow>(userId: string): InboxLedger<Row> {
  if (book?.userId !== userId) book = new InboxLedger<InboxRow>(userId);
  return book as unknown as InboxLedger<Row>;
}

export function forgetInbox(): void {
  book = null;
}

/**
 * The list is `["business-notifications", user]`, a flat array. The others sit
 * under it, so refreshing the list refreshes them. "needs" holds rows older than
 * the loaded list that still need the host.
 */
export const INBOX_PARTS = ["news", "team", "needs"] as const;
export type InboxPart = (typeof INBOX_PARTS)[number] | "list";

export const inboxKey = (userId: string, part: InboxPart = "list"): readonly string[] =>
  part === "list" ? ["business-notifications", userId] : ["business-notifications", userId, part];

/** Change every cached part. A part that has not loaded yet is left alone. */
export function changeInbox<Row extends InboxRow>(
  queryClient: QueryClient,
  userId: string,
  change: (rows: readonly Row[], part: InboxPart) => readonly Row[],
): void {
  for (const part of ["list", ...INBOX_PARTS] as const) {
    queryClient.setQueryData<readonly Row[]>(inboxKey(userId, part), (old) => (old ? change(old, part) : old));
  }
}

export function heldRows<Row extends InboxRow>(queryClient: QueryClient, userId: string): Row[] {
  const byId = new Map<string, Row>();
  for (const part of ["list", ...INBOX_PARTS] as const) {
    for (const row of queryClient.getQueryData<readonly Row[]>(inboxKey(userId, part)) ?? []) byId.set(row.id, row);
  }
  return [...byId.values()];
}

export function takeOut(queryClient: QueryClient, userId: string, ids: readonly string[]): void {
  if (ids.length > 0) changeInbox(queryClient, userId, (rows) => rows.filter((n) => !ids.includes(n.id)));
}

/** Put rows in the part they belong to, and out of the others. */
export function putIn<Row extends InboxRow>(queryClient: QueryClient, userId: string, rows: readonly Row[]): void {
  if (rows.length === 0) return;
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  changeInbox<Row>(queryClient, userId, (held, part) => {
    // The list takes them; an older row that needs the host only changes where it already is.
    if (part === "needs") return held.map((n) => byId.get(n.id) ?? n).filter((n) => placeOf(n) === "list");
    const next = mergeRows(held.filter((n) => !byId.has(n.id)), rows.filter((r) => placeOf(r) === part));
    return part === "list" ? next : next.slice(0, GROUP_LIMIT);
  });
}
