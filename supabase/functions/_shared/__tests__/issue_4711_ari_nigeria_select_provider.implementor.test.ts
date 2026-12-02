// Issue #4711 — Ari's set_brand_payout_country must never report Nigeria as
// done when brand-paystack-onboard select_provider (the payout-hold stamp that
// lets the brand sell online) failed. It retries once; a second failure is a
// logged server error and a ToolError.
// FAILS-ON-REVERT: restoring the old `catch (_error) { nigeriaPayoutsReady =
// false }` makes test 1 resolve with a success object instead of rejecting.
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { executeSetBrandPayoutCountry } from "../agentBrandSetupTools.ts";
import { ToolError } from "../agentToolHelpers.ts";

const BRAND = "47110000-0000-4000-b000-0000000000a1";

function fakeClient(invokeOutcomes: Array<"ok" | "fail" | 401 | 403>) {
  const rpcCalls: string[] = [];
  const invoked: Array<{ name: string; body: unknown }> = [];
  let index = 0;
  return {
    rpcCalls,
    invoked,
    client: {
      rpc: (name: string) => {
        rpcCalls.push(name);
        return Promise.resolve({ data: { payout_country: "NG", default_currency: "NGN" }, error: null });
      },
      functions: {
        invoke: (name: string, options: { body: unknown }) => {
          invoked.push({ name, body: options.body });
          const outcome = invokeOutcomes[Math.min(index, invokeOutcomes.length - 1)];
          index++;
          if (outcome === "ok") return Promise.resolve({ data: { payment_provider: "paystack" }, error: null });
          const status = outcome === "fail" ? 500 : outcome;
          return Promise.resolve({
            data: null,
            error: { message: "Edge Function returned a non-2xx status code", context: { status } },
          });
        },
      },
    },
  };
}

async function captureErrors<T>(fn: () => Promise<T>): Promise<{ lines: string[]; result: Promise<T> }> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  try {
    const result = fn();
    await result.catch(() => {});
    return { lines, result };
  } finally {
    console.error = original;
  }
}

Deno.test("#4711 1 — select_provider failing twice is a ToolError, never success, and is logged", async () => {
  const f = fakeClient(["fail", "fail"]);
  const { lines, result } = await captureErrors(() =>
    executeSetBrandPayoutCountry({ brand_id: BRAND, country_code: "NG" }, f.client as never)
  );
  const error = await assertRejects(() => result, ToolError);
  assertEquals((error as ToolError).code, "NIGERIA_PAYMENTS_NOT_READY");
  assert((error as ToolError).message.includes("online payments for this brand aren't ready yet"));
  assert((error as ToolError).user_reason.includes("Mingla has been told"));
  assertEquals(f.invoked.length, 2, "select_provider is retried exactly once");
  for (const call of f.invoked) {
    assertEquals(call.name, "brand-paystack-onboard");
    assertEquals(call.body, { action: "select_provider", brand_id: BRAND });
  }
  assert(
    lines.some((line) => line.includes("ari_nigeria_select_provider_failed") && line.includes(BRAND)),
    `expected a server error log, got: ${lines.join("\n")}`,
  );
});

Deno.test("#4711 2 — one failure then success: the retry recovers and reports done", async () => {
  const f = fakeClient(["fail", "ok"]);
  const result = await executeSetBrandPayoutCountry({ brand_id: BRAND, country_code: "NG" }, f.client as never);
  assertEquals(f.invoked.length, 2);
  assertEquals(result.country_code, "NG");
  assertEquals(result.payout_provider, "paystack");
  assertEquals(Object.hasOwn(result, "follow_up"), false);
});

Deno.test("#4711 3 — first try succeeds: exactly one select_provider call", async () => {
  const f = fakeClient(["ok"]);
  const result = await executeSetBrandPayoutCountry({ brand_id: BRAND, country_code: "NG" }, f.client as never);
  assertEquals(f.invoked.length, 1);
  assertEquals(result.currency, "NGN");
});

Deno.test("#4711 4 — a non-Nigerian country never calls select_provider", async () => {
  const f = fakeClient(["fail"]);
  f.client.rpc = () =>
    Promise.resolve({ data: { payout_country: "GB", default_currency: "GBP" }, error: null });
  const result = await executeSetBrandPayoutCountry({ brand_id: BRAND, country_code: "GB" }, f.client as never);
  assertEquals(f.invoked.length, 0);
  assertEquals(result.payout_provider, "stripe");
});

for (const status of [401, 403] as const) {
  Deno.test(`#4711 rework P3-2 — select_provider refusing the caller (${status}) asks for an owner or admin, with no retry and no alert`, async () => {
    const f = fakeClient([status]);
    const { lines, result } = await captureErrors(() =>
      executeSetBrandPayoutCountry({ brand_id: BRAND, country_code: "NG" }, f.client as never)
    );
    const error = await assertRejects(() => result, ToolError);
    assertEquals((error as ToolError).code, "NIGERIA_PAYOUTS_NEED_OWNER");
    assert((error as ToolError).message.includes("Ask a brand owner or admin to set the bank country"));
    assertEquals(f.invoked.length, 1, "a refusal is not retried");
    assertEquals(
      lines.filter((line) => line.includes("ari_nigeria_select_provider_failed")).length,
      0,
      "a permission refusal raises no payments-not-ready alert",
    );
  });
}
