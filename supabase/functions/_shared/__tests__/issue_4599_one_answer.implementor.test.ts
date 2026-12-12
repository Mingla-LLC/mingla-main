// MINGLA-INVARIANT: I-ARI-ONE-CHECKED-ANSWER | issue #4599 | A reply a check flags is rewritten once by the model from the checked facts before any sentence is cut; the rewrite is used only when the same checks pass it clean; otherwise the checks' edits stand with no dangling connective; every edit and outcome is counted and shown to the host as fixed or left out; history marks every shortened copy as shortened.
//
// Live failures this guards (12-12, demo brands):
// - Haiku turn 2: "Correction first: my earlier answer was wrong. I said you
//   have 76 brands, but … 18 brands" (cut, not rewritten);
// - Haiku turn 3: a reply starting "But only 14 …" after its lead was cut;
// - Gemini turn 2: "None of your brands have events" after reading one brand,
//   plus a canned "I can't find your event to check — which one do you mean?";
// - Gemini turn 3: "I listed 20" after listing 50 (history cut unlabelled).
//
// FAILS-ON-REVERT: S2/S3/S4 fail without runAriReplyRevise's decision;
// G1/G2 without ariCloseEditedGaps; C1 without ariReplyScope; H1 without the
// history cut notes; T1 without the trail's fix counts; B1/B2 without the
// card count, the show-more action or list_brands' offset.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotMatch,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ARI_REVISE_MIN_MS,
  ariCloseEditedGaps,
  type AriReplyEdit,
  ariReplyFallbackRows,
  ariReplyFixedRows,
  ariReplyIssueFact,
  ariReplyScope,
  ariRevisedReply,
  ariReviseRequest,
  runAriReplyRevise,
} from "../ariReplyRevise.ts";
import {
  ARI_HISTORY_REPLY_CUT_NOTE,
  selectAriHistoryWindow,
} from "../ariConversationBrief.ts";
import {
  ariWorkTrailForAttempt,
  clearAriActivityTrail,
  rememberAriActivityStep,
} from "../ariActivityDetail.ts";
import {
  ARI_RENDITION_BLOCK_TYPES,
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
} from "../ariRendition.ts";
import { AGENT_TOOLS } from "../agentTools.ts";
import { ariReviseChain } from "../ariModelRouting.ts";

const HAIKU_DRAFT =
  "Correction first: my earlier answer was wrong. I said you have 76 brands, but I never called the brand list tool. Your account context shows 18 brands where you're a brand admin. I can run the full brand list if you want it confirmed.\n\nFor this weekend (Sat 12 to Sun 13 Dec), the events I can see are both from Harmattan Club, and both are cancelled.";
const HAIKU_CHECKED =
  "For this weekend (Sat 12 to Sun 13 Dec), the events I can see are both from Harmattan Club, and both are cancelled.";
const HAIKU_EDITS: AriReplyEdit[] = [{
  source: "truth",
  reason: "brand_retraction_removed",
  quote: "I said you have 76 brands, but I never called the brand list tool.",
  brandTotal: 76,
}];
const CLEAN_REWRITE =
  "Harmattan Club has one thing on this weekend: Live check: add-ons on Sat 12 Dec at 6:00 pm. Two other Harmattan events this weekend are cancelled.";

Deno.test("#4599 S1: a reply no check touched passes through untouched, with no model call", async () => {
  let calls = 0;
  const out = await runAriReplyRevise({
    draft: CLEAN_REWRITE,
    checked: CLEAN_REWRITE,
    edits: [],
    scopeEdit: null,
    msLeft: 30_000,
    revise: () => {
      calls += 1;
      return Promise.resolve("x");
    },
    recheck: (text) => Promise.resolve({ text, flagged: 0 }),
  });
  assertEquals(out, { text: CLEAN_REWRITE, outcome: "clean", fixes: [] });
  assertEquals(calls, 0);
});

Deno.test("#4599 S2 (SC-3): the live Haiku turn-2 draft is rewritten from the facts, not cut", async () => {
  let asked: readonly AriReplyEdit[] = [];
  let steps = 0;
  const out = await runAriReplyRevise({
    draft: HAIKU_DRAFT,
    checked: HAIKU_CHECKED,
    edits: HAIKU_EDITS,
    scopeEdit: null,
    msLeft: 30_000,
    onRevising: (n) => {
      steps = n;
      return Promise.resolve();
    },
    revise: (issues) => {
      asked = issues;
      return Promise.resolve(CLEAN_REWRITE);
    },
    recheck: (text) => Promise.resolve({ text, flagged: 0 }),
  });
  assertEquals(out.outcome, "reply_revised");
  assertEquals(out.text, CLEAN_REWRITE);
  assertEquals(steps, 1);
  assertEquals(asked.length, 1);
  assertEquals(out.fixes, [{
    label: "Fixed 1 detail before answering: your brand total (76)",
    kind: "fixed",
  }]);
  assertNotMatch(out.text, /correct|18 brands/i);
});

Deno.test("#4599 S3 (SC-4): a failed rewrite leaves the checks' edits, gaps closed, counted as left out", async () => {
  for (
    const revise of [
      () => Promise.resolve(null),
      () => Promise.reject(new Error("provider down")),
    ]
  ) {
    const out = await runAriReplyRevise({
      draft:
        "I listed 50 brands earlier. But only 14 came from the tool.\n\nYou have 76 brands in total.",
      checked:
        "But only 14 came from the tool.\n\nYou have 76 brands in total.",
      edits: [{
        source: "claim_removed",
        quote: "I listed 50 brands earlier.",
      }],
      scopeEdit: null,
      msLeft: 30_000,
      revise,
      recheck: (text) => Promise.resolve({ text, flagged: 0 }),
    });
    assertEquals(out.outcome, "revise_failed");
    assertEquals(
      out.text,
      "Only 14 came from the tool.\n\nYou have 76 brands in total.",
    );
    assertEquals(out.fixes, [{
      label: "Left out 1 line I couldn't double-check in time",
      kind: "left_out",
    }]);
  }
});

Deno.test("#4599 S4: a rewrite the checks flag again is not used; no time means no call", async () => {
  const flagged = await runAriReplyRevise({
    draft: HAIKU_DRAFT,
    checked: HAIKU_CHECKED,
    edits: HAIKU_EDITS,
    scopeEdit: null,
    msLeft: 30_000,
    revise: () => Promise.resolve("You actually have 18 brands."),
    recheck: (text) => Promise.resolve({ text, flagged: 1 }),
  });
  assertEquals(flagged.outcome, "revise_failed");
  assertEquals(flagged.text, HAIKU_CHECKED);
  let calls = 0;
  const late = await runAriReplyRevise({
    draft: HAIKU_DRAFT,
    checked: HAIKU_CHECKED,
    edits: HAIKU_EDITS,
    scopeEdit: null,
    msLeft: ARI_REVISE_MIN_MS - 1,
    revise: () => {
      calls += 1;
      return Promise.resolve(CLEAN_REWRITE);
    },
    recheck: (text) => Promise.resolve({ text, flagged: 0 }),
  });
  assertEquals(late.outcome, "revise_skipped_budget");
  assertEquals(calls, 0);
});

Deno.test("#4599 S5: the rewrite request carries the draft, the safe text and one fact per issue", () => {
  const request = ariReviseRequest({
    ownerText: "Which of my brands have events this weekend?",
    draft: HAIKU_DRAFT,
    safe: HAIKU_CHECKED,
    edits: [
      ...HAIKU_EDITS,
      {
        source: "claim_replaced",
        quote: "Your event is live.",
        replacement:
          "I can't find your event to check — which one do you mean?",
      },
    ],
  });
  const text = request.contents[0].parts[0].text;
  assertStringIncludes(text, "DRAFT:\nCorrection first");
  assertStringIncludes(text, `SAFE VERSION:\n${HAIKU_CHECKED}`);
  assertStringIncludes(text, "The host has 76 brands in total");
  assertStringIncludes(text, "never ask the host about it unprompted");
  assertMatch(request.systemPrompt, /Never mention the check/);
  assertEquals(
    ariRevisedReply({ reply: "Correction: you have 76." }, "x"),
    null,
  );
  assertEquals(ariRevisedReply({ reply: 3 }, "x"), null);
  assertEquals(ariRevisedReply({ reply: " Fine. " }, "x"), "Fine.");
});

Deno.test("#4599 G1: the fallback strips a dangling connective only where the checks edited", () => {
  const draft =
    "First line.\n\nBut this stays as written.\n\nCut me. And then this.";
  const edited = "First line.\n\nBut this stays as written.\n\nAnd then this.";
  assertEquals(
    ariCloseEditedGaps(draft, edited),
    "First line.\n\nBut this stays as written.\n\nThen this.",
  );
  assertEquals(
    ariCloseEditedGaps("x. - But, the item", "- But, the item"),
    "- The item",
  );
});

Deno.test("#4599 G2: fallback rows count in-place swaps as fixed and removals as left out", () => {
  assertEquals(
    ariReplyFallbackRows([
      {
        source: "claim_replaced",
        quote: "a",
        replacement: "I couldn't check X just now.",
      },
      { source: "claim_removed", quote: "b" },
      { source: "truth", reason: "unsupported_count_figure", quote: "c" },
    ]),
    [
      { label: "Fixed: a status the records didn't back", kind: "fixed" },
      {
        label: "Left out 2 lines I couldn't double-check in time",
        kind: "left_out",
      },
    ],
  );
  assertEquals(
    ariReplyFixedRows([
      { source: "claim_removed", quote: "a" },
      { source: "claim_removed", quote: "b" },
    ]).length,
    1,
  );
});

const BRANDS = Array.from({ length: 76 }, (_, i) => ({
  id: `b${i}`,
  name: i === 0 ? "Lantern Room" : `Placeholder Brand ${i}`,
}));

Deno.test("#4599 C1 (SC-5): a one-brand read never answers for all the host's brands", () => {
  const live =
    "Checking your upcoming events.\nNone of your brands have events scheduled for this weekend.";
  const { scope, edit } = ariReplyScope({
    ownerText: "Which of my brands have events this weekend?",
    text: live,
    readBrandIds: new Set(["b0"]),
    brands: BRANDS,
  });
  assertEquals(scope, {
    checked: ["Lantern Room"],
    total: 76,
    message: "Check all 76 of my brands for that.",
  });
  assertEquals(
    edit?.quote,
    "None of your brands have events scheduled for this weekend.",
  );
  assertStringIncludes(ariReplyIssueFact(edit!), "only checked Lantern Room");
  // Scoped wording keeps the scope line but needs no rewrite.
  assertEquals(
    ariReplyScope({
      ownerText: "Which of my brands have events this weekend?",
      text: "Lantern Room has nothing on this weekend.",
      readBrandIds: new Set(["b0"]),
      brands: BRANDS,
    }).edit,
    null,
  );
  // Not a question about their brands, or every brand read: no scope.
  for (
    const [owner, ids] of [
      ["How many tickets has Tuesday Night Jazz sold?", new Set(["b0"])],
      [
        "Which of my brands have events this weekend?",
        new Set(BRANDS.map((b) => b.id)),
      ],
    ] as const
  ) {
    assertEquals(
      ariReplyScope({
        ownerText: owner,
        text: live,
        readBrandIds: ids,
        brands: BRANDS,
      }),
      { scope: null, edit: null },
    );
  }
});

Deno.test("#4599 H1: a reply cut for history says it was cut and that it listed everything", () => {
  const long = `I listed 50 of your 76 brands: ${
    Array.from({ length: 50 }, (_, i) => `Placeholder Brand ${i + 1}`).join(
      ", ",
    )
  }.`.repeat(2);
  const [, kept] = selectAriHistoryWindow([
    { role: "user", content: { text: "Which brands do I have on Mingla?" } },
    { role: "assistant", content: { text: long } },
  ]);
  const text = (kept.content as { text: string }).text;
  assert(text.endsWith(ARI_HISTORY_REPLY_CUT_NOTE));
  assert(JSON.stringify(kept.content).length <= 1_500);
  const [, read] = selectAriHistoryWindow([
    { role: "user", content: { text: "q" } },
    {
      role: "tool",
      tool_results: {
        tool_name: "list_brands",
        result: {
          total: 76,
          has_more: true,
          brands: BRANDS.slice(0, 50).map((b) => ({
            ...b,
            role: "brand_admin",
          })),
        },
      },
    },
  ]);
  const result = (read.tool_results as {
    result: { items_not_copied_to_history?: { brands?: number }; note: string };
  }).result;
  assert((result.items_not_copied_to_history?.brands ?? 0) > 0);
  assertStringIncludes(result.note, "Shortened copy kept for chat history");
  assertNotMatch(JSON.stringify(read.tool_results), /"omitted"/);
});

Deno.test("#4599 T1: the work trail counts fixes apart from what was checked", () => {
  const attempt = "attempt-4599-t1";
  rememberAriActivityStep(attempt, {
    v: 1,
    step_key: "read",
    label_key: "checking_events",
    label: "Finding your events",
    outcome: "ok",
  });
  rememberAriActivityStep(attempt, {
    v: 1,
    step_key: "verify",
    label_key: "fixing_answer",
    label: "Fixing one detail",
    total: 1,
  });
  const trail = ariWorkTrailForAttempt(attempt, 12_000, [
    {
      label: "Fixed 1 detail before answering: your brand total (76)",
      kind: "fixed",
    },
    {
      label: "Left out 2 lines I couldn't double-check in time",
      kind: "left_out",
    },
  ]);
  clearAriActivityTrail(attempt);
  assertEquals(trail?.checked_count, 1);
  assertEquals(trail?.fixed_count, 1);
  assertEquals(trail?.left_out_count, 2);
  assertEquals(trail?.fixes?.length, 2);
  assertEquals(
    trail?.steps.find((s) => s.label_key === "fixing_answer")?.outcome,
    "ok",
  );
  // No fixes: the trail is exactly as before.
  const plain = ariWorkTrailForAttempt("attempt-4599-none", 1_000);
  assertEquals(plain, null);
});

const CAPABILITIES: AriUiCapabilitiesV2 = {
  protocol_version: 2,
  max_schema_version: 2,
  block_version: 1,
  action_version: 1,
  block_types: [...ARI_RENDITION_BLOCK_TYPES],
  graphic_types: ["event", "media", "site", "research", "social"],
  platform: "ios",
  app_version: "1.2.0",
  runtime_version: "1.2.0",
  features: {
    extra_blocks: ["diff", "checklist", "preview"],
    metric_series: 1,
  },
};

Deno.test("#4599 B1: the brand card says 50 of 76 and offers the other 26 as a button", () => {
  const card = buildToolReadRendition({
    toolName: "list_brands",
    capabilities: CAPABILITIES,
    shapesEnabled: true,
    hostMessage: "Which brands do I have on Mingla?",
    result: {
      total: 76,
      has_more: true,
      brands: BRANDS.slice(0, 50).map((b) => ({ ...b, role: "brand_admin" })),
    },
  }) as Record<string, unknown> | null;
  assert(card);
  assertEquals(card.count_label, "50 of 76");
  assertNotMatch(JSON.stringify(card.blocks), /and 26 more/);
  assertEquals(card.actions, [{
    id: "show-more",
    label: "Show the other 26",
    style: "secondary",
    behavior: {
      type: "reply",
      message: "Show my other 26 brands, after the first 50",
    },
  }]);
  const page2 = buildToolReadRendition({
    toolName: "list_brands",
    capabilities: CAPABILITIES,
    shapesEnabled: true,
    hostMessage: "Show my other 26 brands, after the first 50",
    result: {
      total: 76,
      has_more: false,
      offset: 50,
      brands: BRANDS.slice(50).map((b) => ({ ...b, role: "brand_admin" })),
    },
  }) as Record<string, unknown> | null;
  assertEquals(page2?.count_label, "51–76 of 76");
  assertEquals(page2?.actions, undefined);
});

Deno.test("#4599 B2: list_brands reads the next page of the stable order", async () => {
  const tool = AGENT_TOOLS.find((item) => item.name === "list_brands")!;
  const owned = BRANDS.map((b) => ({
    id: b.id,
    name: b.name,
    slug: b.id,
    default_currency: null,
    cover_media_url: null,
  }));
  const client = {
    from(table: string) {
      const rows = table === "brands" ? owned : [];
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "not", "in", "order"]) {
        chain[m] = () => chain;
      }
      chain.then = (resolve: (value: unknown) => unknown) =>
        resolve({ data: rows, error: null });
      return chain;
    },
  };
  const first = await tool.executor(
    { limit: 50 },
    client as never,
    "00000000-0000-4000-8000-000000000501",
  ) as {
    brands: unknown[];
    has_more: boolean;
  };
  const next = await tool.executor(
    { limit: 50, offset: 50 },
    client as never,
    "00000000-0000-4000-8000-000000000501",
  ) as {
    brands: Array<{ id: string }>;
    total: number;
    has_more: boolean;
    offset: number;
  };
  assertEquals(first.brands.length, 50);
  assertEquals(first.has_more, true);
  assertEquals(next.brands.length, 26);
  assertEquals(next.total, 76);
  assertEquals(next.has_more, false);
  assertEquals(next.offset, 50);
});

Deno.test("#4599 M1: the rewrite runs on the model that wrote the reply, then Gemini", () => {
  const routing = {
    crossCheck: true,
    chains: {
      answer_considered: [{
        provider: "anthropic" as const,
        model: "claude-haiku-5-5",
      }],
    },
  };
  const chain = ariReviseChain(routing, "anthropic", () => true);
  assertEquals(chain?.[0], {
    provider: "anthropic",
    model: "claude-haiku-5-5",
  });
  assertEquals(chain?.[1].provider, "gemini");
  assertEquals(ariReviseChain(routing, "gemini", () => true), undefined);
  assertEquals(ariReviseChain(null, "anthropic", () => true), undefined);
});
