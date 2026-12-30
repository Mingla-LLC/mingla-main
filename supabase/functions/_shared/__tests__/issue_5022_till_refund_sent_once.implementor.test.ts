// #5022 (I-5022-REFUND-SENT-ONCE): a venue order's card refund at the provider.
// The real runner and webhook routers, with a stand-in for the provider's own
// HTTP answers and for the database functions (proved in the SQL suites).
// MINGLA-INVARIANT: I-5022-REFUND-SENT-ONCE | issue #5022 | A venue order's card refund pays the guest once: before any second try the provider is asked what it already did, and a refund that it holds, or that is no longer owed, is never sent again
// MINGLA-INVARIANT: I-5022-FEE-NEVER-HOLDS-THE-GUEST | issue #5022 | What became of Mingla's fee on an order's other refunds is only asked about once this guest's refund is paid; it never delays, blocks or fails it
// MINGLA-INVARIANT: I-5022-FEE-SHARES-NEVER-WAIT | issue #5022 | A share of Mingla's fee never waits for another refund's share: each is told apart at Stripe by the refund it was asked for, so once Stripe answers, the sweep alone finishes every one
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { checkRefundFee, refundFeeUnanswered, runSourceRefundOperation, type SourceRefundOperation } from "../sourceRefundControlPlane.ts";
import { enqueueSourceRefundNotifications } from "../sourceRefundNotifications.ts";
import { checkSourceRefund, recordSourceRefundNews, type RefundNews } from "../sourceRefundProvider.ts";
import { routeStripeEvent } from "../stripeWebhookRouter.ts";
import { handlePaystackRefundEvent } from "../paystackRefundRouter.ts";
import { stoppedCardRefund } from "../venueTillRefund.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const ID = "50220000-0000-4000-8000-00000000a001";
const ACCOUNT = "acct_t5022";

/** The provider: its refunds, how it answers the next request, and every request for money. */
type Provider = {
  refunds: Any[];
  answer: "succeeded" | "pending" | "refuse" | "down";
  feeAmount: number;
  /** The refunds of the fee at Stripe, and its total when that says something else. */
  feeRows: Any[];
  feeTotal?: number;
  /** No answer to anything about the fee, only to a request, or one that was done all the same. */
  feeMode?: "down" | "postdown" | "lost";
  /** The refund whose share Stripe refuses, or does without an answer. */
  feeRefuses?: string;
  feeLoses?: string;
  asked: string[];
  mails: string[];
  mailText: string;
  /** What a waiting refund turned into just before it was called off. */
  late?: string;
  /** Calling it off is not answered; "all": nor is any question about it. */
  cancelMode?: "lost" | "all";
};

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Exactly these settings, whatever another file of the same run left behind; the answer puts everything back. */
function onlyEnv(env: Record<string, string>): () => void {
  const before = Deno.env.toObject();
  const put = (all: Record<string, string>) => {
    for (const k of Object.keys(Deno.env.toObject())) if (!(k in all)) Deno.env.delete(k);
    for (const [k, v] of Object.entries(all)) Deno.env.set(k, v);
  };
  put(env);
  return () => put(before);
}

async function withProvider<T>(over: Partial<Provider>, run: (p: Provider) => Promise<T>): Promise<T> {
  const p: Provider = { refunds: [], answer: "succeeded", feeAmount: 19, feeRows: [], asked: [], mails: [], mailText: "", ...over };
  const restore = onlyEnv({
    SOURCE_REFUNDS_POST_DISABLED: "false",
    MINGLA_STRIPE_MODE: "test",
    PAYSTACK_MODE: "test",
    STRIPE_RAK_TICKET_REFUND_TEST: "rk_test_stand_in",
    PAYSTACK_SECRET_KEY_TEST: "sk_test_stand_in",
    API_HEALTH_ALERT_EMAILS: "ops@example.test",
    RESEND_API_KEY: "stand_in",
    MINGLA_FOOTER_ADDRESS: "Mingla",
    MINGLA_LOGO_URL: "https://example.test/logo.png",
  });
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Any, init?: Any) => {
    const req = new Request(input, init);
    const { hostname, pathname } = new URL(req.url);
    const post = req.method === "POST";
    if (hostname === "api.resend.com") {
      p.mails.push(req.headers.get("idempotency-key") ?? "");
      p.mailText += String((await req.json()).text);
      return reply({ id: "m" });
    }
    if (p.answer === "down") return reply({ status: false, message: "away", error: { type: "api_error", message: "away" } }, 503);
    if (hostname === "api.paystack.co") {
      if (pathname.startsWith("/transaction/verify/")) return reply({ status: true, data: { id: 71, reference: "ref_1", status: "success", currency: "NGN", amount: 500000 } });
      const one = pathname.match(/^\/refund\/(\d+)$/);
      if (!post) return reply({ status: true, data: one ? p.refunds.find((r) => String(r.id) === one[1]) : p.refunds });
      const body = await req.json();
      p.asked.push(`refund ${body.merchant_note}`);
      if (p.answer === "refuse") return reply({ status: false, message: "Your balance is not enough" }, 400);
      const row = { id: 900 + p.refunds.length, status: p.answer === "pending" ? "pending" : "processed", amount: body.amount, currency: "NGN", merchant_note: body.merchant_note, transaction: { id: 71, reference: "ref_1" } };
      p.refunds.push(row);
      return reply({ status: true, data: row });
    }
    const away = () => new Response(JSON.stringify({ error: { type: "api_error", message: "away" } }), { status: 503, headers: { "content-type": "application/json", "stripe-should-retry": "false" } });
    if (pathname.startsWith("/v1/application_fees/") && (p.feeMode === "down" || (p.feeMode === "postdown" && post))) return away();
    if (pathname.startsWith("/v1/payment_intents/")) return reply({ id: "pi_1", latest_charge: "ch_t5022fee" });
    if (pathname.startsWith("/v1/charges/")) return reply({ id: "ch_t5022fee", amount: 900, currency: "usd", application_fee: "fee_1" });
    if (pathname === "/v1/application_fees/fee_1") return reply({ id: "fee_1", account: ACCOUNT, charge: "ch_t5022fee", amount: p.feeAmount, amount_refunded: p.feeTotal ?? p.feeRows.reduce((sum, row) => sum + row.amount, 0), currency: "usd" });
    if (pathname === "/v1/application_fees/fee_1/refunds") {
      if (!post) return reply({ data: p.feeRows, has_more: false });
      const form = new URLSearchParams(await req.text());
      p.asked.push(`fee ${form.get("amount")}`);
      const of = form.get("metadata[source_refund_id]")!;
      const id = `fr_${req.headers.get("idempotency-key")}`;
      if (p.feeRefuses === of) return reply({ error: { type: "invalid_request_error", message: "no" } }, 400);
      if (!p.feeRows.some((row) => row.id === id)) p.feeRows.push({ id, amount: Number(form.get("amount")), metadata: { source_refund_id: of } });
      return p.feeMode === "lost" || p.feeLoses === of ? away() : reply(p.feeRows.find((row) => row.id === id));
    }
    const cancel = pathname.match(/^\/v1\/refunds\/(\w+)\/cancel$/);
    if (cancel) {
      p.asked.push(`cancel ${cancel[1]}`);
      if (p.cancelMode) return away();
      const row = p.refunds.find((r) => r.id === cancel[1]);
      if (p.late) row.status = p.late;
      if (row.status !== "requires_action") return reply({ error: { type: "invalid_request_error", message: "no" } }, 400);
      row.status = "canceled";
      return reply(row);
    }
    if (pathname.startsWith("/v1/refunds/") && p.cancelMode === "all" && p.asked.length > 0) return away();
    if (pathname.startsWith("/v1/refunds/")) return reply(p.refunds.find((r) => pathname.endsWith(r.id)));
    if (pathname === "/v1/refunds" && !post) return reply({ data: p.refunds, has_more: false });
    if (pathname === "/v1/refunds") {
      const form = new URLSearchParams(await req.text());
      p.asked.push(`refund ${form.get("metadata[attempt_no]")}`);
      if (p.answer === "refuse") return reply({ error: { type: "invalid_request_error", code: "balance_insufficient", message: "no" } }, 400);
      // As Stripe answers once a refund that it made of the charge has failed, whatever the amount: no code, only words.
      if (p.refunds.some((r) => r.status === "failed")) return reply({ error: { type: "invalid_request_error", message: "A previous attempt to refund charge ch_t5022fee to card card_1 failed" } }, 400);
      const row = { id: `re_${p.refunds.length + 1}`, amount: Number(form.get("amount")), status: p.answer, metadata: { source_refund_id: ID, attempt_no: form.get("metadata[attempt_no]") } };
      p.refunds.push(row);
      return reply(row);
    }
    throw new Error(`unexpected request ${req.method} ${req.url}`);
  }) as typeof fetch;
  try {
    return await run(p);
  } finally {
    globalThis.fetch = real;
    restore();
  }
}

// The news disagrees with what is recorded: nothing is written until the provider was asked.
const CONFIRM = { confirm_needed: true };
type Db = { outside: Any[]; asksFirst: boolean[]; news: RefundNews[]; due: Any[]; flagged: string[]; ended: number[]; client: Any };
function database(options: {
  firstRun?: boolean;
  attempt?: number;
  operationId?: string | null;
  /** Whether the wait for the guest's bank details is over. */
  waitOver?: boolean;
  /** Whether a dashboard refund's payment is a phone order's. */
  phoneOrder?: boolean;
  /** How the database answers news, in order; then as recorded. */
  answers?: Any[];
  /** A new try: whether it is still owed. */
  stillDue?: boolean;
  /** Stripe takes no more refunds of the payment. */
  cardClosed?: boolean;
  retries?: { count: number; since: string };
  rows?: Record<string, Any[]>;
  /** The share of the fee once the guest is paid; null: it cannot be read. */
  share?: number | null;
  /** Somebody was told already that the fee of this one differs. */
  feeReviewOpen?: boolean;
  /** What Mingla has written down of the fee that went back with refunds that came back. */
  feeBack?: { late: boolean; fee: string; shares: Record<string, { minor: number; done: boolean }> };
} = {}): Db {
  const db: Db = { outside: [], asksFirst: [], news: [], due: [], flagged: [], ended: [], client: null };
  const answers = [...(options.answers ?? [])];
  const table = (name: string) => {
    let retries = false;
    let id = "";
    const all = options.rows?.[name] ?? [];
    const list = () =>
      name === "source_refund_events" && retries && options.retries
        ? { data: [{ created_at: options.retries.since }], count: options.retries.count, error: null }
        : { data: all, count: all.length, error: null };
    const b: Any = {
      eq: (c: string, v: unknown) => ((retries = retries || v === "retry_scheduled"), c === "id" && (id = String(v)), b),
      then: (done: Any, no: Any) => Promise.resolve(list()).then(done, no),
      maybeSingle: () => Promise.resolve({ data: all[0] ?? null, error: null }),
      // Its share of the fee, as it was settled when the guest was paid.
      single: () => Promise.resolve(options.share === null ? { data: null, error: { message: "away" } }
        : { data: { fee_reversal_required_cents: options.share ?? SHARES.get(id), fee_state: options.share === 0 ? "not_required" : "queued" }, error: null }),
    };
    for (const m of ["select", "not", "in", "like", "gte", "order", "limit", "insert", "upsert", "update"]) b[m] = () => b;
    return b;
  };
  db.client = {
    from: table,
    rpc: (name: string, args: Any) => {
      const done = (data: unknown) => Promise.resolve({ data, error: null });
      if (name === "ensure_source_refund_attempt") {
        const n = args.p_leg_type === "buyer_refund" ? options.attempt ?? 1 : 1;
        return done({
          attempt_no: n,
          idempotency_key: `${args.p_leg_type}:${n}`,
          merchant_note: `mingla_source_refund:${ID}:${n}`,
          provider_operation_id: args.p_leg_type === "buyer_refund" ? options.operationId ?? null : null,
          first_run: options.firstRun ?? true,
          ask_first: args.p_leg_type === "buyer_refund" && options.stillDue !== undefined,
          card_closed: args.p_leg_type === "buyer_refund" && options.cardClosed === true,
        });
      }
      if (name === "issue_5022_order_fee_returned") return done(options.feeBack ?? null);
      if (name === "issue_5022_refund_still_due") {
        db.due.push(args.p_rows.map((row: Any) => `${row.id} ${row.amount} ${row.state}`));
        return done(options.stillDue);
      }
      if (name === "issue_5022_order_outside_refund") {
        db.outside.push([args.p_provider, args.p_payment_reference, args.p_provider_refund_id, args.p_amount_minor, args.p_failed, args.p_read]);
        // As the database answers: news that counts as money back is asked about first.
        return done(options.phoneOrder !== true ? "not_an_order" : args.p_failed || args.p_read ? "noted" : "ask");
      }
      if (name === "issue_3645_reconcile_paystack_dashboard_refund") return done({ status: "unmatched" });
      if (name === "record_source_refund_provider_event" || name === "issue_5022_record_refund_news") {
        db.asksFirst.push(name === "issue_5022_record_refund_news");
        db.news.push(args);
        const answer = answers.shift() ?? { buyer_state: args.p_next_state };
        return answer.refused ? Promise.resolve({ data: null, error: { code: "PT409", message: answer.refused } }) : done(answer);
      }
      if (name === "issue_3645_flag_source_refund_stopped") {
        db.flagged.push(args.p_safe_reason_code);
        return done(true);
      }
      if (name === "issue_5022_refund_fee_compared") {
        if (!args.p_matches) db.flagged.push("application_fee_returned_differs");
        return done(!args.p_matches && options.feeReviewOpen !== true);
      }
      if (name === "issue_5022_refund_attention_end") {
        db.ended.push(args.p_generation);
        return done(options.waitOver === true);
      }
      return done(true);
    },
  };
  return db;
}

/** The share each refund was made with; it stays so unless a test says otherwise (share). */
const SHARES = new Map<string, number>();
const refund = (over: Partial<SourceRefundOperation> = {}): SourceRefundOperation => (SHARES.set(over.id ?? ID, over.fee_reversal_required_cents ?? 19), {
  id: ID, source_type: "venue_menu_order", source_id: "o", subject_id: "o", brand_id: "b", provider: "stripe",
  currency: "USD", original_charge_cents: 900, original_application_fee_cents: 19, buyer_refund_requested_cents: 900,
  fee_reversal_required_cents: 19, buyer_state: "queued", fee_state: "queued", active_buyer_attempt_no: 0,
  active_fee_attempt_no: 0, provider_payment_reference: "pi_1", refund_kind: "venue_till_refund",
  provider_account_reference: ACCOUNT, stripe_application_fee_id: null, provider_refund_id: null, ...over,
});
const naira = (over: Partial<SourceRefundOperation> = {}) =>
  refund({ provider: "paystack", currency: "NGN", original_charge_cents: 500000, buyer_refund_requested_cents: 500000, original_application_fee_cents: 10000, fee_reversal_required_cents: 10000, provider_payment_reference: "ref_1", provider_account_reference: null, ...over });
const told = (db: Db) => db.news.map((n) => `${n.p_leg_type === "buyer_refund" ? "guest" : "fee"} ${n.p_attempt_no} ${n.p_next_state} ${n.p_safe_reason_code}`);

Deno.test("#5022 the guest is refunded first, then Mingla's whole fee", async () => {
  await withProvider({}, async (p) => {
    const db = database();
    await runSourceRefundOperation(db.client, refund());
    assertEquals(p.asked, ["refund 1", "fee 19"]);
    assertEquals(told(db), ["guest 1 processed stripe_verified_refund", "fee 1 processed stripe_verified_application_fee_refund"]);
  });
  await withProvider({ answer: "pending" }, async (p) => {
    await runSourceRefundOperation(database().client, refund());
    assertEquals(p.asked, ["refund 1"], "the fee waits until the guest is paid");
  });
});

Deno.test("#5022 a fee the provider does not confirm stops the refund where people see it, and nothing is sent", async () => {
  await withProvider({ feeAmount: 14 }, async (p) => {
    const db = database();
    await runSourceRefundOperation(db.client, refund());
    assertEquals([p.asked, p.mails.length], [[], 1]);
    assertEquals(db.flagged, ["application_fee_identity_unproven"]);
    assertEquals(told(db), ["guest 1 failed_terminal application_fee_identity_unproven"]);
  });
  // An answer that was lost comes first: that refund may be paying the guest.
  const row = { id: "re_1", amount: 900, status: "pending", metadata: { source_refund_id: ID, attempt_no: "1" } };
  await withProvider({ feeAmount: 14, refunds: [row] }, async (p) => {
    const db = database({ firstRun: false });
    await runSourceRefundOperation(db.client, refund());
    assertEquals([p.asked, db.flagged], [[], []]);
    assertEquals(told(db), ["guest 1 provider_pending stripe_verified_refund"]);
  });
});

const OLDER = "50220000-0000-4000-8000-00000000a000";
const older = (amount: number, id = OLDER) => ({ id: `fr_${id}`, amount, metadata: { source_refund_id: id } });
Deno.test("#5022 (I-5022-FEE-GOES-BACK-ONCE) after a refund that came back only the rest of the fee is asked for, and only if Stripe says what Mingla has written down", async () => {
  const rest = refund({ refund_kind: "venue_order_venue_approved", fee_reversal_required_cents: 13, application_fee_already_reversed_cents: 6 });
  const wrote = (minor: number, done = true, late = false) => ({ late, fee: "fee_1", shares: { [OLDER]: { minor, done } } });
  const runs: [string, SourceRefundOperation, Any[], number | undefined, Any, boolean][] = [
    ["6 of 19 went back, and both say so", rest, [older(6)], undefined, wrote(6), true],
    ["another refund's share was asked for, and is not there yet", rest, [], undefined, wrote(6, false), true],
    ["another refund's share is there, and not written down yet", rest, [older(6)], undefined, wrote(6, false), true],
    ["this one's own share arrived while it looked", rest, [older(6), older(13, rest.id)], undefined, wrote(6), true],
    ["its own share is there with another amount", rest, [older(6), older(12, rest.id)], undefined, wrote(6), false],
    ["Stripe took the 6 again when the refund came back", rest, [older(6)], 0, wrote(6), false],
    ["the 6 is not there at all", rest, [], undefined, wrote(6), false],
    ["Stripe returned more than is written down", rest, [older(6)], 19, wrote(6), false],
    ["another amount went back with it", rest, [older(7)], undefined, wrote(6), false],
    ["it went back twice", rest, [older(6), older(6)], undefined, wrote(6), false],
    ["nothing is written down, and Stripe returned some", refund({ refund_kind: "venue_order_venue_approved" }), [older(6)], undefined, { late: false, fee: "fee_1", shares: {} }, false],
    ["it was written down too late to be counted", rest, [older(6)], undefined, wrote(6, true, true), false],
  ];
  for (const [what, operation, feeRows, feeTotal, feeBack, same] of runs) {
    await withProvider({ feeRows, feeTotal }, async (p) => {
      const db = database({ feeBack, share: operation.fee_reversal_required_cents });
      await runSourceRefundOperation(db.client, operation);
      assertEquals([p.asked, db.flagged, p.mails.length], [["refund null", ...(same ? [`fee ${operation.fee_reversal_required_cents}`] : [])], same ? [] : ["application_fee_returned_differs"], same ? 0 : 1], what);
      assertEquals(told(db)[0], "guest 1 processed stripe_verified_refund", `${what}: the guest is refunded all the same`);
    });
  }
});

Deno.test("#5022 (I-5022-FEE-GOES-BACK-ONCE) a share asked for before is not sent again when a person returned it at Stripe", async () => {
  const paid = refund({ refund_kind: "venue_order_venue_approved", buyer_state: "processed", fee_reversal_required_cents: 13 });
  const hand = (amount: number, n = 1) => ({ id: `fr_hand${n}`, amount, metadata: {} });
  const wrote = (done: boolean) => ({ late: false, fee: "fee_1", shares: { [OLDER]: { minor: 6, done } } });
  const forOlder = { source_refund_attempts: [{ refund_id: OLDER, provider_operation_id: "fr_hand1" }] };
  const runs: [string, Any[], Parameters<typeof database>[0], "written" | "sent" | "a person looks"][] = [
    ["exactly this share is back: written down", [hand(13)], {}, "written"],
    ["nothing is back", [], {}, "sent"],
    ["another amount is back", [hand(6)], {}, "a person looks"],
    ["twice", [hand(13), hand(13, 2)], {}, "a person looks"],
    ["what is back was written down for another refund", [hand(13)], { rows: forOlder }, "sent"],
    ["the other refund's share is there too", [older(6), hand(13)], { feeBack: wrote(true) }, "written"],
    ["the other refund's was by hand as well, and written down", [hand(6), hand(13, 2)], { feeBack: wrote(true), rows: forOlder }, "written"],
    ["the other refund's share is missing", [hand(13)], { feeBack: wrote(true) }, "a person looks"],
  ];
  for (const [what, feeRows, options, want] of runs) {
    await withProvider({ feeRows }, async (p) => {
      const db = database({ firstRun: false, ...options });
      await runSourceRefundOperation(db.client, paid);
      assertEquals([p.asked, db.flagged, p.mails.length, told(db)], want === "a person looks"
        ? [[], ["application_fee_returned_differs"], 1, told(db)]
        : [want === "sent" ? ["fee 13"] : [], [], 0, ["fee 1 processed stripe_verified_application_fee_refund"]], what);
    });
  }
});

Deno.test("#5022 (I-5022-FEE-NEVER-HOLDS-THE-GUEST) a refund that needs no fee is sent without a word about it; the sweep compares once the guest is paid", async () => {
  const none = (over = {}) => refund({ fee_reversal_required_cents: 0, fee_state: "not_required", ...over });
  await withProvider({ feeRows: [older(19)], feeMode: "down" }, async (p) => {
    const db = database({ feeBack: { late: false, fee: "fee_1", shares: { [OLDER]: { minor: 19, done: false } } } });
    await runSourceRefundOperation(db.client, none({ application_fee_already_reversed_cents: 19 }));
    assertEquals([p.asked, told(db), db.flagged], [["refund 1"], ["guest 1 processed stripe_verified_refund"], []]);
  });
  const paid = { ...none({ buyer_state: "processed" }), provider_check_due_at: "2026-12-29T10:00:00Z" } as Any;
  // [Stripe's total, whether it is as written down]. Mingla counted nothing for this one: an item after the whole order came back.
  for (const [feeTotal, same] of [[undefined, true], [0, false], [18, false]] as [number | undefined, boolean][]) {
    await withProvider({ feeRows: [older(19)], feeTotal }, async (p) => {
      const db = database({ feeBack: { late: false, fee: "fee_1", shares: { [OLDER]: { minor: 19, done: true } } } });
      await checkRefundFee(db.client, paid);
      assertEquals([p.asked, db.flagged, p.mails.length], [[], same ? [] : ["application_fee_returned_differs"], same ? 0 : 1]);
      // A person who settles the fee must know that the guest's money is another matter.
      if (!same) assert(p.mailText.includes("This is only about Mingla's fee. The guest may still be owed money: check the order, and sort that separately."));
    });
  }
  await withProvider({ feeRows: [older(19)], feeTotal: 0 }, async (p) => {
    await checkRefundFee(database({ feeReviewOpen: true, feeBack: { late: false, fee: "fee_1", shares: { [OLDER]: { minor: 19, done: true } } } }).client, paid);
    assertEquals(p.mails.length, 0, "nobody is told twice");
  });
  const sweep = await Deno.readTextFile(new URL("../../source-refund-sweep/index.ts", import.meta.url));
  assert(/if \(await checkSourceRefund\(client, refund\)\) \{\s+await checkRefundFee\(client, refund\);\s+await client\.rpc\("issue_5022_refund_checked"/.test(sweep), "the sweep compares before it calls a refund checked");
  // Stripe does not answer: the question stays open.
  await withProvider({ feeRows: [older(19)], feeMode: "down" }, async () => {
    const db = database({ feeBack: { late: false, fee: "fee_1", shares: { [OLDER]: { minor: 19, done: true } } } });
    await assertRejects(() => checkRefundFee(db.client, paid));
    assertEquals(db.flagged, []);
  });
});

Deno.test("#5022 (I-5022-FEE-GOES-BACK-ONCE) a share whose answer never came is written down after the refund came back, if Stripe returned it", async () => {
  const back = (fee_state: string) => ({ ...refund({ buyer_state: "failed_terminal", fee_state } as Any), active_fee_attempt_no: 1, stripe_application_fee_id: "fee_1", provider_check_due_at: "2026-12-29T10:00:00Z" }) as Any;
  const row = back("queued");
  const runs: [string, Any, Any[], string[]][] = [
    ["Stripe returned it", row, [older(6), older(row.fee_reversal_required_cents, row.id)], [`fee 1 processed stripe_verified_application_fee_refund`]],
    ["Stripe did not", row, [older(6)], []],
    ["it was written down already", back("processed"), [older(19, row.id)], []],
  ];
  for (const [what, came, feeRows, want] of runs) {
    await withProvider({ feeRows }, async (p) => {
      const db = database();
      await checkRefundFee(db.client, came);
      assertEquals([told(db), p.asked, db.flagged], [want, [], []], what);
    });
  }
  await withProvider({ feeRows: [], feeMode: "down" }, async () => {
    await assertRejects(() => checkRefundFee(database().client, row));
  });
});

Deno.test("#5022 (I-5022-FEE-ANSWER-IS-FOUND) a look that fails ends after a day with one message to Mingla's team, and says nothing before", async () => {
  const came = { ...refund({ buyer_state: "failed_terminal", fee_state: "queued" } as Any), provider_check_due_at: "2026-12-29T10:00:00Z" } as Any;
  for (const [row, over, mails, asked] of [[came, true, 1, 1], [came, false, 0, 1], [{ ...came, buyer_state: "processed" }, true, 0, 0], [{ ...came, provider: "paystack" }, true, 0, 0]] as [Any, boolean, number, number][]) {
    await withProvider({}, async (p) => {
      const calls: Any[] = [];
      await refundFeeUnanswered({ rpc: (name: string, args: Any) => (calls.push([name, args]), Promise.resolve({ data: over, error: null })) } as Any, row);
      if (mails) assert(p.mailText.includes("The guest may still be owed money"), "the message says so");
      assertEquals([p.mails.length, calls], [mails, asked ? [["issue_5022_refund_fee_unanswered", { p_refund_id: ID, p_due_at: came.provider_check_due_at }]] : []]);
    });
  }
  const sweep = await Deno.readTextFile(new URL("../../source-refund-sweep/index.ts", import.meta.url));
  assert(/source_refund_check_failed[\s\S]{0,200}await refundFeeUnanswered\(client, refund\);/.test(sweep), "the sweep counts a look that failed");
});

Deno.test("#5022 (I-5022-FEE-SHARES-NEVER-WAIT) once Stripe answers, sweeps alone finish every share of an order, each once", async () => {
  type Share = SourceRefundOperation & { asked: boolean };
  // One refund came back with 5 of the fee. Each other guest is paid; their shares are 4, 3, 2 and 1.
  const world = (count: number) => {
    const shares: Share[] = [4, 3, 2, 1].slice(0, count).map((minor, n) =>
      ({ ...refund({ id: `50220000-0000-4000-8000-00000000b00${n}`, refund_kind: `venue_order_line_refund_${n + 2}`, buyer_state: "processed", fee_reversal_required_cents: minor }), asked: false }));
    const state = { shares, crash: false, flagged: [] as string[] };
    const client = (id: string) => ({
      from: database().client.from,
      rpc: (name: string, args: Any) => {
        const me = shares.find((s) => s.id === id)!;
        const done = (data: unknown) => Promise.resolve({ data, error: null });
        if (name === "ensure_source_refund_attempt") {
          const first = !me.asked;
          me.asked = true;
          return done({ attempt_no: 1, idempotency_key: `fee:${id}`, provider_operation_id: null, first_run: first });
        }
        if (name === "issue_5022_order_fee_returned") {
          const others = shares.filter((s) => s.id !== id && s.fee_state !== "failed_terminal").map((s) => [s.id, { minor: s.fee_reversal_required_cents, done: s.fee_state === "processed" }]);
          return done({ late: false, fee: "fee_1", shares: Object.fromEntries([[OLDER, { minor: 5, done: true }], ...others]) });
        }
        if (name === "issue_3645_flag_source_refund_stopped") state.flagged.push(args.p_safe_reason_code);
        if (name === "record_source_refund_provider_event" || name === "issue_5022_record_refund_news") {
          if (state.crash) return Promise.resolve({ data: null, error: { message: "gone" } });
          me.fee_state = args.p_next_state;
          return done({ buyer_state: me.buyer_state });
        }
        return done(true);
      },
    });
    const one = (s: Share) => runSourceRefundOperation(client(s.id), { ...s }).then(() => "ok", () => "again");
    const open = () => shares.filter((s) => ["queued", "failed_retryable"].includes(s.fee_state));
    return { state, shares, open, sweep: async () => { for (const s of open()) await one(s); }, together: () => Promise.all(open().map(one)) };
  };
  for (const count of [2, 3, 4]) {
    for (const trouble of ["down", "postdown", "lost", "crash", "first refused", "first lost"]) {
      for (const how of ["sweep", "together"] as const) {
        await withProvider({ feeRows: [older(5)] }, async (p) => {
          const w = world(count);
          const what = `${count} shares, ${trouble}, ${how}`;
          if (trouble === "crash") w.state.crash = true;
          else if (trouble === "first refused") p.feeRefuses = w.shares[0].id;
          else if (trouble === "first lost") p.feeLoses = w.shares[0].id;
          else p.feeMode = trouble as Provider["feeMode"];
          await w[how]();
          w.state.crash = false;
          p.feeMode = undefined;
          p.feeLoses = undefined;
          // Together, one that sees the others arrive looks again on the next round.
          for (let i = 0; i < count && w.open().length > 0; i += 1) await w[how]();
          const gone = trouble === "first refused" ? 1 : 0;
          assertEquals(w.shares.map((s) => s.fee_state), w.shares.map((_, n) => n < gone ? "failed_terminal" : "processed"), what);
          assertEquals(p.feeRows.map((row) => row.amount).sort(), [5, ...w.shares.slice(gone).map((s) => s.fee_reversal_required_cents)].sort(), `${what}: each once`);
          assertEquals(w.state.flagged, gone ? ["application_fee_refund_refused"] : [], what);
        });
      }
    }
  }
});

Deno.test("#5022 a Till refund the provider refuses is failed at once, on both providers", async () => {
  await withProvider({ answer: "refuse" }, async (p) => {
    const db = database();
    await runSourceRefundOperation(db.client, refund());
    assertEquals([p.asked, told(db)], [["refund 1"], ["guest 1 failed_terminal stripe_refund_refused"]]);
  });
  await withProvider({ answer: "refuse" }, async (p) => {
    const db = database();
    await runSourceRefundOperation(db.client, naira());
    assertEquals([p.asked.length, told(db)], [1, ["guest 1 failed_terminal paystack_refund_refused"]]);
  });
});

Deno.test("#5022 a phone order's refund stops under the same limits as a check's", async () => {
  for (const refund_kind of ["venue_order_venue_approved", "venue_order_line_refund_2"]) {
    await withProvider({ answer: "refuse" }, async (p) => {
      const [dollars, nairas] = [database(), database()];
      await runSourceRefundOperation(dollars.client, refund({ refund_kind }));
      await runSourceRefundOperation(nairas.client, naira({ refund_kind }));
      assertEquals([told(dollars), told(nairas), p.asked.length], [["guest 1 failed_terminal stripe_refund_refused"], ["guest 1 failed_terminal paystack_refund_refused"], 2]);
    });
    await withProvider({ answer: "down" }, async () => {
      const day = database({ retries: { count: 12, since: new Date(Date.now() - 25 * 3_600_000).toISOString() } });
      await runSourceRefundOperation(day.client, refund({ refund_kind }));
      assertEquals(told(day), ["guest 1 failed_terminal refund_unanswered"]);
    });
    // Its first request is what it always was, and a second names itself (the first was called off, so Stripe takes another).
    await withProvider({}, async (p) => {
      await runSourceRefundOperation(database().client, refund({ refund_kind }));
      assertEquals(p.asked, ["refund null", "fee 19"]);
      p.refunds[0].status = "canceled";
      await runSourceRefundOperation(database({ attempt: 2 }).client, refund({ refund_kind, active_buyer_attempt_no: 2 }));
      assertEquals(p.asked.slice(2), ["refund 2", "fee 19"]);
    });
    // The first went through after all: it is known by having no number.
    await withProvider({ refunds: [{ id: "re_1", amount: 900, status: "succeeded", metadata: { source_refund_id: ID } }] }, async (p) => {
      const db = database({ attempt: 2 });
      await runSourceRefundOperation(db.client, refund({ refund_kind, active_buyer_attempt_no: 2 }));
      assertEquals([p.asked, told(db)[0]], [["fee 19"], "guest 1 processed earlier_try_reconciled"]);
    });
  }
  // Any other kind of refund keeps its own retries.
  await withProvider({ answer: "refuse" }, async () => {
    const other = database();
    await assertRejects(() => runSourceRefundOperation(other.client, refund({ source_type: "venue_reservation", refund_kind: "buyer_refund" })));
    assertEquals(told(other), []);
  });
});

const now = () => Math.floor(Date.now() / 1000);
const waitingRow = (over: Any = {}) => ({
  id: "re_1", amount: 900, status: "requires_action", created: now() - 3600, metadata: { source_refund_id: ID, attempt_no: "1" },
  next_action: { type: "display_details", display_details: { expires_at: now() + 86_400, email_sent: { email_sent_at: now() - 3600, email_sent_to: "guest@example.test" } } }, ...over,
});
const waiting = (minutes = 60) => ({ buyer_state: "needs_attention" as const, active_buyer_attempt_no: 1, provider_state_at: new Date(Date.now() - minutes * 60_000).toISOString() });

Deno.test("#5022 Stripe waits for the guest: sent until its link ends, then called off there before it is failed", async () => {
  const run = async (row: Any, over: Partial<SourceRefundOperation> = waiting(), late?: string) =>
    await withProvider({ refunds: [row], late }, async (p) => {
      const db = database({ firstRun: false, operationId: "re_1" });
      await runSourceRefundOperation(db.client, refund(over));
      return [p.asked.filter((a) => !a.startsWith("fee")), told(db)[0], db.flagged];
    });
  assertEquals(await run(waitingRow()), [[], "guest 1 needs_attention stripe_verified_refund", []]);
  const ended = { display_details: { expires_at: now() - 60, email_sent: { email_sent_at: now() - 7200 } } };
  assertEquals(await run(waitingRow({ next_action: ended })), [["cancel re_1"], "guest 1 failed_terminal attention_expired", ["attention_expired"]]);
  // The guest answered in the same moment: what Stripe says then counts.
  assertEquals(await run(waitingRow({ next_action: ended }), waiting(), "succeeded"), [["cancel re_1"], "guest 1 processed stripe_verified_refund", []]);
  assertEquals(await run(waitingRow({ next_action: ended }), waiting(), "pending"), [["cancel re_1"], "guest 1 provider_pending stripe_verified_refund", []]);
  // Its email never left: a quarter of an hour, then the same.
  const unsent = { display_details: { expires_at: now() + 86_400, email_sent: null } };
  assertEquals(await run(waitingRow({ next_action: unsent }), waiting(5)), [[], "guest 1 needs_attention stripe_verified_refund", []]);
  assertEquals(await run(waitingRow({ next_action: unsent })), [["cancel re_1"], "guest 1 failed_terminal attention_unreachable", ["attention_unreachable"]]);
});

// The database turns this one word into what Host says (issue_5022_refund_checking).
Deno.test("#5022 (I-5022-NO-ANSWER-IS-SAID) a cancel that Stripe never answered has a name of its own, until Stripe answers", async () => {
  const ended = { display_details: { expires_at: now() - 60, email_sent: { email_sent_at: now() - 7200 } } };
  for (const cancelMode of ["lost", "all"] as const) {
    await withProvider({ refunds: [waitingRow({ next_action: ended })], cancelMode }, async (p) => {
      const db = database({ firstRun: false, operationId: "re_1" });
      await assertRejects(() => runSourceRefundOperation(db.client, refund(waiting())), Error, "refund_cancel_unanswered");
      // Nor does Stripe answer the next look: still the same, never "sent" again.
      const again = refund({ ...waiting(), last_error_code: "refund_cancel_unanswered" });
      const unseen = { ...again, buyer_state: "failed_retryable" } as typeof again;
      await assertRejects(() => runSourceRefundOperation(db.client, again), Error, "refund_cancel_unanswered");
      await assertRejects(() => runSourceRefundOperation(db.client, unseen), Error, "refund_cancel_unanswered");
      assertEquals(told(db), []);
      p.cancelMode = undefined;
      await runSourceRefundOperation(db.client, again);
      assertEquals(told(db)[0], "guest 1 failed_terminal attention_expired");
    });
  }
  // A question that is not about calling it off keeps its own word.
  await withProvider({ refunds: [waitingRow()], cancelMode: "all", asked: ["before"] }, async () => {
    const e = await assertRejects(() => runSourceRefundOperation(database({ firstRun: false, operationId: "re_1" }).client, refund(waiting()))) as Error;
    assert(e.message !== "refund_cancel_unanswered");
  });
});

Deno.test("#5022 Paystack waits for the guest: the database says when their link is over", async () => {
  const row = { id: 901, status: "needs-attention", amount: 500000, currency: "NGN", merchant_note: `mingla_source_refund:${ID}:1`, transaction: { id: 71, reference: "ref_1" } };
  const op = (over = {}) => naira({ ...waiting(), attention_generation: 2, ...over });
  await withProvider({ refunds: [row] }, async (p) => {
    const db = database({ firstRun: false, operationId: "901", answers: [{ ignored: true, buyer_state: "needs_attention" }] });
    await runSourceRefundOperation(db.client, op());
    assertEquals([p.asked, db.ended], [[], [2]]);
    // Each round of waiting is its own news.
    assertEquals(String((db.news[0] as Any).p_event_key).endsWith(":needs_attention:901:g2"), true);
    // The first time it is only told; the wait has just begun.
    const first = database({ firstRun: false, operationId: "901", answers: [{ ignored: true, buyer_state: "needs_attention" }] });
    await runSourceRefundOperation(first.client, op({ buyer_state: "provider_pending" }));
    assertEquals(first.ended, []);
  });
  // The guest answered in time: it is on its way, and nothing is ended.
  await withProvider({ refunds: [{ ...row, status: "processing" }] }, async () => {
    const db = database({ firstRun: false, operationId: "901" });
    await runSourceRefundOperation(db.client, op());
    assertEquals([db.ended, told(db)], [[], ["guest 1 provider_pending paystack_verified_refund"]]);
  });
});

Deno.test("#5022 only the guest is asked for their bank details; the venue hears if that does not work", async () => {
  const restore = onlyEnv({ AD_CONVERSION_TOKENS: JSON.stringify(Object.fromEntries(["ATTENTION_TOKEN", "ATTENTION_IP", "NOTIFICATION_RECIPIENT"]
    .flatMap((k, i) => [[`SOURCE_REFUND_${k}_CURRENT_KID`, `k${i}`], [`SOURCE_REFUND_${k}_CURRENT_KEY_B64`, btoa("abc"[i].repeat(32))]]))) });
  const asked = async (sourceType: string) => {
    const categories: string[] = [];
    const client = {
      from: (table: string) => {
        const answer = { data: table === "brands" ? { name: "Harmattan Club", contact_email: "club@example.test" } : table === "brand_team_members" ? [{ user_id: ID }] : { id: 1 }, error: null };
        const b: Any = { then: (done: Any) => Promise.resolve(table === "notifications" ? { data: [], count: 0, error: null } : answer).then(done), maybeSingle: () => Promise.resolve(answer), single: () => Promise.resolve(answer) };
        for (const m of ["select", "eq", "is", "not", "in", "like", "gte", "limit", "order"]) b[m] = () => b;
        b.upsert = (row: Any) => (table === "notification_outbox" && categories.push(row.category_key), b);
        return b;
      },
      rpc: () => Promise.resolve({ data: { deliverable: true }, error: null }),
    };
    await enqueueSourceRefundNotifications(client, {
      refundId: ID, state: "needs_attention", eventId: 1, attentionGeneration: 1, buyerEmail: "guest@example.test", brandId: ID,
      amountLabel: "NGN 5,000.00", sourceLabel: "Refund", sourceType, refundKind: "x",
    });
    return [...new Set(categories)];
  };
  try {
    assertEquals(await asked("venue_menu_order"), ["source_refund_buyer_state"]);
    // Every other kind of refund as before.
    assertEquals(await asked("venue_reservation"), ["source_refund_buyer_state", "source_refund_brand_state"]);
  } finally {
    restore();
  }
});

Deno.test("#5022 before a second request the provider is asked what it already did", async () => {
  const row = (attempt: string, status: string) => ({ id: "re_1", amount: 900, status, metadata: { source_refund_id: ID, attempt_no: attempt } });
  // The answer to this try was lost.
  await withProvider({ refunds: [row("1", "pending")] }, async (p) => {
    const db = database({ firstRun: false });
    await runSourceRefundOperation(db.client, refund());
    assertEquals([p.asked, told(db)], [[], ["guest 1 provider_pending stripe_verified_refund"]]);
  });
  // An earlier try that was thought failed went through after all.
  await withProvider({ refunds: [row("1", "succeeded")] }, async (p) => {
    const db = database({ attempt: 2 });
    await runSourceRefundOperation(db.client, refund({ active_buyer_attempt_no: 2 }));
    assertEquals([p.asked, told(db)[0]], [["fee 19"], "guest 1 processed earlier_try_reconciled"]);
  });
  // It was called off: the second try is sent, once, under its own number.
  await withProvider({ refunds: [row("1", "canceled")] }, async (p) => {
    await runSourceRefundOperation(database({ attempt: 2 }).client, refund({ active_buyer_attempt_no: 2 }));
    assertEquals(p.asked, ["refund 2", "fee 19"]);
  });
  // The provider cannot be asked: nothing is sent.
  await withProvider({ answer: "down" }, async (p) => {
    await assertRejects(() => runSourceRefundOperation(database({ attempt: 2 }).client, refund({ active_buyer_attempt_no: 2 })));
    assertEquals(p.asked, []);
  });
});

Deno.test("#5022 a new try is sent only if it is still owed once the provider has said what it gave back", async () => {
  const goodwill = { id: "re_dash", amount: 700, status: "succeeded", metadata: {} };
  const rows = { source_refunds: [refund({ buyer_state: "queued" })] };
  await withProvider({ refunds: [goodwill] }, async (p) => {
    const db = database({ attempt: 2, stillDue: false, rows });
    await runSourceRefundOperation(db.client, refund());
    assertEquals([db.due, p.asked, told(db)], [[["re_dash 700 processed"]], [], ["guest 2 failed_terminal refund_no_longer_due"]], "nothing was sent");
  });
  await withProvider({ refunds: [goodwill] }, async (p) => {
    const db = database({ attempt: 2, stillDue: true, rows });
    await runSourceRefundOperation(db.client, refund());
    assertEquals([db.due.length, p.asked[0]], [1, "refund 2"]);
  });
  await withProvider({ answer: "down" }, async (p) => {
    const db = database({ attempt: 2, stillDue: true, rows });
    await runSourceRefundOperation(db.client, refund()).catch(() => {});
    assertEquals([db.due, p.asked, db.news], [[], [], []], "nothing is sent until the provider answers");
  });
});

Deno.test("#5022 the share of the fee is the one settled when the guest was paid, not the one it was asked with", async () => {
  // The same run pays the guest and gives back the fee: others had used most of it since.
  await withProvider({}, async (p) => {
    await runSourceRefundOperation(database({ share: 4 }).client, refund());
    assertEquals(p.asked, ["refund 1", "fee 4"]);
  });
  await withProvider({}, async (p) => {
    const db = database({ share: 0 });
    await runSourceRefundOperation(db.client, refund());
    assertEquals([p.asked, told(db)], [["refund 1"], ["guest 1 processed stripe_verified_refund"]], "nothing is left to give back");
  });
  await withProvider({}, async () => {
    const db = database({ share: 4 });
    await runSourceRefundOperation(db.client, naira({ buyer_state: "processed" }));
    assertEquals(db.news.map((n: Any) => n.p_amount_observed_cents), [4], "Paystack: what is written down");
  });
  await withProvider({}, async (p) => {
    await assertRejects(() => runSourceRefundOperation(database({ share: null }).client, refund({ buyer_state: "processed" })), Error, "source_refund_fee_share_unreadable");
    assertEquals(p.asked, [], "not known: nothing is sent, and the run is tried again");
  });
});

Deno.test("#5022 once the money was given back another way only the fee goes back", async () => {
  await withProvider({}, async (p) => {
    await runSourceRefundOperation(database().client, refund({ buyer_state: "cancelled_no_refund_due" }));
    await runSourceRefundOperation(database().client, refund({ buyer_state: "cancelled_no_refund_due", fee_state: "processed" }));
    await runSourceRefundOperation(database().client, naira({ buyer_state: "cancelled_no_refund_due" }));
    assertEquals(p.asked, ["fee 19"]);
  });
});

Deno.test("#5022 a Till refund nobody answers for a day is shown as failed, not tried for ever", async () => {
  const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
  await withProvider({ answer: "down" }, async () => {
    const day = database({ retries: { count: 12, since: hours(25) } });
    await runSourceRefundOperation(day.client, refund());
    assertEquals(told(day), ["guest 1 failed_terminal refund_unanswered"]);
    await assertRejects(() => runSourceRefundOperation(database({ retries: { count: 12, since: hours(2) } }).client, refund()));
  });
});

Deno.test("#5022 news that disagrees counts only when the provider says the same", async () => {
  const news = { p_refund_id: ID, p_next_state: "failed_terminal", p_safe_reason_code: "x" } as RefundNews;
  const old = database({ answers: [CONFIRM] });
  assertEquals((await recordSourceRefundNews(old.client, news, () => Promise.resolve("processed"))).ignored, true);
  assertEquals(old.news.length, 1);
  const real = database({ answers: [CONFIRM] });
  await recordSourceRefundNews(real.client, news, () => Promise.resolve("failed_terminal"));
  assertEquals(real.news[1].p_safe_reason_code, "provider_status_confirmed");
  await assertRejects(() => recordSourceRefundNews(database({ answers: [{ refused: "refund_not_found" }] }).client, news, () => Promise.resolve("failed_terminal")), Error, "refund_not_found");
  // Nobody to ask: the webhook fails, so it is delivered again.
  await assertRejects(() => recordSourceRefundNews(database({ answers: [CONFIRM] }).client, news, () => Promise.reject(new Error("away"))));
  const mails: Any[] = [];
  const twice = database({ answers: [{ review: true }] });
  await recordSourceRefundNews(twice.client, news, () => Promise.resolve(null), (mail) => (mails.push(mail), Promise.resolve()));
  assertEquals(mails.map((m) => [m.subject, m.idempotencyKey]), [["A guest may have been refunded twice", `refund_paid_twice:${ID}`]]);
});

const stripeNews = (db: Db, over: Any = {}, type = "refund.failed") =>
  routeStripeEvent(db.client, {} as Any, {
    id: "evt_1", type, account: ACCOUNT,
    data: { object: { id: "re_1", object: "refund", amount: 900, currency: "usd", status: "failed", payment_intent: "pi_1", charge: "ch_t5022fee", metadata: { source_refund_id: ID, attempt_no: "1" }, ...over } },
  } as Any);
const stripeRow = (over: Any = {}) => ({ ...refund({ active_buyer_attempt_no: 2 }), ...over });

Deno.test("#5022 a Stripe webhook is about the try that made the refund, and asks Stripe before it overturns a paid one", async () => {
  await withProvider({ refunds: [{ id: "re_1", amount: 900, status: "failed", metadata: { source_refund_id: ID, attempt_no: "1" } }] }, async () => {
    const db = database({ rows: { source_refunds: [stripeRow()] }, answers: [CONFIRM] });
    await stripeNews(db);
    assertEquals(told(db), ["guest 1 failed_terminal stripe_verified_refund_lifecycle", "guest 1 failed_terminal provider_status_confirmed"]);
    // A payment held by its charge is matched by its charge.
    const charge = database({ rows: { source_refunds: [stripeRow({ provider_payment_reference: "ch_t5022fee" })] } });
    await stripeNews(charge);
    assertEquals(charge.news.length, 1);
    // An order's first try has no number, and is not taken for a later one.
    const first = database({ rows: { source_refunds: [stripeRow({ refund_kind: "venue_order_venue_approved" })] } });
    await stripeNews(first, { metadata: { source_refund_id: ID } });
    assertEquals(first.news[0].p_attempt_no, 1);
    // Another kind of refund stays on its active try.
    const other = database({ rows: { source_refunds: [stripeRow({ source_type: "venue_reservation" })] } });
    await stripeNews(other);
    assertEquals(other.news[0].p_attempt_no, 2);
    // Only a venue order's news waits for the provider's answer.
    assertEquals([first.asksFirst, other.asksFirst], [[true], [false]]);
  });
});

// I-5022-CARD-CLOSED-IS-FINAL (declared in issue_5022_card_refunds_closed): what the functions do about it.
Deno.test("#5022 once a refund that Stripe made came back, no other is sent, and Stripe's own refusal is final at once", async () => {
  const back = { id: "re_1", amount: 300, status: "failed", metadata: {} };
  for (const refund_kind of ["venue_till_refund", "venue_order_venue_approved", "venue_order_line_refund_2"]) {
    // The database knows: Stripe is not asked for it, and no question about the fee is opened.
    await withProvider({ refunds: [back], feeAmount: 14 }, async (p) => {
      const db = database({ cardClosed: true });
      await runSourceRefundOperation(db.client, refund({ refund_kind }));
      assertEquals([p.asked, db.flagged, told(db)], [[], ["card_refunds_closed"], ["guest 1 failed_terminal card_refunds_closed"]]);
    });
    // It does not know yet, and Stripe says so: asked once, stopped once, never paid.
    await withProvider({ refunds: [back] }, async (p) => {
      const db = database();
      await runSourceRefundOperation(db.client, refund({ refund_kind }));
      assertEquals([p.asked.length, db.flagged, told(db)], [1, ["card_refunds_closed"], ["guest 1 failed_terminal card_refunds_closed"]]);
      assertEquals(db.news[0].p_provider_operation_id, null, "Stripe never made this one");
    });
  }
  // Its own answer was lost, and it went through: that is found first.
  await withProvider({ refunds: [back, { id: "re_2", amount: 900, status: "succeeded", metadata: { source_refund_id: ID, attempt_no: "1" } }] }, async () => {
    const db = database({ cardClosed: true, firstRun: false });
    await runSourceRefundOperation(db.client, refund());
    assertEquals(told(db)[0], "guest 1 processed stripe_verified_refund");
  });
  // Given back another way since: Mingla's fee still goes.
  await withProvider({ refunds: [back] }, async (p) => {
    await runSourceRefundOperation(database({ cardClosed: true }).client, refund({ buyer_state: "cancelled_no_refund_due" }));
    assertEquals(p.asked, ["fee 19"]);
  });
  // Any other refusal keeps its own name, and Paystack is as it was.
  await withProvider({ answer: "refuse" }, async () => {
    const db = database();
    await runSourceRefundOperation(db.client, refund());
    assertEquals(db.flagged, ["stripe_refund_refused"]);
  });
  await withProvider({ refunds: [{ id: 900, status: "failed", amount: 500000, currency: "NGN", merchant_note: `mingla_source_refund:${ID}:1`, transaction: { id: 71, reference: "ref_1" } }] }, async (p) => {
    await runSourceRefundOperation(database({ attempt: 2 }).client, naira({ active_buyer_attempt_no: 2 }));
    assertEquals(p.asked.length, 1);
  });
});

// Stripe sends both when a refund comes back. An account that is not subscribed
// to refund.failed hears only the first. The body is Stripe's, as it came in test mode.
Deno.test("#5022 charge.refund.updated alone records that a refund came back; refund.failed before or after it says the same again", async () => {
  const body = {
    id: "re_1", object: "refund", amount: 900, balance_transaction: "txn_1", charge: "ch_t5022fee", created: now() - 120, currency: "usd",
    destination_details: { card: { reference_status: "pending", reference_type: "acquirer_reference_number", type: "refund" }, type: "card" },
    failure_balance_transaction: "txn_2", failure_reason: "expired_or_canceled_card", metadata: { source_refund_id: ID, attempt_no: "1" },
    payment_intent: "pi_1", reason: null, receipt_number: null, source_transfer_reversal: null, status: "failed", transfer_reversal: null,
  };
  for (const types of [["charge.refund.updated"], ["refund.failed", "charge.refund.updated"], ["charge.refund.updated", "refund.failed"]]) {
    await withProvider({ refunds: [body] }, async (p) => {
      // As the database answers: the first is asked about and then written down, the next finds it so.
      const db = database({ rows: { source_refunds: [stripeRow({ active_buyer_attempt_no: 1, buyer_state: "processed" })] }, answers: [CONFIRM, { buyer_state: "failed_terminal" }, { ignored: true }] });
      for (const type of types) await stripeNews(db, body, type);
      assertEquals(told(db), ["guest 1 failed_terminal stripe_verified_refund_lifecycle", "guest 1 failed_terminal provider_status_confirmed",
        ...types.slice(1).map(() => "guest 1 failed_terminal stripe_verified_refund_lifecycle")], types.join(", "));
      assert(db.news.every((n) => n.p_provider_operation_id === "re_1"), "with the refund that Stripe had made, which is what closes the card");
      assertEquals(p.asked, [], "and nothing is sent");
    });
  }
  // Still paid: the same event, two minutes earlier.
  await withProvider({ refunds: [{ ...body, status: "succeeded" }] }, async () => {
    const db = database({ rows: { source_refunds: [stripeRow({ active_buyer_attempt_no: 1, buyer_state: "processed" })] } });
    await stripeNews(db, { ...body, status: "succeeded", failure_reason: null, failure_balance_transaction: null }, "charge.refund.updated");
    assertEquals(told(db), ["guest 1 processed stripe_verified_refund_lifecycle"]);
  });
  // Called off, which is not that it failed: the database can tell.
  await withProvider({ refunds: [{ ...body, status: "canceled" }] }, async () => {
    const db = database({ rows: { source_refunds: [stripeRow({ active_buyer_attempt_no: 1 })] } });
    await stripeNews(db, { ...body, status: "canceled" }, "refund.updated");
    const swept = database();
    await checkSourceRefund(swept.client, { ...refund({ active_buyer_attempt_no: 1 }), provider_check_due_at: "t" } as Any);
    assertEquals([db.news[0].p_provider_event_type, swept.news[0].p_provider_event_type], ["refund.canceled", "refund.canceled"]);
  });
});

Deno.test("#5022 a Paystack webhook of an earlier try is taken, and one Paystack does not stand by changes nothing", async () => {
  const note = `mingla_source_refund:${ID}:1`;
  const event = (db: Db) =>
    handlePaystackRefundEvent(db.client, "refund.failed", { id: 901, status: "failed", transaction_reference: "ref_1", amount: 500000, currency: "NGN", merchant_note: note } as Any);
  await withProvider({ refunds: [{ id: 901, status: "processed", amount: 500000, currency: "NGN", merchant_note: note, transaction: { id: 71, reference: "ref_1" } }] }, async () => {
    const db = database({ rows: { source_refunds: [naira({ active_buyer_attempt_no: 2 })] }, answers: [CONFIRM] });
    await event(db);
    assertEquals(told(db), ["guest 1 failed_terminal paystack_verified_failed"]);
    await assertRejects(() => event(database({ rows: { source_refunds: [naira({ active_buyer_attempt_no: 2, source_type: "venue_reservation" })] } })), Error, "source_refund_provider_evidence_mismatch");
  });
});

Deno.test("#5022 the money is given back only when the card refund cannot pay any more", async () => {
  const db = (last_error_code: string | null = null, answers: Any[] = []) =>
    database({ answers, rows: { venue_till_payments: [{ carrier_order_id: "o" }], source_refunds: [{ ...refund({ active_buyer_attempt_no: 1, buyer_state: "failed_terminal" }), last_error_code }] } });
  const away = () => Promise.reject(new Error("away"));
  assertEquals(await stoppedCardRefund(db().client, "p", () => Promise.resolve(null)), "stopped");
  const live = db();
  assertEquals(await stoppedCardRefund(live.client, "p", () => Promise.resolve({ id: "re_1", amount: 900, state: "provider_pending", attemptNo: 1 })), "alive");
  assertEquals(told(live), ["guest 1 provider_pending provider_status_confirmed"]);
  // Paystack waits for bank details that nobody can send any more; Stripe can still take them itself.
  const attention = { id: "9", amount: 900, state: "needs_attention" as const, attemptNo: 1 };
  const paystack = database({ rows: { venue_till_payments: [{ carrier_order_id: "o" }], source_refunds: [naira({ active_buyer_attempt_no: 1, buyer_state: "failed_terminal" })] } });
  assertEquals(await stoppedCardRefund(paystack.client, "p", () => Promise.resolve(attention)), "stopped");
  assertEquals(await stoppedCardRefund(db().client, "p", () => Promise.resolve(attention)), "alive");
  // Refused in plain words: nothing was sent, so the guest need not wait for the provider.
  assertEquals(await stoppedCardRefund(db("stripe_refund_refused").client, "p", away), "stopped");
  for (const code of ["refund_unanswered", "paystack_refund_transaction_state_ambiguous", "paystack_refund_duplicate_ambiguous"]) {
    assertEquals(await stoppedCardRefund(db(code).client, "p", away), "unknown");
  }
  // An earlier one that the check no longer points at counts too.
  const row = (id: string, last: string | null) => ({ ...refund({ id, active_buyer_attempt_no: 1, buyer_state: "failed_terminal" }), last_error_code: last });
  const two = (last: string | null) => database({ rows: { venue_till_payments: [{ carrier_order_id: "o" }], source_refunds: [row("rest", "stripe_refund_refused"), row("first", last)] } });
  assertEquals(await stoppedCardRefund(two(null).client, "p", (r) => Promise.resolve(r.id === "first" ? { id: "re_1", amount: 900, state: "processed", attemptNo: 1 } : null)), "alive");
  assertEquals(await stoppedCardRefund(two("refund_unanswered").client, "p", away), "unknown");
});

Deno.test("#5022 the sweep asks the provider about news that disagreed, and records its answer", async () => {
  const row = (id: string, attempt: string, status: string) => ({ id, amount: 900, status, metadata: { source_refund_id: ID, attempt_no: attempt } });
  const check = async (rows: Any[], state: string) => {
    const db = database();
    const done = await withProvider({ refunds: rows }, () =>
      checkSourceRefund(db.client, { ...refund({ active_buyer_attempt_no: 1 }), buyer_state: state, provider_check_due_at: "t" } as Any));
    return [done, ...told(db)];
  };
  // What failed first, then what was paid: a paid try is what stands.
  assertEquals(await check([row("re_2", "2", "succeeded"), row("re_1", "1", "failed")], "processed"),
    [true, "guest 1 failed_terminal provider_status_confirmed", "guest 2 processed provider_status_confirmed"]);
  // Somebody else's refund of the same payment is not one of its tries.
  assertEquals(await check([{ id: "re_x", amount: 100, status: "succeeded", metadata: {} }], "processed"), [true]);
  assertEquals(await check([row("re_1", "1", "pending")], "failed_terminal"), [true, "guest 1 provider_pending provider_status_confirmed"]);
  // It came back and nobody told us: a later look at a paid one finds it.
  assertEquals(await check([row("re_1", "1", "failed")], "processed"), [true, "guest 1 failed_terminal provider_status_confirmed"]);
  // Not done yet, while it is recorded as paid: asked again later.
  assertEquals(await check([row("re_1", "1", "pending")], "processed"), [false]);
  await withProvider({ answer: "down" }, () => assertRejects(() => checkSourceRefund(database().client, { ...refund(), provider_check_due_at: "t" } as Any)));
});

Deno.test("#5022 a refund made in the dashboard counts for the phone order it belongs to, as its provider has it now", async () => {
  const stripe = (type: string, said: string, db: Db) => stripeNews(db, { id: "re_dash", amount: 1000, status: said, metadata: {} }, type);
  const paystack = (event: "refund.processed" | "refund.failed", db: Db) => handlePaystackRefundEvent(db.client, event, { id: 77, transaction_reference: "ref_1", amount: 100000, currency: "NGN", merchant_note: "From the dashboard" } as Any);
  const order = () => database({ phoneOrder: true, rows: { orders: [] } });
  // [what the news says, how it stands now, what is counted]. Old news of one that has failed since counts for nothing.
  for (const [said, now, failed] of [["succeeded", "succeeded", false], ["pending", "pending", false], ["pending", "failed", true], ["succeeded", "canceled", true]] as const) {
    await withProvider({ refunds: [{ id: "re_dash", amount: 1000, status: now }] }, async () => {
      const db = order();
      await stripe("refund.created", said, db);
      assertEquals([db.outside, db.news.length], [[["stripe", "pi_1", "re_dash", 1000, false, false], ["stripe", "pi_1", "re_dash", 1000, failed, true]], 0], `${said}, now ${now}`);
    });
  }
  for (const [now, failed] of [["processed", false], ["pending", false], ["failed", true]] as const) {
    await withProvider({ refunds: [{ id: 77, status: now, amount: 100000, currency: "NGN", transaction: { id: 71, reference: "ref_1" } }] }, async () => {
      const db = order();
      assertEquals(((await paystack("refund.processed", db)) as Any).status, "matched");
      assertEquals(db.outside, [["paystack", "ref_1", "77", 100000, false, false], ["paystack", "ref_1", "77", 100000, failed, true]], now);
    });
  }
  // One that failed is owed at once, and another payment's is nobody's: nothing to ask.
  await withProvider({ answer: "down" }, async () => {
    const [one, two, none] = [order(), order(), database()];
    await stripe("refund.failed", "failed", one);
    await paystack("refund.failed", two);
    assertEquals([one.outside.length, two.outside.length], [1, 1]);
    assertEquals([((await paystack("refund.processed", none)) as Any).status, none.outside.length], ["unmatched", 1]);
    // The provider does not answer: nothing is counted, and the webhook fails so that it is sent again.
    for (const ask of [(db: Db) => stripe("refund.created", "succeeded", db), (db: Db) => paystack("refund.processed", db)]) {
      const db = order();
      await assertRejects(() => Promise.resolve(ask(db)));
      assertEquals(db.outside.map((x) => x[5]), [false]);
    }
  });
});
