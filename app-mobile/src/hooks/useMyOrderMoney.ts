import { useQuery } from "@tanstack/react-query";
import type {
  OrderMoneyKind,
  OrderMoneyLines,
} from "@mingla/offering-rendering/orderMoneyLines";

import { fetchMyOrderMoney } from "../services/orderMoneyService";
import { purchaseKeys } from "./queryKeys";

/**
 * Issue #5022: one order's money lines, or null while loading and when the
 * server can't answer (an older database, an order that isn't this account's).
 */
export function useMyOrderMoney(
  userId: string | null | undefined,
  kind: OrderMoneyKind,
  id: string | null,
  /** Changes when the order does, so a refund is read again. */
  version: string,
): OrderMoneyLines | null {
  const query = useQuery({
    queryKey: purchaseKeys.money(userId ?? "none", kind, id ?? "none", version),
    enabled: Boolean(userId && id),
    staleTime: 15_000,
    retry: 1,
    queryFn: async () => {
      try {
        return await fetchMyOrderMoney(kind, id as string);
      } catch (error) {
        console.warn("[order-money] not available, showing the older receipt", error);
        throw error;
      }
    },
  });
  return query.data ?? null;
}
