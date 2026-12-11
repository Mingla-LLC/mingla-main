// #4847 U10 (S20, S22.12): the Forms qualifier block in the one form contract.
// MINGLA-INVARIANT: I-4452-ONE-FORM-RULESET | issue #4847 | the qualifier answer rules are the same in TS and SQL (vectors
//   embedded in issue_4847_forms_qualifier.implementor.pg17.test.sql, regenerated here).
//
//   Q-1  the pg17 suite embeds exactly today's TS qualifier vectors
//   Q-2  ask mode needs the picked ICP and an answer; fixed mode takes the field's own ICP
//   Q-3  only shapes are checked here: keys and answer keys; points or a grade sent by a page are dropped
//   Q-4  definition rules: one per form, Host or Creator only, fixed needs an ICP, ask must not carry one
//
// FAILS-ON-REVERT: without the qualifier in formsContract.ts, "qualifier" is a bad_type and every check fails.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { qualifierOf, validateAnswers, validateDefinition } from "../_shared/formsContract.ts";
import { ASK_DEF, BEGIN_MARK, END_MARK, FIXED_DEF, qualifierVectors, SQL_SUITE, sqlBlock } from "./issue_4847_qualifier_vectors.ts";
import { TODAY } from "../_shared/__tests__/issue_4452_forms_contract_vectors.ts";

const ROOT = new URL("../../../", import.meta.url);

Deno.test("Q-1 the pg17 suite embeds exactly today's TS qualifier vectors", async () => {
  const text = await Deno.readTextFile(new URL(SQL_SUITE, ROOT));
  const start = text.indexOf(BEGIN_MARK);
  const end = text.indexOf(END_MARK);
  assert(start >= 0 && end > start, "vector markers present");
  assertEquals(text.slice(start, end + END_MARK.length), sqlBlock(),
    "regenerate with: deno run --allow-read --allow-write supabase/functions/__tests__/issue_4847_qualifier_vectors.ts --write");
  const v = qualifierVectors();
  assert(v.some((x) => x.expected.ok) && v.some((x) => !x.expected.ok), "both outcomes covered");
});

Deno.test("Q-2 ask needs the picked ICP and an answer; fixed takes its own ICP", () => {
  const ask = ASK_DEF.fields.find((f) => f.type === "qualifier")!;
  const fixed = FIXED_DEF.fields.find((f) => f.type === "qualifier")!;
  assertEquals(qualifierOf(ask, { answers: { cr_reach: "a" } }), { code: "required" });
  assertEquals(qualifierOf(ask, { icp: "ambassador", answers: {} }), { code: "required" });
  assertEquals(qualifierOf(ask, { icp: "ambassador", answers: { cr_reach: "a" } }), { icp: "ambassador", answers: { cr_reach: "a" } });
  assertEquals(qualifierOf(fixed, { answers: { cr_reach: "b" } }), { icp: "ambassador", answers: { cr_reach: "b" } });
  assertEquals(qualifierOf(fixed, { icp: "ugc_one_off", answers: { cr_reach: "b" } }), { code: "invalid" });
  const r = validateAnswers(ASK_DEF, { name: "Ada Okafor", email: "ada@example.org", phone: { country: "NG", dial: "+234", number: "801 234 5678" },
    what_do_you_make: "Both", your_main_social: { platform: "instagram", value: "@ada" }, city: { label: "Lagos" } }, TODAY);
  assertEquals(r.errors, [{ key: "qualify", code: "required" }]);
});

Deno.test("Q-3 shapes only: bad keys refused; points and a grade from a page are dropped", () => {
  const ask = ASK_DEF.fields.find((f) => f.type === "qualifier")!;
  assertEquals(qualifierOf(ask, { icp: "ambassador", answers: { "Cr Reach": "a" } }), { code: "invalid" });
  assertEquals(qualifierOf(ask, { icp: "ambassador", answers: { cr_reach: "a" }, points: 50, grade: "A" }),
    { icp: "ambassador", answers: { cr_reach: "a" } });
});

Deno.test("Q-4 definition rules", () => {
  assertEquals(validateDefinition(ASK_DEF), []);
  assertEquals(validateDefinition(FIXED_DEF), []);
  const local = { ...structuredClone(ASK_DEF), audience: "local" };
  assert(validateDefinition(local).some((e) => e.code === "qualifier_audience"));
  const two = { ...structuredClone(ASK_DEF) };
  two.fields = [...two.fields, { key: "qualify2", type: "qualifier", label: "B", required: false, mode: "ask" }];
  assert(validateDefinition(two).some((e) => e.code === "duplicate_singleton"));
});
