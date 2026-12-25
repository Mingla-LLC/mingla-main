/**
 * Issue #5022: the queries behind useOrderMoney, given their way to the server.
 * Screens go through useOrderMoney, which loads the money chunk on use. The
 * chunk's own parts pass the service directly, so they never import the chunk
 * they are in.
 */
import type { UseQueryOptions } from "@tanstack/react-query";
import type {
  OrderDisputes,
  OrderMoneyKind,
  OrderMoneyLines,
} from "@mingla/offering-rendering/orderMoneyLines";

/** What reads the lines: the service, or a promise of the chunk that holds it. */
export interface OrderMoneyReaders {
  fetchOrderMoney: (
    kind: OrderMoneyKind,
    ids: readonly string[],
    withItems: boolean,
  ) => Promise<ReadonlyMap<string, OrderMoneyLines>>;
  fetchOrderDisputes: (
    kind: "ticket" | "venue_order",
    ids: readonly string[],
  ) => Promise<ReadonlyMap<string, OrderDisputes>>;
}

/** `version` changes when an order does (its status, what was refunded). */
const orderMoneyKeys = {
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

export interface OrderMoneyInput {
  kind: OrderMoneyKind;
  ids: readonly string[];
  withItems: boolean;
  version: string;
}

export interface OrderDisputesInput {
  kind: "ticket" | "venue_order";
  ids: readonly string[];
  enabled: boolean;
}

export const orderMoneyQuery = (
  input: OrderMoneyInput,
  read: () => Promise<Pick<OrderMoneyReaders, "fetchOrderMoney">>,
): UseQueryOptions<ReadonlyMap<string, OrderMoneyLines>> => ({
  queryKey: orderMoneyKeys.list(
    input.kind,
    input.withItems,
    `${[...input.ids].sort().join(",")}|${input.version}`,
  ),
  staleTime: 15_000,
  retry: 1,
  queryFn: () =>
    noted("money lines", async () =>
      (await read()).fetchOrderMoney(input.kind, input.ids, input.withItems),
    ),
});

export const orderDisputesQuery = (
  input: OrderDisputesInput,
  read: () => Promise<Pick<OrderMoneyReaders, "fetchOrderDisputes">>,
): UseQueryOptions<ReadonlyMap<string, OrderDisputes>> => ({
  queryKey: orderMoneyKeys.disputes(input.kind, [...input.ids].sort().join(",")),
  staleTime: 15_000,
  retry: 1,
  queryFn: () =>
    noted("disputes", async () => (await read()).fetchOrderDisputes(input.kind, input.ids)),
});
