/**
 * Issue #5022: the server's money lines for a list of orders, in one call.
 * `data` is undefined while loading and when the call failed (an older
 * database, no access): the screen then keeps the display it had before.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  OrderDisputes,
  OrderMoneyKind,
  OrderMoneyLines,
} from "@mingla/offering-rendering/orderMoneyLines";

import { useAuth } from "../context/AuthContext";

const loadService = () => import("../components/money/orderMoneyChunk");

/** `version` changes when an order does (its status, what was refunded). */
export const orderMoneyKeys = {
  all: ["order-money"] as const,
  list: (kind: OrderMoneyKind, withItems: boolean, version: string) =>
    [...orderMoneyKeys.all, kind, withItems ? "items" : "sums", version] as const,
  disputes: (kind: "ticket" | "venue_order", version: string) =>
    [...orderMoneyKeys.all, "disputes", kind, version] as const,
};

const noted = async <T,>(what: string, read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    console.warn(`[order-money] ${what} not available, showing the older display`, error);
    throw error;
  }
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
    queryFn: () =>
      noted("money lines", async () =>
        (await loadService()).fetchOrderMoney(input.kind, input.ids, input.withItems),
      ),
  });
}

export function useOrderDisputes(input: {
  kind: "ticket" | "venue_order";
  ids: readonly string[];
  enabled: boolean;
}): UseQueryResult<ReadonlyMap<string, OrderDisputes>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: orderMoneyKeys.disputes(input.kind, [...input.ids].sort().join(",")),
    enabled: isAuthReady && input.enabled && input.ids.length > 0,
    staleTime: 15_000,
    retry: 1,
    queryFn: () =>
      noted("disputes", async () =>
        (await loadService()).fetchOrderDisputes(input.kind, input.ids),
      ),
  });
}
