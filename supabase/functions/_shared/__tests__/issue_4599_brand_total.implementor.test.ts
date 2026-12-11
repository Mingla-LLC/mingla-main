// MINGLA-INVARIANT: I-ARI-BRAND-COUNT-HAS-A-TOTAL | issue #4599 | A brand count in Ari's reply is checked against the host's real brand total even when Ari answered from its prompt without calling list_brands; "access to N brands" is a total, not a range; a corrected count followed by a shorter list adds "and N more"; and a self-correction about a fixed count ("I should correct myself", "That's X, not Y") is removed and graded.
// #4599 live check (2026-12-11, comment 7630156861): on Lantern Room
// (Gemini) Ari said "You have access to 20 brands" and on Harmattan Club
// (Haiku) "18 brands … That's 20 in the list, not 18. I should correct
// myself", while the brand switcher lists 74. Neither turn called a tool.
// Brand names below are placeholders.

import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { verifyAriTruthClaims } from "../ariClaimCheck.ts";
import {
  BRAND_COUNT_IN_REPLY,
  type ScopedBrand,
  withBrandScopeRead,
} from "../ariBrandScopeRead.ts";
import {
  detectsSelfCorrection,
  isAriRetractionSentence,
} from "../agentQuality.ts";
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
    (_, i) => `${i + 1}. **Placeholder Brand ${i + 1}** (NGN)`,
  ).join("\n");
}

async function check(text: string, brands = 74) {
  const observations = await withBrandScopeRead({
    text,
    observations: [],
    resolveBrands: () => Promise.resolve(scope(brands)),
  });
  return verifyAriTruthClaims({
    text,
    ownerTexts: [HOST],
    observations,
  });
}

Deno.test("#4599 L1: the Gemini repro says the real total and how many it left out", async () => {
  const result = await check(
    `You have access to 20 brands on Mingla:\n\n${
      numbered(20)
    }\n\nYou hold a brand admin role across all of them.`,
  );
  assertMatch(result.text, /^You have access to 74 brands on Mingla:/);
  assertNotMatch(result.text, /\b20 brands\b/);
  assertMatch(
    result.text,
    /20\. \*\*Placeholder Brand 20\*\* \(NGN\)\nand 54 more\./,
  );
  assertMatch(result.text, /You hold a brand admin role across all of them\.$/);
  const reasons = result.replacements.map((item) => item.reason);
  assert(reasons.includes("count_corrected"));
  assert(reasons.includes("list_more_added"));
});

Deno.test("#4599 L2: the Haiku repro is corrected and its retractions removed", async () => {
  const result = await check(
    `You have access to 18 brands. You're a brand admin on each one:\n\n${
      numbered(20)
    }\n\nThat's 20 in the list, not 18. I should correct myself: the list above has 20 entries, so the count is 20.`,
  );
  assertMatch(result.text, /^You have access to 74 brands\./);
  assertNotMatch(result.text, /not 18|correct myself|count is 20/);
  assertMatch(result.text, /and 54 more\.$/);
  assertEquals(
    result.replacements.filter((item) => item.reason === "retraction_removed")
      .length,
    2,
  );
});

Deno.test("#4599 L3: a right count, or a full list, is left alone", async () => {
  const right = await check("You have access to 74 brands.");
  assertEquals(right.text, "You have access to 74 brands.");
  assertEquals(right.replacements, []);
  const small = await check(
    `You have 3 brands:\n\n${numbered(3)}`,
    3,
  );
  assertEquals(small.text, `You have 3 brands:\n\n${numbered(3)}`);
});

Deno.test('#4599 L4: "to" still ends a range; only "access to" is a total', () => {
  const sold = [{
    tool: "get_event_sales",
    args: {},
    result: { tickets_sold: 5 },
    elapsedMs: 0,
  }] as AgentLoopObservation[];
  for (
    const text of [
      "Buyers can get from 10 to 20 tickets per order.",
      "You've sold 5 tickets, and each buyer can take up to 20 tickets.",
      "Raise the limit to 20 tickets per buyer.",
    ]
  ) {
    const result = verifyAriTruthClaims({
      text,
      ownerTexts: ["How is it selling?"],
      observations: sold,
    });
    assertEquals(result.text, text);
  }
});

Deno.test("#4599 L5: the brand read is added only when needed", async () => {
  let calls = 0;
  const resolveBrands = () => {
    calls += 1;
    return Promise.resolve(scope(74));
  };
  // No brand count in the reply: no read.
  const none = await withBrandScopeRead({
    text: "Your event is live.",
    observations: [],
    resolveBrands,
  });
  assertEquals(none.length, 0);
  // A real list_brands read already ran: kept as it is.
  const existing: AgentLoopObservation = {
    tool: "list_brands",
    args: {},
    result: { brands: [], total: 2, has_more: false },
    elapsedMs: 3,
  };
  const kept = await withBrandScopeRead({
    text: "You have 2 brands.",
    observations: [existing],
    resolveBrands,
  });
  assertEquals(kept, [existing]);
  assertEquals(calls, 0);
  // Otherwise the read carries the first 20, the total and has_more.
  const added = await withBrandScopeRead({
    text: "You have access to twenty brands.",
    observations: [],
    resolveBrands,
  });
  assertEquals(calls, 1);
  const result = added[0].result as {
    brands: unknown[];
    total: number;
    has_more: boolean;
  };
  assertEquals(added[0].tool, "list_brands");
  assertEquals(result.brands.length, 20);
  assertEquals(result.total, 74);
  assertEquals(result.has_more, true);
  // A failed lookup leaves the check as it was.
  const failed = await withBrandScopeRead({
    text: "You have 5 brands.",
    observations: [],
    resolveBrands: () => Promise.reject(new Error("scope down")),
  });
  assertEquals(failed.length, 0);
  assert(BRAND_COUNT_IN_REPLY.test("You have access to 18 brands"));
  assertFalse(BRAND_COUNT_IN_REPLY.test("Switch brands from the menu."));
});

Deno.test("#4599 L6: the new self-correction forms are graded, ordinary sentences are not", () => {
  for (
    const text of [
      "That's 20 in the list, not 18.",
      "Sorry, that's 20 in total, not 18.",
      "Correction — it's 20 brands.",
      "I should correct myself: the list above has 20 entries.",
      "I need to correct my count: the total is 12.",
    ]
  ) {
    assert(detectsSelfCorrection(text), text);
    assert(isAriRetractionSentence(text), text);
  }
  for (
    const text of [
      "It's 5 pm, not noon.",
      "That's a great question, not a problem at all.",
      "You can correct the date in Edit.",
      "I should check the orders first.",
      "I should correct this before publishing.",
      "That's 5 orders, not 5 tickets.",
      "It's 20 tickets, not 18 as you said.",
      "It's 120, not 100.",
      "Actually, it's 9, not 8.",
      "No correction — that's right.",
    ]
  ) {
    assertFalse(detectsSelfCorrection(text), text);
  }
});

Deno.test("#4599 L7: a self-correction stays when no count was fixed", async () => {
  const text =
    "You have access to 74 brands. I should correct myself: the venue opens at 8 pm.";
  const result = await check(text);
  assertEquals(result.text, text);
});
