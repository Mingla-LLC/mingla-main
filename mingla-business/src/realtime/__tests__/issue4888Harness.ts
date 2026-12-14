/**
 * #4888 test harness (not a test file): a fake Supabase realtime client that
 * behaves like realtime-js 2.103 where it matters here —
 *   - `channel(name)` hands back the SAME channel while one with that name is
 *     still registered (realtime-js RealtimeClient.channel);
 *   - `removeChannel` is async and only unregisters after it resolves;
 *   - a change is delivered once to EVERY joined channel bound to the table.
 * It also counts every `supabase.channel` call so SC-1 / SC-5 can be measured.
 */

type Handler = (payload: Record<string, unknown>) => void;

export interface FakeChannel {
  name: string;
  bindings: Array<{ filter: Record<string, unknown>; handler: Handler }>;
  joined: boolean;
  on: (type: string, filter: Record<string, unknown>, handler: Handler) => FakeChannel;
  subscribe: () => FakeChannel;
}

export const realtime = {
  /** Every supabase.channel(name) call, in order. */
  channelCalls: [] as string[],
  /** Channels currently registered with the client (name -> channel). */
  registry: new Map<string, FakeChannel>(),
  removeCalls: 0,
};

export const resetRealtime = (): void => {
  realtime.channelCalls.length = 0;
  realtime.registry.clear();
  realtime.removeCalls = 0;
};

const makeChannel = (name: string): FakeChannel => {
  const ch: FakeChannel = {
    name,
    bindings: [],
    joined: false,
    on(_type, filter, handler) {
      if (ch.joined) {
        throw new Error(`cannot add postgres_changes bindings after subscribe() (${name})`);
      }
      ch.bindings.push({ filter, handler });
      return ch;
    },
    subscribe() {
      ch.joined = true;
      return ch;
    },
  };
  return ch;
};

export const fakeSupabase = {
  channel(name: string): FakeChannel {
    realtime.channelCalls.push(name);
    const existing = realtime.registry.get(name);
    if (existing) return existing;
    const ch = makeChannel(name);
    realtime.registry.set(name, ch);
    return ch;
  },
  async removeChannel(ch: FakeChannel): Promise<string> {
    realtime.removeCalls += 1;
    await Promise.resolve();
    ch.joined = false;
    if (realtime.registry.get(ch.name) === ch) realtime.registry.delete(ch.name);
    return "ok";
  },
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
  },
  rpc: async () => ({ data: null, error: null }),
};

/** Joined channels bound to postgres_changes on `table`. */
export const liveTableChannels = (table: string): FakeChannel[] =>
  [...realtime.registry.values()].filter(
    (ch) => ch.joined && ch.bindings.some((b) => b.filter.table === table),
  );

/** Deliver one change on public.orders to every joined orders channel. */
export const emitOrderChange = (eventId: string, status = "paid"): number => {
  let delivered = 0;
  for (const ch of liveTableChannels("orders")) {
    for (const b of ch.bindings) {
      if (b.filter.table !== "orders") continue;
      const filter = typeof b.filter.filter === "string" ? b.filter.filter : null;
      if (filter !== null) {
        const m = /^event_id=in\.\((.*)\)$/.exec(filter);
        if (m && !m[1].split(",").includes(eventId)) continue;
      }
      b.handler({ eventType: "UPDATE", new: { event_id: eventId, status }, old: {} });
      delivered += 1;
    }
  }
  return delivered;
};

/** A PostgREST statement-timeout error, as supabase-js surfaces it. */
export const statementTimeout = (): Error & { code: string } =>
  Object.assign(new Error("canceling statement due to statement timeout"), {
    code: "57014",
    details: null,
    hint: null,
  });
