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
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  refreshBrandStripeStatus,
  type RefreshStatusResult,
} from "../services/brandStripeService";
import { shouldEnableBrandStripeStatusQuery } from "./brandStripeStatusAuthGate";
import { useCanViewBrandPayments } from "./useCanViewBrandPayments";
import { joinHostRealtime } from "../realtime/lazyRealtime";

const STALE_TIME_MS = 30 * 1000; // 30s — matches webhook + poll fallback per D-B2-11

export const brandStripeStatusKeys = {
  all: ["brand-stripe-status"] as const,
  detail: (brandId: string): readonly ["brand-stripe-status", string] =>
    [...brandStripeStatusKeys.all, brandId] as const,
};

const DISABLED_KEY = ["brand-stripe-status-disabled"] as const;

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
  // The channel code loads on first use (src/realtime/stripeStatusChannel.ts).
  useEffect(() => {
    if (!enabled || brandId === null) return;
    return joinHostRealtime((rt) => rt.subscribeStripeStatus(brandId, queryClient, brandStripeStatusKeys.detail(brandId)));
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
