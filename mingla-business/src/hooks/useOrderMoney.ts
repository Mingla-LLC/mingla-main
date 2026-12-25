/**
 * Issue #5022: the server's money lines for a list of orders, in one call.
 * `data` is undefined while loading and when the call failed (an older
 * database, no access): the screen then keeps the display it had before.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { OrderDisputes, OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";

import { useAuth } from "../context/AuthContext";
import {
  orderDisputesQuery,
  orderMoneyQuery,
  type OrderDisputesInput,
  type OrderMoneyInput,
} from "./orderMoneyQueries";

const loadService = () => import("../components/money/orderMoneyChunk");

export function useOrderMoney(
  input: OrderMoneyInput,
): UseQueryResult<ReadonlyMap<string, OrderMoneyLines>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    ...orderMoneyQuery(input, loadService),
    enabled: isAuthReady && input.ids.length > 0,
  });
}

export function useOrderDisputes(
  input: OrderDisputesInput,
): UseQueryResult<ReadonlyMap<string, OrderDisputes>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    ...orderDisputesQuery(input, loadService),
    enabled: isAuthReady && input.enabled && input.ids.length > 0,
  });
}
