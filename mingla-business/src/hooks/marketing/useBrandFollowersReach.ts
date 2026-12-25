// #4962 — the People page's Followers numbers (everyone who follows, how many
// get a Blast, how many are already in the Book). Reads auth.uid() and a brand
// rank, so it waits for the restored session.
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../../context/AuthContext";
import type { BrandFollowersReach } from "../../services/marketing/brandFollowersReachService";
import { marketingKeys } from "./marketingKeys";

export function useBrandFollowersReach(brandId: string | null, active = true) {
  const { isAuthReady, user } = useAuth();
  const enabled = active && isAuthReady && !!user?.id && !!brandId;
  return useQuery<BrandFollowersReach>({
    // A brand-scoped key even while disabled (no brand yet), never a shared root key.
    queryKey: marketingKeys.people.followersReach(brandId ?? ""),
    queryFn: async () =>
      (await import("../../services/marketing/brandFollowersReachService")).getBrandFollowersReach(brandId as string),
    enabled,
    staleTime: 60_000,
    // Coming back to the tab or the app re-reads once the freshness window has passed.
    refetchOnWindowFocus: true,
    retry: 1,
  });
}
