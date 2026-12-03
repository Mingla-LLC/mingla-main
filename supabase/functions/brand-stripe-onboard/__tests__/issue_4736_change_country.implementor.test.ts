// MINGLA-INVARIANT: I-4736-CHANGE-COUNTRY-DELETE-FIRST | issue #4736 | change_country applies the live rule (nothing submitted, no charges/payouts, no money movement), deletes the unused payment account at the partner BEFORE any local change, stops with 409 if the partner refuses, and only then calls the locked RPC; a re-onboard never reuses a deleted account.
/**
 * #4736 S4 (T6) — brand-stripe-onboard `change_country`.
 *
 * FAILS-ON-REVERT: calling the RPC before the delete, ignoring a delete
 * refusal, or skipping the live rule fails a test below; dropping the reuse
 * check from index.ts fails the last test.
 */
import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";

import {
  changePayoutCountry,
  type ChangeCountryDeps,
  isGoneStripeAccount,
} from "../changeCountry.ts";

type Calls = string[];

function deps(over: Partial<ChangeCountryDeps> = {}, calls: Calls = []): ChangeCountryDeps {
  return {
    readBrand: async () => ({ payout_country: "GB", paystack_subaccount_code: null }),
    readAttachedAccount: async () => ({
      stripe_account_id: "acct_test4736",
      country: "GB",
      charges_enabled: false,
      payouts_enabled: false,
    }),
    retrieveAccount: async () => {
      calls.push("retrieve");
      return { details_submitted: false, charges_enabled: false, payouts_enabled: false };
    },
    hasLocalMoneyMovement: async () => {
      calls.push("money");
      return false;
    },
    deleteAccount: async (id) => {
      calls.push(`delete:${id}`);
      return { id, object: "account", deleted: true };
    },
    rpcChange: async (country, deleted) => {
      calls.push(`rpc:${country}:${deleted}`);
      return { ok: true };
    },
    audit: async (action) => {
      calls.push(`audit:${action}`);
    },
    ...over,
  };
}

Deno.test("happy: Stripe -> Stripe (GB -> IE) deletes the unused account first, then changes, then audits", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(deps({}, calls), { country: "ie" });
  assertEquals(r.status, 200);
  assertEquals(r.body, { payout_country: "IE", changed: true });
  assertEquals(calls, [
    "retrieve",
    "money",
    "delete:acct_test4736",
    "rpc:IE:acct_test4736",
    "audit:stripe_connect.country_changed",
  ]);
});

Deno.test("happy: Stripe -> Paystack (GB -> NG) takes the same path", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(deps({}, calls), { country: "NG" });
  assertEquals(r.status, 200);
  assert(calls.includes("rpc:NG:acct_test4736"));
});

Deno.test("happy: Paystack with no subaccount -> Stripe skips the partner entirely", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({
      readBrand: async () => ({ payout_country: "NG", paystack_subaccount_code: null }),
      readAttachedAccount: async () => null,
    }, calls),
    { country: "GB" },
  );
  assertEquals(r.status, 200);
  assertEquals(calls, ["rpc:GB:null", "audit:stripe_connect.country_changed"]);
});

Deno.test("same country is a no-op", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(deps({}, calls), { country: "GB" });
  assertEquals(r, { status: 200, body: { payout_country: "GB", changed: false } });
  assertEquals(calls, []);
});

Deno.test("adversarial: details submitted at the partner -> 409, nothing deleted, nothing changed", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({
      retrieveAccount: async () => ({ details_submitted: true, charges_enabled: false, payouts_enabled: false }),
    }, calls),
    { country: "IE" },
  );
  assertEquals(r.status, 409);
  assertEquals(r.body.reason, "details_submitted");
  assert(!calls.some((c) => c.startsWith("delete") || c.startsWith("rpc")));
  assert(calls.includes("audit:stripe_connect.country_change_locked"));
});

Deno.test("adversarial: money already moved, or charges/payouts on -> 409 before any delete", async () => {
  for (const over of [
    { hasLocalMoneyMovement: async () => true },
    { retrieveAccount: async () => ({ details_submitted: false, charges_enabled: true, payouts_enabled: false }) },
    { retrieveAccount: async () => ({ details_submitted: false, charges_enabled: false, payouts_enabled: true }) },
  ] as Partial<ChangeCountryDeps>[]) {
    const calls: Calls = [];
    const r = await changePayoutCountry(deps(over, calls), { country: "IE" });
    assertEquals(r.status, 409);
    assert(!calls.some((c) => c.startsWith("delete") || c.startsWith("rpc")));
  }
});

Deno.test("adversarial: the partner refuses the delete -> 409 stripe_delete_rejected and the RPC never runs", async () => {
  for (const deleteAccount of [
    async () => { throw new Error("cannot delete"); },
    async () => ({ id: "acct_test4736", deleted: false }),
  ]) {
    const calls: Calls = [];
    const r = await changePayoutCountry(deps({ deleteAccount }, calls), { country: "IE" });
    assertEquals(r.status, 409);
    assertEquals(r.body.reason, "stripe_delete_rejected");
    assert(!calls.some((c) => c.startsWith("rpc")));
  }
});

Deno.test("adversarial: the partner's state is unknown -> 409, nothing deleted", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({ retrieveAccount: async () => { throw new Error("network down"); } }, calls),
    { country: "IE" },
  );
  assertEquals(r.status, 409);
  assertEquals(r.body.reason, "stripe_state_unknown");
  assert(!calls.some((c) => c.startsWith("delete") || c.startsWith("rpc")));
});

Deno.test("adversarial: a Paystack subaccount locks the country with no partner call", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({ readBrand: async () => ({ payout_country: "NG", paystack_subaccount_code: "ACCT_4736" }) }, calls),
    { country: "GB" },
  );
  assertEquals(r.status, 409);
  assertEquals(calls, ["audit:stripe_connect.country_change_locked"]);
});

Deno.test("adversarial: the locked RPC refusal (row-lock re-check) maps to 409 with its reason", async () => {
  const r = await changePayoutCountry(
    deps({ rpcChange: async () => ({ ok: false, locked: true, detail: "details_submitted", message: "payout_country_locked" }) }),
    { country: "IE" },
  );
  assertEquals(r.status, 409);
  assertEquals(r.body.reason, "details_submitted");
});

Deno.test("adversarial: bad country input never reaches the partner", async () => {
  for (const country of [undefined, "", "GBR", "1A", 7]) {
    const calls: Calls = [];
    const r = await changePayoutCountry(deps({}, calls), { country });
    assertEquals(r.status, 400);
    assertEquals(calls, []);
  }
  const unsupported = await changePayoutCountry(
    deps({ rpcChange: async () => ({ ok: false, locked: false, detail: null, message: "payout_country_unsupported" }) }),
    { country: "ZZ" },
  );
  assertEquals(unsupported.status, 400);
});

Deno.test("an already-deleted account is not deleted twice", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({ retrieveAccount: async () => { throw Object.assign(new Error("No such account"), { code: "account_invalid" }); } }, calls),
    { country: "IE" },
  );
  assertEquals(r.status, 200);
  assert(!calls.some((c) => c.startsWith("delete")));
  assert(calls.includes("rpc:IE:acct_test4736"));
});

Deno.test("gone-account detection", () => {
  assert(isGoneStripeAccount({ deleted: true }));
  assert(isGoneStripeAccount({ code: "resource_missing" }));
  assert(isGoneStripeAccount({ raw: { code: "account_invalid" } }));
  assert(isGoneStripeAccount({ statusCode: 404 }));
  assert(!isGoneStripeAccount({ statusCode: 500, message: "boom" }));
  assert(!isGoneStripeAccount(null));
});

Deno.test("wiring: change_country is owner-gated and the reuse check confirms a detached account live", async () => {
  const source = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  const perm = source.indexOf('"biz_can_mutate_payouts_for_brand"');
  const change = source.indexOf("if (isChangeCountry) {");
  assert(perm > -1 && change > perm, "owner check before change_country");
  assert(source.includes("buildChangeCountryDeps({"));
  const deps = await Deno.readTextFile(new URL("../changeCountry.ts", import.meta.url));
  assert(deps.includes('supabase.rpc("issue_4736_change_payout_country_internal"'));
  const reuse = source.indexOf("let reusable = true;");
  const reactivate = source.indexOf("// Same-country reactivation: reuse Stripe account");
  assert(reuse > -1 && reactivate > reuse, "the live reuse check runs before reactivation");
  assert(source.includes("if (countryMatches && !reusable) {"));
});
