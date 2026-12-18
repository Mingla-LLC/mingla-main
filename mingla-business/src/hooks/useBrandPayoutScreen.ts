import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useAuth } from "../context/AuthContext";
import {
  parseBrandPayoutScreen,
  type BrandPayoutScreenDTO,
} from "../utils/payoutScreen";

import { brandKeys } from "./brandKeys";

/** #4736 — the key lives in brandKeys (one key per entity); kept for callers. */
export const brandPayoutScreenKey = (brandId: string) => brandKeys.payoutScreen(brandId);

export function useBrandPayoutScreen(
  brandId: string | null,
): UseQueryResult<BrandPayoutScreenDTO | null, Error> {
  const { isAuthReady, user } = useAuth();
  return useQuery({
    queryKey: brandPayoutScreenKey(brandId ?? "none"),
    enabled: isAuthReady && user !== null && brandId !== null,
    // #4928 — Home's lifetime revenue and Payments re-read when the app comes
    // back to the foreground (stale only, so a recent read is not repeated).
    refetchOnWindowFocus: true,
    queryFn: async () => {
      // Keep the native Supabase/AsyncStorage graph behind the authenticated
      // query boundary. Screens may import this hook during headless render or
      // web boot before a request is enabled.
      const { supabase } = await import("../services/supabase");
      const { data, error } = await supabase.rpc("brand_get_payout_screen", {
        p_brand_id: brandId,
      });
      if (error) throw error;
      return parseBrandPayoutScreen(data);
    },
  });
}
