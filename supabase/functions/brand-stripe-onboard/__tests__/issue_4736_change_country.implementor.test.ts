// MINGLA-INVARIANT: I-4736-CHANGE-COUNTRY-DELETE-FIRST | issue #4736 | change_country applies the live rule (nothing submitted, no charges/payouts, no money movement), deletes the unused payment account at the partner BEFORE any local change, stops with 409 if the partner refuses, and only then calls the locked RPC; a re-onboard never reuses a deleted account.
/**
 * #4736 S4 (T6) — brand-stripe-onboard `change_country`.
 *
 * FAILS-ON-REVERT: running the local pre-check after the delete (or not at
 * all), calling the RPC before the delete, ignoring a delete refusal,
 * treating a temporary failure as "locked" (409), counting anything but
 * resource_missing / deleted:true as gone, or skipping the money check on the
 * gone path fails a test below; dropping the reuse check from index.ts fails
 * the last test.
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
    readBrand: async () => ({ payout_country: "GB" }),
    precheck: async (country) => {
      calls.push(`precheck:${country}`);
      return { ok: true, reason: null, attached_stripe_account_id: "acct_test4736" };
    },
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

const partnerCalls = (calls: Calls): string[] => calls.filter((c) => c === "retrieve" || c.startsWith("delete"));

Deno.test("happy: Stripe -> Stripe (GB -> IE): pre-check, live rule, money, delete, then change, then audit", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(deps({}, calls), { country: "ie" });
  assertEquals(r.status, 200);
  assertEquals(r.body, { payout_country: "IE", changed: true });
  assertEquals(calls, [
    "precheck:IE",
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
      readBrand: async () => ({ payout_country: "NG" }),
      precheck: async (c) => {
        calls.push(`precheck:${c}`);
        return { ok: true, reason: null, attached_stripe_account_id: null };
      },
    }, calls),
    { country: "GB" },
  );
  assertEquals(r.status, 200);
  assertEquals(calls, ["precheck:GB", "rpc:GB:null", "audit:stripe_connect.country_changed"]);
});

Deno.test("same country is a no-op", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(deps({}, calls), { country: "GB" });
  assertEquals(r, { status: 200, body: { payout_country: "GB", changed: false } });
  assertEquals(calls, []);
});

Deno.test("finding 1: a local refusal (not the owner, Paystack bank, payouts, paid orders) stops BEFORE any partner call", async () => {
  for (const [reason, status] of [
    ["forbidden", 403],
    ["details_submitted", 409],
    ["local_money_movement", 409],
    ["payment_account_exists", 409],
    ["country_unsupported", 400],
  ] as const) {
    const calls: Calls = [];
    const r = await changePayoutCountry(
      deps({
        precheck: async () => {
          calls.push("precheck");
          return { ok: false, reason, attached_stripe_account_id: "acct_test4736" };
        },
      }, calls),
      { country: "IE" },
    );
    assertEquals([reason, r.status], [reason, status]);
    assertEquals(partnerCalls(calls), []);
    assert(!calls.some((c) => c.startsWith("rpc")));
  }
});

Deno.test("finding 1: a refusal after the delete (race) is never 'locked': 503 try again, and the retry recovers without a second delete", async () => {
  const calls: Calls = [];
  const first = await changePayoutCountry(
    deps({ rpcChange: async () => ({ ok: false, locked: true, detail: "details_submitted", message: "payout_country_locked" }) }, calls),
    { country: "IE" },
  );
  assertEquals(first.status, 503);
  assertEquals(first.body.reason, "local_change_pending");
  assert(calls.includes("audit:stripe_connect.country_change_after_delete_refused"));
  // Retry: the partner now says the account is gone; nothing is deleted again.
  const retry: Calls = [];
  const second = await changePayoutCountry(
    deps({ retrieveAccount: async () => { retry.push("retrieve"); throw Object.assign(new Error("No such account"), { code: "resource_missing" }); } }, retry),
    { country: "IE" },
  );
  assertEquals(second.status, 200);
  assert(!retry.some((c) => c.startsWith("delete")));
  assert(retry.includes("money"));
  assert(retry.includes("rpc:IE:acct_test4736"));
});

Deno.test("adversarial: details submitted at the partner -> 409 locked, nothing deleted, nothing changed", async () => {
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

Deno.test("finding 2: temporary failures are 503 try-again, never 409 locked", async () => {
  for (const over of [
    { deleteAccount: async () => { throw new Error("cannot delete"); } },
    { deleteAccount: async () => ({ id: "acct_test4736", deleted: false }) },
    { retrieveAccount: async () => { throw new Error("network down"); } },
    { hasLocalMoneyMovement: async () => { throw new Error("db down"); } },
    { precheck: async () => { throw new Error("db down"); } },
  ] as Partial<ChangeCountryDeps>[]) {
    const calls: Calls = [];
    const r = await changePayoutCountry(deps(over, calls), { country: "IE" });
    assertEquals(r.status, 503);
    assertEquals(r.body.error, "try_again");
    assert(!calls.some((c) => c.startsWith("rpc")));
  }
});

Deno.test("finding 3: only resource_missing or deleted:true count as gone; anything else is unknown (503), and the gone path still checks money", async () => {
  for (const err of [
    Object.assign(new Error("account_invalid"), { code: "account_invalid" }),
    Object.assign(new Error("The account does not exist"), { statusCode: 404 }),
    new Error("No such account: acct_x does not exist"),
  ]) {
    const calls: Calls = [];
    const r = await changePayoutCountry(deps({ retrieveAccount: async () => { throw err; } }, calls), { country: "IE" });
    assertEquals(r.status, 503);
    assert(!calls.some((c) => c.startsWith("rpc")));
  }
  const calls: Calls = [];
  const gone = await changePayoutCountry(
    deps({
      retrieveAccount: async () => ({ deleted: true }),
      hasLocalMoneyMovement: async () => { calls.push("money"); return true; },
    }, calls),
    { country: "IE" },
  );
  assertEquals(gone.status, 409);
  assertEquals(gone.body.reason, "local_money_movement");
  assert(calls.includes("money"));
  assert(!calls.some((c) => c.startsWith("rpc") || c.startsWith("delete")));
});

Deno.test("adversarial: bad country input never reaches anything", async () => {
  for (const country of [undefined, "", "GBR", "1A", 7]) {
    const calls: Calls = [];
    const r = await changePayoutCountry(deps({}, calls), { country });
    assertEquals(r.status, 400);
    assertEquals(calls, []);
  }
});

Deno.test("gone-account detection", () => {
  assert(isGoneStripeAccount({ deleted: true }));
  assert(isGoneStripeAccount({ code: "resource_missing" }));
  assert(isGoneStripeAccount({ raw: { code: "resource_missing" } }));
  assert(!isGoneStripeAccount({ code: "account_invalid" }));
  assert(!isGoneStripeAccount({ statusCode: 404 }));
  assert(!isGoneStripeAccount({ message: "does not exist" }));
  assert(!isGoneStripeAccount(null));
});

Deno.test("wiring: change_country is owner-gated, pre-checks, and the reuse check confirms attached and detached accounts live", async () => {
  const source = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  const perm = source.indexOf('"biz_can_mutate_payouts_for_brand"');
  const change = source.indexOf("if (isChangeCountry) {");
  assert(perm > -1 && change > perm, "owner check before change_country");
  assert(source.includes("buildChangeCountryDeps({"));
  const deps = await Deno.readTextFile(new URL("../changeCountry.ts", import.meta.url));
  assert(deps.includes('supabase.rpc("issue_4736_change_payout_country_internal"'));
  assert(deps.includes('supabase.rpc("issue_4736_payout_country_change_precheck"'));
  const reuse = source.indexOf("let reusable = true;");
  const reactivate = source.indexOf("// Same-country reactivation: reuse Stripe account");
  assert(reuse > -1 && reactivate > reuse, "the live reuse check runs before reactivation");
  assert(/let reusable = true;\s*if \(countryMatches\) \{/.test(source), "attached rows are checked too");
  assert(source.includes("if (countryMatches && !reusable) {"));
});
