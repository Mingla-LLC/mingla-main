/**
 * Issue #5022: the signed-in buyer's own order money, worked out by the server
 * (`my_order_money_lines`). Throws when it can't be read; the screen then keeps
 * the receipt it showed before.
 */
import {
  type OrderMoneyKind,
  type OrderMoneyLines,
  readOrderMoneyLines,
} from "@mingla/offering-rendering/orderMoneyLines";

import { supabase } from "./supabase";

export async function fetchMyOrderMoney(
  kind: OrderMoneyKind,
  id: string,
): Promise<OrderMoneyLines> {
  const { data, error } = await supabase.rpc("my_order_money_lines", {
    p_kind: kind,
    p_ids: [id],
    p_with_items: true,
  });
  if (error) throw new Error(error.message);
  const money = readOrderMoneyLines((data as Record<string, unknown> | null)?.[id]);
  if (money === null) throw new Error("order_money_unreadable");
  return money;
}
