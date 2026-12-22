// Issue #4943 step B, slice B13, group 2 — the Host app's chat live updates (pure).
//
// The database sends a PRIVATE broadcast on 'conv:<conversation_id>' for every chat change, ids
// only (migration 20290315154943): message_created | message_updated | message_deleted,
// reaction_changed, participant_changed, read_changed, presence_changed. Only the server writes it.
// Typing (typing_start / typing_stop from Explorer, typing from Host brand groups) travels on
// 'typing:<conversation_id>', the one chat topic participants may write. Only current
// participants may join (the Host team is a participant of its brand Guest chat and its brand
// groups; event and enquiry chats are read through team policies, not membership, so they stay on
// postgres_changes).
//
// The Host screens already re-read the whole thread on any change (that is their enrichment), so a
// broadcast here only says WHICH part changed; the screen re-reads it. One private channel per
// conversation is shared by every screen part (thread, typing line, reactions) through a topic hub;
// every rejoin re-reads (the catch-up), a rejoin re-reads the kill switch, and created message ids
// are counted by first path (broadcast or postgres) for the side-by-side verdict, counts only.
//
// Pure: no React, no Supabase.

export const HOST_CHAT_TOPIC_PREFIX = "conv:";
export const HOST_CHAT_TYPING_TOPIC_PREFIX = "typing:";
/** Failed first joins before a part closes and re-tries later (a policy denial stops for good). */
export const HOST_CHAT_MAX_JOIN_ERRORS = 3;
/** Back-off between those re-tries; the last value repeats. */
export const HOST_CHAT_JOIN_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];
export const HOST_CHAT_DENIED = /unauthori[sz]ed|permission/i;
export const HOST_CHAT_LIVE_FLAG = "realtime_broadcast_chat";
export const HOST_CHAT_REFRESH_MS = 250;
export const HOST_CHAT_SETTLE_MS = 30_000;
export const HOST_CHAT_REPORT_EVERY_MS = 600_000;
export const HOST_CHAT_SIDE_BY_SIDE_EVENT = "realtime_side_by_side";
export const HOST_CHAT_TYPING_EVENTS: readonly string[] = ["typing_start", "typing_stop", "typing"];

export type HostChatChange = "messages" | "reactions" | "reads" | "participants" | "presence" | "catchup";

export interface TopicChannel {
  close: () => void;
  send: (event: string, payload: Record<string, unknown>) => void;
}

export type TopicOpen = (
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string, error?: string) => void,
) => TopicChannel;

interface HubListener {
  onMessage: (event: string, payload: unknown) => void;
  onStatus: (status: string, error?: string) => void;
}

/** One channel per topic, shared by every listener; the last leave closes it. */
export function createTopicHub(open: TopicOpen) {
  const topics = new Map<string, { listeners: Set<HubListener>; channel: TopicChannel | null; status: string | null }>();
  return {
    acquire(topic: string, onMessage: HubListener["onMessage"], onStatus: HubListener["onStatus"]) {
      const listener: HubListener = { onMessage, onStatus };
      let entry = topics.get(topic);
      if (entry === undefined) {
        const created = { listeners: new Set([listener]), channel: null as TopicChannel | null, status: null as string | null };
        topics.set(topic, created);
        entry = created;
        created.channel = open(
          topic,
          (event, payload) => {
            if (topics.get(topic) !== created) return;
            for (const l of Array.from(created.listeners)) {
              try {
                l.onMessage(event, payload);
              } catch {
                // one listener's fault never silences the others
              }
            }
          },
          (status, error) => {
            if (topics.get(topic) !== created) return;
            created.status = status;
            for (const l of Array.from(created.listeners)) {
              try {
                l.onStatus(status, error);
              } catch {
                // as above
              }
            }
          },
        );
      } else {
        entry.listeners.add(listener);
        if (entry.status === "SUBSCRIBED") {
          const joined = entry;
          void Promise.resolve().then(() => {
            if (joined.listeners.has(listener) && joined.status === "SUBSCRIBED") listener.onStatus("SUBSCRIBED");
          });
        }
      }
      const mine = entry;
      let released = false;
      return {
        send: (event: string, payload: Record<string, unknown>): void => {
          if (released || mine.status !== "SUBSCRIBED") return;
          try {
            mine.channel?.send(event, payload);
          } catch {
            // typing is a best-effort hint
          }
        },
        release: (): void => {
          if (released) return;
          released = true;
          mine.listeners.delete(listener);
          if (mine.listeners.size === 0 && topics.get(topic) === mine) {
            topics.delete(topic);
            mine.channel?.close();
          }
        },
      };
    },
    listenerCount: (topic: string): number => topics.get(topic)?.listeners.size ?? 0,
    closeAll(): void {
      for (const [topic, entry] of Array.from(topics)) {
        topics.delete(topic);
        entry.listeners.clear();
        entry.channel?.close();
      }
    },
  };
}

export type TopicHub = ReturnType<typeof createTopicHub>;

export interface HostChatListenerDeps {
  conversationId: string;
  /** Debounced per kind; 'catchup' after a rejoin. */
  onChange: (kind: HostChatChange) => void;
  onTyping?: (event: string, payload: Record<string, unknown>) => void;
  /** Re-read on every rejoin; an explicit false turns this listener off. */
  isEnabled: () => Promise<boolean>;
  onOff: () => void;
  report?: (event: string, props: Record<string, string | number>) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const KIND: Record<string, HostChatChange> = {
  message_created: "messages",
  message_updated: "messages",
  message_deleted: "messages",
  reaction_changed: "reactions",
  read_changed: "reads",
  participant_changed: "participants",
  presence_changed: "presence",
};

export function createHostChatListener(deps: HostChatListenerDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const timers = new Map<HostChatChange, unknown>();
  const arrivals = new Map<string, { first: "broadcast" | "postgres"; at: number; b?: number; p?: number }>();
  let counts: Record<string, number> = {};
  let joins = 0;
  let stopped = false;
  let reportTimer: unknown = null;

  const bump = (key: string): void => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  const schedule = (kind: HostChatChange): void => {
    if (stopped || timers.has(kind)) return;
    timers.set(
      kind,
      setTimer(() => {
        timers.delete(kind);
        if (!stopped) deps.onChange(kind);
      }, HOST_CHAT_REFRESH_MS),
    );
  };
  const note = (id: string, path: "broadcast" | "postgres"): void => {
    if (stopped || id.length === 0) return;
    const t = now();
    let a = arrivals.get(id);
    if (a === undefined) {
      a = { first: path, at: t };
      arrivals.set(id, a);
    }
    if (path === "broadcast" && a.b === undefined) a.b = t;
    if (path === "postgres" && a.p === undefined) a.p = t;
  };
  const settle = (all: boolean): void => {
    const t = now();
    for (const [id, a] of [...arrivals]) {
      if (!all && t - a.at < HOST_CHAT_SETTLE_MS) continue;
      arrivals.delete(id);
      bump("items");
      bump(`first_${a.first}`);
      if (a.b !== undefined && a.p !== undefined) bump("both_paths");
      if (a.b === undefined) bump("broadcast_missed");
      else if (a.b - a.at <= 2_000) bump("broadcast_within_2s");
      if (a.p === undefined) bump("postgres_missed");
    }
  };
  const flush = (all: boolean): void => {
    settle(all);
    if (deps.report && Object.keys(counts).length > 0) {
      deps.report(HOST_CHAT_SIDE_BY_SIDE_EVENT, { group: "chat", app: "host", ...counts });
    }
    counts = {};
  };
  const armReport = (): void => {
    reportTimer = setTimer(() => {
      reportTimer = null;
      if (stopped) return;
      flush(false);
      armReport();
    }, HOST_CHAT_REPORT_EVERY_MS);
  };
  armReport();

  return {
    onMessage(event: string, raw: unknown): void {
      if (stopped) return;
      const payload = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      if (HOST_CHAT_TYPING_EVENTS.includes(event)) {
        deps.onTyping?.(event, payload);
        return;
      }
      if (payload.conversation_id !== deps.conversationId) return;
      const kind = KIND[event];
      if (kind === undefined) return;
      if (event === "message_created" && typeof payload.message_id === "string") note(payload.message_id, "broadcast");
      schedule(kind);
    },
    onStatus(status: string): void {
      if (stopped || status !== "SUBSCRIBED") return;
      joins += 1;
      bump("joins");
      if (joins === 1) return; // the screen's own first read covers the first join
      schedule("catchup");
      void Promise.resolve()
        .then(() => deps.isEnabled())
        .then((on) => {
          if (on === false && !stopped) deps.onOff();
        }, () => undefined);
    },
    notePostgres(id: string): void {
      note(id, "postgres");
    },
    stop(): void {
      if (stopped) return;
      flush(true);
      stopped = true;
      for (const t of timers.values()) clearTimer(t);
      timers.clear();
      if (reportTimer !== null) clearTimer(reportTimer);
      reportTimer = null;
    },
  };
}

export type HostChatListener = ReturnType<typeof createHostChatListener>;
