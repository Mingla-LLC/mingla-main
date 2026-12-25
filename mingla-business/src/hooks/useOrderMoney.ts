/**
 * Issue #5022: the server's money lines for a list of orders, in one call.
 * `data` is undefined while loading and when the call failed (an older
 * database, no access): the screen then keeps the display it had before.
 * Many pages share this file, so it is in every web visitor's first download:
 * what only one page asks lives in its own file (useOrderDisputes).
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { OrderMoneyKind, OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";

import { useAuth } from "../context/AuthContext";

const loadService = () => import("../components/money/orderMoneyChunk");

/** `version` changes when an order does (its status, what was refunded). */
export const orderMoneyKeys = {
  all: ["order-money"] as const,
  list: (kind: OrderMoneyKind, withItems: boolean, version: string) =>
    [...orderMoneyKeys.all, kind, withItems ? "items" : "sums", version] as const,
};

export function useOrderMoney(input: {
  kind: OrderMoneyKind;
  ids: readonly string[];
  withItems: boolean;
  version: string;
}): UseQueryResult<ReadonlyMap<string, OrderMoneyLines>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: orderMoneyKeys.list(
      input.kind,
      input.withItems,
      `${[...input.ids].sort().join(",")}|${input.version}`,
    ),
    enabled: isAuthReady && input.ids.length > 0,
    staleTime: 15_000,
    retry: 1,
    queryFn: async () => {
      try {
        return await (await loadService()).fetchOrderMoney(input.kind, input.ids, input.withItems);
      } catch (error) {
        console.warn("[order-money] money lines not available, showing the older display", error);
        throw error;
      }
    },
  });
}
