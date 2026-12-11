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
import {
  BRAND_TOTAL_SENTENCE,
  hostAsksAllBrands,
  verifyAriTruthClaims,
} from "../ariClaimCheck.ts";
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

// ---- Retest of rework 1 (f61b16e48e): BRAND_TOTAL_SENTENCE -----------------

// Totals the live models write that must be checked (host has 74).
for (
  const [text, expected] of [
    ["You have **20 brands** on Mingla.", "You have **74 brands** on Mingla."],
    ["You have **20** brands.", "You have **74** brands."],
    ["You have a total of 20 brands.", "You have a total of 74 brands."],
    ["You currently have 20 brands.", "You currently have 74 brands."],
    [
      "You have 20 brands on your account.",
      "You have 74 brands on your account.",
    ],
    [
      "You have 20 brands in your account.",
      "You have 74 brands in your account.",
    ],
    ["You manage 20 brands.", "You manage 74 brands."],
    ["You're an admin on 20 brands.", "You're an admin on 74 brands."],
    ["Here are your 20 brands:", "Here are your 74 brands:"],
  ]
) {
  Deno.test(`#4599 R1: a stated brand total is checked: ${text}`, async () => {
    assertEquals((await check(text)).text, expected);
  });
}

// Subsets that still match the total pattern and get rewritten to 74.
for (
  const [text, owner] of [
    ["You have one brand selected: Lantern Room.", "Which brand am I on?"],
    ["You have 3 brands live this weekend.", "What's live this weekend?"],
    ["You have 2 brands awaiting approval.", "Anything waiting on me?"],
    ["You have 3 brands selling tickets this week.", "Who is selling?"],
    ["You have 3 brands to review.", "What should I look at?"],
    ["You have 2 brands pending invites.", "Any open invites?"],
    ["You have 2 brands set up for payouts.", "Which brands get paid out?"],
    ["You've got 2 brands missing a cover photo.", "What needs fixing?"],
    ["You have 2 brands using Stripe.", "Which brands use Stripe?"],
    ["You have 3 brands running events.", "Which brands run events?"],
  ]
) {
  Deno.test(`#4599 R2: a subset is not rewritten to the total: ${text}`, async () => {
    assertEquals((await check(text, 74, owner)).text, text);
  });
}

Deno.test("#4599 R3: subsets the rework now leaves alone (sanity)", async () => {
  for (
    const text of [
      "You have 2 brands still needing payouts.",
      "You have 2 brands left to set up.",
      "You have 2 brands in draft.",
      "Across your 3 Lagos brands, sales are up.",
      "Payouts are on for 2 of your brands.",
      "If you have 3 brands, you can switch between them.",
      "Do you have 3 brands? I can only see one.",
    ]
  ) assertEquals((await check(text)).text, text, text);
  assertEquals(
    (await check("You've got access to 20 brands across Mingla.")).text,
    "You've got access to 74 brands across Mingla.",
  );
});

// Correcting the host's figure is not Ari's own self-correction.
Deno.test('#4599 R4: "It\'s 120, not 100." answering the host is not graded as self-correction', () => {
  assertFalse(detectsSelfCorrection("It's 120, not 100."));
});

// ---- Retest 2 (49f4ee1b29): phrase-final totals, new lead-ins, keepMarkdown --

// Role-scoped and context-scoped counts the new allowlist accepts as the
// total (host has 74 brands; the read counts every membership).
for (
  const [text, owner] of [
    ["You own 3 brands.", "Which brands do I own?"],
    ["You're an owner on 3 brands.", "Which brands do I own?"],
    ["You're an admin on 5 brands.", "Where am I an admin?"],
    ["You own 3 brands; you're a member of the rest.", "Which do I own?"],
    ["You have 2 brands today: A and B.", "Which brands have events today?"],
    ["You have 3 brands right now with live events.", "Which brands are live?"],
    ["You have 2 brands, each with a live event.", "Which brands are live?"],
    ["You have 2 brands, all with payouts on.", "Which brands have payouts?"],
    [
      "You have 2 brands - A and B - that need payouts.",
      "Which brands need payouts?",
    ],
    [
      "This weekend, you have 3 brands.",
      "Which brands have events this weekend?",
    ],
    ["In Lagos you have 3 brands.", "Which brands are in Lagos?"],
    ["Of those, you have 2 brands.", "Which of them need payouts?"],
  ]
) {
  Deno.test(`#4599 S1: a scoped count is not rewritten to the total: ${text}`, async () => {
    assertEquals((await check(text, 74, owner)).text, text);
  });
}

Deno.test('#4599 S2: "Here are your 3 brands:" answering a subset question gets no total or tail', async () => {
  const text = "Here are your 3 brands:\n1. A\n2. B\n3. C";
  const result = await check(
    text,
    74,
    "Which of my brands have events this weekend?",
  );
  assertEquals(result.text, text);
});

Deno.test("#4599 S3: a second, different number in the total sentence is not overwritten", async () => {
  const result = await check("You have 18 brands: 20 are listed below.");
  assertEquals(result.text, "You have 74 brands: 20 are listed below.");
});

// Totals still missed.
for (
  const [text, expected] of [
    [
      "You have **18 brands** and **20** events.",
      "You have **74 brands** and **20** events.",
    ],
    ["You have *20 brands*.", "You have *74 brands*."],
    ["You're on 20 brands.", "You're on 74 brands."],
    ["Your account has 20 brands.", "Your account has 74 brands."],
    ["You can access 20 brands.", "You can access 74 brands."],
  ]
) {
  Deno.test(`#4599 S4: a stated total is checked: ${text}`, async () => {
    assertEquals((await check(text)).text, expected);
  });
}

Deno.test("#4599 S5: keepMarkdown keeps or safely drops formatting (sanity)", async () => {
  const cases: [string, string, number?][] = [
    [
      "1. You have **18 brands** on Mingla.",
      "1. You have **74 brands** on Mingla.",
    ],
    ["- You have **18** brands.", "- You have **74** brands."],
    ["**You have 18 brands.**", "**You have 74 brands.**"],
    ["You have __20__ brands.", "You have __74__ brands."],
    ["You have `20` brands.", "You have `74` brands."],
    [
      "You have **18 brands**, and 2 are live.",
      "You have **74 brands**, and 2 are live.",
    ],
    ["You have 18 brands (20 shown).", "You have 74 brands (20 shown)."],
    ["You have **twenty** brands.", "You have 74 brands."],
    ["You have **1 brand**.", "You have 3 brands.", 3],
    ["You have 20 brands total.", "You have 74 brands total."],
  ];
  for (const [text, expected, n] of cases) {
    assertEquals((await check(text, n ?? 74)).text, expected, text);
  }
});

for (
  const text of [
    "Actually, it's 9, not 8.",
    "No correction — that's right.",
  ]
) {
  Deno.test(`#4599 S6: not Ari's own self-correction: ${text}`, () => {
    assertFalse(detectsSelfCorrection(text), text);
  });
}

// ---- Retest 3 (4edd9549e1): HOST_ASKS_ALL_BRANDS gates the brand total ------

async function checkAsked(
  text: string,
  owners: string[],
  extra: AgentLoopObservation[] = [],
) {
  const observations = await withBrandScopeRead({
    text,
    observations: extra,
    resolveBrands: () => Promise.resolve(scope(74)),
    ownerText: owners.at(-1),
  });
  return verifyAriTruthClaims({ text, ownerTexts: owners, observations });
}

// Ways real hosts ask for all their brands; each must still be checked.
for (
  const ask of [
    "what are my brands?",
    "my brands?",
    "do I have any brands?",
    "Can you list my brands?",
    "Please list my brands",
    "show me my brands pls",
    "What are all the brands I have?",
    "How many brands are on my account?",
    "wich brands do i have",
    "Which brands do I have on Mingla? Also what's selling?",
  ]
) {
  Deno.test(`#4599 U1: the host asks for all brands: ${ask}`, async () => {
    const result = await checkAsked("You have access to 20 brands.", [ask]);
    assertEquals(result.text, "You have access to 74 brands.");
  });
}

Deno.test('#4599 U2: a follow-up "Which brands?" about a subset is not the total', async () => {
  const text = "Here are your 3 brands:\n1. A\n2. B\n3. C";
  const result = await checkAsked(text, [
    "Do any of my brands have events this weekend?",
    "Which brands?",
  ]);
  assertEquals(result.text, text);
});

Deno.test("#4599 U3: a second wrong total phrase in the same sentence is fixed too", async () => {
  const result = await checkAsked(
    "You have 18 brands; across your 18 brands, 3 are live.",
    ["Which brands do I have?"],
  );
  assertEquals(
    result.text,
    "You have 74 brands; across your 74 brands, 3 are live.",
  );
});

Deno.test("#4599 U4: single-mark italics around the number are checked", async () => {
  for (
    const [text, expected] of [
      ["You have *20* brands.", "You have *74* brands."],
      ["You have _20_ brands.", "You have _74_ brands."],
    ]
  ) {
    assertEquals(
      (await checkAsked(text, ["Which brands do I have?"])).text,
      expected,
      text,
    );
  }
});

Deno.test("#4599 U5: subset questions, a real read, and the index path (sanity)", async () => {
  const real: AgentLoopObservation[] = [{
    tool: "list_brands",
    args: {},
    result: { brands: scope(20), total: 74, has_more: true },
    elapsedMs: 1,
  }];
  for (
    const [text, ask] of [
      [
        "You have 3 brands with live events: A, B, C.",
        "Which brands have live events?",
      ],
      ["You have 3 brands.", "Which brands have live events?"],
      ["You own 3 brands.", "which brands do I own?"],
      ["You're an admin on 5 brands.", "how many brands am I an admin on?"],
    ]
  ) {
    assertEquals((await checkAsked(text, [ask], real)).text, text, text);
  }
  const asked = ["Which brands do I have?"];
  for (
    const [text, expected] of [
      [
        "You have 3 events. You have 18 brands.",
        "You have 3 events. You have 74 brands.",
      ],
      [
        "Lantern Room has 3 events. You have 18 brands, and 20 events in total.",
        "Lantern Room has 3 events. You have 74 brands, and 20 events in total.",
      ],
      ["1. You have 18 brands.", "1. You have 74 brands."],
      ["You have 1,000 brands.", "You have 74 brands."],
      ["You're on 18 brands and 2 teams.", "You're on 74 brands and 2 teams."],
      ["You have **twenty** brands.", "You have 74 brands."],
    ]
  ) assertEquals((await checkAsked(text, asked)).text, expected, text);
  // The synthetic read is skipped for a subset question.
  const gated = await withBrandScopeRead({
    text: "You have 3 brands.",
    observations: [],
    resolveBrands: () => Promise.resolve(scope(5)),
    ownerText: "Which brands have live events?",
  });
  assertEquals(gated.length, 0);
});

// ---- Retest 4 (8a88f4c0b6): hostAsksAllBrands, matchAll, single-mark emphasis

// "<…> of my brands <property>?" asks for a subset; the reply's
// "Here are your N brands:" must not become the total.
for (
  const ask of [
    "Which of my brands are verified?",
    "Which of my brands use NGN?",
    "Which of my brands have a website?",
    "How many of my brands accept card payments?",
    "Are any of my brands missing a logo?",
    "Which of my brands are published?",
    "Which of my brands are on the free plan?",
  ]
) {
  Deno.test(`#4599 V1: a subset question is not an all-brands question: ${ask}`, async () => {
    const text = "Here are your 2 brands:\n1. A\n2. B";
    assertEquals((await checkAsked(text, [ask])).text, text);
  });
}

// All-brands questions the subset word list rejects.
for (
  const ask of [
    "Which brands do I have on this account?",
    "show all my brands with their currencies",
    "What brands am I a member of?",
    "List every brand I'm on",
    "Which brands do I have, and which ones have events?",
    "Show me all my brands, including the ones I'm a member of",
  ]
) {
  Deno.test(`#4599 V2: an all-brands question is recognised: ${ask}`, async () => {
    const result = await checkAsked("You have access to 20 brands.", [ask]);
    assertEquals(result.text, "You have access to 74 brands.");
  });
}

Deno.test("#4599 V3: comma endings, emphasis and other counts (sanity)", async () => {
  const asked = ["Which brands do I have?"];
  for (
    const [text, expected] of [
      [
        "You have 74 brands, 3 of them live.",
        "You have 74 brands, 3 of them live.",
      ],
      [
        "You have 18 brands, 20 of them as admin.",
        "You have 74 brands, 20 of them as admin.",
      ],
      ["You have *18 brands*.", "You have *74 brands*."],
      [
        "You have _18_ brands on __Mingla__.",
        "You have _74_ brands on __Mingla__.",
      ],
      [
        "You have 18 brands. *Note:* 2 are archived.",
        "You have 74 brands. *Note:* 2 are archived.",
      ],
    ]
  ) assertEquals((await checkAsked(text, asked)).text, expected, text);
  const sold: AgentLoopObservation[] = [{
    tool: "get_event_sales",
    args: {},
    result: { tickets_sold: 12 },
    elapsedMs: 0,
  }];
  const ask = ["How many tickets sold?"];
  for (
    const [text, expected] of [
      ["You sold *11* tickets.", "You sold *12* tickets."],
      ["You sold _11_ tickets.", "You sold _12_ tickets."],
      [
        "You sold 11 tickets for brand_admin_test.",
        "You sold 12 tickets for brand_admin_test.",
      ],
      ["* You sold 11 tickets.", "* You sold 12 tickets."],
      [
        "You sold 12 tickets at *Lantern_Room*.",
        "You sold 12 tickets at *Lantern_Room*.",
      ],
      ["*You sold 11 tickets.*", "*You sold 12 tickets.*"],
    ]
  ) assertEquals((await checkAsked(text, ask, sold)).text, expected, text);
});

// ---- Retest 5 (a31c415d4c): hostAsksAllBrands by shape ---------------------

// Subset questions that the "with the <words>" tail or the comma split let
// through as all-brands questions.
for (
  const ask of [
    "Which brands do I have with the most sales?",
    "show my brands with the events this weekend",
    "List my brands, the ones with events",
    "Of my brands, which are verified?",
    "Which events, of my brands, are live?",
  ]
) {
  Deno.test(`#4599 W1: a subset question is not all brands: ${ask}`, async () => {
    assertFalse(hostAsksAllBrands(ask), ask);
    const text = "Here are your 2 brands:\n1. A\n2. B";
    assertEquals((await checkAsked(text, [ask])).text, text);
  });
}

// All-brands questions the shape still misses.
for (
  const ask of [
    "Which brands are mine?",
    "How many brands do I have in total?",
    "How many brands am I on right now?",
    "Can you show me all the brands I have access to",
    "what brands r mine",
  ]
) {
  Deno.test(`#4599 W2: an all-brands question is recognised: ${ask}`, () => {
    assert(hostAsksAllBrands(ask), ask);
  });
}

// A run of spaces in the host's message (pasted text) must not stall the
// check: ~300 spaces took seconds and the cost grows ~n^4.
Deno.test("#4599 W3: a long whitespace run in the host message is fast", () => {
  const text = `which brands do i ${" ".repeat(300)}x`;
  const started = performance.now();
  hostAsksAllBrands(text);
  const ms = performance.now() - started;
  assert(ms < 100, `took ${ms.toFixed(0)} ms`);
});

Deno.test("#4599 W4: the shape still recognises the usual wordings (sanity)", () => {
  for (
    const ask of [
      "Which brands do I have on Mingla?",
      "which brands do i have",
      "What are my brands?",
      "How many brands do I have?",
      "list my brands pls",
      "Which brands am I a member of?",
      "show me every brand I'm on",
      "List all brands on my account",
      "show all my brands with their currencies",
      "what brands do I manage on Mingla",
      "my brands",
    ]
  ) assert(hostAsksAllBrands(ask), ask);
  for (
    const ask of [
      "Which brands do I have with events?",
      "How many brands do I own",
      "Which brands am I an admin on?",
      "Which brands do I have access to on Mingla that are live",
      "hi, brands?",
    ]
  ) assertFalse(hostAsksAllBrands(ask), ask);
});

// ---- Retest 6 (bf92edfc9b): no backtracking, narrowing parts ---------------

Deno.test("#4599 X1: long inputs stay fast everywhere (host check, total phrase, fact check)", () => {
  const time = (run: () => void) => {
    const started = performance.now();
    run();
    return performance.now() - started;
  };
  const budget = 100;
  const cases: [string, () => unknown][] = [
    [
      "host 5,000 spaces",
      () => hostAsksAllBrands(`which brands do i ${" ".repeat(5000)}x`),
    ],
    [
      "host 5,000 chars",
      () =>
        hostAsksAllBrands(
          `which brands do i have with their ${"a ".repeat(100)}, `.repeat(50),
        ),
    ],
    [
      "total phrase spaces",
      () => BRAND_TOTAL_SENTENCE.test(`You have${" ".repeat(5000)}x`),
    ],
    [
      "total phrase you×2500",
      () => BRAND_TOTAL_SENTENCE.test("you ".repeat(2500)),
    ],
    [
      "total phrase marks",
      () =>
        BRAND_TOTAL_SENTENCE.test(
          `you have ${"*".repeat(3000)}20${"*".repeat(3000)} brandsx`,
        ),
    ],
    [
      "fact check 5,000 spaces",
      () =>
        verifyAriTruthClaims({
          text: `You have${" ".repeat(5000)}18 brands.`,
          ownerTexts: ["Which brands do I have?"],
          observations: [{
            tool: "list_brands",
            args: {},
            result: { brands: [], total: 74, has_more: true },
            elapsedMs: 0,
          }],
        }),
    ],
  ];
  for (const [label, run] of cases) {
    const ms = time(run);
    assert(ms < budget, `${label}: ${ms.toFixed(0)} ms`);
  }
  // A 300-item list reply.
  const long = `You have 18 brands:\n\n${
    Array.from({ length: 300 }, (_, i) =>
      `${i + 1}. **Brand ${i + 1}** (NGN), ${i} events`)
      .join("\n")
  }`;
  const ms = time(() =>
    verifyAriTruthClaims({
      text: long,
      ownerTexts: ["Which brands do I have?"],
      observations: [{
        tool: "list_brands",
        args: {},
        result: { brands: [], total: 74, has_more: true },
        elapsedMs: 0,
      }],
    })
  );
  assert(ms < 1000, `300 items: ${ms.toFixed(0)} ms`);
});

Deno.test("#4599 X2: narrowing and subset wordings (sanity)", () => {
  for (
    const ask of [
      "List my brands, only the live ones",
      "List my brands, but only those with events",
      "List my brands and only the ones with events",
      "Which brands do I have with their payouts?",
      "list my brands with their events",
      "Of my brands, which are verified?",
    ]
  ) assertFalse(hostAsksAllBrands(ask), ask);
  for (
    const ask of [
      "WHICH BRANDS DO I HAVE?",
      "Show me my brands with their currencies",
      "List my brands with their links",
      "What brands do I have access to on Mingla?",
      "how many brands are on my account",
      "Which brands am I on",
    ]
  ) assert(hostAsksAllBrands(ask), ask);
});

// P3 notes: all-brands wordings still missed (the count goes unchecked).
for (
  const ask of [
    "Which brands do I have\nAlso what's selling",
    "Which brands do I currently have?",
    "which brands do I have rn",
    "Which brands do I have on the app?",
  ]
) {
  Deno.test(`#4599 X3 (P3): an all-brands question is recognised: ${JSON.stringify(ask)}`, () => {
    assert(hostAsksAllBrands(ask), ask);
  });
}
