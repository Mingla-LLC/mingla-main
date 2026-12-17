// #4928 S1 — link the checkout session ticket-checkout-create just made to the buyer's unfinished
// checkout record (moves it to the payment step). Fail-open: a link failure never affects the
// checkout. A missing or malformed key is a no-op, so every request without one is unchanged.
//
// #4928 S5: the same call pre-marks, on the new session, every channel the early checkout start
// SENT as skipped/started_early (unfinished_checkout_link_session, in one transaction). It runs
// before fireAdCheckoutStart, which then sends only the channels still open
// (I-4928-ONE-CHECKOUT-START).

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export async function linkUnfinishedCheckout(
  client: RpcClient,
  unfinishedKey: unknown,
  eventId: string,
  checkoutSessionId: string,
): Promise<boolean> {
  if (typeof unfinishedKey !== "string" || !UUID_RE.test(unfinishedKey)) {
    return false;
  }
  try {
    const { data, error } = await client.rpc(
      "unfinished_checkout_link_session",
      {
        p_key: unfinishedKey.toLowerCase(),
        p_event: eventId,
        p_session: checkoutSessionId,
      },
    );
    if (error !== null) {
      console.warn("[ticket-checkout-create] unfinished link failed open");
      return false;
    }
    return (data as { linked?: unknown } | null)?.linked === true;
  } catch {
    console.warn("[ticket-checkout-create] unfinished link failed open");
    return false;
  }
}
