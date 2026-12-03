// MINGLA-INVARIANT: I-ARI-FAILED-EXTRA-READ-KEEPS-ANSWER | issue #4599 | When a turn's second read fails, the first read's answer and card stand if selectAnsweringRead over both reads still picks the first; otherwise the turn reports the failure in read-only words.

// Production (Harmattan Club, 3 Dec 2026): "How many tickets has Detty
// December Weekend sold?" ran get_event_order_reconciliation (sold 2), then
// the model also called list_guest_roster, which failed. agent-chat committed
// "I couldn't confirm the requested event settings, and nothing changed." and
// dropped the sales card, although the turn already had its answer.
import {
  assert,
  assertEquals,
  assertExists,
  assertFalse,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
} from "../ariRendition.ts";
import {
  eventTitleLookup,
  failedAnswerReadText,
  firstReadStillAnswers,
  selectAnsweringRead,
} from "../ariEventCards.ts";
import {
  deterministicReadAnswer,
  isEventSettingsRequest,
  repairReadReply,
} from "../ariAnswerShape.ts";

const CAPS: AriUiCapabilitiesV2 = {
  protocol_version: 2,
  max_schema_version: 2,
  block_version: 1,
  action_version: 1,
  block_types: [
    "paragraph",
    "list",
    "key_value",
    "metrics",
    "table",
    "timeline",
    "progress",
    "choices",
    "input",
    "code",
    "sources",
    "callout",
  ],
  graphic_types: ["event", "media", "site", "research", "social"],
  platform: "web",
  app_version: "1.3.0",
  runtime_version: null,
  features: { extra_blocks: ["diff", "checklist", "preview", "event_list"] },
};

// The stored tool row of the production turn, verbatim.
const DETTY_SALES = {
  currency: "NGN",
  event_id: "97150470-b078-49b9-b724-6d294b2c7aea",
  currencies: ["NGN"],
  sold_count: 2,
  event_title: "Detty December Weekend",
  revenue_cents: 0,
  refunded_cents: 0,
  net_revenue_cents: 0,
  revenue_cents_by_currency: { NGN: 0 },
  refunded_cents_by_currency: { NGN: 0 },
  net_revenue_cents_by_currency: { NGN: 0 },
};
const SALES_READ = {
  tool: "get_event_order_reconciliation",
  result: DETTY_SALES,
};

Deno.test("#4599 a failed guest-list read after a sales read keeps the sales answer and card", () => {
  assert(firstReadStillAnswers(SALES_READ, "list_guest_roster"));

  // What agent-chat then commits: only the first read is in the turn.
  const turnReads = [SALES_READ];
  const answering = selectAnsweringRead(turnReads);
  assertEquals(answering?.tool, "get_event_order_reconciliation");
  const titles = eventTitleLookup(turnReads);
  const text = repairReadReply({
    text: deterministicReadAnswer(
      SALES_READ.tool,
      SALES_READ.result,
      "Harmattan Club",
      new Date("2026-12-03T02:51:00.000Z"),
      titles,
    ),
    toolName: SALES_READ.tool,
    result: SALES_READ.result,
    brandName: "Harmattan Club",
    eventTitles: titles,
  });
  assertStringIncludes(text, "Detty December Weekend has sold 2 tickets");
  assertFalse(/settings|couldn't/i.test(text));

  const card = buildToolReadRendition({
    toolName: SALES_READ.tool,
    result: SALES_READ.result,
    capabilities: CAPS,
    envValue: "true",
    eventTitles: titles,
  });
  assertExists(card);
  assertEquals(card.rendition_id, "read:get_event_order_reconciliation");
  assertEquals(card.title, "Detty December Weekend");
  assertEquals((card.blocks[0] as { id: string }).id, "event-sales");
});

Deno.test("#4599 a failed read that was the answer still ends the turn as a failure", () => {
  const ok = (tool: string) => ({ tool, result: { ok: true } });
  // A lookup, then the answering read fails.
  assertFalse(
    firstReadStillAnswers(ok("list_events"), "get_event_order_reconciliation"),
  );
  assertFalse(firstReadStillAnswers(ok("list_events"), "get_event_settings"));
  assertFalse(firstReadStillAnswers(ok("list_events"), "list_guest_roster"));
  // Two reads of the same rank: the earlier one never stands in.
  assertFalse(
    firstReadStillAnswers(
      ok("get_event_order_reconciliation"),
      "get_event_settings",
    ),
  );
  assertFalse(firstReadStillAnswers(ok("list_discounts"), "list_guest_roster"));
  // A first read with nothing in it, or one that is never a card, answers
  // nothing.
  assertFalse(
    firstReadStillAnswers(
      { tool: "get_event_order_reconciliation" },
      "list_guest_roster",
    ),
  );
  assertFalse(
    firstReadStillAnswers(ok("search_mingla_guide"), "list_guest_roster"),
  );
});

Deno.test("#4599 the failure words fit the read that failed", () => {
  assertEquals(
    failedAnswerReadText("get_event_settings"),
    "I couldn't confirm the requested event settings, and nothing changed. Which event should I check next?",
  );
  for (
    const tool of [
      "list_guest_roster",
      "get_event_order_reconciliation",
      "list_event_orders",
    ]
  ) {
    const text = failedAnswerReadText(tool);
    assertFalse(/settings|nothing changed/i.test(text), text);
    assert(/couldn't/i.test(text), text);
    assertEquals((text.match(/\?/g) ?? []).length, 1);
  }
});

Deno.test("#4599 agent-chat's second-read failure asks firstReadStillAnswers before ending the turn", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const failureRow = source.indexOf(
    'tool_name: secondTool.name,\n                  outcome: "failed",',
  );
  assert(failureRow > 0, "the failed second read keeps its own tool row");
  const decision = source.indexOf("firstReadStillAnswers(", failureRow);
  const commit = source.indexOf("failedAnswerReadText(secondTool.name)");
  const turnReads = source.indexOf("const turnReads = [", failureRow);
  assert(decision > failureRow, "the decision runs after the failed row");
  assert(commit > decision, "the failure reply comes after the decision");
  assert(turnReads > commit, "a kept answer falls through to the read commit");
  const branch = source.slice(failureRow, turnReads);
  assertStringIncludes(branch, "if (keepFirstAnswer) {");
  assertStringIncludes(branch, "answerFollowup = undefined;");
  assertStringIncludes(branch, "kept_first_answer: keepFirstAnswer,");
  // The settings sentence is no longer the reply for every failed second read.
  assertFalse(
    branch.includes("I couldn't confirm the requested event settings"),
  );
  // An event or brand choice still asks its question.
  assertStringIncludes(branch, "code !== ARI_EVENT_CHOICE_REQUIRED &&");
});

// Which branch handled the production turns (edge logs, 3 Dec 2026): turn
// d9048915 logged turn_classification "event_settings_read_failed" and turn
// a7cca0e3 logged "general_read". Neither is the agent loop ("agent_loop").
Deno.test("#4599 the production turns ran the general read path this fix covers", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  // "general_read" is committed in one place, after repairReadReply.
  assertEquals(source.split('"general_read"').length - 1, 1);
  assert(
    source.indexOf("const text = repairReadReply({") <
      source.indexOf('"general_read"'),
  );
  // "event_settings_read_failed" is committed in two places. One is inside
  // the direct settings branch, which the sales question never enters.
  assertEquals(source.split('"event_settings_read_failed"').length - 1, 2);
  const gate = source.indexOf(
    "if (activeBrand && isDirectEventSettingsRequest(semanticMessage)) {",
  );
  const gated = source.indexOf('"event_settings_read_failed"');
  const secondRead = source.lastIndexOf('"event_settings_read_failed"');
  assert(gate > 0 && gate < gated && gated < secondRead);
  assertFalse(
    isEventSettingsRequest("How many tickets has Detty December Weekend sold?"),
  );
  // The other is the second-read failure, now decided by the answering read.
  const decision = source.indexOf("firstReadStillAnswers(", gated);
  assert(decision > gated && decision < secondRead);
});
