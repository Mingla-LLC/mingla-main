/**
 * #4888 A4 — the stripe-status realtime channel: one ref-counted channel per
 * brand with a STABLE name (`stripe-status:<brandId>`), shared by every
 * useBrandStripeStatus consumer (BrandOnboardView + BrandPaymentsView,
 * StrictMode double-mounts). Loaded on first use through ./lazyRealtime so it
 * stays out of the eager web bundle.
 */

import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { supabase } from "../services/supabase";
import { brandKeys } from "../hooks/brandKeys";

export const stripeStatusChannelName = (brandId: string): string =>
  `stripe-status:${brandId}`;

/** How long the channel outlives its last consumer (absorbs remounts). */
const STRIPE_STATUS_RELEASE_GRACE_MS = 2000;

type RealtimeChannel = ReturnType<typeof supabase.channel>;

interface StripeStatusEntry {
  /** brandStripeStatusKeys.detail(brandId), passed in so this module imports no hooks. */
  statusKey: QueryKey;
  clients: Map<object, QueryClient>;
  channel: RealtimeChannel | null;
  removal: Promise<void> | null;
  waitingToOpen: boolean;
  releaseTimer: ReturnType<typeof setTimeout> | null;
}

const stripeStatusChannels = new Map<string, StripeStatusEntry>();

const invalidateStripeStatus = (brandId: string, entry: StripeStatusEntry): void => {
  for (const qc of new Set(entry.clients.values())) {
    void qc.invalidateQueries({
      queryKey: entry.statusKey,
    });
    // Also invalidate brand detail to refresh derived stripeStatus
    // populated by mapBrandRowToUi from the cache columns
    void qc.invalidateQueries({
      queryKey: brandKeys.detail(brandId),
    });
    void qc.invalidateQueries({
      queryKey: brandKeys.lists(),
    });
  }
};

const openStripeStatusChannel = (brandId: string, entry: StripeStatusEntry): void => {
  if (entry.channel !== null || entry.clients.size === 0) return;
  if (entry.removal !== null) {
    // supabase.channel(name) would return the still-leaving channel; wait.
    if (entry.waitingToOpen) return;
    entry.waitingToOpen = true;
    void entry.removal.then(() => {
      entry.waitingToOpen = false;
      openStripeStatusChannel(brandId, entry);
    });
    return;
  }
  entry.channel = supabase
    .channel(`feed:${stripeStatusChannelName(brandId)}`, { config: { private: true } })
    .on(
      "postgres_changes",
      {
        event: "UPDATE",
        schema: "public",
        table: "stripe_connect_accounts",
        filter: `brand_id=eq.${brandId}`,
      },
      () => invalidateStripeStatus(brandId, entry),
    )
    .subscribe();
};

const closeStripeStatusChannel = (brandId: string, entry: StripeStatusEntry): void => {
  entry.releaseTimer = null;
  if (entry.clients.size > 0) return;
  const channel = entry.channel;
  entry.channel = null;
  if (channel === null) {
    if (entry.removal === null) stripeStatusChannels.delete(brandId);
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
      if (
        entry.clients.size === 0 &&
        entry.channel === null &&
        entry.releaseTimer === null &&
        entry.removal === null &&
        stripeStatusChannels.get(brandId) === entry
      ) {
        stripeStatusChannels.delete(brandId);
      }
    });
  entry.removal = removal;
};

/** Join the brand's shared stripe-status channel; returns the leave function. */
export const subscribeStripeStatus = (
  brandId: string,
  queryClient: QueryClient,
  statusKey: QueryKey,
): (() => void) => {
  let entry = stripeStatusChannels.get(brandId);
  if (entry === undefined) {
    entry = {
      statusKey,
      clients: new Map(),
      channel: null,
      removal: null,
      waitingToOpen: false,
      releaseTimer: null,
    };
    stripeStatusChannels.set(brandId, entry);
  }
  const shared = entry;
  const token = {};
  shared.clients.set(token, queryClient);
  if (shared.releaseTimer !== null) {
    clearTimeout(shared.releaseTimer);
    shared.releaseTimer = null;
  }
  openStripeStatusChannel(brandId, shared);
  let left = false;
  return (): void => {
    if (left) return;
    left = true;
    shared.clients.delete(token);
    if (shared.clients.size === 0 && shared.releaseTimer === null) {
      shared.releaseTimer = setTimeout(
        () => closeStripeStatusChannel(brandId, shared),
        STRIPE_STATUS_RELEASE_GRACE_MS,
      );
    }
  };
};
