// #4599 tester (adversarial) for the brand-total fix (3c0986c4fd): the
// synthetic list_brands read, "access to N", "and N more", and the new
// retraction patterns. Tests assert the correct behaviour; a failing test is
// a finding. Brand names are placeholders.

import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { verifyAriTruthClaims } from "../ariClaimCheck.ts";
import { type ScopedBrand, withBrandScopeRead } from "../ariBrandScopeRead.ts";
import { detectsSelfCorrection } from "../agentQuality.ts";
import type { AgentLoopObservation } from "../agentLoop.ts";

const HOST = "Which brands do I have on Mingla?";

function scope(n: number): ScopedBrand[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    name: `Placeholder Brand ${i + 1}`,
    role: "brand_admin",
  }));
}

function numbered(n: number): string {
  return Array.from(
    { length: n },
    (_, i) => `${i + 1}. Placeholder Brand ${i + 1}`,
  )
    .join("\n");
}

async function check(
  text: string,
  brands = 74,
  owner = HOST,
  extra: AgentLoopObservation[] = [],
) {
  const observations = await withBrandScopeRead({
    text,
    observations: extra,
    resolveBrands: () => Promise.resolve(scope(brands)),
  });
  return verifyAriTruthClaims({ text, ownerTexts: [owner], observations });
}

const SOLD: AgentLoopObservation[] = [{
  tool: "get_event_sales",
  args: {},
  result: { tickets_sold: 20 },
  elapsedMs: 0,
}];

// ---- Subset counts are not the brand total --------------------------------

for (
  const [text, owner] of [
    ["3 of your brands have live events.", "Which brands have live events?"],
    ["2 brands need payout setup.", "Which brands still need payouts?"],
    ["Your other 5 brands have no events.", "What about the rest?"],
    ["Your 3 biggest brands are A, B and C.", "Which are my biggest brands?"],
    [
      "3 brands have events this weekend.",
      "Which brands have events this weekend?",
    ],
    [
      "I count 10 brands with live events this week.",
      "How many brands are live?",
    ],
  ]
) {
  Deno.test(`#4599 T1: a subset of brands is not rewritten to the total: ${text}`, async () => {
    const result = await check(text, 74, owner);
    assertEquals(result.text, text);
  });
}

// ---- "brand" inside names and compounds ------------------------------------

for (
  const text of [
    'Your event "5 Brands Showcase" is live.',
    "Invite 3 brand partners to the event.",
    "Lantern Room has 3 sister brands.",
  ]
) {
  Deno.test(`#4599 T2: brand inside a title or compound is left alone: ${text}`, async () => {
    const result = await check(text, 74, "How is my event doing?");
    assertEquals(result.text, text);
  });
}

// ---- "access to" in other contexts, ranges ---------------------------------

Deno.test('#4599 T3: "access to" tickets / teammates, and ranges, are untouched', async () => {
  for (
    const text of [
      "You have access to 3 tickets.",
      "You can give access to 2 teammates.",
      "Between 10 and 20 brands use this feature.",
      "Here are your top 3 brands: A, B, C.",
    ]
  ) {
    const result = await check(text);
    assertEquals(result.text, text, text);
  }
});

// ---- Totals that should be corrected (sanity) ------------------------------

Deno.test("#4599 T4: single brand, number words, exactly 20 and 21", async () => {
  assertEquals(
    (await check("You have 1 brand.", 3)).text,
    "You have 3 brands.",
  );
  assertEquals(
    (await check("You have one brand: Lantern Room.", 1)).text,
    "You have one brand: Lantern Room.",
  );
  assertEquals(
    (await check("You have two brands.", 74)).text,
    "You have 74 brands.",
  );
  assertEquals(
    (await check("You have 20 brands.", 20)).text,
    "You have 20 brands.",
  );
  assertEquals(
    (await check("You have 20 brands.", 21)).text,
    "You have 21 brands.",
  );
  assertEquals(
    (await check("You have 21 brands.", 20)).text,
    "You have 20 brands.",
  );
  // 20 listed of 20: no "and N more".
  const full = await check(`You have 18 brands:\n\n${numbered(20)}`, 20);
  assertMatch(full.text, /^You have 20 brands:/);
  assertNotMatch(full.text, /more\./);
});

// ---- "and N more" ----------------------------------------------------------

Deno.test('#4599 T5: "and N more" with bullet variants and an existing tail', async () => {
  const dash = await check(
    `You have 18 brands.\n\n${scope(20).map((b) => `- ${b.name}`).join("\n")}`,
  );
  assertMatch(dash.text, /- Placeholder Brand 20\nand 54 more\.$/);
  const star = await check(
    `You have 18 brands:\n\n${
      scope(5).map((b) => `* ${b.name}`).join("\n")
    }\n\nAnything else?`,
  );
  assertMatch(
    star.text,
    /\* Placeholder Brand 5\nand 69 more\.\n\nAnything else\?$/,
  );
  // An "and N more" already there is not doubled.
  const tail = await check(
    `You have 18 brands:\n${numbered(5)}\n\nand 69 more.`,
  );
  assertEquals(tail.text.match(/more\./g)?.length, 1);
  const ellipsis = await check(
    `You have 18 brands:\n${numbered(5)}\n…and 13 more.`,
  );
  assertEquals(ellipsis.text.match(/more\./g)?.length, 1);
});

Deno.test('#4599 T6: a different "N others" tail is not doubled with "and N more"', async () => {
  const result = await check(
    `You have 18 brands:\n${numbered(5)}\nPlus 13 others.`,
  );
  assertFalse(
    /and 69 more\./.test(result.text) && /Plus 13 others/.test(result.text),
    result.text,
  );
});

Deno.test('#4599 T7: "and N more" is not attached to a list of events', async () => {
  const events = Array.from({ length: 5 }, (_, i) => `${i + 1}. Event ${i + 1}`)
    .join("\n");
  const result = await check(
    `You have 18 brands. Your 20 events across them:\n${events}`,
  );
  assertMatch(result.text, /^You have 74 brands\./);
  assertNotMatch(result.text, /and 69 more/);
});

Deno.test("#4599 T8: nested detail bullets are not counted as brands", async () => {
  const result = await check(
    "You have 18 brands:\n\n1. A\n2. B\n   - role: admin\n\nAnything else?",
  );
  assertMatch(result.text, /and 72 more\./);
});

// ---- Retraction removal ----------------------------------------------------

Deno.test("#4599 T9: a true ticket sentence is not removed because it shares a figure with a fixed brand count", async () => {
  const result = await check(
    "You have 18 brands. That's 20 tickets, not 18, sold so far.",
    74,
    "How many have sold?",
    SOLD,
  );
  assertMatch(result.text, /20 tickets/);
});

Deno.test("#4599 T10: self-correction unrelated to the fixed count stays", async () => {
  const text =
    "You have 18 brands. I should correct myself: the venue closes at 11 pm.";
  const result = await check(text);
  assertEquals(
    result.text,
    "You have 74 brands. I should correct myself: the venue closes at 11 pm.",
  );
});

// ---- Grader signal false positives -----------------------------------------

for (
  const text of [
    "I want to correct that typo in the event name.",
    "I should correct this before publishing.",
    "That's 5 orders, not 5 tickets.",
    "It's 20 tickets, not 18 as you said.",
    "That's 2 more than last week, not 3.",
  ]
) {
  Deno.test(`#4599 T11: not Ari's own self-correction: ${text}`, () => {
    assertFalse(detectsSelfCorrection(text), text);
  });
}

// ---- The synthetic read ----------------------------------------------------

Deno.test("#4599 T12: synthetic read only when needed; errored read replaced; throw is safe", async () => {
  const errored: AgentLoopObservation = {
    tool: "list_brands",
    args: {},
    result: null,
    error: "boom",
    elapsedMs: 1,
  } as AgentLoopObservation;
  const out = await withBrandScopeRead({
    text: "You have 5 brands.",
    observations: [errored],
    resolveBrands: () => Promise.resolve(scope(3)),
  });
  assertEquals(out.length, 2);
  assertEquals((out[1].result as { total: number }).total, 3);
  const thrown = await withBrandScopeRead({
    text: "You have 5 brands.",
    observations: [],
    resolveBrands: () => {
      throw new Error("sync throw");
    },
  });
  assertEquals(thrown.length, 0);
  // Ten or fewer brands: has_more false, all listed.
  const small = await withBrandScopeRead({
    text: "You have 5 brands.",
    observations: [],
    resolveBrands: () => Promise.resolve(scope(20)),
  });
  const r = small[0].result as { brands: unknown[]; has_more: boolean };
  assertEquals(r.brands.length, 20);
  assertFalse(r.has_more);
  // A reply with no brand count does not trigger a read.
  let calls = 0;
  await withBrandScopeRead({
    text: "Switch brands from the menu. Your brand is live.",
    observations: [],
    resolveBrands: () => {
      calls += 1;
      return Promise.resolve(scope(3));
    },
  });
  assertEquals(calls, 0);
  assert(true);
});
