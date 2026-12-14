/**
 * #4888 — the ONE "orders changed" realtime feed for a signed-in Host.
 *
 * Before: every useBrands / useBrand mount (about 17 on Home) opened its own
 * unfiltered `postgres_changes` channel on public.orders, each with a unique
 * `Date.now()` + random name. One order change ran 17 handlers; each handler
 * invalidated the brand list / detail (non-exact, which also reloaded the
 * nested brand_readiness reads) and the event's orders, cancelling in-flight
 * fetches and restarting them. Under load the reads hit statement timeouts,
 * were retried 3x, and Home showed "We couldn't load your brand data" / ₦0.
 *
 * Now:
 *   - ONE ref-counted channel per account, stably named
 *     `orders-feed:<accountId>`. It joins on the first subscriber and leaves
 *     after the last one goes (a short grace absorbs remount churn, so a
 *     remount reuses the same channel instead of racing its async removal).
 *   - Changes are collected and flushed AT MOST ONCE per ORDERS_FEED_FLUSH_MS
 *     (trailing; the first change is applied within that window).
 *   - A flush invalidates the account's brand list, each touched brand's
 *     detail with `exact: true` (so the nested readiness reads are NOT
 *     reloaded by an order change) and each touched event's orders. Every
 *     invalidate passes `cancelRefetch: false`, so an in-flight read is never
 *     cancelled and restarted.
 *
 * I-4888-ORDERS-FEED-SINGLE is declared and enforced in
 * src/realtime/__tests__/issue_4888_orders_feed.invariant.test.ts.
 */

import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { supabase } from "../services/supabase";
import { brandKeys } from "../hooks/brandKeys";

/** At most one flush per this window per account (SC-2). */
export const ORDERS_FEED_FLUSH_MS = 5000;
/** How long the channel outlives its last subscriber (absorbs remounts, SC-5). */
export const ORDERS_FEED_RELEASE_GRACE_MS = 2000;

export const ordersFeedChannelName = (accountId: string): string =>
  `orders-feed:${accountId}`;

type RealtimeChannel = ReturnType<typeof supabase.channel>;

type OrderChangePayload = {
  new?: Record<string, unknown> | null;
  old?: Record<string, unknown> | null;
};

export interface OrdersFeedSubscriber {
  queryClient: QueryClient;
  /**
   * The event-orders key factory (`eventOrdersKeys.detail` from
   * useEventOrders). Passed in rather than imported so this module does not
   * join the AuthContext -> useEventOrders require-cycle.
   */
  eventOrdersKey: (eventId: string) => QueryKey;
  /** Set by useBrand: this brand's detail is refreshed on a flush. */
  brandId?: string | null;
}

interface FeedEntry {
  accountId: string;
  subscribers: Set<OrdersFeedSubscriber>;
  channel: RealtimeChannel | null;
  /** In-flight removal of a previous channel with the same name. */
  removal: Promise<void> | null;
  waitingToOpen: boolean;
  pendingEventIds: Set<string>;
  pendingChange: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  releaseTimer: ReturnType<typeof setTimeout> | null;
}

const feeds = new Map<string, FeedEntry>();

const eventIdOf = (payload: OrderChangePayload | null | undefined): string | null => {
  const raw = payload?.new?.event_id ?? payload?.old?.event_id ?? null;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
};

const flush = (entry: FeedEntry): void => {
  entry.flushTimer = null;
  if (!entry.pendingChange) return;
  const eventIds = [...entry.pendingEventIds];
  entry.pendingEventIds.clear();
  entry.pendingChange = false;

  const clients = new Map<QueryClient, OrdersFeedSubscriber["eventOrdersKey"]>();
  const brandIds = new Set<string>();
  for (const sub of entry.subscribers) {
    clients.set(sub.queryClient, sub.eventOrdersKey);
    if (sub.brandId) brandIds.add(sub.brandId);
  }

  // ORCH-0862 / F-5: invalidates stay scoped — this account's list, the
  // subscribed brands' detail and only the touched events' orders; never
  // brandKeys.all or eventOrdersKeys.all.
  for (const [qc, eventOrdersKey] of clients) {
    void qc.invalidateQueries(
      { queryKey: brandKeys.list(entry.accountId), exact: true },
      { cancelRefetch: false },
    );
    for (const brandId of brandIds) {
      // exact: brand_readiness lives UNDER brandKeys.detail(id); an order
      // change must not reload the setup checklist (SC-3).
      void qc.invalidateQueries(
        { queryKey: brandKeys.detail(brandId), exact: true },
        { cancelRefetch: false },
      );
    }
    for (const eventId of eventIds) {
      void qc.invalidateQueries(
        { queryKey: eventOrdersKey(eventId) },
        { cancelRefetch: false },
      );
    }
  }
};

const onChange = (entry: FeedEntry, payload: OrderChangePayload): void => {
  // A change that arrives after the last subscriber left is dropped.
  if (entry.subscribers.size === 0) return;
  const eventId = eventIdOf(payload);
  if (eventId !== null) entry.pendingEventIds.add(eventId);
  entry.pendingChange = true;
  if (entry.flushTimer === null) {
    entry.flushTimer = setTimeout(() => flush(entry), ORDERS_FEED_FLUSH_MS);
  }
};

const openChannel = (entry: FeedEntry): void => {
  if (entry.channel !== null || entry.subscribers.size === 0) return;
  if (entry.removal !== null) {
    // A previous channel with this name is still leaving; supabase.channel()
    // would hand back that leaving channel. Open once it is gone.
    if (entry.waitingToOpen) return;
    entry.waitingToOpen = true;
    void entry.removal.then(() => {
      entry.waitingToOpen = false;
      openChannel(entry);
    });
    return;
  }
  entry.channel = supabase
    .channel(ordersFeedChannelName(entry.accountId))
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "orders" },
      (payload: OrderChangePayload) => onChange(entry, payload),
    )
    .subscribe();
};

const closeChannel = (entry: FeedEntry): void => {
  entry.releaseTimer = null;
  if (entry.subscribers.size > 0) return;
  if (entry.flushTimer !== null) {
    clearTimeout(entry.flushTimer);
    entry.flushTimer = null;
  }
  entry.pendingEventIds.clear();
  entry.pendingChange = false;
  const channel = entry.channel;
  entry.channel = null;
  if (channel === null) {
    if (entry.removal === null) feeds.delete(entry.accountId);
    return;
  }
  const removal: Promise<void> = Promise.resolve()
    .then(() => supabase.removeChannel(channel))
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      if (entry.removal === removal) entry.removal = null;
      const idle =
        entry.subscribers.size === 0 &&
        entry.channel === null &&
        entry.releaseTimer === null &&
        entry.removal === null;
      if (idle && feeds.get(entry.accountId) === entry) {
        feeds.delete(entry.accountId);
      }
    });
  entry.removal = removal;
};

/**
 * Join the account's orders feed. Returns the leave function (call it from the
 * effect cleanup). Safe to call from any number of hook instances: they all
 * share one channel and one throttled flush.
 */
export const subscribeOrdersFeed = (
  accountId: string,
  subscriber: OrdersFeedSubscriber,
): (() => void) => {
  let entry = feeds.get(accountId);
  if (entry === undefined) {
    entry = {
      accountId,
      subscribers: new Set(),
      channel: null,
      removal: null,
      waitingToOpen: false,
      pendingEventIds: new Set(),
      pendingChange: false,
      flushTimer: null,
      releaseTimer: null,
    };
    feeds.set(accountId, entry);
  }
  const feed = entry;
  // Copy so two hooks passing equal objects still count as two subscribers.
  const sub: OrdersFeedSubscriber = { ...subscriber };
  feed.subscribers.add(sub);
  if (feed.releaseTimer !== null) {
    clearTimeout(feed.releaseTimer);
    feed.releaseTimer = null;
  }
  openChannel(feed);

  let left = false;
  return (): void => {
    if (left) return;
    left = true;
    feed.subscribers.delete(sub);
    if (feed.subscribers.size === 0 && feed.releaseTimer === null) {
      feed.releaseTimer = setTimeout(
        () => closeChannel(feed),
        ORDERS_FEED_RELEASE_GRACE_MS,
      );
    }
  };
};

/** Test-only: drop every feed without touching the network. */
export const __resetOrdersFeedsForTests = (): void => {
  for (const entry of feeds.values()) {
    if (entry.flushTimer !== null) clearTimeout(entry.flushTimer);
    if (entry.releaseTimer !== null) clearTimeout(entry.releaseTimer);
  }
  feeds.clear();
};
