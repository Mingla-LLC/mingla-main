// #5022: a card refund of an order did not go through (refund_failed_minor on
// the order says how much), and staff send it again. The database checks who
// may, makes at most one new try for each clientRequestId, and never sends
// anything but the amount staff saw, which is all the guest is still owed. The
// provider is asked first; while it does not answer, nothing is sent.
import { refundDecisionStepUp } from "./refundDecisionGate.ts";
import { PAYSTACK_MIN_REFUND_SUBUNITS } from "../_shared/paystackRefunds.ts";
import { askBeforeRetry, callAgain, RefundRetryUnavailable } from "../_shared/sourceRefundReads.ts";
import { venueOrderErrorCopy } from "../_shared/venueOrderPricing.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AMOUNT_CHANGED = "The amount to give back has changed. We've refreshed it.";

type Respond = (body: Record<string, unknown>, status?: number) => Response;

export async function refundRetry(
  // deno-lint-ignore no-explicit-any
  client: any,
  input: { userId: string; jwt: string; body: Record<string, unknown> },
  respond: Respond,
  mapError: (message: string) => Response,
): Promise<Response> {
  const { orderId, clientRequestId, amountMinor } = input.body;
  if (typeof orderId !== "string" || !UUID_RE.test(orderId)) {
    return respond({ error: "not_found" }, 404);
  }
  if (
    typeof clientRequestId !== "string" || !UUID_RE.test(clientRequestId) ||
    !Number.isSafeInteger(amountMinor) || Number(amountMinor) <= 0
  ) {
    return respond({ error: "invalid_request" }, 400);
  }
  // On a Till device: the fresh PIN of someone who may refund, as a refund decision.
  const refused = await refundDecisionStepUp(
    client,
    { orderId, ...input },
    respond,
  );
  if (refused !== null) return refused;
  try {
    const provider = await askBeforeRetry(client, orderId);
    const { data, error } = await callAgain<{ data: unknown; error: { code?: string; message?: string } | null }>(() =>
      client.rpc("issue_5022_order_refund_retry", {
        p_order_id: orderId,
        p_actor: input.userId,
        p_client_request_id: clientRequestId,
        p_provider: provider,
        p_minor: amountMinor,
        p_card_min: PAYSTACK_MIN_REFUND_SUBUNITS,
      })
    );
    if (error) return mapError(String(error.message ?? ""));
    const answer = data as { changed?: boolean; cardClosed?: boolean; refundFailedMinor?: number };
    if (answer.cardClosed === true) return mapError("order_refund_card_closed");
    if (answer.changed === true) {
      return answer.refundFailedMinor === 0
        ? mapError("order_refund_not_failed")
        : respond({ error: "order_refund_amount_changed", message: AMOUNT_CHANGED }, 409);
    }
    return respond({
      kind: "refund_retried",
      ...(data as Record<string, unknown>),
    });
  } catch (caught) {
    if (!(caught instanceof RefundRetryUnavailable)) throw caught;
    return respond({
      error: "internal_error",
      message: venueOrderErrorCopy("internal_error", "staff"),
    }, 503);
  }
}
