// Issue #4943 B13 group 2 — when the Chats list re-reads itself from the private user:<uid> topic.
//
// The server sends chat_list_changed at most once per conversation every 5 s (migration
// 20290315154943, chat_list_fanout_state): a change inside that window is held back and only the
// next change after the window sends again. So every chat_list_changed re-reads the list soon AND
// (re)starts one trailing re-read 6 s later: the trailing read always lands after the window of the
// LAST fan-out this app heard, so a change that window held back is read. Every join and rejoin of
// the topic also arms the trailing read (a fan-out may have been sent while the socket was away),
// and a rejoin re-reads at once.
//
// Pure: timers and the refresh are injected.

export const CHAT_LIST_FANOUT_TRAILING_MS = 6000;

export interface ChatListRefresherDeps {
  /** Debounced re-read of the Chats list. */
  refreshSoon: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function createChatListRefresher(deps: ChatListRefresherDeps) {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let trailing: unknown = null;
  let joins = 0;
  let disposed = false;

  const armTrailing = (): void => {
    if (disposed) return;
    if (trailing !== null) clearTimer(trailing);
    trailing = setTimer(() => {
      trailing = null;
      if (!disposed) deps.refreshSoon();
    }, CHAT_LIST_FANOUT_TRAILING_MS);
  };

  return {
    onChange(): void {
      if (disposed) return;
      deps.refreshSoon();
      armTrailing(); // restarted on every change: debounce, not first-wins
    },
    onStatus(status: string): void {
      if (disposed || status !== 'SUBSCRIBED') return;
      joins += 1;
      // The list's own first read covers the first join; a rejoin may follow a gap.
      if (joins > 1) deps.refreshSoon();
      armTrailing();
    },
    dispose(): void {
      disposed = true;
      if (trailing !== null) clearTimer(trailing);
      trailing = null;
    },
  };
}
