// #4599 final gate, tester adversarial (L3). Angles the implementor's tests
// do not cover. Passing cases pin invariants that hold; the `ignore` cases are
// the reproductions of the gate's open findings (P1-2, P2-1..P2-4) and are
// switched on by the rework that fixes them.

import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { bindActiveBrandArg } from "../agentAri10xTools.ts";
import { hostNamedTimezone } from "../agentAri10xTools.ts";
import {
  ARI_CLAIM_CHECK_UNVERIFIED_LINE,
  verifyAriTruthClaims,
  withUnverifiedLine,
} from "../ariClaimCheck.ts";
import {
  guardActiveBrandQuestion,
  stripCodesFromProse,
} from "../ariOwnerCopy.ts";
import { runAriClaimCheckShadow } from "../ariClaimCheckShadow.ts";

const PARAMS = { properties: { brand_id: { type: "string" } } };
const ACTIVE = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const FOREIGN = "bbbbbbbb-0000-4000-8000-000000000009";

Deno.test("#4599 gate: the brand fill only ever writes an accessible brand", () => {
  const accessible = [ACTIVE, OTHER];
  for (const given of [undefined, "", 42, null, "Harmattan Club"]) {
    const out = bindActiveBrandArg(PARAMS, { brand_id: given }, ACTIVE, accessible);
    assertEquals(out.brand_id, ACTIVE, String(given));
  }
  // #4599 rework (gate P3): an id of a brand the caller cannot reach is
  // refused, never swapped for the active brand.
  assertThrows(
    () => bindActiveBrandArg(PARAMS, { brand_id: FOREIGN }, ACTIVE, accessible),
    Error,
    "isn't on your account",
  );
  // An accessible brand the model named is kept (authorizeAgentTool runs after).
  assertEquals(bindActiveBrandArg(PARAMS, { brand_id: OTHER }, ACTIVE, accessible).brand_id, OTHER);
  // No active brand: nothing is invented.
  assertEquals(bindActiveBrandArg(PARAMS, { brand_id: FOREIGN }, null, accessible).brand_id, FOREIGN);
  // A tool without brand_id is untouched.
  assertEquals(bindActiveBrandArg({ properties: {} }, { x: 1 }, ACTIVE, accessible), { x: 1 });
});

Deno.test("#4599 gate: the unverified line is shown once, and never without a figure", () => {
  const once = withUnverifiedLine(withUnverifiedLine("It has sold 20 tickets.", true), true);
  assertEquals(once.split(ARI_CLAIM_CHECK_UNVERIFIED_LINE).length - 1, 1);
  assertEquals(withUnverifiedLine("What should the event be called?", true), "What should the event be called?");
  assertEquals(withUnverifiedLine("It has sold 20 tickets.", false), "It has sold 20 tickets.");
});

Deno.test("#4599 gate: the shadow never calls past the cap and never throws", async () => {
  let calls = 0;
  const target = { provider: "amazon", model: "ergo" } as never;
  const req = { systemPrompt: "", contents: [], responseSchema: {} };
  // #4599 rework (gate P3): the cap is an atomic slot claim; no slot (null),
  // a failed claim, or an out-of-range slot never calls.
  assertEquals(await runAriClaimCheckShadow(target, req, { claimSlot: () => Promise.resolve(null), call: () => { calls++; return Promise.resolve(); } }), "bar_reached");
  assertEquals(await runAriClaimCheckShadow(target, req, { claimSlot: () => Promise.resolve(21), call: () => { calls++; return Promise.resolve(); } }), "bar_reached");
  assertEquals(await runAriClaimCheckShadow(target, req, { claimSlot: () => Promise.reject(new Error("db")), call: () => { calls++; return Promise.resolve(); } }), "failed");
  assertEquals(await runAriClaimCheckShadow(target, req, { claimSlot: () => Promise.resolve(3), call: () => Promise.reject(new Error("x")) }), "failed");
  assertEquals(calls, 0);
});

Deno.test("#4599 gate: strip leaves real host content alone", () => {
  for (const s of [
    "Entry is ₦1,500, doors at 7:30 pm Lagos time.",
    "Your event \"vibes_only_night\" is live.",
    "Follow @harmattan_club on Instagram.",
    "Link: usemingla.com/harmattan_club/after_party_status",
    "Address: 12 Admiralty Way, Lekki Phase 1, Lagos.",
    "Tickets are $20.",
  ]) assertEquals(stripCodesFromProse(s), s);
});

Deno.test({
  name: "#4599 gate P1-2 repro: a count the turn read (array length, sum) survives an unverified check",
  fn: () => {
    const observations = [{ tool: "list_events", args: {}, result: { events: [{ title: "A", tickets_sold: 20 }, { title: "B", tickets_sold: 25 }, { title: "C", tickets_sold: 0 }] } }];
    for (const text of ["You have 3 events.", "You've sold 45 tickets across your events."]) {
      const out = verifyAriTruthClaims({ text, ownerTexts: ["how are my events doing"], observations, unverified: true }).text;
      assertEquals(out, text);
    }
  },
});

Deno.test({
  name: "#4599 gate P2-1 repro: real cents/kobo prices and quoted words are not stripped",
  fn: () => {
    for (const s of [
      "Tickets are $20 and 50 cents each.",
      "Stripe charges 2.9% plus 30 cents per ticket.",
      "Ask \"what's the dress_code?\" in the FAQ.",
      "- Main\n    - Nested item",
    ]) assertEquals(stripCodesFromProse(s), s);
  },
});

Deno.test({
  name: "#4599 gate P2-2 repro: the brand guard keeps sponsorship content",
  fn: () => {
    for (const s of [
      "Which brand do you want to approach for sponsorship? Guinness fits your crowd.",
      "Which brand should sponsor the after-party?",
    ]) assertEquals(guardActiveBrandQuestion(s, { name: "Harmattan Club" }, null).text, s);
  },
});

Deno.test({
  name: "#4599 gate P2-3 repro: a zone the host names in lower case or by city is named",
  fn: () => {
    for (const s of ["create an event at 8pm new york time", "make it 8pm in London"]) {
      assert(hostNamedTimezone([s]), s);
    }
  },
});
