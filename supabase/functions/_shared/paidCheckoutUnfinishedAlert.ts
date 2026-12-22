/**
 * A ticket checkout the provider says is PAID, but that the reconcile sweep
 * could not turn into an order. Until now this only showed up as an `error`
 * row in the sweep's HTTP response, which nobody reads: a buyer who paid with
 * Link sat for days with no ticket and no refund.
 *
 * The sweep calls this once per run with every such session. Each session
 * sends at most one email per UTC day (Resend Idempotency-Key carries the
 * date), so a stuck sale nags daily until a person fixes it, and the 15-minute
 * cron never floods the inbox. Same on-call inbox as dispute alerts: no new
 * recipient secret (#3726 lesson).
 */
import { resolveAlertRecipientValue } from "./secretBundle.ts";
import { sendOpsAlertEmail } from "./stripeOpsAlertEmail.ts";

export type PaidCheckoutUnfinished = {
  sessionId: string;
  provider: "stripe" | "paystack";
  /** pi_… for Stripe, the transaction reference for Paystack. */
  reference: string;
  /** The sweep's `error` or `skip` for the row, e.g. paid_identity_capture_failed. */
  outcome: string;
};

const RESEND_SEND_TIMEOUT_MS = 8_000;

export function paidCheckoutUnfinishedAlertKey(
  sessionId: string,
  nowIso: string,
): string {
  return `paid_checkout_unfinished:${sessionId}:${nowIso.slice(0, 10)}`;
}

function recipients(): string[] {
  const value = resolveAlertRecipientValue(
    "stripe_disputes",
    "STRIPE_DISPUTE_ALERT_EMAILS",
  );
  if (Array.isArray(value)) {
    const emails = value.map((s) => String(s).trim()).filter(Boolean);
    if (emails.length > 0) return emails;
  }
  return String(value ?? "seth@usemingla.com").split(",").map((s) => s.trim())
    .filter(Boolean);
}

export type SendPaidCheckoutUnfinishedAlert = (
  rows: PaidCheckoutUnfinished[],
  nowIso: string,
) => Promise<number>;

/** Returns how many sessions had an alert accepted by the email provider. */
export const sendPaidCheckoutUnfinishedAlert: SendPaidCheckoutUnfinishedAlert =
  async (rows, nowIso) => {
    let delivered = 0;
    for (const row of rows) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        RESEND_SEND_TIMEOUT_MS,
      );
      try {
        const result = await sendOpsAlertEmail({
          subject:
            `PAID, NO TICKET — ${row.provider} checkout needs a person`,
          paragraphs: [
            "A buyer's payment succeeded, but the checkout sweep could not issue their ticket. The buyer has paid and has nothing.",
            "Decide: issue the ticket, or refund. The sweep retries every 15 minutes and this email repeats once a day until the session is resolved.",
            `Checkout session: ${row.sessionId}`,
            `Payment reference: ${row.reference}`,
            `Sweep outcome: ${row.outcome}`,
          ],
          recipients: recipients(),
          signal: controller.signal,
          idempotencyKey: paidCheckoutUnfinishedAlertKey(row.sessionId, nowIso),
        });
        if ((result?.succeeded ?? 0) > 0) delivered++;
        else {
          console.error(
            "[paid-checkout-unfinished-alert] send not confirmed",
            { sessionId: row.sessionId },
          );
        }
      } catch (err) {
        console.error("[paid-checkout-unfinished-alert] send failed", {
          sessionId: row.sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        clearTimeout(timer);
      }
    }
    return delivered;
  };
