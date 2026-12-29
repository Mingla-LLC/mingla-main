// #5022: a card refund of an order did not go through (refund_failed_minor on
// the order says how much), and staff send it again. The database checks who
// may, makes at most one new try for each clientRequestId, and never sends
// more than the guest is still owed.
import { refundDecisionStepUp } from "./refundDecisionGate.ts";
import { outsideProviderRefunds } from "../_shared/sourceRefundProvider.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Respond = (body: Record<string, unknown>, status?: number) => Response;

export async function refundRetry(
  // deno-lint-ignore no-explicit-any
  client: any,
  input: { userId: string; jwt: string; body: Record<string, unknown> },
  respond: Respond,
  mapError: (message: string) => Response,
): Promise<Response> {
  const { orderId, clientRequestId } = input.body;
  if (typeof orderId !== "string" || !UUID_RE.test(orderId)) {
    return respond({ error: "not_found" }, 404);
  }
  if (typeof clientRequestId !== "string" || !UUID_RE.test(clientRequestId)) {
    return respond({ error: "invalid_request" }, 400);
  }
  // On a Till device: the fresh PIN of someone who may refund, as a refund decision.
  const refused = await refundDecisionStepUp(
    client,
    { orderId, ...input },
    respond,
  );
  if (refused !== null) return refused;
  await countOutsideRefunds(client, orderId);
  const { data, error } = await client.rpc("issue_5022_order_refund_retry", {
    p_order_id: orderId,
    p_actor: input.userId,
    p_client_request_id: clientRequestId,
  });
  if (error) return mapError(String(error.message ?? ""));
  return respond({
    kind: "refund_retried",
    ...(data as Record<string, unknown>),
  });
}

/**
 * Money somebody gave back in the provider's dashboard, in case we were not
 * told of it. When the provider cannot be read, what we know decides: it never
 * pays back more than the guest paid.
 */
async function countOutsideRefunds(
  // deno-lint-ignore no-explicit-any
  client: any,
  orderId: string,
): Promise<void> {
  try {
    const { data } = await client.from("source_refunds")
      .select("id,provider,currency,provider_payment_reference,provider_account_reference")
      .eq("source_type", "venue_menu_order").eq("source_id", orderId).eq("buyer_state", "failed_terminal").limit(1);
    const payment = data?.[0];
    if (!payment) return;
    for (const refund of await outsideProviderRefunds(payment)) {
      const { error } = await client.rpc("issue_5022_order_outside_refund", {
        p_provider: payment.provider,
        p_payment_reference: payment.provider_payment_reference,
        p_account: payment.provider_account_reference,
        p_provider_refund_id: refund.id,
        p_amount_minor: refund.amount,
        p_currency: payment.currency,
        p_failed: refund.failed,
      });
      if (error) throw new Error(String(error.message));
    }
  } catch (caught) {
    console.warn("order_outside_refunds_unread", {
      order_id: orderId,
      error: caught instanceof Error ? caught.message : String(caught),
    });
  }
}
