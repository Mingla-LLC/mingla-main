/**
 * #4931 — an in-memory notifications table behind the Supabase client calls the
 * bell makes. It answers the filters, the three inbox functions and the live
 * channel, so a test can check what is left in the table, not which method ran.
 */
export interface FakeRow extends Record<string, unknown> {
  id: string;
  type: string;
  created_at: string;
}

type Filter = (row: FakeRow) => boolean;
type Outcome = { data: unknown; error: { message: string } | null };

const HOST = /^(business|stripe|admin)\./;
const PENDING = new Set(['friend_request_received', 'pair_request_received', 'collaboration_invite_received']);

export function fakeRow(over: Partial<FakeRow> & { id: string }): FakeRow {
  return {
    user_id: 'me',
    type: 'buyer_purchase_confirmation',
    title: `Title ${over.id}`,
    body: `The full text of ${over.id}, long enough to need opening.`,
    short_line: `Short ${over.id}`,
    picture_url: null,
    stack: null,
    data: {},
    actor_id: null,
    related_id: null,
    related_type: null,
    is_read: false,
    read_at: null,
    push_sent: true,
    created_at: '2026-12-24T10:00:00.000Z',
    expires_at: null,
    deleted_at: null,
    in_app_suppressed_at: null,
    ...over,
  };
}

export function createFakeInbox() {
  let rows: FakeRow[] = [];
  const handlers: Record<string, (payload: { new: unknown; old: unknown }) => void> = {};
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const directWrites: { table: string; verb: string; values?: unknown }[] = [];
  const rpcOverrides: Record<string, (args: Record<string, unknown>) => Promise<Outcome> | Outcome> = {};
  let reads = 0;
  // The list and the From Mingla rows are read apart, so each can be slow or fail alone.
  type Part = 'list' | 'news';
  const gates: Record<Part, Promise<void> | null> = { list: null, news: null };
  const errors: Record<Part, string | null> = { list: null, news: null };
  const parts = (only?: Part): Part[] => (only ? [only] : ['list', 'news']);

  const like = (pattern: string, value: unknown): boolean =>
    new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/%/g, '.*')}$`).test(String(value));

  const from = (table: string) => {
    const filters: Filter[] = [];
    let limit = Infinity;
    let verb = 'select';
    let part: Part = 'list';
    let values: Record<string, unknown> = {};
    const run = async (): Promise<Outcome> => {
      if (table !== 'notifications') {
        if (verb !== 'select') directWrites.push({ table, verb, values });
        const outcome = rpcOverrides[`${table}.${verb}`]?.(values);
        return outcome ? await outcome : { data: [], error: null };
      }
      if (verb !== 'select') {
        directWrites.push({ table, verb, values });
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        rows = verb === 'delete'
          ? rows.filter((r) => !hit.includes(r))
          : rows.map((r) => (hit.includes(r) ? { ...r, ...values } : r));
        return { data: hit, error: null };
      }
      reads += 1;
      const failure = errors[part];
      const gate = gates[part];
      if (failure && !gate) return { data: null, error: { message: failure } };
      const page = rows
        .filter((r) => filters.every((f) => f(r)))
        .sort((a, b) => (a.created_at === b.created_at
          ? (a.id < b.id ? 1 : -1)
          : a.created_at < b.created_at ? 1 : -1))
        .slice(0, limit)
        .map((r) => ({ ...r }));
      // The table is read first; the answer can arrive late.
      if (gate) await gate;
      // A held read ends as the table was when it was let go.
      return errors[part] ? { data: null, error: { message: errors[part] as string } } : { data: page, error: null };
    };
    const query = {
      select: () => query,
      update: (next: Record<string, unknown>) => { verb = 'update'; values = next; return query; },
      delete: () => { verb = 'delete'; return query; },
      eq: (c: string, v: unknown) => { if (c === 'stack') part = 'news'; filters.push((r) => r[c] === v); return query; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return query; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return query; },
      not: (c: string, _op: string, v: string) => { filters.push((r) => !like(v, r[c])); return query; },
      lt: (c: string, v: string) => { filters.push((r) => String(r[c]) < v); return query; },
      gt: (c: string, v: string) => { filters.push((r) => String(r[c]) > v); return query; },
      filter: (c: string, _op: string, v: unknown) => {
        const key = c.replace('data->>', '');
        filters.push((r) => (r.data as Record<string, unknown>)?.[key] === v);
        return query;
      },
      or: (text: string) => {
        const at = /created_at\.lt\."?([^",)]+)/.exec(text)?.[1];
        const id = /id\.lt\."?([^",)]+)/.exec(text)?.[1];
        if (at) filters.push((r) => r.created_at < at || (r.created_at === at && id !== undefined && r.id < id));
        else {
          const ids = [...text.matchAll(/related_id\.eq\.([^,]+)/g)].map((m) => m[1]);
          filters.push((r) => ids.includes(String(r.related_id)));
        }
        return query;
      },
      order: () => query,
      limit: (n: number) => { limit = n; return query; },
      maybeSingle: async () => {
        const out = await run();
        return { data: Array.isArray(out.data) ? out.data[0] ?? null : null, error: out.error };
      },
      then: (ok: (o: Outcome) => unknown, bad?: (e: unknown) => unknown) => run().then(ok, bad),
    };
    return query;
  };

  const inbox: Record<string, (a: Record<string, unknown>) => string[]> = {
    inbox_read_v1: ({ p_ids }) => change((r) => !r.is_read && picks(p_ids, r), { is_read: true, read_at: 'now' }),
    inbox_remove_v1: ({ p_ids }) => change(
      (r) => !r.deleted_at && (p_ids ? picks(p_ids, r) : Boolean(r.is_read) && !PENDING.has(r.type)),
      { deleted_at: 'now' },
    ),
    inbox_restore_v1: ({ p_ids }) => change((r) => Boolean(r.deleted_at) && picks(p_ids, r), { deleted_at: null }),
  };
  const picks = (ids: unknown, r: FakeRow): boolean => !Array.isArray(ids) || ids.includes(r.id);
  const change = (hit: Filter, next: Partial<FakeRow>): string[] => {
    const ids = rows.filter((r) => !HOST.test(r.type) && hit(r)).map((r) => r.id);
    rows = rows.map((r) => (ids.includes(r.id) ? { ...r, ...next } : r));
    return ids;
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
      rpc: async (name: string, args: Record<string, unknown> = {}): Promise<Outcome> => {
        rpcCalls.push({ name, args });
        if (rpcOverrides[name]) return rpcOverrides[name](args);
        // What the server says when an accept went through.
        if (name === 'accept_friend_request_atomic') return { data: { success: true }, error: null };
        if (inbox[name]) return { data: inbox[name](args), error: null };
        return { data: null, error: null };
      },
      channel: () => channel,
      removeChannel: () => undefined,
    },
    rows: () => rows,
    row: (id: string) => rows.find((r) => r.id === id),
    seed: (next: FakeRow[]) => { rows = next; },
    set: (id: string, next: Partial<FakeRow>) => {
      rows = rows.map((r) => (r.id === id ? { ...r, ...next } : r));
    },
    drop: (id: string) => { rows = rows.filter((r) => r.id !== id); },
    /** What the live channel sends. */
    live: (event: 'INSERT' | 'UPDATE' | 'DELETE', row: FakeRow) =>
      handlers[event]?.({ new: event === 'DELETE' ? {} : row, old: row }),
    rpcCalls,
    directWrites,
    rpcOverrides,
    reads: () => reads,
    holdReads: (only?: Part) => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((done) => { release = done; });
      for (const p of parts(only)) gates[p] = gate;
      return () => { for (const p of parts(only)) gates[p] = null; release(); };
    },
    failReads: (message: string | null, only?: Part) => { for (const p of parts(only)) errors[p] = message; },
  };
}
