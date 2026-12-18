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
 *     reloaded by an order change), each touched brand's payout screen
 *     (#4928 lifetime revenue, `exact: true`) and each touched event's orders. Every
 *     invalidate passes `cancelRefetch: false`, so an in-flight read is never
 *     cancelled and restarted.
 *
 * I-4888-ORDERS-FEED-SINGLE is declared and enforced in
 * src/realtime/__tests__/issue_4888_orders_feed.invariant.test.ts.
 */

import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { supabase } from "../services/supabase";
import { brandKeys } from "../hooks/brandKeys";
import { businessRecentKeys } from "../services/businessRecentKeys";
import { reportNonFatal } from "../diagnostics/reportNonFatal";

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
  /**
   * #4888 B2 — loads the brands' scheduled / live events (at most 100) the
   * feed listens to (`getOrdersFeedEvents` from brandsService). Injected for
   * the same require-cycle reason as `eventOrdersKey`.
   */
  loadEvents: (brandIds: string[]) => Promise<OrdersFeedEventRef[]>;
}

export interface OrdersFeedEventRef {
  eventId: string;
  brandId: string;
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
  /** #4888 B2 — brand ids from the account's brand list (useBrands data). */
  listBrandIds: string[];
  /** Bumped by each brand-list load, so a reload re-reads the event set. */
  listVersion: number;
  /** event id -> brand id for the events the open channel listens to. */
  eventBrand: Map<string, string>;
  /** Sorted, comma-joined event ids of the OPEN channel's filter. */
  channelFilterKey: string | null;
  lastLoadKey: string;
  loadGeneration: number;
  refreshTimer: ReturnType<typeof setTimeout> | null;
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
  const subscribedBrandIds = new Set<string>();
  for (const sub of entry.subscribers) {
    clients.set(sub.queryClient, sub.eventOrdersKey);
    if (sub.brandId) subscribedBrandIds.add(sub.brandId);
  }
  // #4888 B2 — only the brands whose events changed get their detail
  // refreshed. An event we cannot place (a change with no event id, or one
  // that raced a re-subscribe) refreshes every subscribed brand instead.
  let brandIds = subscribedBrandIds;
  const touched = new Set<string>();
  let unplaced = eventIds.length === 0;
  for (const eventId of eventIds) {
    const brandId = entry.eventBrand.get(eventId);
    if (brandId === undefined) unplaced = true;
    else touched.add(brandId);
  }
  if (!unplaced) {
    brandIds = new Set([...subscribedBrandIds].filter((id) => touched.has(id)));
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
      // #4928 — Home's lifetime revenue (brand_get_payout_screen) counts a
      // sale the moment it is paid, so an order change refreshes it too.
      void qc.invalidateQueries(
        { queryKey: brandKeys.payoutScreen(brandId), exact: true },
        { cancelRefetch: false },
      );
    }
    for (const brandId of brandIds) {
      // #4928 — Home > Recent tiles carry each item's sales; refresh the
      // touched brand's pages (prefix match covers every page and cursor).
      void qc.invalidateQueries(
        { queryKey: businessRecentKeys.pages(entry.accountId, brandId) },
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

const sortedEventIds = (entry: FeedEntry): string[] =>
  [...entry.eventBrand.keys()].sort();

const openChannel = (entry: FeedEntry): void => {
  if (entry.channel !== null || entry.subscribers.size === 0) return;
  // #4888 B2 — no scheduled or live events: nothing can sell, no channel.
  if (entry.eventBrand.size === 0) return;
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
  const eventIds = sortedEventIds(entry);
  entry.channelFilterKey = eventIds.join(",");
  entry.channel = supabase
    .channel(ordersFeedChannelName(entry.accountId))
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "orders",
        // #4888 B2 — only the brands' scheduled / live events (<= 100).
        filter: `event_id=in.(${eventIds.join(",")})`,
      },
      (payload: OrderChangePayload) => onChange(entry, payload),
    )
    .subscribe();
};

/** Leave the open channel (if any); the removal is awaited by the next open. */
const dropChannel = (entry: FeedEntry): void => {
  const channel = entry.channel;
  entry.channel = null;
  entry.channelFilterKey = null;
  if (channel === null) return;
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

/** Apply a freshly loaded event set; re-subscribe only when it changed. */
const applyEvents = (entry: FeedEntry, events: OrdersFeedEventRef[]): void => {
  const next = new Map<string, string>();
  for (const e of events) next.set(e.eventId, e.brandId);
  const nextKey = [...next.keys()].sort().join(",");
  entry.eventBrand = next;
  if (entry.channel !== null && entry.channelFilterKey === nextKey) return;
  dropChannel(entry);
  openChannel(entry);
};

const allBrandIds = (entry: FeedEntry): string[] => {
  const ids = new Set(entry.listBrandIds);
  for (const sub of entry.subscribers) if (sub.brandId) ids.add(sub.brandId);
  return [...ids].sort();
};

/**
 * Re-read the event set when the brands (or the brand list load) changed.
 * Scheduled on the next tick so the many hooks mounting together on Home
 * cause one lookup, not one per hook.
 */
const refreshEvents = (entry: FeedEntry): void => {
  if (entry.refreshTimer !== null) return;
  entry.refreshTimer = setTimeout(() => {
    entry.refreshTimer = null;
    runRefresh(entry);
  }, 0);
};

const runRefresh = (entry: FeedEntry): void => {
  if (entry.subscribers.size === 0) return;
  const brandIds = allBrandIds(entry);
  const key = `${brandIds.join(",")}|${entry.listVersion}`;
  if (key === entry.lastLoadKey) return;
  entry.lastLoadKey = key;
  const generation = ++entry.loadGeneration;
  if (brandIds.length === 0) {
    applyEvents(entry, []);
    return;
  }
  const loader = [...entry.subscribers][0].loadEvents;
  void loader(brandIds).then(
    (events) => {
      if (generation !== entry.loadGeneration) return;
      applyEvents(entry, events);
    },
    (error: unknown) => {
      if (generation !== entry.loadGeneration) return;
      // Keep whatever channel is open; the next brand-list load retries.
      entry.lastLoadKey = "";
      reportNonFatal("ordersFeed.loadEvents", error, { brandCount: brandIds.length });
    },
  );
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
  entry.eventBrand = new Map();
  entry.listBrandIds = [];
  entry.lastLoadKey = "";
  entry.loadGeneration += 1;
  if (entry.refreshTimer !== null) {
    clearTimeout(entry.refreshTimer);
    entry.refreshTimer = null;
  }
  if (entry.channel === null) {
    if (entry.removal === null) feeds.delete(entry.accountId);
    return;
  }
  dropChannel(entry);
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
      listBrandIds: [],
      listVersion: 0,
      eventBrand: new Map(),
      channelFilterKey: null,
      lastLoadKey: "",
      loadGeneration: 0,
      refreshTimer: null,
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
  refreshEvents(feed);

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

/**
 * #4888 B2 — useBrands reports the account's brand ids after each brand-list
 * load (`version` = the list query's dataUpdatedAt). The feed re-reads the
 * scheduled / live events when that changes and re-subscribes only when the
 * event set itself changed. Safe to call from every useBrands instance.
 */
export const setOrdersFeedBrands = (
  accountId: string,
  brandIds: string[],
  version: number,
): void => {
  const entry = feeds.get(accountId);
  if (entry === undefined || entry.subscribers.size === 0) return;
  const sorted = [...new Set(brandIds)].sort();
  if (
    entry.listVersion === version &&
    sorted.join(",") === entry.listBrandIds.join(",")
  ) {
    return;
  }
  entry.listBrandIds = sorted;
  entry.listVersion = version;
  refreshEvents(entry);
};

/** Test-only: drop every feed without touching the network. */
export const __resetOrdersFeedsForTests = (): void => {
  for (const entry of feeds.values()) {
    if (entry.flushTimer !== null) clearTimeout(entry.flushTimer);
    if (entry.releaseTimer !== null) clearTimeout(entry.releaseTimer);
    if (entry.refreshTimer !== null) clearTimeout(entry.refreshTimer);
  }
  feeds.clear();
};
