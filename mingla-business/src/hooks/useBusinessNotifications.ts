/**
 * useBusinessNotifications — the Mingla Host list as the bell and the
 * notifications screen both read it.
 *
 * Reads `public.notifications` for the calling user, ONLY `stripe.%` and
 * `business.%` rows (I-PROPOSED-W: do NOT remove the `.or(...)` clause), and
 * only rows that stand alone (`stack` is null). "From Mingla" and "Mingla team"
 * are read by the screen (`useHostInbox`) and never count.
 *
 * On the web boot path (the bell). Paging, reading, removing and Undo are in
 * `useHostInbox`, which loads with the screen.
 */

import { useEffect, useMemo } from "react";
import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";

import { supabase } from "../services/supabase";
import { useAuth } from "../context/AuthContext";
import { notificationInBrandScope } from "../utils/brandEnquiryWaiting";
import { brandKeys } from "./brandKeys";
import {
  INBOX_PAGE,
  INBOX_READ_MAX,
  forgetInbox,
  ledgerOf,
  placeOf,
} from "../utils/businessInbox";
import { joinHostRealtime, withHostRealtime } from "../realtime/lazyRealtime";

export interface BusinessNotification {
  id: string;
  user_id: string;
  brand_id: string | null;
  type: string;
  title: string;
  body: string;
  deep_link: string | null;
  read_at: string | null;
  /**
   * ORCH-1142 soft-delete timestamp. NULL = active (visible); non-NULL = hidden
   * from the operator inbox but PRESERVED server-side (reference value). The
   * fetch + realtime patch EXCLUDE soft-deleted rows; never hard-delete.
   */
  deleted_at: string | null;
  /** Issue #1614: non-NULL rows remain auditable but never enter the inbox. */
  in_app_suppressed_at?: string | null;
  created_at: string;
  /** JSONB payload from notify-dispatch (entity ids, bold token, etc.). */
  data?: Record<string, unknown> | null;
  /** #4931 — the line under the title while the row is closed. */
  short_line?: string | null;
  picture_url?: string | null;
  /** #4931 — null: stands alone and counts. "mingla_news" / "mingla_team": sits in that one row. */
  stack?: string | null;
}

export const businessNotificationKeys = {
  all: (userId: string): readonly ["business-notifications", string] =>
    ["business-notifications", userId] as const,
};

/**
 * #4255 W5 — the Mingla team query-key factory (the top bar's other inbox):
 * one key per entity, every key under the signed-in user's id, so one
 * person's team data is never served to the next and sign-out clears them
 * with the whole query cache. It lives in this module, which the top bar
 * already loads, so it adds no module of its own to the boot bundle.
 *   teamChatKey(user)                    everything for that person
 *   teamChatKey(user, "badge")           team_badge (the top bar M)
 *   teamChatKey(user, "threads" | "people" | "mentions" | "prefs")
 *   teamChatKey(user, "messages", threadId) · teamChatKey(user, "file", attachmentId)
 */
export type TeamKeyPart = "badge" | "threads" | "messages" | "people" | "mentions" | "file" | "prefs";

export const teamChatKey = (userId: string, part?: TeamKeyPart, id?: string): readonly string[] =>
  ["team-chat", userId, part, id].filter((value): value is string => typeof value === "string");

const DISABLED_KEY = ["business-notifications-disabled"] as const;

export const NOTIFICATION_COLUMNS =
  "id, user_id, brand_id, type, title, body, deep_link, read_at, deleted_at, in_app_suppressed_at, created_at, data, short_line, picture_url, stack";

/**
 * Subscribe to Realtime INSERT (invalidate) + UPDATE (patch) for this user's
 * business notifications. Shared by both the legacy read hook and the inbox
 * hook so a single mount owns one channel.
 */
function useBusinessNotificationsRealtime(
  userId: string | null,
  enabled: boolean,
): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    // Logout clears everything, including what this device remembers about the list.
    if (userId === null) forgetInbox();
    // ORCH-1202: gate the subscription on the same auth-readiness as the query
    // so it does not open a pre-auth channel before the JWT attaches.
    if (!enabled || userId === null) return;
    // Unique channel name per mount — prevents Supabase Realtime "after
    // subscribe" rejection on StrictMode double-mount. Same pattern as
    // useBrandStripeStatus per ORCH-V3-runtime-1.
    const channelName = `business-notifications-${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let left = false;
    const channel = supabase
      .channel(channelName)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as BusinessNotification | null;
          if (row !== null && placeOf(row) !== "hidden") {
            // #4943 B13 side by side: record that postgres_changes delivered it (timing only).
            if (typeof row.id === "string") {
              withHostRealtime((rt) => rt.notePostgresNotification(userId, row.id));
            }
            queryClient.invalidateQueries({
              queryKey: businessNotificationKeys.all(userId),
            });
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          // ORCH-1142: a row removed on another device leaves, and one restored comes back.
          const row = payload.new as BusinessNotification | null;
          if (row === null) return;
          withHostRealtime(
            (rt) => {
              if (!left) rt.patchRows(queryClient, userId, [row]);
            },
            () => void queryClient.invalidateQueries({ queryKey: businessNotificationKeys.all(userId) }),
          );
        },
      )
      .subscribe();

    // #4943 B13 — the private user:<uid> broadcast beside this channel (one ref-counted channel
    // for every mount, behind the realtime_broadcast_notifications kill switch, with a catch-up
    // read on every join and rejoin). Loaded lazily so it stays out of the eager web bundle.
    const leaveLive = joinHostRealtime((rt) =>
      rt.joinBusinessNotificationsLive({
        userId,
        queryClient,
        listKey: businessNotificationKeys.all(userId),
      }),
    );

    return (): void => {
      left = true;
      leaveLive();
      void supabase.removeChannel(channel);
    };
  }, [userId, enabled, queryClient]);
}

/** Rows that stand alone, newest first. Rows made in the same instant are told apart by id. */
export async function fetchBusinessNotifications(
  userId: string,
  limit: number = INBOX_PAGE,
  before?: { created_at: string; id: string },
): Promise<readonly BusinessNotification[]> {
  // I-PROPOSED-W: business-app reads MUST include the stripe.% or
  // business.% prefix filter. Strict-grep gate W fails if it is altered.
  // ORCH-1142: do NOT remove `.is("deleted_at", null)` — without it, removed
  // rows resurface on refetch. I-PROPOSED-BH.
  let read = supabase
    .from("notifications")
    .select(NOTIFICATION_COLUMNS)
    .eq("user_id", userId)
    .or("type.like.stripe.%,type.like.business.%")
    .is("stack", null)
    .is("deleted_at", null)
    .is("in_app_suppressed_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (before) {
    read = read.or(
      `created_at.lt."${before.created_at}",and(created_at.eq."${before.created_at}",id.lt."${before.id}")`,
    );
  }
  const { data, error } = await read.returns<BusinessNotification[]>();

  if (error) throw error;
  return data ?? [];
}

/** The list as far as it was loaded, corrected for what happened while it was read. */
async function readList(userId: string): Promise<readonly BusinessNotification[]> {
  const ledger = ledgerOf<BusinessNotification>(userId);
  const since = ledger.start();
  let whole = false;
  try {
    const limit = Math.min(INBOX_READ_MAX, Math.max(INBOX_PAGE, ledger.window?.size ?? 0));
    const page = await fetchBusinessNotifications(userId, limit);
    ledger.window = { size: page.length, oldest: page[page.length - 1] ?? null, complete: page.length < limit };
    whole = true;
    return ledger.reconcile(page, since, "list");
  } finally {
    ledger.finish(since, whole);
  }
}

/**
 * Legacy read-only hook — backward compatible. Returns the React Query result
 * directly. New callers should prefer `useBusinessNotificationsInbox`.
 */
export function useBusinessNotifications(
  userId: string | null,
): UseQueryResult<readonly BusinessNotification[]> {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady && userId !== null;
  useBusinessNotificationsRealtime(userId, enabled);

  const queryClient = useQueryClient();
  const query = useQuery<readonly BusinessNotification[]>({
    queryKey: enabled ? businessNotificationKeys.all(userId) : DISABLED_KEY,
    enabled,
    // #3720: an inbox INSERT can happen while Host is suspended or before the
    // auth-gated Realtime channel subscribes. Push provider I/O starts only
    // after the row exists, so mount/foreground must perform an authoritative
    // read instead of trusting a 30-second cache that may have missed the
    // INSERT. Realtime remains the steady-state fast path between focus events.
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryFn: async (): Promise<readonly BusinessNotification[]> => {
      if (userId === null) {
        throw new Error("useBusinessNotifications: enabled but userId null");
      }
      return readList(userId);
    },
  });
  // #4931 — taken off a brand that is still among the person's brands: read their brands again. The
  // brand that is open follows that read (useCurrentBrandRecovery); the alert alone closes nothing.
  const rows = query.data;
  useEffect(() => {
    if (!enabled || userId === null || !rows) return;
    const key = brandKeys.list(userId);
    const removals = rows.filter((n) => n.type === "business.role_removed" && !askedAbout.has(n.id));
    if (removals.length === 0) return;
    const mine = queryClient.getQueryData<readonly { id: string }[]>(key);
    // Not read yet: the first read already leaves the brand out.
    if (mine?.some((brand) => removals.some((n) => n.brand_id === brand.id))) {
      void queryClient.invalidateQueries({ queryKey: key }).then(() => {
        // The read failed: the next look at the list asks again.
        if (queryClient.getQueryState(key)?.status === "error") for (const n of removals) askedAbout.delete(n.id);
      });
    }
    for (const n of removals) askedAbout.add(n.id);
  }, [enabled, userId, rows, queryClient]);
  return query;
}

/** Removal alerts that have had their read: someone added back to a brand keeps the old alert. */
const askedAbout = new Set<string>();

export interface BusinessNotificationsInbox {
  readonly query: UseQueryResult<readonly BusinessNotification[]>;
  readonly notifications: readonly BusinessNotification[];
  /** Rows that stand alone with `read_at === null`. */
  readonly unreadCount: number;
}

/** The list and its unread count, as the bell shows them. */
export function useBusinessNotificationsInbox(
  userId: string | null,
  /**
   * #4677 D — the brand picked in the top bar. When given (null = no brand),
   * the bell count and the list cover that brand's alerts plus Mingla-wide ones
   * (brand_id null) only. Omitted: every row.
   */
  brandId?: string | null,
): BusinessNotificationsInbox {
  const query = useBusinessNotifications(userId);
  const notifications = useMemo(
    () =>
      brandId === undefined
        ? query.data ?? []
        : (query.data ?? []).filter((n) => notificationInBrandScope(n, brandId)),
    [query.data, brandId],
  );
  const unreadCount = useMemo(
    () => notifications.filter((n) => n.read_at === null).length,
    [notifications],
  );
  return { query, notifications, unreadCount };
}
