/**
 * Ve3: refresh the current brand's claim status when the app comes back.
 *
 * #4943 B10: only after at least RESUME_REFRESH_MIN_BACKGROUND_MS in the
 * background, and only the current brand. A quick app switch (or the iOS
 * "inactive" blink of a permission sheet) refreshes nothing; before, each one
 * re-read the brand list and every readiness check under it.
 */

import { useEffect } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useQueryClient } from "@tanstack/react-query";

import { brandKeys } from "./useBrands";
import { venueListingKeys } from "./useVenueListings";
import { useCurrentBrandStore } from "../store/currentBrandStore";

export const RESUME_REFRESH_MIN_BACKGROUND_MS = 30 * 1000;

export function useVenueClaimRefresh(): void {
  const queryClient = useQueryClient();
  const currentBrandId = useCurrentBrandStore((s) => s.currentBrandId);

  useEffect(() => {
    let backgroundedAt: number | null = null;
    const sub = AppState.addEventListener(
      "change",
      (next: AppStateStatus) => {
        if (next === "background") backgroundedAt ??= Date.now();
        if (next !== "active") return;
        const awayMs = backgroundedAt === null ? 0 : Date.now() - backgroundedAt;
        backgroundedAt = null;
        if (awayMs < RESUME_REFRESH_MIN_BACKGROUND_MS || !currentBrandId) return;
        // The prefix covers the brand's own row and its readiness reads.
        void queryClient.invalidateQueries({
          queryKey: brandKeys.detail(currentBrandId),
        });
        // ORCH-1064: a fresh admin feedback round shows without a restart.
        void queryClient.invalidateQueries({
          queryKey: brandKeys.feedback(currentBrandId),
        });
        // META-ORCH-1255: claim status lives on the venue rows, so an admin
        // decision made while the app was away shows without a restart.
        void queryClient.invalidateQueries({
          queryKey: venueListingKeys.byBrand(currentBrandId),
        });
      },
    );
    return () => sub.remove();
  }, [queryClient, currentBrandId]);
}
