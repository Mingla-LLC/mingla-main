// Issue #3645 — structural pins for the tab bill in venue-order-staff (index.ts
// calls serve() at load, so it is read, not imported). The behaviour lives in
// _shared/venueTabBill.ts and is proved in
// _shared/__tests__/issue_3645_tab_unsent_bill_reopen.test.ts.
//
//   1. Everything after a successful bill_to_phone biz_venue_tab_close runs
//      inside withUnsentTabBillReopen, so any refusal or throw reopens the tab.
//   2. A cash close, a biz_venue_tab_close error and handleSettle never reopen.
//   3. The bill goes out through applyVenueOrderReprice (tab path: the
//      send-bill RPC; single order: a one-row PostgREST write), with
//      subtotal_cents, and a refusal returns before any provider call.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

const source = await Deno.readTextFile(new URL("../index.ts", import.meta.url));

function body(name: string, next: string): string {
  const start = source.indexOf(`async function ${name}(`);
  const end = source.indexOf(`function ${next}(`, start);
  assert(start >= 0 && end > start, `${name} not found`);
  return source.slice(start, end);
}

const WRAP = "return await withUnsentTabBillReopen(supabase, sessionId, async (attempt) => {";

Deno.test("#3645 handleTabClose: the whole bill_to_phone post-close body is wrapped", () => {
  const close = body("handleTabClose", "mapTabRpcError");
  const wrap = close.indexOf(WRAP);
  assert(wrap > 0, "handleTabClose must wrap the post-close work");
  assertEquals(close.split(WRAP).length, 2, "wrapped exactly once");

  const rpc = close.indexOf('asUser.rpc("biz_venue_tab_close"');
  const rpcError = close.indexOf("if (error) return mapTabRpcError(error.message);");
  const cash = close.indexOf('return jsonResponse({ kind: "tab_closed", ...result });');
  assert(rpc > 0 && rpcError > rpc && cash > rpcError, "close RPC, its error, cash");
  assert(wrap > cash, "the RPC error and the cash close return before the wrap");

  // Every refusal and every write after the close sits inside the wrap.
  const after = [
    'fail("order_total_invalid")',
    'jsonResponse({ error: "not_found" }, 404)',
    'fail("buyer_name_required")',
    '.from("venue_orders")',
    ".insert({",
    "findReplayableVenueOrder(supabase, {",
    'fail("internal_error")',
    "return await billToPhone(supabase, {",
  ];
  for (const needle of after) {
    const at = close.indexOf(needle);
    assert(at > wrap, `${needle} must be inside the wrap`);
    assertEquals(
      close.slice(0, wrap).includes(needle),
      false,
      `${needle} must not also run before the wrap`,
    );
  }

  // The reopen is scoped to this attempt's settlement order: set once, after
  // both the insert and the replay have settled the id, before the bill.
  const own = "attempt.settlementOrderId = settlementOrderId;";
  assertEquals(close.split(own).length, 2, "the attempt's order is recorded exactly once");
  const ownAt = close.indexOf(own);
  assert(ownAt > close.indexOf("settlementOrderId = String(existing.id);"), "after the replay");
  assert(ownAt > close.indexOf("settlementOrderId = String((created as Record<string, unknown>).id);"), "after the insert");
  assert(ownAt < close.indexOf("return await billToPhone(supabase, {"), "before the bill");
  // Its totals are recorded (one call, both sums) before the first refusal
  // or write the close can make.
  const begin = "const { subtotal, serviceCharge, tip } = beginTabBillAttempt(attempt, result);";
  assertEquals(close.split(begin).length, 2, "the attempt's totals are recorded exactly once");
  const totalsAt = close.indexOf(begin);
  assert(totalsAt > wrap, "inside the wrap");
  const firstReturn = close.indexOf("return ", wrap + WRAP.length);
  assert(totalsAt < firstReturn, "before the first return inside the wrap");
  assertEquals(/Number\(result\.outstanding/.test(close), false, "the sums are read only by beginTabBillAttempt");
  // The order this attempt inserts carries its id: only it may reopen with it.
  const insertAt = close.indexOf(".insert({");
  const attemptStamp = close.indexOf("close_attempt_id: attempt.attemptId,");
  assert(attemptStamp > insertAt && attemptStamp < close.indexOf(".select(\"id\")", insertAt), "stamped in the insert");
  // Stamped once, nowhere overridden, and a replayed order is never written
  // here: a replaying close must not make another attempt's order its own.
  assertEquals(source.split("close_attempt_id").length, 2, "close_attempt_id appears once in index.ts");
  const insertBlock = close.slice(insertAt, close.indexOf(".select(\"id\")", insertAt));
  assert(
    /metadata: \{\s*tab_settlement: true,\s*settles_session_id: sessionId,\s*close_attempt_id: attempt\.attemptId,\s*\},/.test(insertBlock),
    "the insert's metadata is exactly the three keys",
  );
  assertEquals(/\.update\(/.test(close), false, "handleTabClose never updates an order (a replay re-stamping it)");

  // PII: an insert error's details hold the row (buyer name included), so the
  // close logs it through safeErrorLog only.
  assert(close.includes("safeErrorLog(insertError)"));
  assertEquals(/,\s*insertError\s*,?\s*\)/.test(close), false, "raw insertError logged");

  // The closure is the function's last statement: nothing after it escapes.
  const tail = close.slice(close.lastIndexOf("tabSessionId: sessionId,"));
  assert(/^tabSessionId: sessionId,\s*\}\);\s*\}\);\s*\}\s*$/.test(tail), tail);
});

Deno.test("#3645 only the tab close wraps: handleSettle and the cash close never reopen", () => {
  assertEquals(source.split("withUnsentTabBillReopen(").length, 2, "one call site");
  const settle = body("handleSettle", "billToPhone");
  assertEquals(settle.includes("withUnsentTabBillReopen"), false);
  assert(settle.includes("tabSessionId: null,"), "a single order is not a tab");
  const close = body("handleTabClose", "mapTabRpcError");
  assert(close.includes("tabSessionId: sessionId,"), "the tab close passes its session");
  // The cash arm never reaches the reopen helper or the reprice.
  const cashArm = close.slice(
    close.indexOf('if (method === "venue_collected") {'),
    close.indexOf(WRAP),
  );
  assertEquals(cashArm.includes("billToPhone"), false);
});

Deno.test("#3645 billToPhone: the bill goes out through applyVenueOrderReprice with subtotal_cents, refusals before any provider", () => {
  const bill = body("billToPhone", "handleTabOpen");
  const call = "const reprice = await applyVenueOrderReprice(supabase, {";
  assertEquals(bill.split(call).length, 2, "one reprice");
  const at = bill.indexOf(call);
  assert(bill.indexOf("sessionId: input.tabSessionId,", at) > at);
  const reprice = bill.slice(at, bill.indexOf("if (!reprice.ok)", at));
  assert(reprice.includes('money_path: "mingla",'));
  assert(reprice.includes("subtotal_cents: input.subtotalCents,"));
  assert(reprice.includes("total_cents: money.totalCents,"));
  assert(reprice.includes("metadata: await mergedVenueOrderMetadata("));
  const refuse = bill.indexOf("if (!reprice.ok) return fail(reprice.code);");
  assert(refuse > at, "a refused reprice answers with its own code");
  // #4490: the provider calls are made by _shared/venueBillResume.ts, reached
  // only after the reprice refusal.
  for (const provider of [
    "const sent = await sendVenueBill(supabase, {",
  ]) {
    const p = bill.indexOf(provider);
    assert(p > refuse, `${provider} must come after the reprice refusal`);
  }
  // The old unchecked PostgREST reprice is gone from the whole function.
  assertEquals(source.includes("repriceError"), false);
  assertEquals(/\.update\(\{\s*money_path: "mingla"/.test(source), false);
});

Deno.test("#3645 the helper is imported from _shared, not re-implemented here", () => {
  assert(
    /import \{\s*applyVenueOrderReprice,\s*beginTabBillAttempt,\s*safeErrorLog,\s*withUnsentTabBillReopen,\s*\} from "\.\.\/_shared\/venueTabBill\.ts";/
      .test(source),
  );
  // Both RPCs are called only by the helper.
  assertEquals(/rpc\(\s*"issue_3645_/.test(source), false);
});

Deno.test("#3645 parity: the reprice billToPhone sends is exactly issue_3645_tab_send_bill's whitelist", async () => {
  // The send-bill RPC refuses any key outside v_allowed (invalid_reprice), so
  // a column added on one side only would refuse every tab bill.
  const dir = new URL("../../../migrations/", import.meta.url);
  const candidates: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.isFile || !entry.name.endsWith(".sql")) continue;
    const sql = await Deno.readTextFile(new URL(entry.name, dir));
    if (sql.includes("CREATE OR REPLACE FUNCTION public.issue_3645_tab_send_bill(")) {
      candidates.push(entry.name);
    }
  }
  assert(candidates.length > 0, "the send-bill migration must exist");
  const latest = candidates.sort().at(-1)!;
  const sql = await Deno.readTextFile(new URL(latest, dir));
  const fn = sql.slice(
    sql.lastIndexOf("CREATE OR REPLACE FUNCTION public.issue_3645_tab_send_bill("),
  );
  const allowed = fn.match(/v_allowed\s+constant\s+text\[\]\s*:=\s*ARRAY\[([\s\S]*?)\];/);
  assert(allowed, `v_allowed not found in ${latest}`);
  const whitelist = [...allowed[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]).sort();

  const bill = body("billToPhone", "handleTabOpen");
  const start = bill.indexOf("    reprice: {\n");
  const end = bill.indexOf("\n    },\n  });", start);
  assert(start > 0 && end > start, "reprice payload not found");
  const payload = bill.slice(start, end);
  // Top-level keys sit at exactly six spaces of indent.
  const keys = [...payload.matchAll(/^      ([a-z0-9_]+):/gm)].map((m) => m[1]).sort();

  assertEquals(new Set(keys).size, keys.length, "no duplicate keys");
  assert(keys.length >= 20, `vacuity: ${keys.length} keys`);
  assertEquals(keys, whitelist);
});

// ---------------------------------------------------------------------------
// #4490 — a bill-to-phone bill goes to the provider once.
// ---------------------------------------------------------------------------
function syncBody(name: string, next: string): string {
  const start = source.indexOf(`\nfunction ${name}(`);
  const end = source.indexOf(`function ${next}(`, start + 1);
  assert(start >= 0 && end > start, `${name} not found`);
  return source.slice(start, end);
}
Deno.test("#4490 billToPhone: a bill already out is handed back before any check or re-price", () => {
  const bill = body("billToPhone", "venueBillResponse");
  const early = bill.indexOf("if (await venueBillAlreadyOut(supabase, input.orderId)) {");
  assert(early > 0, "early resume");
  for (const later of [
    'fail("buyer_name_required")',
    '"resolve_brand_pricing_inputs"',
    "venueOrderProviderFloorRefusal(",
    "readBrandPayoutHoldStamp(",
    'fail("stripe_account_not_ready")',
    "applyVenueOrderReprice(",
  ]) {
    assert(bill.indexOf(later) > early, `${later} after the early resume`);
  }
  const earlyCall = bill.slice(early, bill.indexOf('fail("buyer_name_required")'));
  assert(earlyCall.includes("venueBillDepsFor(supabase, null)"), "no Paystack split on the early resume");
  assert(earlyCall.includes("{ sendIfUnbound: false },"), "the early resume never sends");
  // The reprice's own resume answer is honoured (a send racing the read).
  const dispatch = bill.slice(bill.indexOf("const sent = await sendVenueBill(supabase, {"));
  assert(dispatch.includes("resume: reprice.resume,"));
  // The normalized contact and the full fee reach the provider builders.
  assert(dispatch.includes("buyerEmail,\n"));
  assert(bill.includes(".trim().toLowerCase()"));
  assert(dispatch.includes("applicationFeeCents,\n"));
  assert(bill.includes("const applicationFeeCents = money.minglaFeeCents + money.platformServiceFeeCents;"));
});

Deno.test("#4490 venue-order-staff: no Paystack reference or PaymentIntent id is written here", () => {
  // Both are bound only by _shared/venueBillResume.ts, conditionally.
  assertEquals(source.includes("paystack_reference:"), false);
  assertEquals(source.includes("stripe_payment_intent_id:"), false);
  assertEquals(source.includes("venueOrderPaystackReference(input.orderId)"), false);
  // One PaymentIntent create and one Paystack initialize, both in the deps.
  assertEquals(source.split("paymentIntents.create(").length, 2);
  assertEquals(source.split("paystackInitializeTransaction({").length, 2);
  const deps = syncBody("venueBillDepsFor", "handleTabOpen");
  assert(deps.includes("paymentIntents.create("));
  assert(deps.includes("idempotencyKey: options.idempotencyKey,"));
  assert(deps.includes("paystackInitializeTransaction({"));
  assert(deps.includes('if (split === null) throw new Error("paystack_split_unknown");'));
  assert(deps.includes("?bst=${encodeURIComponent(bill.buyerStatusToken)}"));
});

Deno.test("#4490 venue-order-staff: the pad answer carries resumed and the bill's own money", () => {
  const response = syncBody("venueBillResponse", "venueBillDepsFor");
  assert(response.includes("if (!sent.ok) return fail(sent.code);"));
  assertEquals(response.split("resumed: sent.resumed,").length, 3);
  assertEquals(response.split("totalCents: sent.totalCents,").length, 3);
  assertEquals(response.split("currency: sent.currency,").length, 3);
  assertEquals(response.split("buyerStatusToken: sent.buyerStatusToken,").length, 3);
});
