// #4842 — Admin keeps every creator rate in its own currency and marks the ones
// the creator's bank can't be paid in, so ops can see who still needs to
// reprice. The PostgreSQL suite (issue_4842_creator_bank_first_currency) proves
// admin_creator_detail sends needs_reprice and bank_currency.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { packageStatus } from "../../lib/creatorPrograms.js";

test("a rate in another currency reads Needs reprice with the bank's currency", () => {
  assert.deepEqual(packageStatus({ active: true, currency: "USD", needs_reprice: true, bank_currency: "NGN" }),
    { variant: "warning", label: "Needs reprice (bank pays NGN)" });
});

test("a matching rate stays Active, and a turned-off rate stays Off", () => {
  assert.deepEqual(packageStatus({ active: true, currency: "NGN", needs_reprice: false, bank_currency: "NGN" }), { variant: "success", label: "Active" });
  assert.deepEqual(packageStatus({ active: false, currency: "USD", needs_reprice: true, bank_currency: "NGN" }), { variant: "default", label: "Off" });
});

test("the Rates table shows the status from packageStatus", () => {
  const page = fs.readFileSync(path.resolve(import.meta.dirname, "../../components/programs/CreatorProgramSection.jsx") /* [TEST-MOD #4847] M60 */, "utf8");
  assert.match(page, /<Badge variant=\{packageStatus\(p\)\.variant\}>\{packageStatus\(p\)\.label\}<\/Badge>/);
  assert.doesNotMatch(page, /p\.active \? "Active" : "Off"/);
});
