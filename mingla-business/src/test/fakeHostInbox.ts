/**
 * #4931 — an in-memory notifications table behind the Supabase calls the Host
 * list makes: its filters, the inbox functions with the server's own rules,
 * and the live channel. Tests check what is on screen and left in the table.
 */
export interface FakeRow extends Record<string, unknown> {
  id: string;
  type: string;
  created_at: string;
}

type Filter = (row: FakeRow) => boolean;
type Outcome = { data: unknown; error: { message: string } | null };
type Args = Record<string, unknown>;

export function hostRow(over: Partial<FakeRow> & { id: string }): FakeRow {
  return {
    user_id: "me",
    brand_id: null,
    type: "business.payout_paid",
    title: `Title ${over.id}`,
    body: `The full text of ${over.id}, long enough that the closed row leaves it out.`,
    short_line: `Short ${over.id}`,
    picture_url: null,
    stack: null,
    deep_link: null,
    data: {},
    read_at: null,
    deleted_at: null,
    in_app_suppressed_at: null,
    created_at: "2026-12-24T10:00:00.000Z",
    ...over,
  };
}

const like = (pattern: string, value: unknown): boolean =>
  new RegExp(`^${pattern.replace(/[.]/g, "\\.").replace(/%/g, ".*")}$`).test(String(value));

const newest = (a: FakeRow, b: FakeRow): number =>
  a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1;

export function createFakeHostInbox() {
  let tables: Record<string, FakeRow[]> = { notifications: [] };
  const handlers: Record<string, (payload: { new: unknown; old: unknown }) => void> = {};
  const rpcCalls: { name: string; args: Args }[] = [];
  const directWrites: { table: string; verb: string; values?: unknown }[] = [];
  const rpcOverrides: Record<string, (args: Args) => Promise<Outcome> | Outcome> = {};
  let readGate: Promise<void> | null = null;
  let readError: string | null = null;
  /** Ids whose thing is still to be dealt with, and ids whose thing is dealt with. */
  const waiting = { open: new Set<string>(), done: new Set<string>() };

  const valueAt = (row: FakeRow, column: string): unknown => {
    const inside = column.split("->>")[1];
    return inside ? (row.data as Args | null)?.[inside] : row[column] ?? null;
  };

  const from = (table: string) => {
    const filters: Filter[] = [];
    let limit = Infinity;
    let verb = "select";
    let values: Args = {};
    const orders: string[] = [];
    const run = async (): Promise<Outcome> => {
      const rows = tables[table] ?? [];
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (verb !== "select") {
        directWrites.push({ table, verb, values });
        tables[table] = rows.map((r) => (hit.includes(r) ? { ...r, ...values } : r));
        return { data: hit, error: null };
      }
      if (readError && table === "notifications") return { data: null, error: { message: readError } };
      const page = [...hit]
        .sort(orders.join() === "id" ? (a, b) => (a.id < b.id ? 1 : -1) : newest)
        .slice(0, Math.min(limit, 1000))
        .map((r) => ({ ...r }));
      // The table is read first; the answer can arrive late.
      if (readGate) await readGate;
      return { data: page, error: null };
    };
    const query = {
      select: () => query,
      returns: () => query,
      update: (next: Args) => { verb = "update"; values = next; return query; },
      upsert: (next: Args) => { verb = "upsert"; values = next; return query; },
      delete: () => { verb = "delete"; return query; },
      eq: (c: string, v: unknown) => { filters.push((r) => valueAt(r, c) === v); return query; },
      is: (c: string, v: unknown) => { filters.push((r) => valueAt(r, c) === v); return query; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(valueAt(r, c))); return query; },
      not: (c: string, _op: string, v: unknown) => { filters.push((r) => valueAt(r, c) !== v); return query; },
      lt: (c: string, v: string) => { filters.push((r) => String(valueAt(r, c)) < v); return query; },
      or: (text: string) => {
        const at = /created_at\.lt\."?([^",)]+)/.exec(text)?.[1];
        const id = /id\.lt\."?([^",)]+)/.exec(text)?.[1];
        if (at) {
          filters.push((r) => r.created_at < at || (r.created_at === at && id !== undefined && r.id < id));
          return query;
        }
        const ids = /^read_at\.is\.null(?:,id\.in\.\(([^)]*)\))?$/.exec(text);
        if (ids) {
          filters.push((r) => !r.read_at || (ids[1] ?? "").split(",").includes(r.id));
          return query;
        }
        const kinds = [...text.matchAll(/type\.like\.([^,]+)/g)].map((m) => m[1]);
        const stacks = [...text.matchAll(/stack\.eq\.([^,]+)/g)].map((m) => m[1]);
        filters.push((r) => kinds.some((k) => like(k, r.type)) || stacks.includes(String(r.stack)));
        return query;
      },
      order: (column: string) => { orders.push(column); return query; },
      limit: (n: number) => { limit = n; return query; },
      maybeSingle: async () => {
        const out = await run();
        return { data: Array.isArray(out.data) ? out.data[0] ?? null : null, error: out.error };
      },
      then: (ok: (o: Outcome) => unknown, bad?: (e: unknown) => unknown) => run().then(ok, bad),
    };
    return query;
  };

  // The server's rules: only this app's rows; ids given, or every row of the brand in view.
  const mine = (r: FakeRow): boolean => /^(business|stripe)\./.test(r.type) || r.stack === "mingla_team";
  const picked = ({ p_ids, p_brand }: Args, r: FakeRow): boolean =>
    Array.isArray(p_ids) ? p_ids.includes(r.id) : !p_brand || r.brand_id === null || r.brand_id === p_brand;
  const change = (hit: Filter, next: Partial<FakeRow>): string[] => {
    const ids = tables.notifications.filter((r) => mine(r) && hit(r)).map((r) => r.id);
    tables.notifications = tables.notifications.map((r) => (ids.includes(r.id) ? { ...r, ...next } : r));
    return ids;
  };
  const inbox: Record<string, (args: Args) => string[]> = {
    inbox_read_v1: (args) => change((r) => !r.read_at && !r.deleted_at && picked(args, r), { read_at: "2026-12-24T12:00:00.000Z" }),
    inbox_remove_v1: (args) =>
      change((r) => !r.deleted_at && picked(args, r) && (Array.isArray(args.p_ids) || (Boolean(r.read_at) && !waiting.open.has(r.id))), { deleted_at: "2026-12-24T12:00:00.000Z" }),
    inbox_restore_v1: (args) => change((r) => Boolean(r.deleted_at) && picked(args, r), { deleted_at: null }),
  };

  const channel = {
    on: (_kind: string, filter: { event: string }, handler: (p: { new: unknown; old: unknown }) => void) => {
      handlers[filter.event] = handler;
      return channel;
    },
    subscribe: () => channel,
  };

  return {
    supabase: {
      from,
      rpc: async (name: string, args: Args = {}): Promise<Outcome> => {
        rpcCalls.push({ name, args });
        if (rpcOverrides[name]) return rpcOverrides[name](args);
        if (name === "inbox_open_v1") {
          const said = (ids: Set<string>, more: Filter): string[] =>
            tables.notifications.filter((r) => mine(r) && !r.deleted_at && ids.has(r.id) && more(r)).map((r) => r.id);
          return { data: { open: said(waiting.open, () => true), done: said(waiting.done, (r) => !r.read_at) }, error: null };
        }
        return { data: inbox[name] ? inbox[name](args) : null, error: null };
      },
      channel: () => channel,
      removeChannel: () => undefined,
    },
    row: (id: string) => tables.notifications.find((r) => r.id === id),
    seed: (rows: FakeRow[], others: Record<string, FakeRow[]> = {}) => { tables = { notifications: rows, ...others }; },
    add: (row: FakeRow) => { tables.notifications = [row, ...tables.notifications]; },
    /** What the live channel sends. */
    live: (event: "INSERT" | "UPDATE", row: FakeRow) => handlers[event]?.({ new: row, old: row }),
    waiting,
    rpcCalls,
    directWrites,
    rpcOverrides,
    holdReads: () => {
      let release: () => void = () => undefined;
      readGate = new Promise<void>((done) => { release = done; });
      return () => { readGate = null; release(); };
    },
    failReads: (message: string | null) => { readError = message; },
  };
}
