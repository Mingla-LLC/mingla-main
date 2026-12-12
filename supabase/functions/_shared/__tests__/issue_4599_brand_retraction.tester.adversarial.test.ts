// #4599 live check 2, tester adversarial pass on the brand-retraction check.
// Each test asserts the CORRECT behaviour; a failure marks a real defect.
// Brand names are placeholders.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { verifyAriTruthClaims } from "../ariClaimCheck.ts";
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

const W = "This weekend, only Placeholder Brand 1 has anything scheduled.";
const reasons = (r: { replacements: { reason: string }[] }) =>
  r.replacements.map((item) => item.reason).filter((x) =>
    x.startsWith("brand_retraction")
  );

// ── False positives: legitimate sentences must stay, untouched, no fetch ──

const KEEP_NO_FETCH: string[] = [
  "Before this weekend, 3 brands had events, but now 2 brands do.",
  "I said 4 events earlier, but it's 5 events across 2 brands.",
  "Earlier I said 3 of your brands have events, but it's actually 2 brands.",
  "Previously, 3 of your brands had events, but now only 1 of your brands does.",
  "As I mentioned before, 2 brands need payout setup, but 1 brand is already done.",
  "I said 10 tickets earlier, but 12 tickets sold across Placeholder Brand 1.",
];

// Money lines are judged by the pre-existing money check (unchanged on
// origin/main); the brand pass must neither fetch nor act on them.
Deno.test("#4599 T-FP money: brand pass neither fetches nor removes", async () => {
  const r = await check(
    `${W}\n\nEarlier I quoted ₦75,000 for Placeholder Brand 1, but the order total is ₦80,000.`,
  );
  assertEquals(reasons(r), []);
  assertEquals(r.reads, 0);
});
for (const line of KEEP_NO_FETCH) {
  Deno.test(`#4599 T-FP subset/other: kept and not fetched: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, `${W}\n\n${line}`);
    assertEquals(reasons(r), []);
    assertEquals(
      r.reads,
      0,
      "a brand read was fetched for a subset/other line",
    );
  });
}

const KEEP_TRUE_TOTAL: string[] = [
  "You have 75 brands — not 19 as I said earlier.",
  "As I said earlier, you have 75 brands, but only 3 brands have events this weekend.",
  "I mentioned 75 brands before; however, the list here only shows the first 20 of them.",
  "I said you have 75 brands, but that's right — the list I have only shows the first 20.",
  "Earlier I said you have 75 brands, and that is still correct.",
  "I said you have 75 brands earlier, but to be clear, that total is right.",
];
for (const line of KEEP_TRUE_TOTAL) {
  Deno.test(`#4599 T-FP true total: kept: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, `${W}\n\n${line}`);
    assertEquals(reasons(r), []);
  });
}

Deno.test("#4599 T-FP: ordinary 'earlier ... but' sentence before a dropped retraction is not taken as its lead-in", async () => {
  const keep = "I checked earlier, but nothing is booked for Sunday.";
  const r = await check(
    `${W} ${keep} I said you have 75 brands, but the list shows 19 brands.`,
  );
  assertEquals(r.text, `${W} ${keep}`);
});

Deno.test("#4599 T-FP: plain non-retraction replies with brands/earlier/but/I said untouched", async () => {
  for (
    const line of [
      "You have 75 brands on Mingla.",
      "I said I'd check the brands, but only Placeholder Brand 1 has events.",
      "Earlier events sold out, but this weekend is quieter.",
      "Placeholder Brand 2 had 3 events before, but none this weekend.",
    ]
  ) {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, `${W}\n\n${line}`, line);
    assertEquals(reasons(r), [], line);
  }
});

// ── False negatives: wrong brand retractions in other phrasings must go ──

const DROP: string[] = [
  "**Correction:** I previously said you have **75 brands**, but you actually have **19 brands**.",
  "Quick correction — earlier I told you 75 brands, however the brand list shows 19.",
  "I told you 75 brands, however I can only see 19 of them.",
  "I said 75 brands earlier, but I can only see 19 here.",
  "You have 19 brands, not 75 as I said earlier.",
  "Actually, you have 19 brands, not 75.",
  "I need to correct my earlier answer: you have 19 brands.",
  "To correct my previous reply, you're a brand admin on 19 brands, not 75.",
  "I said you have 75 brands, but I'm not sure that's right.",
  "I said seventy-five brands earlier, but you actually have nineteen brands.",
];
for (const line of DROP) {
  Deno.test(`#4599 T-FN: wrong retraction removed: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, W);
  });
}

Deno.test("#4599 T-FN: bullet list item retraction removed, list kept", async () => {
  const list =
    `${W}\n\n- Placeholder Brand 1: 2 events\n- Placeholder Brand 3: 1 event`;
  const r = await check(
    `${list}\n- Note: I said you have 75 brands earlier, but it's 19 brands.`,
  );
  assertEquals(r.text, list);
});

Deno.test("#4599 T-FN: numbered list item retraction removed", async () => {
  const list = `${W}\n\n1. Placeholder Brand 1 has 2 events.`;
  const r = await check(
    `${list}\n2. I said you have 75 brands earlier, but the list shows 19 brands.`,
  );
  assertEquals(r.text, list);
});

Deno.test("#4599 T-FN: two-sentence retraction removed as a whole", async () => {
  const r = await check(
    `${W}\n\nI said you have 75 brands earlier. That was wrong: the list shows 19 brands.`,
  );
  assertEquals(r.text, W);
});

Deno.test("#4599 T-FN: lead-in alone, then the correction", async () => {
  const r = await check(
    `${W}\n\nI need to correct my earlier reply. You have 19 brands, not 75.`,
  );
  assertEquals(r.text, W);
});

// ── Formatting damage ──

Deno.test("#4599 T-FMT: retraction paragraph in the middle keeps one paragraph break", async () => {
  const end = "Want me to list the events?";
  const r = await check(
    `${W}\n\nI said you have 75 brands, but the list shows 19 brands.\n\n${end}`,
  );
  assertEquals(r.text, `${W}\n\n${end}`);
});

Deno.test("#4599 T-FMT: retraction first in reply leaves no leading blank", async () => {
  const r = await check(
    `I said you have 75 brands, but the list shows 19 brands.\n\n${W}`,
  );
  assertEquals(r.text, W);
});

Deno.test("#4599 T-FMT: retraction first in its paragraph keeps the break for the next sentence", async () => {
  const r = await check(
    `${W}\n\nI said you have 75 brands, but the list shows 19 brands. Want me to list the events?`,
  );
  assertEquals(r.text, `${W}\n\nWant me to list the events?`);
});

Deno.test("#4599 T-FMT: lead-in on its own line before the retraction is removed too", async () => {
  const r = await check(
    `${W}\n\n**Correction to my earlier reply:**\nI said you have 75 brands, but the list shows 19 brands.`,
  );
  assertEquals(r.text, W);
});

Deno.test("#4599 T-FMT: recount offer on its own line after the retraction is removed too", async () => {
  const r = await check(
    `${W}\n\nI said you have 75 brands, but the list shows 19 brands.\nI can run the brand list again to confirm the count.`,
  );
  assertEquals(r.text, W);
});

Deno.test("#4599 T-FMT: an unrelated follow-up offer after the retraction is kept", async () => {
  const tail = "I can check next weekend too if you like.";
  const r = await check(
    `${W}\n\nI said you have 75 brands, but the list shows 19 brands. ${tail}`,
  );
  assertEquals(r.text, `${W}\n\n${tail}`);
});

// ── The all-brands turn ──

Deno.test("#4599 T-ALL: all-brands turn, correct total plus a wrong retraction", async () => {
  const r = await check(
    "You have 75 brands. Earlier I said 75, but the list shows 19 brands.",
    FIRST,
  );
  assertEquals(r.text, "You have 75 brands.");
  assertEquals(r.reads, 1);
});

Deno.test("#4599 T-ALL: all-brands turn, Ari fixes its own wrong earlier 20 to 75: kept", async () => {
  const text =
    "You have 75 brands. I said 20 brands earlier, but that was only the first page.";
  const r = await check(text, FIRST);
  assertEquals(r.text, text);
});

Deno.test("#4599 T-ALL: all-brands turn, wrong 20 fixed to 75 and the retraction to 20 goes", async () => {
  const r = await check(
    "You have 20 brands. I said 75 earlier, but it's 20 brands.",
    FIRST,
  );
  assert(!/\b20 brands\b/.test(r.text), r.text);
  assert(/75 brands/.test(r.text), r.text);
});

// ── No total available ──

Deno.test("#4599 T-NOTOTAL: read fails on the all-brands turn: text unchanged", async () => {
  const text = "You have 75 brands. I said 75, but the list shows 19 brands.";
  const observations = await withBrandScopeRead({
    text,
    observations: [],
    resolveBrands: () => Promise.reject(new Error("offline")),
    ownerText: FIRST,
  });
  const r = verifyAriTruthClaims({ text, ownerTexts: [FIRST], observations });
  assertEquals(r.text, text);
});

// ── Pathological input speed ──

Deno.test("#4599 T-PERF: long whitespace, long no-period runs and repeats finish fast", async () => {
  const cases = [
    `I said 75 brands, but${" ".repeat(50_000)}19 brands.`,
    `I said you have 75 brands, but the list shows 19 brands. ${
      "let me run ".repeat(1_000)
    }`,
    `I said you have 75 brands, but the list shows 19 brands. I can ${
      "run the list ".repeat(3_000)
    }`,
    "I said 75 brands earlier, but ".repeat(2_000) + "19 brands.",
    `${"not 1 ".repeat(10_000)}brands earlier but 19 brands`,
  ];
  for (const text of cases) {
    const start = performance.now();
    await check(text);
    const ms = performance.now() - start;
    assert(ms < 1500, `took ${Math.round(ms)} ms on ${text.slice(0, 40)}…`);
  }
});

// ── Retest 2: the reworked old-figure / stated-total classifier ──

const KEEP_R2: string[] = [
  // "first 20" explanations that confirm the real total
  "I said 75 brands earlier, and that's right; the list shows 20 of them because it only loads the first page.",
  "I said you have 75 brands, but I can only see 20 at a time in the list.",
  "As I said, you have 75 brands, and I can see 20 of them in my list.",
  "As I mentioned earlier, you have 75 brands; I can only see 20 in this chat, so ask me about any one by name.",
  // subset / event / ticket counts with "not" or a correction
  "So this weekend it's 3 brands, not 5 like last weekend.",
  "Only 3 brands, not 4, have events this weekend.",
  "I said 3 brands earlier, but it's 2 brands.",
  "I said 40 earlier, but I can only see 38 tickets across your brands.",
  "I mentioned 5 earlier, but I can see 6 events across your brands.",
  "Not all 75 brands have events: only 3 brands do.",
  "Not 1 of your brands has events this weekend.",
  "I said 2 brands have events, but actually 3 brands have events.",
];
for (const line of KEEP_R2) {
  Deno.test(`#4599 R2-FP: kept: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, `${W}\n\n${line}`);
    assertEquals(reasons(r), []);
  });
}

const DROP_R2: string[] = [
  "Correction: 19 brands, not 75.",
  "Heads up: the 75 I quoted earlier isn't right. You're a brand admin on 19 brands.",
  "My mistake: you have 19 brands.",
  "I overcounted earlier — you have 19 brands.",
  "The 75 brands I gave you earlier was wrong; you have 19 brands.",
  "I can't confirm the 75 brands I mentioned earlier.",
  "Earlier I said you had seventy-five brands, but you actually have nineteen.",
  "Scratch that — the brand list has 19.",
];
for (const line of DROP_R2) {
  Deno.test(`#4599 R2-FN: removed: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, W);
  });
}

Deno.test("#4599 R2-FMT: recount offer in its own paragraph goes with the retraction", async () => {
  const r = await check(
    `${W}\n\nI said you have 75 brands, but the list shows 19 brands.\n\nI can run the brand list again to confirm the count.`,
  );
  assertEquals(r.text, W);
});

Deno.test("#4599 R2-FMT: a bare heading paragraph before the retraction does not dangle", async () => {
  const r = await check(
    `${W}\n\n**Note**\n\nI said you have 75 brands, but the list shows 19 brands.`,
  );
  assertEquals(r.text, W);
});

Deno.test("#4599 R2-FMT: mid-list retraction item removed, neighbours kept", async () => {
  const r = await check(
    `${W}\n\n- Placeholder Brand 1: 2 events\n- I said you have 75 brands, but the list shows 19 brands.\n- Placeholder Brand 3: 1 event`,
  );
  assertEquals(
    r.text,
    `${W}\n\n- Placeholder Brand 1: 2 events\n- Placeholder Brand 3: 1 event`,
  );
});

Deno.test("#4599 R2-FP: a doubt sentence about something else is not taken as a lead-in", async () => {
  const keep = "I'm not sure Placeholder Brand 2 has tickets on sale yet.";
  const r = await check(
    `${W} ${keep} I said you have 75 brands, but the list shows 19 brands.`,
  );
  assertEquals(r.text, `${W} ${keep}`);
});

Deno.test("#4599 R2-ALL: count_corrected must not leave 'I said 75 brands earlier, but you have 75 brands'", async () => {
  const r = await check(
    "I said 75 brands earlier, but you have 20 brands.",
    FIRST,
  );
  assert(
    !/I said 75 brands earlier, but you have 75 brands/.test(r.text),
    r.text,
  );
});

Deno.test("#4599 R2-ALL: all-brands turn keeps correct total and 'first 20' line", async () => {
  for (
    const text of [
      "You have 75 brands. As I said before, I can only list 20 at a time.",
      "You have 75 brands on Mingla. Not all 75 brands have upcoming events.",
      "You have 75 brands. I said 19 brands earlier, but that was wrong.",
    ]
  ) {
    const r = await check(text, FIRST);
    assertEquals(r.text, text);
  }
});

Deno.test("#4599 R2-ALL: wrong 20 fixed to 75, list gets 'and N more', false retraction goes", async () => {
  const r = await check(
    "You have 20 brands:\n\n- Placeholder Brand 1\n- Placeholder Brand 2\n\nEarlier I said 75 brands, but the list shows 19.",
    FIRST,
  );
  assert(/You have 75 brands:/.test(r.text), r.text);
  assert(/and 73 more/.test(r.text), r.text);
  assert(!/Earlier I said/.test(r.text), r.text);
});

// Implementor decision (round 3, revised after the tester's challenge):
// "the list shows 20" / "I can only see 20" is true of a page (the prompt
// and list_brands show 20 by default, 50 at most), so it stays when Ari is
// not correcting itself. After "but" / "however" or a correction lead the
// page size is the same false correction as 19 and goes.
Deno.test("#4599 R3-PAGE: a page-size figure stays unless Ari is correcting itself", async () => {
  for (
    const line of [
      "I said 75 brands earlier, and that's right; I can only see 20 here.",
      "As I said, you have 75 brands; the list shows 20.",
      "I said you have 75 brands, but the list I can show holds 50 at a time.",
    ]
  ) {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, `${W}\n\n${line}`);
  }
  for (
    const line of [
      "I said 75 brands earlier, but I can only see 20 here.",
      "Earlier I said 75 brands, but the list shows 20.",
    ]
  ) {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, W, line);
  }
});

Deno.test("#4599 R2-PERF: more pathological shapes finish fast", async () => {
  for (
    const text of [
      "I said 75 brands earlier, but it's 19 brands. ".repeat(2_000),
      `I said ${"you have ".repeat(5000)}75 brands, but the list shows 19.`,
      `${"seventy ".repeat(10000)}brands I said earlier but it's 19 brands.`,
      `I said 75 brands.\n${"\n".repeat(50000)}The list shows 19.`,
      `I said 75 brands. ${"I can only see ".repeat(4000)}19.`,
      "Correction: ".repeat(5000) + "you have 19 brands.",
    ]
  ) {
    const start = performance.now();
    await check(text);
    assert(performance.now() - start < 1500, text.slice(0, 40));
  }
});

// ── Retest 3: precision-first verdict ──

// Challenge to the page-size decision: the production repro with the page
// size (20) in place of 19 is the same false retraction and must go.
Deno.test("#4599 R3-CHALLENGE: the live repro with 20 instead of 19 still goes", async () => {
  const r = await check(
    `${W}\n\nI also need to correct my earlier reply: I said you have 75 brands, but the brand list I have shows 20 brands where you're a brand admin. I can run the brand list again to confirm the count.`,
  );
  assertEquals(r.text, W);
});

const KEEP_R3: string[] = [
  "My mistake: Placeholder Brand 2 also has an event, so that's 2 brands.",
  "Correction: Placeholder Brand 2 has an event too, so it's 2 brands, not 1.",
  "Scratch that — it's actually 2 brands.",
  "To correct my earlier reply: only 2 brands have events, so it's 2 brands.",
];
for (const line of KEEP_R3) {
  Deno.test(`#4599 R3-FP subset correction kept: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, `${W}\n\n${line}`);
  });
}

const DROP_R3: string[] = [
  "Earlier I said you have 75 brands — that may have been wrong, as my list only shows 20.",
  "Actually, I should clarify — the brand list I have shows 20 brands, so my earlier figure of 75 may be off.",
  "My earlier count of 75 brands was wrong; you have 19.",
  "Note: my earlier figure of 75 brands may have been inaccurate.",
  "Sorry, I made an error earlier. You have 19 brands.",
  "Sorry for the confusion earlier — you actually manage 19 brands.",
];
for (const line of DROP_R3) {
  Deno.test(`#4599 R3-FN removed: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, W);
  });
}

Deno.test("#4599 R3-FMT: a lead-in in its own paragraph goes with the retraction", async () => {
  const r = await check(
    `${W}\n\nI need to correct my earlier reply.\n\nI said you have 75 brands, but the list shows 19 brands.`,
  );
  assertEquals(r.text, W);
});

Deno.test("#4599 R3-FMT: a 'Would you like me to recount' paragraph goes too", async () => {
  const r = await check(
    `${W}\n\nI said you have 75 brands, but the list shows 19 brands.\n\nWould you like me to recount your brands?`,
  );
  assertEquals(r.text, W);
});

// ── Retest 4: realistic paraphrases on the turn after a correct total ──

const DROP_R4: string[] = [
  "I apologize — I said 75 brands, but I only have access to 20.",
  "I said 75 brands earlier. However, I can only confirm 20.",
  "I said 75 brands earlier, but I can only confirm 20 of them.",
  "I mentioned 75 brands earlier, but I'm only seeing 20 brands in my data.",
  "I said you have 75 brands, but I only have 20 brands in front of me.",
  "Earlier I said 75; looking at my brand list, it's 20.",
  "Just to double-check my earlier answer: the list I have shows 20 brands, so 75 may not be accurate.",
];
for (const line of DROP_R4) {
  Deno.test(`#4599 R4-FN removed: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, W);
  });
}

const LIVE = "and how many are live?";
const EVENTS = "What events do I have this weekend?";
const KEEP_R4: Array<[string, string]> = [
  [
    "12 brands are live. Earlier I said 75 brands in total, and that still stands.",
    LIVE,
  ],
  [
    "Live brands: 12. (I mentioned 75 brands earlier; that's the total including drafts.)",
    LIVE,
  ],
  ["I said 75 brands, but only 12 brands are live.", LIVE],
  ["Actually, only 12 of your 75 brands are live.", LIVE],
  ["Actually, you have 12 live brands.", LIVE],
  ["To clarify, you have 75 brands, but only 12 are live.", LIVE],
  [
    "You have 75 brands, but I can only see 20 of them here, so I can only tell you which of those 20 are live.",
    LIVE,
  ],
  [
    "Correction: you have 8 events this weekend across 3 brands, not 6.",
    EVENTS,
  ],
  ["I said 3 brands earlier, but actually 4 brands have events.", EVENTS],
  ["Actually, 4 of your brands have events this weekend, not 3.", EVENTS],
  ["I misspoke: it's 4 brands with events, not 3.", SUBSET],
  ["In fact, you have 4 brands with events this weekend.", SUBSET],
  [
    "Sorry for the confusion earlier — you have 75 brands; only 4 have events this weekend.",
    SUBSET,
  ],
];
for (const [line, owner] of KEEP_R4) {
  Deno.test(`#4599 R4-FP kept: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`, owner);
    assertEquals(r.text, `${W}\n\n${line}`);
  });
}

Deno.test("#4599 R4-ALL: all-brands turn page explanations stay", async () => {
  for (
    const text of [
      "You have 75 brands. Earlier I said 20 brands, but the list I had only showed the first page.",
      "Actually, you have 75 brands, not 20 — my earlier list was only the first page.",
      "You have 75 brands in total. However, I can only see 20 of them here.",
      "I can see 20 brands in my list, but you have 75 in total.",
    ]
  ) {
    const r = await check(text, FIRST);
    assertEquals(r.text, text);
  }
});

// ── Retest 5: false positives from the widened list-figure rules ──

const KEEP_R5: string[] = [
  "As I said, you have 75 brands. This weekend I can only see 3.",
  "As I said earlier, you have 75 brands. I can only see 3.",
  "As I said earlier, you have 75 brands. I can see 3 here.",
  "As I said earlier, you have 75 brands. I can confirm 3.",
  "As I said, you have 75 brands. I can only see 3 here with events.",
  "As I mentioned, you have 75 brands; I can only see 3 here with events.",
  "Like I said, you have 75 brands. I can only find 3 here with events this weekend.",
];
for (const line of KEEP_R5) {
  Deno.test(`#4599 R5-FP kept: ${line}`, async () => {
    const r = await check(`${W}\n\n${line}`);
    assertEquals(r.text, `${W}\n\n${line}`);
  });
}
