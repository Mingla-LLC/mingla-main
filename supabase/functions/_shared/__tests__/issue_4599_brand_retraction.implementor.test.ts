// MINGLA-INVARIANT: I-ARI-BRAND-RETRACTION-LANDS-ON-THE-TOTAL | issue #4599 | On any turn, a sentence where Ari takes back an earlier brand figure stays only when what it now says is the real brand total; one that says another number or only doubts the total is removed with its lead-in and any offer to recount, and subset brand counts are never touched.
// #4599 live check 2 (2026-12-11, comment 7638631822): on Harmattan Club
// (Haiku) turn 1 said "You have 75 brands" (right); turn 2, answering
// "Which of my brands have events this weekend?", added "I also need to
// correct my earlier reply: I said you have 75 brands, but the brand list I
// have shows 19 brands". Brand names below are placeholders.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  replyRetractsBrandCount,
  verifyAriTruthClaims,
} from "../ariClaimCheck.ts";
import { type ScopedBrand, withBrandScopeRead } from "../ariBrandScopeRead.ts";

const FIRST = "Which brands do I have on Mingla?";
const SUBSET = "Which of my brands have events this weekend?";

function scope(n: number): ScopedBrand[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    name: `Placeholder Brand ${i + 1}`,
    role: "brand_admin",
  }));
}

async function check(text: string, owner = SUBSET, brands = 75) {
  let reads = 0;
  const observations = await withBrandScopeRead({
    text,
    observations: [],
    resolveBrands: () => {
      reads += 1;
      return Promise.resolve(scope(brands));
    },
    ownerText: owner,
  });
  const result = verifyAriTruthClaims({
    text,
    ownerTexts: [FIRST, owner],
    observations,
  });
  return { ...result, reads };
}

const WEEKEND =
  "This weekend, only Placeholder Brand 1 has anything scheduled.\n\nI only checked upcoming events.";

Deno.test("#4599 R1: the Haiku repro loses its false correction and the recount offer", async () => {
  const result = await check(
    `${WEEKEND}\n\nI also need to correct my earlier reply: I said you have 75 brands, but the brand list I have shows 19 brands where you're a brand admin. I can run the brand list again to confirm the count.`,
  );
  assertEquals(result.text, WEEKEND);
  assertEquals(result.reads, 1);
  assertEquals(
    result.replacements.map((item) => item.reason),
    ["brand_retraction_removed", "brand_retraction_removed"],
  );
});

Deno.test("#4599 R2: a correction that lands on the real total stays", async () => {
  for (
    const line of [
      "Correction: you have 75 brands, not 20.",
      "I said 20 brands earlier, but you have 75 in total.",
      "I said you have 20 brands, but that was only the first page; the full total is 75.",
    ]
  ) {
    const result = await check(`${WEEKEND}\n\n${line}`);
    assertMatch(result.text, new RegExp(line.replace(/[.;]/g, "\\$&")));
    assertEquals(result.replacements, []);
  }
});

Deno.test("#4599 R3: a correction to a wrong number, or doubt on the total, goes", async () => {
  for (
    const line of [
      "Correction: you have 19 brands, not 75.",
      "I said you have 75 brands, but I can't confirm that.",
      "Earlier I said **75 brands**, but it's actually **20 brands**.",
    ]
  ) {
    const result = await check(`${WEEKEND}\n\n${line}`);
    assertEquals(result.text, WEEKEND, line);
  }
});

Deno.test("#4599 R4: a bare lead-in before the false correction goes with it", async () => {
  const result = await check(
    `${WEEKEND} I need to correct my earlier reply. I said 75 brands, but the list shows 19 brands.`,
  );
  assertEquals(result.text, WEEKEND);
});

Deno.test("#4599 R5: subset brand counts and other figures are never touched or fetched", async () => {
  for (
    const line of [
      "As I mentioned, 3 of your brands have events, but 2 are drafts.",
      "I said 4 events earlier, but it's 5 events.",
      "2 brands need payout setup.",
    ]
  ) {
    const result = await check(`${WEEKEND}\n\n${line}`);
    assertMatch(result.text, new RegExp(line.replace(/[.]/g, "\\.")));
    assertEquals(result.reads, 0, line);
    assertNotMatch(
      result.replacements.map((item) => item.reason).join(),
      /brand_retraction/,
    );
  }
  assert(!replyRetractsBrandCount("You have 75 brands on Mingla."));
});

Deno.test("#4599 R6: with no brand total to compare, the correction is left alone", async () => {
  const text =
    `${WEEKEND}\n\nI said you have 75 brands, but the list shows 19 brands.`;
  const observations = await withBrandScopeRead({
    text,
    observations: [],
    resolveBrands: () => Promise.reject(new Error("offline")),
    ownerText: SUBSET,
  });
  const result = verifyAriTruthClaims({
    text,
    ownerTexts: [FIRST, SUBSET],
    observations,
  });
  assertEquals(result.text, text);
});

Deno.test("#4599 R7: the live Haiku turn 2 after #4858 (lead-in, 'never called the tool', 'account context shows 18') goes whole", async () => {
  const result = await check(
    `Correction first: my earlier answer was wrong. I said you have 76 brands, but I never called the brand list tool. Your account context shows 18 brands where you're a brand admin. I can run the full brand list if you want it confirmed.\n\n${WEEKEND}`,
    SUBSET,
    76,
  );
  assertEquals(result.text, WEEKEND);
  assertEquals(result.reads, 1);
});

Deno.test("#4599 R8: the same shapes stay when they land on the real total or name no figure", async () => {
  for (
    const line of [
      "Correction: I said you have 76 brands, and that's right, you have 76 brands.",
      "Your account context shows 76 brands.",
      "I never called the events tool, so I only checked upcoming events.",
    ]
  ) {
    const result = await check(`${WEEKEND}\n\n${line}`, SUBSET, 76);
    assertMatch(result.text, new RegExp(line.replace(/[.,']/g, "\\$&")), line);
  }
});
