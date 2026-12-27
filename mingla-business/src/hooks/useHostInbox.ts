/**
 * #4931 — everything the notifications screen does with its rows: older pages,
 * "From Mingla", "Mingla team", reading, removing and Undo.
 *
 * Loads with the screen. The list itself is `useBusinessNotifications`, which the
 * bell shares, so both show the same rows.
 *
 * Every write is one of the three inbox functions. They only ever touch this app's
 * rows; `null` ids mean every row (for a removal, every read one).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { clearNotificationBadge } from "../services/oneSignalService";
import { supabase } from "../services/supabase";
import { brandKeys } from "./brandKeys";
import { PERSON_KINDS, notificationInBrandScope, sentToThePerson } from "../utils/brandEnquiryWaiting";
import {
  GROUP_LIMIT,
  INBOX_PAGE,
  INBOX_READ_MAX,
  asRead,
  changeInbox,
  heldRows,
  inboxKey,
  ledgerOf,
  mergeRows,
  placeOf,
  putIn,
  takeOut,
  type InboxPart,
} from "../utils/businessInbox";
import { back, readDone, reading, removalDone, removing } from "../utils/businessInboxWrites";
import { NEEDS_YOU_KINDS, unsure, type Waiting } from "../components/notifications/hostItems";
import {
  NOTIFICATION_COLUMNS,
  fetchBusinessNotifications,
  teamChatKey,
  useBusinessNotificationsInbox,
  type BusinessNotification,
} from "./useBusinessNotifications";
import { useSupportStaff } from "./useSupportStaff";

type Row = BusinessNotification;

/** Rows taken out of the list, and the way back. */
export interface HostRemoval {
  /** The rows that left the list at once. */
  count: number;
  /** ok is false when nothing was removed and the rows are back. */
  settled: Promise<{ ok: boolean; count: number }>;
  /** Brings back exactly what was removed. False when it could not. */
  undo: () => Promise<boolean>;
}

export interface HostInbox {
  readonly query: UseQueryResult<readonly Row[]>;
  /** Rows that stand alone, newest first. */
  readonly rows: readonly Row[];
  /** The latest "From Mingla" rows. They never count. */
  readonly news: readonly Row[];
  /** False until the "From Mingla" rows have been read once. */
  readonly newsReady: boolean;
  /** The latest "Mingla team" rows, for staff only. They never count. */
  readonly team: readonly Row[];
  /** On the team, not only on the support rota. */
  readonly teammate: boolean;
  /** Which "Needs you" rows still wait, by the state of the thing itself. */
  readonly waiting: Waiting;
  /** False until that has been asked once, answered or not. Then the rows do not move under a finger. */
  readonly waitingReady: boolean;
  /** Asks again: the host may just have dealt with one. */
  readonly recheck: () => void;
  readonly unreadCount: number;
  readonly hasMore: boolean;
  readonly loadMore: () => Promise<void>;
  readonly refresh: () => Promise<void>;
  readonly markRead: (ids: readonly string[]) => Promise<void>;
  /** Every row of the brand in view, loaded or not. */
  readonly markAllRead: () => Promise<void>;
  readonly remove: (rows: readonly Row[]) => HostRemoval;
  /** Every read row of the brand in view, loaded or not, but none that still waits for the host. */
  readonly clearRead: () => HostRemoval;
  /** Brings the "From Mingla" row an old announcement link names into `news`. */
  readonly findUpdate: (announcementId: string) => Promise<"found" | "missing" | "failed">;
  /** The whole "From Mingla" or "Mingla team" row. */
  readonly removeStack: (stack: "news" | "team") => HostRemoval;
}

async function readPart(userId: string, part: Exclude<InboxPart, "list">, read: () => Promise<Row[]>): Promise<Row[]> {
  const ledger = ledgerOf<Row>(userId);
  const since = ledger.start();
  try {
    return ledger.reconcile(await read(), since, part === "needs" ? "list" : part);
  } finally {
    ledger.finish(since, false);
  }
}

async function fetchNews(userId: string): Promise<Row[]> {
  const { data, error } = await supabase
    .from("notifications")
    .select(NOTIFICATION_COLUMNS)
    .eq("user_id", userId)
    .or("type.like.stripe.%,type.like.business.%")
    .eq("stack", "mingla_news")
    .is("deleted_at", null)
    .is("in_app_suppressed_at", null)
    .order("created_at", { ascending: false })
    .limit(GROUP_LIMIT)
    .returns<Row[]>();
  if (error) throw error;
  return data ?? [];
}

/** Chat messages can be unsent; a row about one that is gone never shows its words again. */
const CHAT_KINDS = ["business.team_message", "business.team_group_message"];
const messageIdOf = (row: Row): string | null => {
  const id = row.data?.messageId ?? row.data?.message_id;
  return typeof id === "string" ? id : null;
};

async function fetchTeam(userId: string): Promise<Row[]> {
  // Twice the rows shown, so a few unsent messages do not leave the group short.
  // `in_app_suppressed_at` is not filtered: every team row carries it, for older versions.
  const { data, error } = await supabase
    .from("notifications")
    .select(NOTIFICATION_COLUMNS)
    .eq("user_id", userId)
    .or("type.like.business.%,type.like.admin.%")
    .eq("stack", "mingla_team")
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(GROUP_LIMIT * 2)
    .returns<Row[]>();
  if (error) throw error;
  const rows = data ?? [];
  const about = (row: Row): boolean => CHAT_KINDS.includes(row.type) || row.type === "business.team_mention";
  const ids = [...new Set(rows.filter(about).map(messageIdOf).filter((id): id is string => id !== null))];
  if (ids.length === 0) return rows.slice(0, GROUP_LIMIT);
  const found = await supabase.from("team_messages").select("id, deleted_at").in("id", ids);
  if (found.error) throw found.error;
  const sent = new Map(
    ((found.data ?? []) as { id: string; deleted_at: string | null }[]).map((m) => [m.id, m.deleted_at === null]),
  );
  return rows
    .filter((row) => {
      const id = about(row) ? messageIdOf(row) : null;
      if (id === null) return true;
      // A mention may be about a card, not a chat, so only one known to be unsent goes.
      return CHAT_KINDS.includes(row.type) ? sent.get(id) === true : sent.get(id) !== false;
    })
    .slice(0, GROUP_LIMIT);
}

const NOT_KNOWN: Waiting = { known: false, open: new Set(), done: new Set() };

/** The server decides, from the payout, the guest list, the dispute and so on (`inbox_still_open_v1`). */
async function fetchWaiting(): Promise<{ open: string[]; done: string[] }> {
  const { data, error } = await supabase.rpc("inbox_open_v1", { p_app: "host" });
  if (error) throw error;
  const { open, done } = (data ?? {}) as { open?: string[]; done?: string[] };
  // An empty list is an answer; no list is not.
  if (!Array.isArray(open) || !Array.isArray(done)) throw new Error("inbox_open_v1 gave no lists");
  return { open, done };
}

/** Rows older than the loaded list that still need the host: unread, or read and still waiting. */
async function fetchOlderNeedsYou(userId: string, before: string, open: readonly string[]): Promise<Row[]> {
  const { data, error } = await supabase
    .from("notifications")
    .select(NOTIFICATION_COLUMNS)
    .eq("user_id", userId)
    .or("type.like.stripe.%,type.like.business.%")
    .in("type", [...NEEDS_YOU_KINDS])
    .is("stack", null)
    .or(open.length > 0 ? `read_at.is.null,id.in.(${open.join(",")})` : "read_at.is.null")
    .is("deleted_at", null)
    .is("in_app_suppressed_at", null)
    .lt("created_at", before)
    .order("created_at", { ascending: false })
    .limit(INBOX_PAGE)
    .returns<Row[]>();
  if (error) throw error;
  return data ?? [];
}

/** Rows that are not all loaded. `toThePerson`: the ones that show on every brand, whichever brand they name. */
async function fetchAll(
  userId: string,
  only: { stack: "mingla_news" | "mingla_team" } | { brandless: true; read: boolean } | { toThePerson: true; read: boolean },
): Promise<Pick<Row, "id" | "type" | "data">[]> {
  const rows: Pick<Row, "id" | "type" | "data">[] = [];
  for (;;) {
    let read = supabase
      .from("notifications")
      .select("id, type, data")
      .eq("user_id", userId)
      .or("type.like.stripe.%,type.like.business.%,type.like.admin.%")
      .is("deleted_at", null)
      .order("id", { ascending: false })
      .limit(INBOX_READ_MAX);
    if ("stack" in only) read = read.eq("stack", only.stack);
    else {
      read = "toThePerson" in only ? read.in("type", [...PERSON_KINDS]) : read.is("brand_id", null);
      read = only.read ? read.not("read_at", "is", null) : read.is("read_at", null);
    }
    if (rows.length > 0) read = read.lt("id", rows[rows.length - 1].id);
    const { data, error } = await read;
    if (error) throw error;
    const page = (data ?? []) as Pick<Row, "id" | "type" | "data">[];
    rows.push(...page);
    if (page.length < INBOX_READ_MAX) return "toThePerson" in only ? rows.filter(sentToThePerson) : rows;
  }
}
const fetchIds = async (...of: Parameters<typeof fetchAll>): Promise<string[]> => (await fetchAll(...of)).map((r) => r.id);

/** The event a "You're on the door" row opens. */
const doorEventOf = (row: Row): string | null => {
  const id = row.type === "business.door_duty" ? row.data?.eventId ?? row.data?.event_id : null;
  return typeof id === "string" ? id : null;
};

/** Which of these events this person can open. */
async function fetchOpenEvents(ids: readonly string[]): Promise<string[]> {
  // orch-strict-grep-allow events-type-filter — by id, any kind of event can have a door
  const { data, error } = await supabase.from("events").select("id").in("id", [...ids]).is("deleted_at", null);
  if (error) throw error;
  return ((data ?? []) as { id: string }[]).map((event) => event.id);
}

const NOTHING: HostRemoval = { count: 0, settled: Promise.resolve({ ok: true, count: 0 }), undo: async () => true };

export function useHostInbox(userId: string | null, brandId: string | null): HostInbox {
  const queryClient = useQueryClient();
  const { isAuthReady } = useAuth();
  const { query } = useBusinessNotificationsInbox(userId, brandId);
  const { dataUpdatedAt, refetch } = query;
  const enabled = isAuthReady && userId !== null;
  const me = userId ?? "";

  const support = useSupportStaff();
  // The one staff check every team surface uses. Someone who left the team is not staff.
  const badge = useQuery({
    queryKey: teamChatKey(me, "badge"),
    enabled,
    staleTime: 30_000,
    queryFn: async () => (await import("../components/minglaTeam/teamBadge")).fetchTeamBadge(),
  });
  const teammate = badge.data?.staff === true;
  const staff = enabled && (teammate || support.isStaff);

  // Opening always reads. A return to the app reads again, at most once in 30 seconds.
  const live = { staleTime: 30_000, refetchOnMount: "always", refetchOnWindowFocus: true } as const;
  const newsQuery = useQuery<readonly Row[]>({
    ...live,
    queryKey: inboxKey(me, "news"),
    enabled,
    queryFn: () => readPart(me, "news", () => fetchNews(me)),
  });
  const teamQuery = useQuery<readonly Row[]>({
    ...live,
    queryKey: inboxKey(me, "team"),
    enabled: staff,
    queryFn: () => readPart(me, "team", () => fetchTeam(me)),
  });

  // Known from the first render when the list was open before: only a read that is on then counts as opening.
  const [hasMore, setHasMore] = useState(() => userId !== null && ledgerOf(userId).window?.complete === false);
  useEffect(() => {
    if (userId !== null) setHasMore(ledgerOf(userId).window?.complete === false);
  }, [userId, dataUpdatedAt]);
  // Under the list's key, so whatever refreshes the list asks this again, and one person's answer is
  // never another's. A failure keeps the last answer; with none, the screen says so.
  const waitingQuery = useQuery({
    ...live,
    queryKey: [...inboxKey(me), "open"],
    enabled,
    retry: false,
    queryFn: fetchWaiting,
  });
  const answer = waitingQuery.data;
  const waiting = useMemo<Waiting>(
    () => (answer ? { known: true, open: new Set(answer.open), done: new Set(answer.done) } : NOT_KNOWN),
    [answer],
  );
  const waitingReady = waitingQuery.isFetched || (enabled && waitingQuery.fetchStatus === "paused");
  const { refetch: askAgain } = waitingQuery;
  // The first time it failed: ask again as soon as anything else in the list has been read.
  const lastRead = Math.max(dataUpdatedAt, newsQuery.dataUpdatedAt);
  const askFailedAt = answer === undefined ? waitingQuery.errorUpdatedAt : 0;
  useEffect(() => {
    if (enabled && askFailedAt > 0 && lastRead > askFailedAt) void askAgain();
  }, [enabled, askFailedAt, lastRead, askAgain]);
  const recheck = useCallback(() => {
    if (enabled) void askAgain();
  }, [enabled, askAgain]);
  const needsQuery = useQuery<readonly Row[]>({
    ...live,
    queryKey: inboxKey(me, "needs"),
    // After the first answer, which can name rows for it to read.
    enabled: enabled && hasMore && waitingReady,
    queryFn: () => {
      const oldest = ledgerOf<Row>(me).window?.oldest;
      if (!oldest) return [];
      const listed = new Set((queryClient.getQueryData<readonly Row[]>(inboxKey(me)) ?? []).map((n) => n.id));
      const open = (answer?.open ?? []).filter((id) => !listed.has(id)).slice(0, INBOX_PAGE);
      return readPart(me, "needs", () => fetchOlderNeedsYou(me, oldest.created_at, open));
    },
  });
  // The answer can name an older row that has not been read from the table yet.
  const { refetch: readOlder } = needsQuery;
  useEffect(() => {
    if (!enabled || !hasMore || !answer) return;
    const held = new Set(heldRows<Row>(queryClient, me).map((n) => n.id));
    if (answer.open.some((id) => !held.has(id))) void readOlder();
  }, [enabled, hasMore, answer, queryClient, me, readOlder]);

  const inScope = useCallback((n: Row) => notificationInBrandScope(n, brandId), [brandId]);
  const needs = needsQuery.data;
  const listed = useMemo(
    () => mergeRows(needs ?? [], query.data ?? []).filter((n) => placeOf(n) === "list" && inScope(n)),
    [query.data, needs, inScope],
  );
  // Door staff who are not on the team cannot read an event that is not public: that row gets no button.
  const doorEvents = [...new Set(listed.map(doorEventOf).filter((id): id is string => id !== null))].sort();
  const { data: openEvents } = useQuery({
    queryKey: [...inboxKey(me), "door", ...doorEvents],
    enabled: enabled && doorEvents.length > 0,
    staleTime: 30_000,
    queryFn: () => fetchOpenEvents(doorEvents),
  });
  const rows = useMemo(
    () =>
      listed.map((n) => {
        const event = openEvents ? doorEventOf(n) : null;
        return event === null || openEvents?.includes(event) ? n : { ...n, deep_link: null, data: null };
      }),
    [listed, openEvents],
  );
  // A link can name one older than the latest few.
  const [linked, setLinked] = useState<Row | null>(null);
  const news = useMemo(
    () => mergeRows(linked && linked.user_id === userId ? [linked] : [], newsQuery.data ?? []).filter((n) => placeOf(n) === "news"),
    [newsQuery.data, linked, userId],
  );
  const findUpdate = useCallback(
    async (announcementId: string): Promise<"found" | "missing" | "failed"> => {
      if (userId === null) return "failed";
      const { data, error } = await supabase
        .from("notifications")
        .select(NOTIFICATION_COLUMNS)
        .eq("user_id", userId)
        .eq("type", "business.community_announcement")
        .eq("data->>announcement_id", announcementId.toLowerCase())
        .is("deleted_at", null)
        .is("in_app_suppressed_at", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .returns<Row[]>();
      if (error) {
        console.warn("[useHostInbox] update not read:", error.message);
        return "failed";
      }
      if (!data?.[0]) return "missing";
      setLinked(data[0]);
      return "found";
    },
    [userId],
  );
  const team = useMemo(
    () => (staff ? (teamQuery.data ?? []).filter((n) => placeOf(n) === "team") : []),
    [staff, teamQuery.data],
  );
  const unreadCount = useMemo(() => rows.filter((n) => n.read_at === null).length, [rows]);

  const reload = useCallback(
    () => queryClient.invalidateQueries({ queryKey: inboxKey(me) }),
    [queryClient, me],
  );

  // ── Read ──

  /** `ids` null: every row in view. The server never touches another app's rows. */
  const read = useCallback(
    async (ids: readonly string[] | null): Promise<void> => {
      if (userId === null) return;
      const ledger = ledgerOf<Row>(userId);
      const unread = [...heldRows<Row>(queryClient, userId), ...(linked ? [linked] : [])]
        .filter((n) => n.read_at === null && (ids === null ? inScope(n) : ids.includes(n.id)));
      const marked = unread.map((n) => n.id);
      if (ids !== null && marked.length === 0) return;
      reading(ledger, marked);
      changeInbox<Row>(queryClient, userId, (held) => held.map((n) => (marked.includes(n.id) ? asRead(n) : n)));
      setLinked((row) => (row && marked.includes(row.id) ? asRead(row) : row));
      const list = queryClient.getQueryData<readonly Row[]>(inboxKey(userId)) ?? [];
      if (list.every((n) => n.read_at !== null)) clearNotificationBadge();
      try {
        const all = ids === null && brandId === null ? await fetchIds(userId, { brandless: true, read: false }) : ids;
        // They show on every brand, so what the server does for one brand's rows leaves them out.
        const theirs = ids === null ? await fetchIds(userId, { toThePerson: true, read: false }) : [];
        const { error } = await supabase.rpc("inbox_read_v1", { p_app: "host", p_ids: all, p_brand: brandId });
        if (error) throw error;
        if (theirs.length > 0) {
          const more = await supabase.rpc("inbox_read_v1", { p_app: "host", p_ids: theirs, p_brand: brandId });
          if (more.error) throw more.error;
        }
        readDone(ledger, marked, true);
      } catch (error) {
        // Not worth alarming a host: the rows simply turn unread again.
        console.warn("[useHostInbox] mark read failed:", error);
        readDone(ledger, marked, false);
        changeInbox<Row>(queryClient, userId, (held) =>
          held.map((n) => (marked.includes(n.id) ? { ...n, read_at: null } : n)),
        );
        void reload();
      }
    },
    [userId, brandId, queryClient, inScope, linked, reload],
  );
  const markAllRead = useCallback(() => read(null), [read]);

  // ── Remove, and Undo ──

  const take = useCallback(
    (
      gone: readonly Row[],
      serverIds: () => Promise<readonly string[] | null>,
      /** Asked for before anything is removed, and removed as well. */
      alsoIds?: () => Promise<readonly string[]>,
    ): HostRemoval => {
      if (userId === null) return NOTHING;
      const ledger = ledgerOf<Row>(userId);
      const ids = gone.map((r) => r.id);
      removing(ledger, ids);
      takeOut(queryClient, userId, ids);
      const list = queryClient.getQueryData<readonly Row[]>(inboxKey(userId)) ?? [];
      if (list.every((n) => n.read_at !== null)) clearNotificationBadge();

      let removed: string[] = [];
      const settled = (async (): Promise<{ ok: boolean; count: number }> => {
        try {
          const named = await serverIds();
          const also = (await alsoIds?.()) ?? [];
          const { data, error } = await supabase.rpc("inbox_remove_v1", {
            p_app: "host",
            p_ids: named,
            p_brand: brandId,
          });
          if (error) throw error;
          removed = (data ?? []) as string[];
          if (also.length > 0) {
            const more = await supabase.rpc("inbox_remove_v1", { p_app: "host", p_ids: also, p_brand: brandId });
            if (more.error) throw more.error;
            removed = [...new Set([...removed, ...((more.data ?? []) as string[])])];
          }
          // Clearing every read row, the server leaves one that waits for the host again. Read it back.
          const left = alsoIds !== undefined ? gone.filter((r) => !removed.includes(r.id)) : [];
          removalDone(ledger, [...new Set([...ids, ...removed])]);
          takeOut(queryClient, userId, removed);
          if (left.length > 0) {
            back(ledger, left);
            void reload();
          }
          return { ok: true, count: removed.length };
        } catch (error) {
          console.warn("[useHostInbox] remove failed:", error);
          back(ledger, gone);
          putIn(queryClient, userId, gone);
          // It may have gone through all the same: show what the table says.
          void reload();
          return { ok: false, count: 0 };
        }
      })();

      const undo = async (): Promise<boolean> => {
        const { ok } = await settled;
        if (!ok || removed.length === 0) return ok;
        const { data, error } = await supabase.rpc("inbox_restore_v1", { p_app: "host", p_ids: removed });
        if (error) {
          console.warn("[useHostInbox] undo failed:", error.message);
          return false;
        }
        const restored = new Set((data ?? []) as string[]);
        const mine = gone.filter((r) => restored.has(r.id));
        back(ledger, mine);
        putIn(queryClient, userId, mine);
        void reload();
        return true;
      };
      return { count: gone.length, settled, undo };
    },
    [userId, brandId, queryClient, reload],
  );

  const remove = useCallback(
    (gone: readonly Row[]) => take(gone, async () => gone.map((r) => r.id)),
    [take],
  );
  const clearRead = useCallback(
    () =>
      take(
        [...rows, ...news, ...team].filter((n) => n.read_at !== null && !waiting.open.has(n.id) && !unsure(n, waiting)),
        // With no brand picked, no other row in view is one the server can call waiting.
        async () => (brandId === null ? fetchIds(me, { brandless: true, read: true }) : null),
        // Named one by one, the server would remove an invitation that still waits: ask it first.
        async () => {
          const theirs = await fetchAll(me, { toThePerson: true, read: true });
          const open = theirs.some((r) => NEEDS_YOU_KINDS.has(r.type)) ? (await fetchWaiting()).open : [];
          return theirs.map((r) => r.id).filter((id) => !open.includes(id));
        },
      ),
    [take, rows, news, team, waiting, brandId, me],
  );
  const removeStack = useCallback(
    (stack: "news" | "team") => {
      if (stack === "news") setLinked(null);
      return take(stack === "news" ? news : team, () => fetchIds(me, { stack: `mingla_${stack}` }));
    },
    [take, news, team, me],
  );

  // ── Older rows ──

  const busy = useRef(false);
  const loadMore = useCallback(async (): Promise<void> => {
    if (userId === null || busy.current) return;
    const ledger = ledgerOf<Row>(userId);
    const from = ledger.window;
    if (!from || from.complete || !from.oldest) return;
    busy.current = true;
    const since = ledger.start();
    try {
      const page = await fetchBusinessNotifications(userId, INBOX_PAGE, from.oldest);
      // A refresh finished meanwhile: it owns the window now.
      if (ledger.window !== from) return;
      const complete = page.length < INBOX_PAGE;
      ledger.window = { size: from.size + page.length, oldest: page[page.length - 1] ?? from.oldest, complete };
      putIn(queryClient, userId, ledger.reconcile(page, since, "list"));
      setHasMore(!complete);
    } catch (error) {
      console.warn("[useHostInbox] older rows failed:", error);
    } finally {
      ledger.finish(since, false);
      busy.current = false;
    }
  }, [userId, queryClient]);

  // The list is read for every brand, so the brand in view can hold few of the rows: fetch until
  // there is a screenful, or none are left.
  const size = query.data?.length ?? 0;
  useEffect(() => {
    if (hasMore && rows.length < 12) void loadMore();
  }, [hasMore, rows.length, size, loadMore]);

  const refresh = useCallback(async () => {
    await Promise.all([
      refetch(), enabled ? askAgain() : null, enabled ? newsQuery.refetch() : null, staff ? teamQuery.refetch() : null,
      // Whose rows may show: someone taken off a brand leaves it here too.
      enabled ? queryClient.invalidateQueries({ queryKey: brandKeys.list(me) }) : null,
    ]);
  }, [refetch, askAgain, enabled, staff, newsQuery, teamQuery, queryClient, me]);

  return {
    query,
    rows,
    news,
    newsReady: enabled && newsQuery.isFetched,
    team,
    teammate,
    waiting,
    waitingReady,
    recheck,
    unreadCount,
    hasMore,
    loadMore,
    refresh,
    markRead: read,
    markAllRead,
    remove,
    clearRead,
    findUpdate,
    removeStack,
  };
}
