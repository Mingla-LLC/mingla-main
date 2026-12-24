/**
 * Issue #5022: one order's money, worked out by the server
 * (`biz_order_money_lines`), and disputed money (`biz_order_disputes`).
 *
 * Both take a list of ids, so a list screen makes one call, not one per row.
 * An order the caller may not read is missing from the answer. A screen that
 * gets nothing keeps what it showed before: these throw, and the caller logs.
 */
import {
  readOrderMoneyLines,
  type OrderDisputes,
  type OrderMoneyKind,
  type OrderMoneyLines,
} from "@mingla/offering-rendering/orderMoneyLines";
import { supabase } from "./supabase";

export const ORDER_MONEY_BATCH = 200;

type JsonMap = Record<string, unknown>;
const isMap = (value: unknown): value is JsonMap =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function inBatches(
  ids: readonly string[],
  call: (batch: string[]) => PromiseLike<{
    data: unknown;
    error: { message: string } | null;
  }>,
): Promise<JsonMap> {
  const unique = [...new Set(ids)];
  const merged: JsonMap = {};
  for (let at = 0; at < unique.length; at += ORDER_MONEY_BATCH) {
    const { data, error } = await call(unique.slice(at, at + ORDER_MONEY_BATCH));
    if (error !== null) throw new Error(error.message);
    if (!isMap(data)) throw new Error("order_money_unreadable");
    Object.assign(merged, data);
  }
  return merged;
}

export async function fetchOrderMoney(
  kind: OrderMoneyKind,
  ids: readonly string[],
  withItems: boolean,
): Promise<ReadonlyMap<string, OrderMoneyLines>> {
  const answer = await inBatches(ids, (batch) =>
    supabase.rpc("biz_order_money_lines", {
      p_kind: kind,
      p_ids: batch,
      p_with_items: withItems,
    }),
  );
  const result = new Map<string, OrderMoneyLines>();
  for (const [id, value] of Object.entries(answer)) {
    const money = readOrderMoneyLines(value);
    if (money === null) console.warn("[order-money] not readable", kind, id);
    else result.set(id, money);
  }
  return result;
}

export async function fetchOrderDisputes(
  kind: "ticket" | "venue_order",
  ids: readonly string[],
): Promise<ReadonlyMap<string, OrderDisputes>> {
  const answer = await inBatches(ids, (batch) =>
    supabase.rpc("biz_order_disputes", { p_kind: kind, p_ids: batch }),
  );
  const result = new Map<string, OrderDisputes>();
  for (const [id, value] of Object.entries(answer)) {
    if (
      isMap(value) &&
      Number.isSafeInteger(value.openMinor) &&
      Number.isSafeInteger(value.lostMinor) &&
      Number.isSafeInteger(value.disputedMinor)
    ) {
      result.set(id, value as unknown as OrderDisputes);
    }
  }
  return result;
}
