// #5022: Refund operations names the venue, offers Retry on every refund that
// stopped, and never on one the venue already gave back another way.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { queueRowModel, refundQueueErrorMessage } from "../lib/refundOperationsView.js";

const service = readFileSync(new URL("../services/refundOperationsService.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../pages/RefundOperationsPage.jsx", import.meta.url), "utf8");
// The service imports the signed-in client; only its pure function is under test.
const body = service.slice(service.indexOf("export function sourceRefundOperatorActions"));
const actions = new Function(`${body.slice(7, body.indexOf("\n}\n") + 3)} return sourceRefundOperatorActions;`)();

const row = (over = {}) => queueRowModel({
  itemKind: "refund_operation", itemId: "r1",
  safeSummary: { sourceType: "venue_menu_order", venueName: "Harmattan Kitchen", buyerState: "failed_terminal", ...over },
});

test("a venue refund names its venue, and says when it was given back another way", () => {
  assert.equal(row().source, "venue_menu_order · Harmattan Kitchen");
  assert.equal(row({ venueName: null }).source, "venue_menu_order");
  assert.equal(row().buyer, "failed_terminal");
  assert.equal(row({ sorted: true }).buyer, "given back another way");
  assert.match(page, /selected\.summary\.venue_name \? \[\["Venue", selected\.summary\.venue_name\]\]/);
});

test("Retry is offered on every stopped refund, one the fee check stopped too, never on a sorted one", () => {
  assert.ok(actions({ retryable: true, buyer_state: "queued", fee_state: "needs_attention" }).includes("retry_terminal"));
  assert.ok(actions({ buyer_state: "failed_terminal" }).includes("retry_terminal"), "a server that does not say yet");
  assert.deepEqual(actions({ retryable: false, sorted: true, buyer_state: "cancelled_no_refund_due" }), []);
  assert.deepEqual(actions({ retryable: false, sorted: true, buyer_state: "cancelled_no_refund_due", ops_status: "needs_review" }), ["escalate", "resolve_ops"]);
  assert.ok(!actions({ retryable: false, buyer_state: "provider_pending" }).includes("retry_terminal"));
});

test("once Stripe takes no more card refunds of a payment, a person closes it; nothing is asked again", () => {
  const closed = { card_closed: true, retryable: false, buyer_state: "failed_terminal", ops_status: "needs_review" };
  assert.deepEqual(actions(closed), ["escalate", "resolve_ops"]);
  assert.deepEqual(actions({ ...closed, fee_question: true }), ["escalate", "settle_fee"]);
  // A refund of the same payment that is still being paid is looked at as before.
  assert.ok(actions({ ...closed, buyer_state: "provider_pending" }).includes("reconcile_provider"));
  const words = "Stripe takes no more card refunds for this payment, because an earlier one came back. Check that the guest got the money another way, then press Resolve Ops.";
  assert.equal(refundQueueErrorMessage(new Error("card_refunds_closed"), "action"), words, "an old page still has the button");
  assert.ok(page.includes(`"Card", "${words}"`));
});

test("a retry the venue got to first says so", () => {
  assert.equal(refundQueueErrorMessage(new Error("till_refund_already_sorted"), "action"), "The venue already gave this money back another way. It can't be refunded again.");
  assert.equal(refundQueueErrorMessage(new Error("paystack_refund_below_minimum"), "action"), "The amount is below Paystack's smallest refund. Give it back another way.");
  assert.match(service, /if \(error\) throw await edgeError\(error\);\n {2}return data\?\.refund/);
});

test("a question about Mingla's fee is settled by a button of its own, never by the one that closes the guest's refund", () => {
  for (const [summary, want] of [
    [{ retryable: true, buyer_state: "failed_terminal", ops_status: "needs_review" }, ["retry_terminal", "escalate"]],
    [{ retryable: true, buyer_state: "processed", fee_state: "failed_terminal", ops_status: "needs_review" }, ["retry_terminal", "escalate"]],
    [{ retryable: false, buyer_state: "processed", ops_status: "escalated" }, ["escalate"]],
    [{ retryable: false, buyer_state: "failed_terminal", ops_status: "needs_review" }, ["reconcile_provider", "escalate"]],
  ]) {
    assert.deepEqual(actions({ ...summary, fee_question: true }), [...want, "settle_fee"]);
    assert.deepEqual(actions({ ...summary, fee_question: false }), [...want, "resolve_ops"]);
  }
  assert.match(service, /settle_fee: "Settle fee question"/);
  assert.match(page, /fee_question === true \? \[\["To settle", "Mingla's fee only\. What the guest is owed stays open\."\]\]/);
  assert.match(page, /label === "To settle" \? "break-words" : "break-all"/, "a sentence breaks between words, an id anywhere");
  assert.equal(refundQueueErrorMessage(new Error("fee_question_open"), "action"), "Settle the question about Mingla's fee first. Refresh the queue and open this refund again.");
});
