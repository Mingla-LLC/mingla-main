/**
 * useBrandStripeStatus — reads canonical Stripe Connect status for a brand.
 * Per SPEC_BIZ_CYCLE_B2A_STRIPE_CONNECT_ONBOARDING.md §4.4.1.
 *
 * Subscribes to Supabase Realtime for webhook-driven invalidation per D-B2-11:
 *  - webhook (account.updated) → stripe_connect_accounts UPDATE → DB trigger fires
 *    → Realtime broadcast → invalidate React Query → UI refreshes
 *  - 30s poll fallback via refetchInterval for safety
 *
 * Const #4: query keys from factory `brandStripeStatusKeys`.
 * Const #5: server state via React Query (NOT Zustand).
 */

import { useEffect } from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { supabase } from "../services/supabase";
import {
  refreshBrandStripeStatus,
  type RefreshStatusResult,
} from "../services/brandStripeService";
import { shouldEnableBrandStripeStatusQuery } from "./brandStripeStatusAuthGate";
import { useCanViewBrandPayments } from "./useCanViewBrandPayments";
import { brandKeys } from "./useBrands";

const STALE_TIME_MS = 30 * 1000; // 30s — matches webhook + poll fallback per D-B2-11

export const brandStripeStatusKeys = {
  all: ["brand-stripe-status"] as const,
  detail: (brandId: string): readonly ["brand-stripe-status", string] =>
    [...brandStripeStatusKeys.all, brandId] as const,
};

const DISABLED_KEY = ["brand-stripe-status-disabled"] as const;

export const stripeStatusChannelName = (brandId: string): string =>
  `stripe-status:${brandId}`;

/** How long the channel outlives its last consumer (absorbs remounts). */
const STRIPE_STATUS_RELEASE_GRACE_MS = 2000;

type RealtimeChannel = ReturnType<typeof supabase.channel>;

interface StripeStatusEntry {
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
      queryKey: brandStripeStatusKeys.detail(brandId),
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
    .channel(stripeStatusChannelName(brandId))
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
const subscribeStripeStatus = (
  brandId: string,
  queryClient: QueryClient,
): (() => void) => {
  let entry = stripeStatusChannels.get(brandId);
  if (entry === undefined) {
    entry = {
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

export function useBrandStripeStatus(
  brandId: string | null,
): UseQueryResult<RefreshStatusResult> {
  const queryClient = useQueryClient();
  // ORCH-1004 — tighten the existing loading+user+session gate to the canonical
  // isAuthReady signal (signed_in_ready + access_token present). The brand-stripe
  // status edge call is RLS auth.uid()-scoped; this keeps the uniform readiness
  // gate that the orch-1004 strict-grep enforces.
  const { isAuthReady, loading, session, user } = useAuth();
  // #1863 §4.2 + #3660 Phase 3 — view audience (owner/admin/FM). Prop name
  // stays `canManagePayments` on the shared auth-gate helper.
  const { allowed: canManagePayments } = useCanViewBrandPayments(brandId);
  const enabled =
    isAuthReady &&
    shouldEnableBrandStripeStatusQuery({
      brandId,
      authLoading: loading,
      user,
      session,
      canManagePayments,
    });

  // Realtime subscription per D-B2-11. #4888 A4 — one ref-counted channel per
  // brand with a STABLE name (`stripe-status:<brandId>`), shared by every
  // consumer (BrandOnboardView + BrandPaymentsView, StrictMode double-mounts).
  useEffect(() => {
    if (!enabled || brandId === null) return;
    return subscribeStripeStatus(brandId, queryClient);
  }, [enabled, brandId, queryClient]);

  return useQuery<RefreshStatusResult>({
    queryKey: enabled && brandId !== null
      ? brandStripeStatusKeys.detail(brandId)
      : DISABLED_KEY,
    enabled,
    staleTime: STALE_TIME_MS,
    refetchInterval: STALE_TIME_MS, // 30s poll fallback per D-B2-11
    // (Sub-A4's retry:4 cold-start band-aid removed — the real cause was a
    //  stale token, fixed in refreshBrandStripeStatus; global retry:2 is fine.)
    queryFn: async (): Promise<RefreshStatusResult> => {
      if (brandId === null) {
        throw new Error("useBrandStripeStatus: brandId is null but enabled");
      }
      return refreshBrandStripeStatus(brandId);
    },
  });
}
