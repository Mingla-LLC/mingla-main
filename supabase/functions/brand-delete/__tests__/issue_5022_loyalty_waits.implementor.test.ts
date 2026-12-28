// Issue #5022 — a brand people are collecting with is not deleted: the card
// starts closing first, and the refusal carries the words and the day.
// MINGLA-INVARIANT: I-5022-BRAND-DELETE-CLOSES-CARD-FIRST | issue #5022 | runBrandDelete starts the closing before it answers, and never touches a payment account
// FAILS-ON-REVERT: return check.blockers without calling closeLoyalty and test 1 fails.
import { assertEquals, assertRejects } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { type BrandDeleteDeps, runBrandDelete } from "../../_shared/brandDelete.ts";
import { executeDeleteBrandViaCore } from "../../_shared/agentBrandSetupTools.ts";

const BRAND = "50220000-0000-4000-b000-0000000000d1";
const OWNER = "50220000-0000-4000-a000-0000000000d1";
const WORDS = "People are collecting on your loyalty card. It’s closing now, and you can delete the brand after Jun 22, 2027.";
const SEEN = { code: "loyalty_collecting", count: 3, message: "Deleting the brand closes the card first." };
const CLOSING = { code: "loyalty_collecting", count: 3, last_use_on: "2027-06-22", closing: true, message: WORDS };

function deps(over: Partial<BrandDeleteDeps>, blockers: unknown[] = [SEEN]) {
  const log: string[] = [];
  const d: BrandDeleteDeps = {
    readBrand: () => Promise.resolve({ name: "Lantern Room", account_id: OWNER, deleted_at: null }),
    blockers: () => Promise.resolve({ blockers, is_draft: false, stripe_account_id: "acct_1", paystack_subaccount_code: null }),
    closeLoyalty: () => { log.push("close_loyalty"); return Promise.resolve(CLOSING); },
    stripeBalance: () => { log.push("balance"); return Promise.resolve([]); },
    paystackSetActive: () => { log.push("paystack"); return Promise.resolve(); },
    stripeDeleteAccount: () => { log.push("stripe_del"); return Promise.resolve(); },
    finish: () => { log.push("finish"); return Promise.resolve({ ok: true }); },
    ...over,
  };
  return { d, log };
}
const go = (d: BrandDeleteDeps, name = "Lantern Room", userId = OWNER) => runBrandDelete(d, { brandId: BRAND, userId, mode: "delete", confirmName: name });

Deno.test("#5022 1 — refused in plain words, closing started, no payment account touched", async () => {
  const { d, log } = deps({});
  assertEquals(await go(d), { status: 409, body: { error: "delete_blocked", blockers: [CLOSING], message: WORDS } });
  assertEquals(log, ["close_loyalty"]);
});

Deno.test("#5022 2 — the wrong name or the wrong person closes nothing", async () => {
  const { d, log } = deps({});
  assertEquals((await go(d, "Lantern")).status, 400);
  assertEquals((await go(d, "Lantern Room", "someone-else")).status, 403);
  assertEquals(log, []);
});

Deno.test("#5022 3 — other reasons are kept beside it; without it nothing closes", async () => {
  const both = deps({}, [{ code: "upcoming_events", count: 1 }, SEEN]);
  assertEquals((await go(both.d)).body.blockers, [{ code: "upcoming_events", count: 1 }, CLOSING]);
  const other = deps({}, [{ code: "upcoming_events", count: 1 }]);
  assertEquals((await go(other.d)).body, { error: "delete_blocked", blockers: [{ code: "upcoming_events", count: 1 }] });
  assertEquals(other.log, []);
});

Deno.test("#5022 4 — if the closing can't be saved, the host is never told it started", async () => {
  const { d, log } = deps({ closeLoyalty: () => Promise.reject(new Error("timeout")) });
  assertEquals(await go(d), { status: 500, body: { error: "internal_error" } });
  assertEquals(log, []);
});

Deno.test("#5022 5 — a guest who starts at the last moment still stops it", async () => {
  const { d, log } = deps({ finish: () => Promise.reject(new Error('delete_blocked [{"code": "loyalty_collecting"}]')) }, []);
  assertEquals((await go(d)).body, { error: "delete_blocked", blockers: [CLOSING], message: WORDS });
  assertEquals(log.at(-1), "close_loyalty");
});

Deno.test("#5022 6 — Ari repeats the same words", async () => {
  // deno-lint-ignore no-explicit-any
  const client: any = { functions: { invoke: () => Promise.resolve({ data: null, error: { context: Response.json({ error: "delete_blocked", message: WORDS }, { status: 409 }) } }) } };
  await assertRejects(() => executeDeleteBrandViaCore({ brand_id: BRAND, confirm_phrase: "Lantern Room" }, client), Error, WORDS);
});
