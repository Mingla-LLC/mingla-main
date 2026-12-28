/**
 * Issue #5022: disputed money for a list of orders, in one call. Only the
 * Reconciliation page asks, so this file loads with that page. `data` is
 * undefined while loading and when the call failed: the page then keeps the
 * display it had before.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { OrderDisputes } from "@mingla/offering-rendering/orderMoneyLines";

import { useAuth } from "../context/AuthContext";
import { orderMoneyKeys } from "./useOrderMoney";

export function useOrderDisputes(input: {
  kind: "ticket" | "venue_order";
  ids: readonly string[];
  enabled: boolean;
}): UseQueryResult<ReadonlyMap<string, OrderDisputes>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: [...orderMoneyKeys.all, "disputes", input.kind, [...input.ids].sort().join(",")],
    enabled: isAuthReady && input.enabled && input.ids.length > 0,
    staleTime: 15_000,
    retry: 1,
    queryFn: async () => {
      try {
        return await (await import("../components/money/orderMoneyChunk")).fetchOrderDisputes(input.kind, input.ids);
      } catch (error) {
        console.warn("[order-money] disputes not available, showing the older display", error);
        throw error;
      }
    },
  });
}
