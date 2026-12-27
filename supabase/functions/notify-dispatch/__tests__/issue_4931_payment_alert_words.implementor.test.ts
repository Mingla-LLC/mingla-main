// MINGLA-INVARIANT: I-4931-PAYMENT-CODE-HOLDS-NO-WORDS | issue #4931 | Payment code names what happened and hands over the details. The sentences of its alerts live in the words table, never beside the money.
// #4931: payouts, disputes, instalments, pay links, partner earnings, account problems and refund
// notices follow the words the team chose. Runs the real payment senders into the real notify-dispatch.
// FAILS-ON-REVERT: a sentence put back beside the money fails "no payment file holds words"; a sender
// that forgets its words fails "edited words reach the message".
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, calls, db, id, oldProvider, post, queued, reset, type Row, rpcs, SENDER, SERVICE, start, test } from "../../_shared/push/__tests__/issue_4931_inbox_harness.ts";
import { ALERT_WORDS } from "../../_shared/push/alerts.ts";
import { refundWords, stripePayoutFailedWords } from "../../_shared/push/moneyWords.ts";
import { say } from "../../_shared/push/words.ts";
import { notifyPaystackInstallmentFailure } from "../../_shared/installments/chargePaystackInstallment.ts";
import { sendInstallmentPayLink } from "../../_shared/installments/installmentPayLinks.ts";
import { renderCategoryMessage } from "../../_shared/notifyTemplates.ts";
import { handleChargeSucceeded } from "../../_shared/partnerSplits.ts";
import { handlePaystackDisputeEvent } from "../../_shared/paystackDisputeRouter.ts";
import { handlePaystackPartnerSplit } from "../../_shared/paystackPartnerSplits.ts";
import { sourceRefundNoticeCopy } from "../../_shared/sourceRefundNotifications.ts";
import { handleChargeDispute } from "../../_shared/stripeDisputeHandlers.ts";
import { dispatchNotification } from "../../_shared/stripeEdgeAuth.ts";
import { mapPayoutFailureCode, STRIPE_PAYOUT_FAILURE_MESSAGES } from "../../_shared/stripeKycRemediation.ts";
import { routeStripeEvent } from "../../_shared/stripeWebhookRouter.ts";
import { handlePayeePayoutSweep } from "../../payee-payout-sweep/index.ts";
import { handlePayoutReleaseSweep } from "../../payout-release-sweep/index.ts";

// deno-lint-ignore no-explicit-any
type Loose = any;
const WORDS = ALERT_WORDS as Loose;
const speak = say as (alert: string, outcome: string, details: Record<string, string>) => ReturnType<typeof say>;
await start("notify-dispatch", "brand-stripe-detach", "partner-stripe-detach");
const rows = () => db.notifications ?? [];
const down = () => new Response(JSON.stringify({ message: "down" }), { status: 500, headers: { "content-type": "application/json" } });
const client = createClient("https://db.example.test", SERVICE, { auth: { persistSession: false, autoRefreshToken: false } }) as Loose;

// ── Every payment sender, run for real ──────────────────────────────────────────────────────────
const [BRAND, EVENT, ORDER, PART] = [40, 41, 42, 43].map(id);
const event = (type: string, object: Row) => ({ id: "evt_1", type, account: "acct_1", data: { object } }) as Loose;
const stripeEvent = (type: string, object: Row) => () => routeStripeEvent(client, {} as Loose, event(type, object));
const request = () => new Request("https://sweep.example.test", { method: "POST", headers: { authorization: `Bearer ${SERVICE}` } });
const effects = { sendOpsAlertEmail: () => Promise.resolve({}), resolveBrandOwnerUserId: () => Promise.resolve(null), postAppsFlyerS2SEvent: () => Promise.resolve() } as Loose;
const failed = (outcome: Row) => () => notifyPaystackInstallmentFailure(client, PART, outcome, { dispatchBuyerEmail: () => Promise.resolve(true), sendBuyerPush: () => Promise.resolve(true) });
const link = (purpose: "pay" | "approve") => () => sendInstallmentPayLink(client, { installmentId: PART, purpose });
const sweep = (work: Row[], nudges: Row[]) => async () => {
  rpcs.payee_prepare_payout_sweep = () => work;
  rpcs.payee_record_payout_outcome = () => ({ outcome: "exhausted" });
  rpcs.payee_claim_account_nudges = () => nudges;
  const answer = await handlePayeePayoutSweep(request(), {
    supabaseUrl: () => "https://db.example.test", serviceRoleKey: () => SERVICE, createAdmin: createClient, notify: dispatchNotification,
    createStripe: () => ({ transfers: { create: () => Promise.reject(new Error("no")) } }),
  } as Loose);
  return await answer.json();
};
const release = async () => {
  for (const name of ["list_missing_payout_source_fees", "list_missing_stay_provider_fees", "claim_payout_release_alerts", "surface_payout_releases_waiting_for_bank", "claim_brand_payout_pause_notices",
    "claim_brand_payout_outcome_notices", "claim_reservation_slot_unavailable_alerts", "claim_brand_payout_late_notices"]) rpcs[name] = () => [];
  rpcs.run_payout_release_dark_sweep = rpcs.plan_pending_payout_partner_legs = () => ({});
  rpcs.authorize_stripe_payout_execution = () => true;
  rpcs.claim_stripe_payout_releases = () => [{ release_id: id(44), brand_id: BRAND, stripe_account_id: "acct_1", currency: "usd", net_release_cents: 5000, maturity_recredit_cents: 0, claim_id: id(45), attempt_count: 0 }];
  const env: Row = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE, PAYOUT_RELEASE_EXECUTE: "true" };
  const answer = await handlePayoutReleaseSweep(request(), {
    env: (key: string) => env[key], createAdmin: createClient, resolveProviderFee: () => Promise.reject(new Error("none")),
    createStripeReleaseClient: () => ({
      balance: { retrieve: () => Promise.resolve({ available: [{ currency: "usd", amount: 900000 }] }) },
      payouts: { create: () => Promise.reject(Object.assign(new Error("incomplete"), { type: "invalid_request_error" })) },
    }),
  } as Loose);
  return (await answer.json()).stripeExecution;
};
const [NEEDS_FIX, NUDGE] = [{ payout_id: id(46), payee_user_id: ANNA, rail: "stripe", currency: "USD", amount_minor: 900, account_ref: "acct", attempt: 3, provider_ref: null, transfer_group: "g", source_charge_id: null },
  (rail: string) => ({ payee_user_id: ANNA, rail, currency: "NGN", sent_count: 0 })];
const split = (title: string | null) => () => {
  db.events[0].title = title;
  return handleChargeSucceeded(client, { transfers: { create: () => Promise.resolve({ id: "tr_1" }) } } as Loose, event("charge.succeeded", {
    id: "ch_1", created: 1798000000, amount: 50000, currency: "gbp", application_fee: "fee_1", application_fee_amount: 5000, metadata: { mingla_order_id: ORDER },
  }));
};
const paystackSplit = () => handlePaystackPartnerSplit(client, { reference: "ref-1", orderId: ORDER, paidAtIso: "2026-12-25T09:00:00Z" }, {
  initiateTransfer: () => Promise.resolve({ status: "success", transfer_code: "TRF_1" }), notify: dispatchNotification,
} as Loose);
const dispute = (status: string) => () => handleChargeDispute(client, event("charge.dispute.created", { id: "dp_1", charge: "ch_1", amount: 5099, currency: "eur", status, evidence_details: { due_by: 1798300000 } }), effects);
const paystackDispute = () => handlePaystackDisputeEvent(client, "charge.dispute.create", { id: 7, transaction_reference: "ref-1", amount: 1234567, currency: "NGN" });
const [T, NGN] = ["Lagos by boat", "NGN\u00a012,345.67"];

/** [alert, outcome, its details, what happened] */
const SENT: [string, string, Record<string, string>, () => Promise<unknown>][] = [
  ["payee.payout_account_needs_attention", "details", {}, sweep([NEEDS_FIX], [])],
  ["payee.payout_account_needed", "bank", { currency: "NGN" }, sweep([], [NUDGE("stripe")])],
  ["payee.payout_account_needed", "nigeria", { currency: "NGN" }, sweep([], [NUDGE("paystack")])],
  ["business.account_status_changed", "paused", { brand: "Harmattan" }, () => {
    db.stripe_connect_accounts[0].charges_enabled = true;
    return stripeEvent("account.updated", { id: "acct_1", charges_enabled: false })();
  }],
  ["business.account_status_changed", "back", { brand: "Harmattan" }, stripeEvent("account.updated", { id: "acct_1", charges_enabled: true })],
  ["stripe.bank_verification_failed", "all", {}, stripeEvent("account.external_account.updated", { id: "ba_1", currency: "usd", status: "verification_failed" })],
  ["stripe.payout_failed", "no_account", {}, stripeEvent("payout.failed", { id: "po_1", failure_code: "no_account" })],
  ["stripe.payout_failed", "other", {}, stripeEvent("payout.failed", { id: "po_1" })],
  ["business.payout_paid", "stripe", { amount: "$50.99" }, stripeEvent("payout.paid", { id: "po_1", amount: 5099, currency: "usd" })],
  ["stripe.account_deauthorized", "all", {}, stripeEvent("account.application.deauthorized", { id: "ca_1" })],
  ["stripe.payout_release_blocked_kyc", "all", {}, release],
  ["stripe.detach_completed", "all", {}, () => post("brand-stripe-detach", { brand_id: BRAND })],
  ["stripe.partner_detach_completed", "all", {}, () => post("partner-stripe-detach", {})],
  ["business.dispute_opened", "stripe", { amount: "€50.99" }, dispute("under_review")],
  ["business.dispute_action_needed", "stripe", { amount: "€50.99", date: "Dec 26" }, dispute("needs_response")],
  ["business.dispute_opened", "paystack", { amount: "₦12,345.67" }, paystackDispute],
  ["business.dispute_action_needed", "paystack", { amount: "₦12,345.67" }, paystackDispute],
  ["business.installment_failed", "again", { amount: NGN, trip: T, "on date": "on 2026-12-28" }, failed({ outcome: "failed", next_retry_at: "2026-12-28T09:00:00Z" })],
  ["business.installment_failed", "again", { amount: NGN, trip: T, "on date": "" }, failed({ outcome: "failed" })],
  ["business.installment_failed", "moved", { amount: NGN, trip: T }, failed({ outcome: "failed", rolled_over: true })],
  ["business.installment_at_risk", "all", { guest: "Ada", trip: T }, failed({ outcome: "at_risk", retry_count: 3 })],
  ["business.partner_first_split", "event", { brand: "Harmattan", amount: "£5.00", event: T }, split(T)],
  ["business.partner_first_split", "plain", { brand: "Harmattan", amount: "£5.00" }, split(null)],
  ["business.partner_first_split", "event", { brand: "Harmattan", amount: "NGN\u00a05.00", event: T }, paystackSplit],
  ["installment_pay_link", "all", { event: T }, link("pay")],
  ["installment_approval_required", "all", { event: T }, link("approve")],
];
const REFUNDS = ["source_refund_buyer_state", "source_refund_brand_state"];

function world() {
  reset();
  db.brand_team_members = [{ brand_id: BRAND, user_id: ANNA, role: "brand_owner", accepted_at: "2026-01-01" }];
  db.brands = [{ id: BRAND, name: "Harmattan", payout_hold_cutover_at: null }];
  db.events = [{ id: EVENT, title: T }];
  db.orders = [{ id: ORDER, event_id: EVENT, currency: "NGN", stripe_charge_id: "ch_1", stripe_application_fee_amount_cents: 5000, events: { brand_id: BRAND } }];
  db.stripe_connect_accounts = [{ id: id(47), brand_id: BRAND, stripe_account_id: "acct_1", charges_enabled: false }];
  db.creator_accounts = [{ id: SENDER, partner_enabled: true }];
  db.partner_stripe_connect_accounts = [
    { id: id(48), account_id: SENDER, stripe_account_id: "acct_p" },
    { id: id(49), account_id: ANNA, stripe_account_id: "acct_a", charges_enabled: true, payouts_enabled: true, external_account_currencies: ["gbp"] },
  ];
  db.partner_paystack_accounts = [{ account_id: ANNA, recipient_code: "RCP_1" }];
  db.partner_brand_links = [{ partner_account_id: ANNA, brand_id: BRAND, first_split_at: new Date().toISOString() }];
  db.order_installments = [{
    id: PART, order_id: ORDER, ordinal: 2, currency: "NGN", buyer_total_cents: 1234567,
    orders: { id: ORDER, event_id: EVENT, buyer_user_id: ANNA, buyer_name: "Ada Obi", events: { id: EVENT, title: T, brand_id: BRAND, brands: { id: BRAND, name: "Harmattan" } } },
  }];
  rpcs.record_paystack_dispute_outcome = () => ({ matched: true, brand_id: BRAND, order_id: ORDER });
  rpcs.resolve_partner_for_brand_at_time = () => ANNA;
  rpcs.record_partner_split_attempt = rpcs.record_paystack_partner_split_attempt = () => ({ id: id(51), status: "pending", attempt_count: 0 });
  rpcs.issue_3645_issue_pay_link = () => ({ ok: true, link_id: id(52) });
  rpcs.biz_can_mutate_payouts_for_brand = () => true;
}
const of = (list: Row[], alert: string) => list.filter((m) => (m.type ?? m.kind ?? m.data?.type) === alert);
const bell = (alert: string, body: string) => alert === "installment_pay_link" ? body.replace("Tap to pay securely", "We sent you a link to pay") : body;

test("edited words reach the message of every payment alert, and the original words come back", async () => {
  for (const [alert, outcome, details, happen] of SENT) {
    const was = speak(alert, outcome, details), [, title, body] = WORDS[alert][outcome];
    for (const edited of [false, true]) {
      world();
      rpcs.push_alert_rule_v1 = (asked) => edited && asked.p_kind === alert && asked.p_outcome === outcome ? { on: true, title: "Edited", body: `Now: ${title} ${body}` } : { on: true };
      await happen();
      const row = of(rows(), alert), sent = queued.filter((q) => q.kind === alert || q.type === alert || q.data?.type === alert);
      assertEquals([row.length, sent.length], [1, 1], `${alert} ${outcome}: ${JSON.stringify([rows(), queued])}`);
      const want = edited ? ["Edited", `Now: ${was.title} ${was.body}`] : [was.title, was.body];
      assertEquals([sent[0].title, sent[0].body], want, `${alert} ${outcome} on the phone`);
      assertEquals([row[0].title, row[0].body], [want[0], bell(alert, want[1])], `${alert} ${outcome} in the bell`);
    }
  }
});

/** Skips the short waits between two tries. Nothing else here waits this long. */
async function quick<R>(run: () => Promise<R>): Promise<R> {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((f: () => void, ms = 0) => real(f, ms === 300 || ms === 1200 ? 0 : ms)) as typeof setTimeout;
  try {
    return await run();
  } finally {
    globalThis.setTimeout = real;
  }
}
test("settings that cannot be read: nothing goes out, it waits once, and the payment step ends the same way", async () => {
  for (const [alert, outcome, , happen] of SENT) {
    const steps = () => calls.filter((c) => !/^(push_|get_|can_send|is_admin)/.test(c.fn)).map((c) => [c.fn, Object.keys(c.args)]);
    world();
    const well = await happen(), wellSteps = steps();
    world();
    rpcs.push_alert_rule_v1 = down;
    const ill = await quick(happen);
    const same = (v: unknown) => JSON.stringify(v ?? null, (k, x) => k === "url" || k.endsWith("_at") ? "" : x);
    // The one difference: a pay link says its push has not gone yet.
    const link = alert === "installment_pay_link" || alert === "installment_approval_required";
    assertEquals(same(ill), same(link ? { ...well as Row, pushSent: false } : well), `${alert} ${outcome}`);
    assertEquals(steps(), wellSteps, `${alert} ${outcome}: the same steps in the same order`);
    assertEquals([rows().length, queued.length, oldProvider.length], [0, 0, 0], alert);
    const waiting = db.notification_outbox.map((o) => o.payload.legacy).filter((m) => m.type === alert);
    assertEquals([waiting.length, waiting[0].words.outcome], [1, outcome], `${alert} waits in the queue with its words`);
    assert(waiting[0].title.trim() && waiting[0].body.trim());
  }
});

// ── Pay links ───────────────────────────────────────────────────────────────────────────────────
const PAY_EDITS: [string, string][] = [
  ["{event} is nearly yours. Tap to pay.", `${T} is nearly yours. We sent you a link to pay.`],
  ["Tap here to pay for {event} now!", "We sent you a link to pay!"],
  ["Due soon: tap to pay the rest.", "Due soon: We sent you a link to pay."],
  ["Your payment for {event} is due.", `Your payment for ${T} is due.`],
  ["Pay for {event} here:", `Pay for ${T} with the link we sent you.`],
];
test("an edited pay link still opens the link from the phone, and the bell and the queue never hold it", async () => {
  for (const [edit, kept] of PAY_EDITS) {
    world();
    rpcs.push_alert_rule_v1 = () => ({ on: true, title: "Edited", body: edit });
    const sent = await link("pay")() as Row;
    assert(sent.pushSent && /\/pay\/[\w-]{43}$/.test(sent.url));
    assertEquals([queued[0].title, queued[0].body], ["Edited", edit.replace("{event}", T)]);
    assert(JSON.stringify(queued[0]).includes(sent.url), "the push opens the link");
    assertEquals([rows()[0].title, rows()[0].body], ["Edited", kept]);
    assert(!JSON.stringify(rows()).includes("/pay/"));

    world();
    rpcs.push_alert_rule_v1 = down;
    const late = await quick(link("pay")) as Row;
    const stored = JSON.stringify(db.notification_outbox);
    assert(!stored.includes(late.url) && !stored.includes("/pay/") && !stored.includes("@"));
    rpcs.push_alert_rule_v1 = () => ({ on: true, title: "Edited", body: edit });
    await post("notify-dispatch", { ...db.notification_outbox[0].payload.legacy, queued_at: "2026-12-24T06:00:00.000Z" });
    assertEquals([queued[0].body, rows()[0].body], [kept, kept], "from the queue there is no link to tap for");
    assert(!JSON.stringify([queued, rows()]).includes("/pay/"));
  }
});

// ── Refund notices ──────────────────────────────────────────────────────────────────────────────
const SOURCES = ["Venue reservation", "Stay reservation", "RSVP contribution", "Venue order", "Event ticket payment"];
function* everyRefund() {
  for (const state of ["queued", "provider_pending", "needs_attention", "processed", "failed_retryable", "failed_terminal"]) {
    for (const sourceType of ["ticket_checkout_session", "venue_menu_order", "reservation"]) {
      for (const refundKind of ["late_payment_no_value", null]) {
        for (const noticeCode of ["sale_unavailable", null]) {
          for (const fullRefund of [true, false]) {
            for (const amountLabel of ["$50.99", "₦12,345.67", "¥5,400", "$1 {source}: $&"]) {
              for (const sourceLabel of SOURCES) yield { state, sourceType, refundKind, noticeCode, fullRefund, amountLabel, sourceLabel };
            }
          }
        }
      }
    }
  }
}
// deno-lint-ignore require-await
test("every refund sentence is known by an exact match, and nothing else is", async () => {
  const found = new Set<string>();
  for (const input of everyRefund()) {
    const copy = sourceRefundNoticeCopy(input);
    for (const [kind, message] of [[REFUNDS[0], copy.buyer], [REFUNDS[1], copy.brand]]) {
      const words = refundWords(kind as Loose, message, input.amountLabel);
      assert(words, `${kind}: ${message}`);
      assertEquals(speak(kind, words.outcome, words.details).body, message);
      found.add(`${kind}/${words.outcome}`);
      for (const other of [`${message} `, message.slice(1), "", `x${message}`]) {
        const near = refundWords(kind as Loose, other, input.amountLabel);
        assert(!near || speak(kind, near.outcome, near.details).body === other);
      }
      assertEquals(refundWords(kind as Loose, message, "$9,999"), null, "another amount");
    }
  }
  for (const kind of REFUNDS) {
    for (const [outcome, words] of Object.entries(WORDS[kind])) if (Array.isArray(words)) assert(found.has(`${kind}/${outcome}`), `${kind}/${outcome} is a sentence the refund code writes`);
  }
});

test("a refund notice follows an edit; one we cannot match goes out as written; its email and text never change", async () => {
  const copy = sourceRefundNoticeCopy({ state: "processed", amountLabel: "$50.99", sourceLabel: SOURCES[4] });
  for (const [kind, written, edit, want] of [
    [REFUNDS[0], copy.buyer, "{amount} is back with you.", "$50.99 is back with you."],
    [REFUNDS[1], copy.brand, "{amount} went back ({source}).", "$50.99 went back (Event ticket payment)."],
  ]) {
    for (const [message, edited, body] of [[written, false, written], [written, true, want], ["Ask us about it.", true, "Ask us about it."]] as [string, boolean, string][]) {
      reset();
      db.notification_categories = [{ key: kind, active: true, default_channels: ["inapp", "push"] }];
      rpcs.push_alert_rule_v1 = (asked) => edited && asked.p_outcome === "done" ? { on: true, title: "Refund", body: edit } : { on: true };
      const payload = { message, amount: "$50.99", state: "processed", source_refund_id: id(60), operation_id: id(60) };
      // The bell and the push are two deliveries of one notice. The push also carries a private address.
      for (const channel of ["inapp", "push"]) {
        await post("notify-dispatch", {
          contract_version: 9, category_key: kind, user_id: ANNA, requested_channel: channel, delivery_id: id(80), delivery_claim_id: id(81), payload,
          idempotency_key: `refund:1:${channel}:${ANNA}`, attention_url: "https://host.usemingla.com/refund#attentionToken=secret",
        });
      }
      assertEquals([rows().length, rows()[0].body, queued.length, queued[0].body.split("\n")[0]], [1, body, 1, body], kind);
      assert(!JSON.stringify(rows()).includes("attentionToken"));
      const { email, sms } = renderCategoryMessage(kind, payload);
      assert(email!.body.startsWith(message) && sms!.startsWith(message));
    }
  }
});

// deno-lint-ignore require-await
test("a failed payout says for each reason what the payment record says", async () => {
  assertEquals(Object.keys(WORDS["stripe.payout_failed"]).sort(), [...Object.keys(STRIPE_PAYOUT_FAILURE_MESSAGES), "other"].sort());
  for (const code of [...Object.keys(STRIPE_PAYOUT_FAILURE_MESSAGES), "unknown", "", "bank_account_unverified"]) assertEquals(stripePayoutFailedWords(code).body, mapPayoutFailureCode(code), code);
});

// ── The guard ───────────────────────────────────────────────────────────────────────────────────
const PAYMENT_FILES = [
  "payee-payout-sweep/index.ts", "payout-release-sweep/index.ts", "brand-stripe-detach/index.ts", "partner-stripe-detach/index.ts", "_shared/stripeWebhookRouter.ts", "_shared/paystackDisputeRouter.ts",
  "_shared/stripeDisputeHandlers.ts", "_shared/partnerSplits.ts", "_shared/paystackPartnerSplits.ts", "_shared/installments/chargePaystackInstallment.ts", "_shared/installments/installmentPayLinks.ts",
];
test("no payment file holds words of its own for an alert", async () => {
  const alerts = [...new Set(SENT.map(([alert]) => alert))], found = new Set<string>();
  for (const file of PAYMENT_FILES) {
    const code = (await Deno.readTextFile(new URL(`../../${file}`, import.meta.url))).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    // From naming the alert to its data, or to the end of the call, there is a call that says it, and no text.
    for (const [call] of code.matchAll(/\btype: (?:(?!\btype: )[\s\S])*?(?:\bdata:|\}\);)/g)) {
      const named = alerts.filter((alert) => call.includes(`"${alert}"`));
      // Only what is sent: not the list of kinds a function takes.
      if (!named.length || /" \| "/.test(call)) continue;
      named.forEach((alert) => found.add(alert));
      assert(/\b(say|stripePayoutFailedWords)\(/.test(call), `${file}: ${named} says its words\n${call}`);
      assert(!/\b(title|body)\b\s*[:,]/.test(call), `${file}: ${named} has text of its own\n${call}`);
    }
    for (const alert of alerts) {
      for (const words of Object.values(WORDS[alert]).filter(Array.isArray) as string[][]) {
        for (const text of words.slice(1).flatMap((t) => t.split(/\{[^}]+\}/)).map((t) => t.trim()).filter((t) => t.length > 15)) assert(!code.includes(text), `${file} holds "${text}"`);
      }
    }
  }
  assertEquals(alerts.filter((alert) => !found.has(alert)), [], "each alert was found where it is sent");
});
