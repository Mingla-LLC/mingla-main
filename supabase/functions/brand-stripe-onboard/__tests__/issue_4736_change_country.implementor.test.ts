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

import { decideSameCountryReuse } from "../reuseDecision.ts";
import { rowMarkedDeletedByMingla, wasDeletedByMingla } from "../../_shared/partnerAccountDeletion.ts";
import {
  changePayoutCountry,
  type ChangeCountryDeps,
  countryChangeStatus,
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
    deletedByUs: async () => false,
    recordDeleted: async (id) => {
      calls.push(`record:${id}`);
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
    "record:acct_test4736",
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
  assert(calls.includes("record:acct_test4736"), "the delete is recorded locally before the RPC");
  // Retry, with the partner's REAL answer for an account we deleted
  // (403 account_invalid): the local record decides; no read, no 2nd delete.
  const retry: Calls = [];
  const second = await changePayoutCountry(
    deps({
      precheck: async (c) => {
        retry.push(`precheck:${c}`);
        return { ok: true, reason: null, attached_stripe_account_id: "acct_test4736", attached_partner_deleted: true };
      },
      retrieveAccount: async () => {
        retry.push("retrieve");
        throw Object.assign(new Error("does not have access to account"), { code: "account_invalid", statusCode: 403 });
      },
    }, retry),
    { country: "IE" },
  );
  assertEquals(second.status, 200);
  assert(!retry.some((c) => c === "retrieve" || c.startsWith("delete")));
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
  assert(source.includes('body?.action === "country_change_status"'));
  assert(source.includes("if (countryMatches && !reusable) {"));
});

Deno.test("rework 4 P1-2: round trip GB -> NG -> GB with the partner's real answer (403 account_invalid for our deleted account)", async () => {
  // GB -> NG: the attached GB account is deleted and recorded.
  const first: Calls = [];
  const toNg = await changePayoutCountry(deps({}, first), { country: "NG" });
  assertEquals(toNg.status, 200);
  assert(first.includes("record:acct_test4736"));
  // NG -> GB: nothing attached any more (Paystack, no subaccount).
  const back: Calls = [];
  const toGb = await changePayoutCountry(
    deps({
      readBrand: async () => ({ payout_country: "NG" }),
      precheck: async (c) => {
        back.push(`precheck:${c}`);
        return { ok: true, reason: null, attached_stripe_account_id: null };
      },
    }, back),
    { country: "GB" },
  );
  assertEquals(toGb.status, 200);
  assertEquals(back, ["precheck:GB", "rpc:GB:null", "audit:stripe_connect.country_changed"]);
});

Deno.test("rework 4 P1-2: our audited delete counts as gone even when partner_deleted_at was not stored", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({
      deletedByUs: async (id) => {
        calls.push(`ours:${id}`);
        return true;
      },
      retrieveAccount: async () => {
        calls.push("retrieve");
        throw Object.assign(new Error("account_invalid"), { code: "account_invalid" });
      },
    }, calls),
    { country: "IE" },
  );
  assertEquals(r.status, 200);
  assert(!calls.some((c) => c === "retrieve" || c.startsWith("delete")));
});

Deno.test("rework 4 P1-2: a bare account_invalid on an account we did NOT delete is still unknown (503)", async () => {
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({ retrieveAccount: async () => { throw Object.assign(new Error("account_invalid"), { code: "account_invalid", statusCode: 403 }); } }, calls),
    { country: "IE" },
  );
  assertEquals(r.status, 503);
  assert(!calls.some((c) => c.startsWith("delete") || c.startsWith("rpc")));
});

Deno.test("rework 4 P1-1: information still due but nothing submitted -> changeable (the setup state is not the rule)", async () => {
  const r = await countryChangeStatus(deps({
    retrieveAccount: async () => ({ details_submitted: false, charges_enabled: false, payouts_enabled: false }),
  }));
  assertEquals(r, { status: 200, body: { changeable: true, reason: null } });
  const submitted = await countryChangeStatus(deps({
    retrieveAccount: async () => ({ details_submitted: true, charges_enabled: false, payouts_enabled: false }),
  }));
  assertEquals(submitted.body, { changeable: false, reason: "details_submitted" });
  const unknown = await countryChangeStatus(deps({ retrieveAccount: async () => { throw new Error("down"); } }));
  assertEquals(unknown.body, { changeable: null, reason: "stripe_state_unknown" });
  const noCountry = await countryChangeStatus(deps({ readBrand: async () => ({ payout_country: null }) }));
  assertEquals(noCountry.body, { changeable: null, reason: "country_not_set" }, "rework 5: never a blind true");
  const notOwner = await countryChangeStatus(deps({
    precheck: async () => ({ ok: false, reason: "forbidden", attached_stripe_account_id: null }),
  }));
  assertEquals(notOwner.body, { changeable: false, reason: "forbidden" });
});

Deno.test("rework 4 P1-1: the status question never deletes or changes anything", async () => {
  const calls: Calls = [];
  await countryChangeStatus(deps({}, calls));
  assert(!calls.some((c) => c.startsWith("delete") || c.startsWith("rpc") || c.startsWith("record")));
});

Deno.test("rework 5 wiring: onboarding decides same-country reuse through decideSameCountryReuse; refresh-status never polls detached/deleted rows", async () => {
  const onboard = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  assert(onboard.includes("decision = await decideSameCountryReuse({"));
  assert(onboard.includes('if (decision === "unknown") {'));
  assert(onboard.includes('reusable = decision === "reuse";'));
  assert(!onboard.includes("if (wasDetached || existingSca.partner_deleted_at) {"), "a detached row alone must not block revival");
  const refresh = await Deno.readTextFile(new URL("../../brand-stripe-refresh-status/index.ts", import.meta.url));
  const skip = refresh.indexOf("if (scaRow.detached_at !== null || rowMarkedDeletedByMingla(scaRow)) {");
  const retrieve = refresh.indexOf("account = await stripe.accounts.retrieve(");
  assert(skip > -1 && retrieve > skip, "refresh-status answers detached/deleted rows before any partner read");
});

// ── rework 5: same-country reconnect (review blocker) ───────────────────────
const accountInvalid = () => Object.assign(new Error("does not have access to account"), { code: "account_invalid", statusCode: 403 });

Deno.test("rework 5 BLOCKER: disconnect refused by the partner (account still live), then same-country reconnect revives the SAME account", async () => {
  const decision = await decideSameCountryReuse({
    detached: true,
    markedDeleted: false,
    deletedByUs: async () => false,
    retrieve: async () => ({ id: "acct_test4736live", details_submitted: true, charges_enabled: true, payouts_enabled: true }),
  });
  assertEquals(decision, "reuse");
});

Deno.test("rework 5: disconnect confirmed deleted (recorded by us), then reconnect creates a NEW account — no partner read needed", async () => {
  let reads = 0;
  for (const proof of [
    { markedDeleted: true, deletedByUs: async () => false },
    { markedDeleted: false, deletedByUs: async () => true },
  ]) {
    const decision = await decideSameCountryReuse({
      detached: true,
      ...proof,
      retrieve: async () => { reads += 1; throw accountInvalid(); },
    });
    assertEquals(decision, "create_new");
  }
  assertEquals(reads, 0);
});

Deno.test("rework 5: a detached account we did NOT delete with a bare account_invalid is unknown (502), never a silent new account", async () => {
  const detached = await decideSameCountryReuse({
    detached: true,
    markedDeleted: false,
    deletedByUs: async () => false,
    retrieve: async () => { throw accountInvalid(); },
  });
  assertEquals(detached, "unknown");
  const attached = await decideSameCountryReuse({
    detached: false,
    markedDeleted: false,
    deletedByUs: async () => false,
    retrieve: async () => { throw accountInvalid(); },
  });
  assertEquals(attached, "reuse", "attached + unknown keeps the account, as before #4736");
  const gone = await decideSameCountryReuse({
    detached: true,
    markedDeleted: false,
    deletedByUs: async () => false,
    retrieve: async () => { throw Object.assign(new Error("No such account"), { code: "resource_missing" }); },
  });
  assertEquals(gone, "create_new");
});

Deno.test("pass 6: main's legacy detach_completed (attached at the time) counts as our delete -> reconnect creates a NEW account; a no-op one does not", async () => {
  const fake = (before: unknown) => ({
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        limit: async () => ({ data: table === "audit_log" ? [{ action: "stripe_connect.detach_completed", before }] : [], error: null }),
        maybeSingle: async () => ({ data: { partner_deleted_at: null }, error: null }),
      };
      return q;
    },
  });
  const live = async () => ({ id: "acct_test4736", details_submitted: true, charges_enabled: true });
  const deleted = await decideSameCountryReuse({
    detached: true,
    markedDeleted: false,
    deletedByUs: () => wasDeletedByMingla(fake({ detached_at: null }), "b", "acct_test4736"),
    retrieve: live,
  });
  assertEquals(deleted, "create_new");
  const noOp = await decideSameCountryReuse({
    detached: true,
    markedDeleted: false,
    deletedByUs: () => wasDeletedByMingla(fake({ detached_at: "2026-11-30T10:00:00Z" }), "b", "acct_test4736"),
    retrieve: live,
  });
  assertEquals(noOp, "reuse");
});

// ── rework 7 (device P1-A): the mark is about an ACCOUNT, not the row ──────
Deno.test("rework 7 P1-A: a mark left over from the deleted account never makes the new live account look deleted", () => {
  const stale = { stripe_account_id: "acct_new_live", partner_deleted_at: "2026-12-04T00:45:20Z", partner_deleted_account_id: "acct_old_deleted" };
  assertEquals(rowMarkedDeletedByMingla(stale), false);
  assertEquals(rowMarkedDeletedByMingla({ ...stale, partner_deleted_account_id: null }), false, "a mark with no account id proves nothing");
  assertEquals(rowMarkedDeletedByMingla({ ...stale, partner_deleted_account_id: "acct_new_live" }), true);
  assertEquals(rowMarkedDeletedByMingla(null), false);
});

Deno.test("rework 7 P1-A: after GB->NG->GB, a later GB->IE on the NEW live account runs the live checks and DELETES it", async () => {
  // The row now holds the new live account; the old mark (if any survived) is about the old id.
  const staleRowClient = {
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        limit: async () => ({ data: table === "audit_log" ? [] : [], error: null }),
        maybeSingle: async () => ({
          data: { stripe_account_id: "acct_new_live", partner_deleted_at: "2026-12-04T00:45:20Z", partner_deleted_account_id: "acct_old_deleted" },
          error: null,
        }),
      };
      return q;
    },
  };
  const calls: Calls = [];
  const r = await changePayoutCountry(
    deps({
      precheck: async (c) => {
        calls.push(`precheck:${c}`);
        return { ok: true, reason: null, attached_stripe_account_id: "acct_new_live", attached_partner_deleted: false };
      },
      deletedByUs: (id) => wasDeletedByMingla(staleRowClient, "b", id),
    }, calls),
    { country: "IE" },
  );
  assertEquals(r.status, 200);
  assertEquals(calls.slice(0, 4), ["precheck:IE", "retrieve", "money", "delete:acct_new_live"]);
});

Deno.test("rework 7 P1-A: after a confirmed-delete disconnect, the reconnect's new account is treated as live (reuse decision reads the id-tied mark)", async () => {
  const decision = await decideSameCountryReuse({
    detached: false,
    markedDeleted: rowMarkedDeletedByMingla({ stripe_account_id: "acct_new_live", partner_deleted_at: "2026-12-04T00:50:00Z", partner_deleted_account_id: "acct_old_deleted" }),
    deletedByUs: async () => false,
    retrieve: async () => ({ id: "acct_new_live", details_submitted: false }),
  });
  assertEquals(decision, "reuse");
});

Deno.test("rework 7 P1-A wiring: every reader goes through rowMarkedDeletedByMingla", async () => {
  const onboard = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  const refresh = await Deno.readTextFile(new URL("../../brand-stripe-refresh-status/index.ts", import.meta.url));
  const shared = await Deno.readTextFile(new URL("../../_shared/partnerAccountDeletion.ts", import.meta.url));
  assert(onboard.includes("markedDeleted: rowMarkedDeletedByMingla(existingSca),"));
  assert(onboard.includes("existingSca.detached_at !== null || rowMarkedDeletedByMingla(existingSca)"));
  assert(!/existingSca\.partner_deleted_at\)/.test(onboard));
  assert(refresh.includes("if (scaRow.detached_at !== null || rowMarkedDeletedByMingla(scaRow)) {"));
  assert(!/scaRow\.partner_deleted_at\)/.test(refresh));
  assert(shared.includes("if (rowMarkedDeletedByMingla(row)) return true;"));
});
