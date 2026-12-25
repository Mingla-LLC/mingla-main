/**
 * #4389 — the brand setup checklist (`brand_readiness(brand_setup)`) and the
 * K1 "free events only" write (setup flow and Ari). The writes only one screen
 * makes live with it: F1/F2 in useBrandSetupFlowWrites.ts, T1 in
 * useSetTapLocationAddress.ts (what more than one web chunk imports is hoisted
 * into the eager __common chunk).
 *
 * The checklist is cached under the readiness key for (brand, "brand_setup"),
 * nested in the brand detail key, so every brand write already refreshes it.
 * `staleTime: 0` + refetch on focus: the step is derived from the server on
 * mount and on focus, never stored (R-9, R-13, R-14).
 *
 * #4943 B10: screens that only SHOW setup status (Home, To do, Ari, the Tap to
 * Pay prompt) pass `passive: true`. They re-read at most every 30 s, and once
 * setup is complete they rely on brand writes and brand live updates.
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { BrandSetupChecklist } from "../services/brandSetupService";
import { brandKeys } from "./brandKeys";
import { brandReadinessKeys } from "./brandReadinessKeys";

const DISABLED_KEY = ["brand-setup-disabled"] as const;

export const brandSetupKey = (brandId: string): readonly unknown[] =>
  brandReadinessKeys.detail(brandId, "brand_setup");

type ChecklistQuery = { state: { data?: BrandSetupChecklist } };

const isComplete = (query: ChecklistQuery): boolean =>
  query.state.data?.facts.complete === true;

export const passiveChecklistFreshness = {
  staleTime: (query: ChecklistQuery): number => (isComplete(query) ? 5 * 60 * 1000 : 30 * 1000),
  refetchOnWindowFocus: (query: ChecklistQuery): boolean => !isComplete(query),
};

export function useBrandSetupChecklist(
  brandId: string | null,
  options: { passive?: boolean } = {},
): UseQueryResult<BrandSetupChecklist, Error> {
  const { isAuthReady, user } = useAuth();
  const enabled = isAuthReady && user !== null && brandId !== null;
  return useQuery<BrandSetupChecklist, Error>({
    queryKey: enabled && brandId !== null ? brandSetupKey(brandId) : DISABLED_KEY,
    enabled,
    ...(options.passive === true
      ? passiveChecklistFreshness
      : { staleTime: 0, refetchOnWindowFocus: true }),
    queryFn: async (): Promise<BrandSetupChecklist> => {
      if (brandId === null) throw new Error("useBrandSetupChecklist: brandId is null");
      const { fetchBrandSetupChecklist } = await import("../services/brandSetupService");
      return fetchBrandSetupChecklist(brandId);
    },
  });
}

/** Refresh everything a setup write can change for one brand. */
export function invalidateBrand(
  queryClient: ReturnType<typeof useQueryClient>,
  brandId: string,
): void {
  queryClient.invalidateQueries({ queryKey: brandKeys.detail(brandId) });
  queryClient.invalidateQueries({ queryKey: brandKeys.lists() });
}

export function useMarkBrandSetupFreeOnly(
  brandId: string | null,
): UseMutationResult<void, Error, void> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      if (brandId === null) throw new Error("useMarkBrandSetupFreeOnly: no brand");
      const { markBrandSetupFreeOnly } = await import("../services/brandSetupService");
      await markBrandSetupFreeOnly(brandId);
    },
    onSettled: () => {
      if (brandId !== null) invalidateBrand(queryClient, brandId);
    },
  });
}

