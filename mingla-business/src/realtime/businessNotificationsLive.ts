/**
 * #4943 B13 group 1 — the Host notifications live-update manager, wired to Supabase and the
 * React Query cache. Part of the lazy Host realtime chunk (./hostRealtime via ./lazyRealtime), so
 * none of it joins the eager web bundle.
 *
 * Every inbox mount (TopBar bell, the inbox screen) joins it; one ref-counted private channel on
 * 'user:<uid>' serves them all and the last leave closes it. A SIGNED_OUT leaves it at once
 * (AuthContext clears the cache with everything else).
 *
 * The postgres_changes path in useBusinessNotifications keeps running beside it; both end in the
 * same cache entry, deduped by notification id. See ./notificationsLive.ts.
 */
import type { QueryClient } from "@tanstack/react-query";

import { supabase } from "../services/supabase";
import { postHogService } from "../services/postHogService";
import { type InboxRow, ledgerOf, placeOf, putIn, takeOut } from "../utils/businessInbox";
import { arrived, gone, patchRows } from "../utils/businessInboxLive";
import {
  NOTIFICATIONS_LIVE_FLAG,
  acquireNotificationsLive,
  stopNotificationsLive,
  type NotificationsLiveDeps,
} from "./notificationsLive";

// The inbox row shape (hooks/useBusinessNotifications BusinessNotification). Declared here, not
// imported, so this lazy chunk adds no edge back to the hook (I-PROPOSED-K require cycles).
interface BusinessNotification extends InboxRow {
  [column: string]: unknown;
}

export { notePostgresNotification, stopNotificationsLive } from "./notificationsLive";
export { patchRows };

const SELECT_COLUMNS =
  "id, user_id, brand_id, type, title, body, deep_link, read_at, deleted_at, in_app_suppressed_at, created_at, data, short_line, picture_url, stack";

/** Only an explicit false turns the broadcast path off; missing or unreadable means on. */
export async function readNotificationsLiveFlag(): Promise<boolean> {
  const { data, error } = await supabase
    .from("feature_flags")
    .select("is_enabled")
    .eq("flag_key", NOTIFICATIONS_LIVE_FLAG)
    .maybeSingle<{ is_enabled: boolean }>();
  if (error !== null || data === null) return true;
  return data.is_enabled !== false;
}

/** Catch-up: the newest `limit` rows of the list, newest first (the same filter as the list read). */
export async function fetchBusinessNotificationsPage(
  userId: string,
  limit: number,
): Promise<BusinessNotification[]> {
  // I-PROPOSED-W / I-PROPOSED-BH: the same type-prefix and visibility filter as the inbox read.
  const { data, error } = await supabase
    .from("notifications")
    .select(SELECT_COLUMNS)
    .eq("user_id", userId)
    .or("type.like.stripe.%,type.like.business.%")
    .is("stack", null)
    .is("deleted_at", null)
    .is("in_app_suppressed_at", null)
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<BusinessNotification[]>();
  if (error) throw error;
  return data ?? [];
}

/**
 * The rows a broadcast named (it carries ids only), From Mingla and Mingla team rows included. A
 * row missing from the answer counts as gone, so a team row's own hidden mark is judged by placeOf.
 */
export async function fetchBusinessNotificationsByIds(
  userId: string,
  ids: string[],
): Promise<BusinessNotification[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from("notifications")
    .select(SELECT_COLUMNS)
    .eq("user_id", userId)
    .or("type.like.stripe.%,type.like.business.%,stack.eq.mingla_team")
    .is("deleted_at", null)
    .in("id", ids)
    .returns<BusinessNotification[]>();
  if (error) throw error;
  return (data ?? []).filter((row) => placeOf(row) !== "hidden");
}

// A channel being removed keeps its topic until the removal finishes; supabase.channel() would
// hand that leaving channel back, so a reopen waits for it (same rule as ./ordersFeed).
let removal: Promise<unknown> | null = null;

export function openPrivateUserChannel(
  topic: string,
  onMessage: (event: string, payload: unknown) => void,
  onStatus: (status: string) => void,
): () => void {
  let closed = false;
  let channel: ReturnType<typeof supabase.channel> | null = null;
  const open = (): void => {
    if (closed) return;
    channel = supabase
      .channel(topic, { config: { private: true } })
      .on("broadcast", { event: "*" }, (message: { event?: string; payload?: unknown }) => {
        onMessage(String(message?.event ?? ""), message?.payload);
      })
      .subscribe((status: string) => onStatus(status));
  };
  if (removal !== null) removal.then(open, open);
  else open();
  return (): void => {
    closed = true;
    if (channel === null) return;
    const leaving = Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined);
    channel = null;
    removal = leaving;
    void leaving.then(() => {
      if (removal === leaving) removal = null;
    });
  };
}

/**
 * Adds rows a broadcast or a catch-up brought. #4931: From Mingla rows go to their own list, and a
 * row this device just removed stays out. Returns the ids the list did not hold before.
 */
export function upsertBusinessNotifications(
  queryClient: QueryClient,
  listKey: readonly unknown[],
  rows: readonly BusinessNotification[],
): string[] {
  if (rows.length === 0) return [];
  const userId = String(listKey[1]);
  const ledger = ledgerOf<BusinessNotification>(userId);
  const shown = rows.map((row) => arrived(ledger, row)).filter((row): row is BusinessNotification => row !== null);
  const held = new Set((queryClient.getQueryData<readonly BusinessNotification[]>(listKey) ?? []).map((n) => n.id));
  const list = shown.filter((row) => placeOf(row) === "list");
  // A live row can come before the first read; the read that follows keeps it.
  if (list.length > 0) queryClient.setQueryData<readonly BusinessNotification[]>(listKey, (old = []) => old);
  putIn(queryClient, userId, shown);
  return list.filter((row) => !held.has(row.id)).map((row) => row.id);
}

export interface BusinessNotificationsLiveInput {
  userId: string;
  queryClient: QueryClient;
  /** businessNotificationKeys.all(userId) — passed in so this chunk does not import the hook. */
  listKey: readonly unknown[];
}

/** Joins the ref-counted manager; returns the leave. */
export function joinBusinessNotificationsLive({
  userId,
  queryClient,
  listKey,
}: BusinessNotificationsLiveInput): () => void {
  const deps: NotificationsLiveDeps<BusinessNotification> = {
    app: "host",
    userId,
    isEnabled: readNotificationsLiveFlag,
    prepareAuth: async () => {
      const { data } = await supabase.auth.getSession();
      await supabase.realtime.setAuth(data.session?.access_token ?? null);
    },
    subscribeTokenRefresh: (onToken) => {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if ((event === "TOKEN_REFRESHED" || event === "SIGNED_IN") && session?.access_token) {
          onToken(session.access_token);
        }
      });
      return () => data.subscription.unsubscribe();
    },
    setAuthToken: (token) => supabase.realtime.setAuth(token),
    openChannel: openPrivateUserChannel,
    fetchPage: (limit) => fetchBusinessNotificationsPage(userId, limit),
    fetchByIds: (ids) => fetchBusinessNotificationsByIds(userId, ids),
    apply: (rows) => upsertBusinessNotifications(queryClient, listKey, rows),
    // An update changes a row that is held, or brings back one restored on another device.
    patch: (rows) => patchRows(queryClient, userId, rows),
    remove: (ids) => {
      for (const id of ids) gone(ledgerOf(userId), id);
      takeOut(queryClient, userId, ids);
    },
    resync: () => {
      void queryClient.invalidateQueries({ queryKey: listKey }, { cancelRefetch: false });
    },
    cachedRows: () =>
      (queryClient.getQueryData<readonly BusinessNotification[]>(listKey) ?? []).map((n) => ({
        id: n.id,
        created_at: n.created_at,
      })),
    report: (event, props) => postHogService.capture(event, props),
  };
  const release = acquireNotificationsLive(deps);
  // Logout clears everything: a SIGNED_OUT (button or server-side) leaves the channel at once,
  // alongside AuthContext clearing the query cache.
  let signOutWatch: { unsubscribe: () => void } | null = null;
  try {
    signOutWatch = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") stopNotificationsLive();
    }).data.subscription;
  } catch {
    signOutWatch = null;
  }
  return (): void => {
    signOutWatch?.unsubscribe();
    release();
  };
}
