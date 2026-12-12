// #4599 tester (adversarial, different angles from the implementor suites):
// - the empty "list events" read: an offer-only or filler reply is repaired to
//   the plain absence sentence, the absence sentence is kept outside the claim
//   check only when the same turn's read was empty AND successful, and an empty
//   list never gets a card;
// - a follow-up after the history window truncated the settings read still
//   finds the event, but only while a fresh list authorizes it, and the newest
//   settings read wins;
// - the owner-stated 42 x NGN 12,000 value survives while a near-miss total
//   (a transposed or off-by-one product) is still removed.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  eventSettingsReadAfterList,
  previousEventSettingsSelection,
  repairReadReply,
  splitBackedAbsence,
} from "../ariAnswerShape.ts";
import { selectAriHistoryWindow } from "../ariConversationBrief.ts";
import {
  ARI_RENDITION_BLOCK_TYPES,
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
} from "../ariRendition.ts";
import { verifyAriTruthClaims } from "../ariClaimCheck.ts";

const CAPABILITIES: AriUiCapabilitiesV2 = {
  protocol_version: 2,
  max_schema_version: 2,
  block_version: 1,
  action_version: 1,
  block_types: [...ARI_RENDITION_BLOCK_TYPES],
  graphic_types: ["event"],
  platform: "ios",
  app_version: "1.3.0",
  runtime_version: null,
};

const EMPTY_EVENTS = { tool: "list_events", result: { events: [] } };

Deno.test("#4599 tester: an offer-only reply to an empty list_events is repaired to the plain absence", () => {
  for (
    const reply of [
      "",
      "   ",
      "Want me to create one?",
      "Would you like me to set up your first event?",
    ]
  ) {
    assertEquals(
      repairReadReply({
        text: reply,
        toolName: "list_events",
        result: { events: [] },
        brandName: "Lagos Live",
      }),
      "I couldn't find any events for Lagos Live.",
      `reply ${JSON.stringify(reply)} must be repaired`,
    );
  }
  // A reply that already states the fact is left alone.
  const factual = "You have no events yet.";
  assertEquals(
    repairReadReply({
      text: factual,
      toolName: "list_events",
      result: { events: [] },
      brandName: "Lagos Live",
    }),
    factual,
  );
});

Deno.test("#4599 tester: the absence sentence is backed only by an empty, successful read in the same turn", () => {
  const text =
    "I couldn't find any events for Lagos Live. Want me to create one?";
  const backed = splitBackedAbsence(text, [EMPTY_EVENTS]);
  assertEquals(backed.backed, ["I couldn't find any events for Lagos Live."]);
  assertEquals(backed.rest, "Want me to create one?");

  // A failed read is not evidence of absence.
  const failed = splitBackedAbsence(text, [{
    tool: "list_events",
    result: { events: [] },
    error: "RPC_FAILED",
  }]);
  assertEquals(failed.backed, []);
  assertEquals(failed.rest, text);

  // A read that returned rows does not back "none".
  const nonEmpty = splitBackedAbsence(text, [{
    tool: "list_events",
    result: { events: [{ id: "e1", title: "Sunday Brunch" }] },
  }]);
  assertEquals(nonEmpty.backed, []);

  // No read at all backs nothing.
  assertEquals(splitBackedAbsence(text, []).backed, []);
});

Deno.test("#4599 tester: an empty list read never renders a card, a non-empty one still does", () => {
  assertEquals(
    buildToolReadRendition({
      toolName: "list_events",
      result: { events: [], total: 0, brand_id: "b1" },
      capabilities: CAPABILITIES,
    }),
    null,
  );
  const withRows = buildToolReadRendition({
    toolName: "list_events",
    result: {
      events: [{ id: "e1", title: "Sunday Brunch", status: "draft" }],
    },
    capabilities: CAPABILITIES,
  });
  assert(withRows !== null, "a list with rows keeps its card");
});

function settingsRow(eventId: string, title: string) {
  return {
    role: "assistant",
    content: { text: `Here are the settings for ${title}.` },
    tool_results: {
      // A real settings read is far larger than the 1,500-char window bound.
      result: {
        event: { id: eventId, title },
        tiers: Array.from({ length: 30 }, (_, index) => ({
          name: `Tier ${index}`,
          sells_at_door: false,
          allow_transfers: true,
          payment_plan: null,
          notes: "x".repeat(40),
        })),
      },
      tool_name: "get_event_settings",
    },
  };
}

Deno.test("#4599 tester: a follow-up after the window truncated the settings read still finds that event", () => {
  const history = [
    { role: "user", content: { text: "Check the settings for Sunday Brunch" } },
    settingsRow("e-brunch", "Sunday Brunch"),
  ];
  // Since #4599 (I-ARI-HISTORY-KEEPS-EVERY-READ) the model window keeps the
  // tool identity and the event, so the trimmed history finds it too.
  const windowed = selectAriHistoryWindow(history);
  assertEquals(previousEventSettingsSelection(windowed), {
    eventId: "e-brunch",
    title: "Sunday Brunch",
  });
  // The full history keeps it.
  assertEquals(previousEventSettingsSelection(history), {
    eventId: "e-brunch",
    title: "Sunday Brunch",
  });

  const freshList = {
    events: [
      { id: "e-brunch", title: "Sunday Brunch" },
      { id: "e-jazz", title: "Jazz Night" },
    ],
  };
  assertEquals(
    eventSettingsReadAfterList(
      "Which exact event did you check for those settings?",
      freshList,
      previousEventSettingsSelection(history),
    ),
    { kind: "read", eventId: "e-brunch", title: "Sunday Brunch" },
  );
});

Deno.test("#4599 tester: the remembered event is reused only while a fresh list still authorizes it, newest read wins", () => {
  const history = [
    settingsRow("e-brunch", "Sunday Brunch"),
    { role: "user", content: { text: "now Jazz Night" } },
    settingsRow("e-jazz", "Jazz Night"),
  ];
  assertEquals(previousEventSettingsSelection(history)?.eventId, "e-jazz");

  // The event is gone from the caller's fresh list (deleted, other brand,
  // access removed): ask, never read the remembered id.
  const lost = eventSettingsReadAfterList(
    "Which exact event did you check for those settings?",
    { events: [{ id: "e-brunch", title: "Sunday Brunch" }] },
    previousEventSettingsSelection(history),
  );
  assertEquals(lost?.kind, "clarify");

  // An empty fresh list never reads anything.
  assertEquals(
    eventSettingsReadAfterList(
      "Which exact event did you check for those settings?",
      { events: [] },
      previousEventSettingsSelection(history),
    )?.kind,
    "clarify",
  );
});

const OWNER = [
  "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown.",
];

Deno.test("#4599 tester: 42 x NGN 12,000 = NGN 504,000 survives, shown or stated", () => {
  for (
    const text of [
      "42 × NGN 12,000 = NGN 504,000.",
      "Paid ticket value is NGN 504,000.",
    ]
  ) {
    const checked = verifyAriTruthClaims({
      text,
      ownerTexts: OWNER,
      observations: [],
    });
    assertMatch(checked.text, /NGN 504,000/, text);
    assertEquals(checked.replacements, [], text);
  }
});

Deno.test("#4599 tester: a near-miss total is still removed (transposed, off by one ticket, wrong unit)", () => {
  for (
    const wrong of [
      "NGN 540,000",
      "NGN 492,000",
      "NGN 516,000",
      "NGN 5,040,000",
    ]
  ) {
    const checked = verifyAriTruthClaims({
      text: `Paid ticket value is ${wrong}.`,
      ownerTexts: OWNER,
      observations: [],
    });
    assertNotMatch(
      checked.text,
      new RegExp(wrong.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `${wrong} must not survive`,
    );
  }
  // Without the owner's ticket line there is no source for 504,000.
  const unsourced = verifyAriTruthClaims({
    text: "Paid ticket value is NGN 504,000.",
    ownerTexts: ["What did the event make?"],
    observations: [],
  });
  assertNotMatch(unsourced.text, /NGN 504,000/);
});
