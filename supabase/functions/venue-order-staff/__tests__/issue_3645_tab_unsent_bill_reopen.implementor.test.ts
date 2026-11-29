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

const WRAP = "return await withUnsentTabBillReopen(supabase, sessionId, async () => {";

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
  for (const provider of [
    "paystack_reference: reference",
    "paystackInitializeTransaction({",
    "stripeTicketCheckout()",
    "paymentIntents.create(",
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
    /import \{\s*applyVenueOrderReprice,\s*withUnsentTabBillReopen,\s*\} from "\.\.\/_shared\/venueTabBill\.ts";/
      .test(source),
  );
  // Both RPCs are called only by the helper.
  assertEquals(/rpc\(\s*"issue_3645_/.test(source), false);
});
