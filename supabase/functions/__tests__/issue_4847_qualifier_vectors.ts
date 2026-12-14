// #4847 U10: answer vectors for the Forms qualifier block. The TS contract (qualifierOf through validateAnswers)
// computes each expected result; issue_4847_forms_qualifier.implementor.pg17.test.sql embeds the same JSON and asserts
// the SQL mirror (M20's forms_validate_answers wrapper) returns exactly that. issue_4847_qualifier.implementor.test.ts
// regenerates the JSON and fails when the embedded copy drifts.
//
// Regenerate the embedded block (after a deliberate contract change):
//   deno run --allow-read --allow-write supabase/functions/__tests__/issue_4847_qualifier_vectors.ts --write
import { type FormDefinition, validateAnswers } from "../_shared/formsContract.ts";
import { CREATORS_DEF, TODAY } from "../_shared/__tests__/issue_4452_forms_contract_vectors.ts";

export const SQL_SUITE = "supabase/migrations/__tests__/issue_4847_forms_qualifier.implementor.pg17.test.sql";
export const BEGIN_MARK = "-- BEGIN #4847 QUALIFIER VECTORS (generated; do not edit by hand)";
export const END_MARK = "-- END #4847 QUALIFIER VECTORS";

/** The Creators form with a required "ask" qualifier, and one with an optional "fixed" one. */
export const ASK_DEF: FormDefinition = {
  ...structuredClone(CREATORS_DEF),
  fields: [...structuredClone(CREATORS_DEF.fields), { key: "qualify", type: "qualifier", label: "A few questions", required: true, mode: "ask" }],
};
export const FIXED_DEF: FormDefinition = {
  ...structuredClone(CREATORS_DEF),
  fields: [...structuredClone(CREATORS_DEF.fields), { key: "qualify", type: "qualifier", label: "A few questions", required: false, mode: "fixed", icp: "ambassador" }],
};

const BASE = {
  name: "Ada Okafor", email: "ada@example.org", phone: { country: "NG", dial: "+234", number: "801 234 5678" },
  what_do_you_make: "Both", your_main_social: { platform: "instagram", value: "@ada.films" },
  city: { label: "Lagos, Nigeria", city: "Lagos", country: "NG" },
};

const QUALIFIERS: unknown[] = [
  undefined,
  null,
  "",
  "ambassador",
  [],
  ["a"],
  42,
  {},
  { icp: "ambassador" },
  { icp: "ambassador", answers: {} },
  { icp: "ambassador", answers: { cr_reach: "a" } },
  { icp: "ambassador", answers: { cr_reach: "a", cr_posts: "b", next: "c" } },
  { icp: "ugc_one_off", answers: { cr_reach: "a" } },
  { answers: { cr_reach: "a" } },
  { icp: "Ambassador", answers: { cr_reach: "a" } },
  { icp: "a", answers: { cr_reach: "a" } },
  { icp: 7, answers: { cr_reach: "a" } },
  { icp: null, answers: { cr_reach: "a" } },
  { icp: "ambassador", answers: { "Cr Reach": "a" } },
  { icp: "ambassador", answers: { cr_reach: "A" } },
  { icp: "ambassador", answers: { cr_reach: 3 } },
  { icp: "ambassador", answers: { cr_reach: "" } },
  { icp: "ambassador", answers: ["a"] },
  { icp: "ambassador", answers: "a" },
  { icp: "ambassador", answers: null },
  { icp: "ambassador", answers: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`q${i}`, "a"])) },
  { icp: "ambassador", answers: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`q${i}`, "a"])) },
  { icp: "ambassador", answers: { cr_reach: "a" }, points: 50, grade: "A" },
];

export interface QualifierVector { def: "ask" | "fixed"; i: number; answers: Record<string, unknown>; expected: ReturnType<typeof validateAnswers> }

export function qualifierVectors(): QualifierVector[] {
  const out: QualifierVector[] = [];
  for (const [name, def] of [["ask", ASK_DEF], ["fixed", FIXED_DEF]] as const) {
    QUALIFIERS.forEach((q, i) => {
      const a: Record<string, unknown> = { ...BASE };
      if (q !== undefined) a.qualify = q;
      out.push({ def: name, i, answers: a, expected: validateAnswers(def, a, TODAY) });
    });
  }
  return out;
}

export function vectorsJson(): string {
  return JSON.stringify({ today: TODAY, ask: ASK_DEF, fixed: FIXED_DEF, vectors: qualifierVectors() });
}

export function sqlBlock(): string {
  const json = vectorsJson();
  if (json.includes("$vec$")) throw new Error("vector JSON contains the dollar-quote tag");
  return `${BEGIN_MARK}\nSELECT set_config('issue4847.qvectors', $vec$${json}$vec$, false);\n${END_MARK}`;
}

if (import.meta.main && Deno.args.includes("--write")) {
  const path = new URL(`../../../${SQL_SUITE}`, import.meta.url);
  const text = await Deno.readTextFile(path);
  const start = text.indexOf(BEGIN_MARK);
  const end = text.indexOf(END_MARK);
  if (start < 0 || end < 0) throw new Error("markers not found in the SQL suite");
  await Deno.writeTextFile(path, text.slice(0, start) + sqlBlock() + text.slice(end + END_MARK.length));
  console.log("wrote", SQL_SUITE);
}
