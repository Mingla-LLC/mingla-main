// Issue #5022: the one money shape, for a signed-out buyer's order page.
import {
  type OrderMoneyKind,
  type OrderMoneyLines,
  readOrderMoneyLines,
} from "../../../packages/offering-rendering/orderMoneyLines.ts";

interface MoneyLinesClient {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
}

/**
 * `{ moneyLines }` for the order this token belongs to, to spread into the
 * status answer. The database checks the token's hash again. An additive
 * field: when it cannot be read the answer is as it always was, without it.
 */
export async function orderMoneyLinesByToken(
  client: MoneyLinesClient,
  kind: OrderMoneyKind,
  orderId: string,
  tokenHash: string,
): Promise<{ moneyLines?: OrderMoneyLines }> {
  try {
    const { data, error } = await client.rpc("order_money_lines_by_token", {
      p_kind: kind,
      p_id: orderId,
      p_token_hash: tokenHash,
    });
    if (error) throw new Error(error.message ?? "unknown");
    const moneyLines = readOrderMoneyLines(data);
    return moneyLines === null ? {} : { moneyLines };
  } catch (error) {
    console.error(
      "[order-money-lines] read failed",
      kind,
      orderId,
      String(error),
    );
    return {};
  }
}
