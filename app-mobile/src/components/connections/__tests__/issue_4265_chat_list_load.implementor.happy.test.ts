// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4265 — the Explorer Chats tab loads instantly.
//   * the list is one cached query: cached rows render at once (no skeleton),
//     also while the background refresh runs; the skeleton is first-visit only;
//   * reads that need no conversation ids (pending invites, brand teams) start
//     with the conversations read, not after it;
//   * ONE profiles read covers participants, last-message senders and
//     inviters (a second read only for session people it missed);
//   * unread counts come from the server (#4943 my_unread_counts);
//   * local writes (realtime message, optimistic send, archive) land in the
//     query cache; with nothing loaded yet they are dropped, never invented;
//   * the cache entry is per user: persisted for that user, removed on
//     logout / account switch.
//
// FAILS-ON-REVERT: move `deps.fetchPendingInvites(userId)` after the
// conversations await and the parallel test fails; make chatListViewState
// show the skeleton while fetching with data (`loading: query.isFetching`) and
// the cached-first test fails.

import {
  CHAT_LIST_STALE_TIME_MS,
  archivedConversationIds,
  chatListViewState,
  loadChatList,
  updateChatListConversations,
} from "../chatListLoad.ts";
import { chatListKeys } from "../../../hooks/queryKeys.ts";
import { shouldDehydrateMinglaQuery, shouldRemoveForAuthChange } from "../../../utils/queryPersistence.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function eq(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}\n  expected ${e}\n  actual   ${a}`);
}

const ME = "42650000-0000-4000-8000-000000000001";
const AMY = "42650000-0000-4000-8000-000000000002";
const BEN = "42650000-0000-4000-8000-000000000003";
const CAL = "42650000-0000-4000-8000-000000000004";

// ── Unread counts ──────────────────────────────────────────────────────
// Issue #4943: unread counts come from the server (my_unread_counts). The
// rule this suite used to check on the client (sender not me or NULL, not
// deleted, no read of mine) is proven against the old row-security read in
// supabase/migrations/__tests__/issue_4943_my_unread_counts.implementor.pg17.test.sql,
// and the client parsing in issue_4943_my_unread_counts.implementor.test.ts.

// ── Load waves ──────────────────────────────────────────────────────────

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  const log: string[] = [];
  const profileReads: string[][] = [];
  const deps = {
    getConversations: async (_userId: string) => {
      log.push("conversations:start");
      return {
        error: null,
        conversations: [
          {
            id: "c1", type: "direct", created_by: ME, created_at: "2026-11-01T10:00:00Z",
            participants: [{ user_id: ME }, { user_id: AMY }],
            last_message: { id: "m1", sender_id: AMY, sender_display_name_snapshot: null, sender_name: "Unknown", content: "hi" },
            unread_count: 2, archived_at: null,
          },
          {
            id: "c2", type: "group", session_id: "s1", linked_entity_type: "session", created_by: ME,
            created_at: "2026-11-01T09:00:00Z",
            participants: [{ user_id: ME }, { user_id: BEN }],
            last_message: { id: "m6", sender_id: BEN, sender_display_name_snapshot: "Benny", sender_name: "Benny", content: "yo" },
            unread_count: 0, archived_at: "2026-11-02T00:00:00Z",
          },
        ],
      };
    },
    fetchPendingInvites: async () => {
      log.push("invites:start");
      return [{ id: "i1", session_id: "s9", inviter_id: CAL, created_at: "2026-11-01T11:00:00Z" }];
    },
    fetchTeamBrandIds: async () => { log.push("teams:start"); return []; },
    fetchSessions: async () => {
      log.push("sessions:start");
      return [{ id: "s1", name: "Brunch", created_by: ME, status: "pending" }];
    },
    fetchEventMeta: async () => { log.push("events:start"); return new Map(); },
    // #4459: the Guest chat brands and the Removed rows (not part of the wave order checks).
    fetchBrandMeta: async () => new Map(),
    fetchRemovedBrandGuestChats: async () => [],
    fetchProfiles: async (ids: string[]) => {
      log.push("profiles:start");
      profileReads.push([...ids].sort());
      return ids.map((id) => ({ id, first_name: `N-${id.slice(-1)}`, avatar_url: null }));
    },
    displayName: (profile: { first_name?: string } | undefined, fallback = "Someone") => profile?.first_name ?? fallback,
    eventPublicUrl: () => null,
    rememberSenderProfiles: (profiles: Array<{ id: string }>) => log.push(`senders:${profiles.map((p) => p.id.slice(-1)).sort().join("")}`),
    warn: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
    ...overrides,
  };
  return { deps, log, profileReads };
}

Deno.test("#4265 pending invites and brand teams start with the conversations read, not after it", async () => {
  const gate = deferred<{ conversations: unknown[]; error: null }>();
  const { deps, log } = makeDeps({
    getConversations: () => { log.push("conversations:start"); return gate.promise; },
  });
  const loading = loadChatList(ME, deps);
  await Promise.resolve();
  assert(log.includes("invites:start"), "the pending-invites read is already running while conversations load");
  assert(log.includes("teams:start"), "the brand-team read is already running while conversations load");
  assert(!log.includes("profiles:start") && !log.includes("sessions:start"), "id-dependent reads wait for the ids");
  gate.resolve({ conversations: [], error: null });
  const data = await loading;
  eq(data.conversations.map((c) => c.id), ["pending-invite-i1"], "the invite row still leads the list");
});

// #4435 leftovers: the session phone-invite read and the follow-up profiles
// read for session people were removed (no row rendered them): one profiles
// read, no phone-invite read.
Deno.test("#4265 one profiles read covers participants, senders and inviters, and it is the only one", async () => {
  const { deps, log, profileReads } = makeDeps();
  const data = await loadChatList(ME, deps);
  eq(profileReads[0], [ME, AMY, BEN, CAL].sort(), "participants ∪ last-message senders ∪ inviters, in one read");
  eq(profileReads.length, 1, "never a second profiles read");
  assert(!log.includes("phone:start"), "no session phone-invite read");
  assert(!("fetchSessionPhoneInvites" in deps), "the loader asks for no phone-invite reader");
  assert(log.includes("senders:23"), "sender names warm the messaging cache from the same read");
  const firstProfiles = log.indexOf("profiles:start");
  const sessions = log.indexOf("sessions:start");
  assert(firstProfiles > -1 && sessions > -1, "sessions and profiles run in one wave");

  const [invite, direct, group] = data.conversations;
  eq(invite.id, "pending-invite-i1", "pending invites first");
  eq(invite.__pendingInvite.inviterDisplayName, "N-4", "inviter name from the shared profiles read");
  eq(direct.last_message.sender_name, "N-2", "no snapshot: the sender name comes from the profile");
  eq(group.last_message.sender_name, "Benny", "a snapshot always wins");
  eq(direct.participants.map((p) => p.id), [ME, AMY], "participants keep their order");
  eq(group.name, "Brunch", "session name fallback");
  // #4435 (R10): groups are live at once; the pending-creator payload is gone.
  eq(group.__pendingCollabChat, undefined, "no pending collab payload on group rows");
  eq(direct.unread_count, 2, "unread passes through");
  eq([...archivedConversationIds(data.conversations)], ["c2"], "archived ids are read from the rows");
  eq(data.teamBrandIds, [], "no event chats: the team set is empty");
});

Deno.test("#4265 a failed team read keeps the known set; a failed invites read never fails the list", async () => {
  const { deps } = makeDeps({
    fetchTeamBrandIds: async () => null,
    fetchPendingInvites: async () => { throw new Error("invites down"); },
    getConversations: async () => ({
      error: null,
      conversations: [{
        id: "e1", type: "group", event_id: "ev1", linked_entity_type: "event", created_at: "2026-11-01T00:00:00Z",
        participants: [{ user_id: ME }],
      }],
    }),
  });
  const data = await loadChatList(ME, deps);
  eq(data.teamBrandIds, null, "null = keep the last known set (useChatList restores it)");
  eq(data.conversations.map((c) => c.id), ["e1"], "the list still loads without invites");
});

Deno.test("#4265 the conversations read times out instead of hanging the tab", async () => {
  let fire: (() => void) | null = null;
  const { deps } = makeDeps({
    getConversations: () => new Promise(() => {}),
    setTimer: (callback: () => void) => { fire = callback; return 1; },
  });
  const loading = loadChatList(ME, deps);
  assert(fire, "a timer is armed");
  fire!();
  let name = "";
  try { await loading; } catch (error) { name = (error as Error).name; }
  eq(name, "TimeoutError", "a timeout is a TimeoutError (the page shows no error row for it)");
});

// ── Cached-first render ─────────────────────────────────────────────────

Deno.test("#4265 cached chats render on remount without waiting for the network", () => {
  const cached = { conversations: [{ id: "c1" }], teamBrandIds: [] };
  // Remount with a cached list while the background refresh is running.
  const remount = chatListViewState({ data: cached, isPending: false, isFetching: true, isError: false, error: null });
  eq(remount.conversations?.map((c) => c.id), ["c1"], "rows come straight from the cache");
  eq(remount.loading, false, "no skeleton while the background refresh runs");
  // First-ever visit: nothing cached yet.
  const first = chatListViewState({ data: undefined, isPending: true, isFetching: true, isError: false, error: null });
  eq([first.conversations, first.loading], [null, true], "the skeleton shows only on the first-ever visit");
  // A failed refresh with a cached list keeps the rows; a timeout shows no error.
  const failed = chatListViewState({ data: cached, isPending: false, isFetching: false, isError: true, error: new Error("x") });
  eq([failed.conversations?.length, failed.failed], [1, true], "rows stay, the error row shows");
  const timeout = new Error("t"); timeout.name = "TimeoutError";
  eq(chatListViewState({ data: cached, isPending: false, isFetching: false, isError: true, error: timeout }).failed, false,
    "a timeout is not an error");
  eq(chatListViewState({ data: undefined, isPending: false, isFetching: true, isError: true, error: new Error("x") }).failed, false,
    "retrying: the error row waits for the result");
  assert(CHAT_LIST_STALE_TIME_MS >= 30_000 && CHAT_LIST_STALE_TIME_MS <= 60_000, "revisits inside 30-60 s do not refetch");
});

// ── Cache writes ────────────────────────────────────────────────────────

function memoryCache() {
  const store = new Map<string, unknown>();
  return {
    store,
    getQueryData: (key: readonly unknown[]) => store.get(JSON.stringify(key)),
    setQueryData: (key: readonly unknown[], updater: (old: unknown) => unknown) => {
      const next = updater(store.get(JSON.stringify(key)));
      if (next !== undefined) store.set(JSON.stringify(key), next);
      return next;
    },
  };
}

Deno.test("#4265 a realtime message and an optimistic send land in the query cache", () => {
  const cache = memoryCache();
  const key = chatListKeys.list(ME);
  updateChatListConversations(cache, key, (rows: unknown[]) => [...rows, { id: "ghost" }]);
  eq(cache.getQueryData(key), undefined, "nothing loaded yet: the write is dropped, no fake list");

  cache.store.set(JSON.stringify(key), { conversations: [{ id: "c1", unread_count: 3 }, { id: "c2" }], teamBrandIds: ["b1"] });
  // Realtime insert into c2.
  updateChatListConversations(cache, key, (rows: Array<{ id: string }>) =>
    rows.map((row) => (row.id === "c2" ? { ...row, last_message: { id: "m-live" } } : row)));
  // Optimistic send + mark read in c1.
  updateChatListConversations(cache, key, (rows: Array<{ id: string }>) =>
    rows.map((row) => (row.id === "c1" ? { ...row, unread_count: 0, last_message: { id: "local-1" } } : row)));
  const data = cache.getQueryData(key) as { conversations: Array<Record<string, unknown>>; teamBrandIds: string[] };
  eq(data.conversations, [
    { id: "c1", unread_count: 0, last_message: { id: "local-1" } },
    { id: "c2", last_message: { id: "m-live" } },
  ], "both writes are in the one cache entry");
  eq(data.teamBrandIds, ["b1"], "the rest of the entry is untouched");
});

Deno.test("#4265 the cached list is per user: persisted for them, removed on logout or account switch", () => {
  const key = chatListKeys.list(ME);
  eq(key, ["chatList", "list", ME], "key from the factory");
  const query = { queryKey: key, state: { status: "success", fetchStatus: "idle", data: { conversations: [] } } };
  eq(shouldDehydrateMinglaQuery(query, ME), true, "persisted for the signed-in user");
  eq(shouldDehydrateMinglaQuery(query, AMY), false, "never persisted for someone else");
  eq(shouldRemoveForAuthChange(key, null), true, "logout removes it");
  eq(shouldRemoveForAuthChange(key, AMY), true, "an account switch removes it");
  eq(shouldRemoveForAuthChange(key, ME), false, "kept while the same user is signed in");
});
