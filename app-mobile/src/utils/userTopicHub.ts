// Issue #4943 step B, slice B13 — one private channel per 'user:<uid>' topic, shared by every
// listener (notifications, the Chats list, media views of my own messages).
//
// supabase.channel(topic) hands back the channel already open on that topic, so two features that
// each joined 'user:<uid>' would share and then close each other's channel. The hub opens the topic
// once, fans every broadcast and status out to all listeners, tells a listener that arrives after
// the join SUBSCRIBED at once (so it runs its own catch-up), and closes the channel when the last
// listener leaves. Pure: the real channel opener is injected.

export type HubOpen = (
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string) => void,
) => () => void;

interface Listener {
  onMessage: (event: string, payload: unknown) => void;
  onStatus: (status: string) => void;
}

interface Entry {
  listeners: Set<Listener>;
  close: () => void;
  status: string | null;
}

export function createUserTopicHub(open: HubOpen) {
  const topics = new Map<string, Entry>();

  const fan = <A extends unknown[]>(entry: Entry, pick: (l: Listener) => (...args: A) => void, ...args: A): void => {
    for (const listener of Array.from(entry.listeners)) {
      try {
        pick(listener)(...args);
      } catch {
        // One listener's fault never silences the others.
      }
    }
  };

  return {
    acquire(
      topic: string,
      onMessage: (event: string, payload: unknown) => void,
      onStatus: (status: string) => void,
    ): () => void {
      const listener: Listener = { onMessage, onStatus };
      let entry = topics.get(topic);
      if (entry === undefined) {
        const created: Entry = { listeners: new Set([listener]), close: () => undefined, status: null };
        topics.set(topic, created);
        entry = created;
        created.close = open(
          topic,
          (event, payload) => {
            if (topics.get(topic) === created) fan(created, (l) => l.onMessage, event, payload);
          },
          (status) => {
            if (topics.get(topic) !== created) return;
            created.status = status;
            fan(created, (l) => l.onStatus, status);
          },
        );
      } else {
        entry.listeners.add(listener);
        if (entry.status === 'SUBSCRIBED') {
          const joined = entry;
          void Promise.resolve().then(() => {
            if (joined.listeners.has(listener) && joined.status === 'SUBSCRIBED') listener.onStatus('SUBSCRIBED');
          });
        }
      }
      const mine = entry;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        mine.listeners.delete(listener);
        if (mine.listeners.size === 0 && topics.get(topic) === mine) {
          topics.delete(topic);
          mine.close();
        }
      };
    },
    listenerCount(topic: string): number {
      return topics.get(topic)?.listeners.size ?? 0;
    },
    /** Sign-out: every user topic closes. */
    closeAll(): void {
      for (const [topic, entry] of Array.from(topics)) {
        topics.delete(topic);
        entry.listeners.clear();
        entry.close();
      }
    },
  };
}

export type UserTopicHub = ReturnType<typeof createUserTopicHub>;
