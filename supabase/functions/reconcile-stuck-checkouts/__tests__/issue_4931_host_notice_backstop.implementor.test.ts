// #4931 F-9: the reconcile sweep tells the host about every paid order it
// finalizes, and its 10-minute backstop notifies any paid online order that
// still has no host notice (webhook-finalized ones included). The confirm
// path keeps its send alive with EdgeRuntime.waitUntil (F-9b).
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createReconcileStuckCheckoutsHandler, HOST_NOTICE_BACKSTOP_LIMIT } from "../index.ts";

type Result = { data: unknown; error: { message: string } | null };

// Every table read is empty (no stuck sessions, no holds); rpc answers by name.
function fakeClient(rpc: (fn: string, args: Record<string, unknown>) => Result) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "in", "lt", "eq", "is", "order", "limit", "update", "not", "gt", "lte", "gte"]) {
    chain[m] = () => chain;
  }
  chain.then = (resolve: (v: Result) => unknown) => resolve({ data: [], error: null });
  chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
  return {
    calls,
    from: () => chain,
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve(rpc(fn, args));
    },
  };
}

async function run(rpc: (fn: string) => Result, notifyOrder: (orderId: string) => Promise<boolean>) {
  const client = fakeClient((fn) => rpc(fn));
  const handler = createReconcileStuckCheckoutsHandler({
    serviceClient: () => client as never,
    stripeClient: () => ({}) as never,
    qrTokenPepper: () => "pepper",
    paystackVerifier: () => Promise.reject(new Error("no network in tests")),
    notifyOrder: (_s, orderId) => notifyOrder(orderId),
  });
  const auth = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const res = await handler(new Request("http://x", { method: "POST", headers: { authorization: `Bearer ${auth}` } }));
  return { client, body: await res.json() as Record<string, unknown>, status: res.status };
}

Deno.test("#4931 F-9: every run notifies the paid orders the backstop finds", async () => {
  const notified: string[] = [];
  const { client, body, status } = await run(
    (fn) => fn === "issue_4931_orders_missing_host_notice"
      ? { data: [{ order_id: "o-webhook-only" }, { order_id: "o-cron" }], error: null }
      : { data: [], error: null },
    (orderId) => { notified.push(orderId); return Promise.resolve(true); },
  );
  assertEquals(status, 200);
  assertEquals(notified, ["o-webhook-only", "o-cron"]);
  assertEquals(body.hostNoticesBackfilled, 2);
  const read = client.calls.find((c) => c.fn === "issue_4931_orders_missing_host_notice");
  assertEquals(read?.args, { p_limit: HOST_NOTICE_BACKSTOP_LIMIT });
});

Deno.test("#4931 F-9: a failed backstop read never fails the sweep and notifies nothing", async () => {
  const notified: string[] = [];
  const { body, status } = await run(
    (fn) => fn === "issue_4931_orders_missing_host_notice"
      ? { data: null, error: { message: "boom" } }
      : { data: [], error: null },
    (orderId) => { notified.push(orderId); return Promise.resolve(true); },
  );
  assertEquals(status, 200);
  assertEquals(notified, []);
  // The response keeps its old shape when the backstop did nothing.
  assertEquals("hostNoticesBackfilled" in body, false);
});

Deno.test("#4931 F-9a: both finalize branches of the sweep notify the host", async () => {
  const src = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  const calls = src.match(/if \(orderId\) await notifyOrder\(supabase, orderId\);/g) ?? [];
  assertEquals(calls.length, 2, "the Paystack and the Stripe finalize branches each notify");
});

Deno.test("#4931 F-9b: the confirm path hands the host notice to EdgeRuntime.waitUntil", async () => {
  const src = await Deno.readTextFile(new URL("../../ticket-checkout-confirm/index.ts", import.meta.url));
  assert(src.includes("keepAliveAfterResponse(\n      fireOrderFinalizeNotifications("));
  assert(/runtime\.waitUntil\(task\)/.test(src));
  assert(!/void fireOrderFinalizeNotifications\(/.test(src), "the bare void send is gone");
});
