// MINGLA-INVARIANT: I-ARI-EVENT-LIST-NOT-REPEATED-IN-PROSE | issue #4599 | A list_events reply that writes every listed event out again as a prose list is replaced by the counts sentence; the events card carries the rows.

// Production (Harmattan Club, 3 Dec 2026): "Yes, list my Harmattan Club
// events" showed the new events card under a numbered markdown list of the
// same events. The prompt asks the model not to repeat the card; nothing
// held it to that.
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  isUnfilteredEventListAsk,
  repairReadReply,
  replyRepeatsEventList,
} from "../ariAnswerShape.ts";
import { emitOwnerText } from "../ariOwnerEmit.ts";

const NOW = new Date("2026-12-03T02:51:00.000Z");
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const upcoming = (n: number, title: string) => ({
  id: id(n),
  title,
  event_type: "event",
  status: "live",
  timezone: "Africa/Lagos",
  when: [{
    start_at: "2026-12-19T20:00:00.000Z",
    end_at: "2026-12-20T02:00:00.000Z",
    is_master: true,
  }],
});
const draft = (n: number, title: string) => ({
  id: id(n),
  title,
  event_type: "event",
  status: "draft",
  timezone: "Africa/Lagos",
});
const EVENTS = {
  events: [
    upcoming(1, "Detty December Weekend"),
    upcoming(2, "Harmattan Rooftop Sessions"),
    draft(3, "New Year Brunch"),
  ],
};

const NUMBERED = [
  "Here are your Harmattan Club events:",
  "",
  "1. **Detty December Weekend** — Sat 19 Dec, 9:00 PM WAT · Live",
  "2. **Harmattan Rooftop Sessions** — Sat 19 Dec, 9:00 PM WAT · Live",
  "3. **New Year Brunch** — Draft",
  "",
  "Want me to open one of them?",
].join("\n");

Deno.test("#4599 a prose list of every listed event is replaced by the counts sentence", () => {
  assert(replyRepeatsEventList(NUMBERED, EVENTS, NOW));
  assert(
    replyRepeatsEventList(
      NUMBERED.replace(/^\d\. /gm, "- ").toUpperCase(),
      EVENTS,
      NOW,
    ),
  );
  assertEquals(
    repairReadReply({
      text: NUMBERED,
      toolName: "list_events",
      result: EVENTS,
      brandName: "Harmattan Club",
    }),
    "You have 3 events: 2 upcoming and 1 draft.",
  );
});

Deno.test("#4599 an answer that is not a second copy of the card is kept", () => {
  const kept = [
    // The counts sentence itself.
    "You have 3 events: 2 upcoming and 1 draft.",
    // A subset the host asked about.
    "Two of your events are live:\n\n- Detty December Weekend\n- Harmattan Rooftop Sessions",
    // Events named in a sentence, not written out as a list.
    "Detty December Weekend, Harmattan Rooftop Sessions and New Year Brunch are all on Harmattan Club.",
  ];
  for (const text of kept) {
    assertFalse(replyRepeatsEventList(text, EVENTS, NOW), text);
    assertEquals(
      repairReadReply({
        text,
        toolName: "list_events",
        result: EVENTS,
        brandName: "Harmattan Club",
      }),
      text,
    );
  }
  // One event, or no renderable rows: there is no list to repeat.
  assertFalse(
    replyRepeatsEventList(
      "1. Detty December Weekend",
      { events: [EVENTS.events[0]] },
      NOW,
    ),
  );
  assertFalse(replyRepeatsEventList(NUMBERED, { events: [] }, NOW));
  // Another read's list is never touched.
  assertEquals(
    repairReadReply({
      text: NUMBERED,
      toolName: "list_discounts",
      result: EVENTS,
    }),
    NUMBERED,
  );
});

// The stored reply of production turn a7cca0e3 (3 Dec 2026, 02:52Z), verbatim.
// The owner copy gate had already moved each title under its number.
const STORED_REPLY =
  "Here are your upcoming and draft events for **Harmattan Club**:\n\n1.\n**Sunday Rooftop Sessions**\n - **Status:** Scheduled (Public)\n - **Next Date:** Sun 6 Dec 2026, 7:00 pm Lagos time\n - **Location:** Harmattan Club, Ozumba Mbadiwe Rd 12, Lagos\n\n2.\n**Afrobeats Live at Harmattan Hall**\n - **Status:** Scheduled (Unlisted)\n - **Date:** Sat 19 Dec 2026, 8:00 pm Lagos time\n - **Location:** Harmattan Hall, 1 Water Corporation Dr, Victoria Island, Lagos\n\n3.\n**Detty December Weekend**\n - **Date:** Sat 19 Dec 2026, 9:00 pm Lagos time\n\n4.\n**Live payment test (team only)**\n - **Status:** Cancelled\n\n5.\n**4420 capture trip** (Trip)\n - **Status:** Draft";
// What repairReadReply sees: the model's own lines, before the copy gate.
const MODEL_REPLY = STORED_REPLY.replace(/^(\d\.)\n/gm, "$1 ");
const HARMATTAN = {
  events: [
    upcoming(1, "Sunday Rooftop Sessions"),
    {
      ...upcoming(2, "Afrobeats Live at Harmattan Hall"),
      visibility: "hidden",
    },
    upcoming(3, "Detty December Weekend"),
    { ...upcoming(4, "Live payment test (team only)"), status: "cancelled" },
    { ...draft(5, "4420 capture trip"), event_type: "trip" },
  ],
};

Deno.test("#4599 the production events reply is a second copy of the card in both shapes", () => {
  assert(MODEL_REPLY.includes("\n1. **Sunday Rooftop Sessions**\n"));
  for (const text of [MODEL_REPLY, STORED_REPLY]) {
    assert(replyRepeatsEventList(text, HARMATTAN, NOW));
    const repaired = repairReadReply({
      text,
      toolName: "list_events",
      result: HARMATTAN,
      brandName: "Harmattan Club",
    });
    assert(/^You have 5 events: /.test(repaired), repaired);
    assertFalse(repaired.includes("Sunday Rooftop Sessions"));
  }
  // The same reply over a longer list names only some events: kept.
  const longer = {
    events: [...HARMATTAN.events, draft(6, "New Year Brunch")],
  };
  assertFalse(replyRepeatsEventList(MODEL_REPLY, longer, NOW));
  assertEquals(
    repairReadReply({
      text: MODEL_REPLY,
      toolName: "list_events",
      result: longer,
    }),
    MODEL_REPLY,
  );
});

Deno.test("#4599 the owner copy gate keeps a line's sentences on that line", () => {
  // Before: "1.\n**Sunday Rooftop Sessions**" and one sentence per line.
  const list =
    "Two are live:\n\n1. **Sunday Rooftop Sessions**\n2. **Detty December Weekend**";
  assertEquals(
    emitOwnerText("reply", list, { surface: "chat_text_turn" }),
    list,
  );
  const question =
    "Did you mean Harmattan Club? This chat is on Harmattan Club, so I haven't checked another brand.";
  assertEquals(
    emitOwnerText("reply", question, { surface: "chat_text_turn" }),
    question,
  );
  // A sentence that imitates engine output is still dropped from its line.
  assertEquals(
    emitOwnerText("reply", "Your event is live. Truth: LIVE_OK. Share it.", {
      surface: "chat_text_turn",
    }),
    "Your event is live. Share it.",
  );
});

// The stored reply of the production live check (3 Dec 2026, ~05:13Z) to
// "List my events", verbatim. It lists four of the card's five events (the
// draft trip is left out), so the every-event rule kept it.
const LIVE_CHECK_REPLY =
  "Here are your upcoming events:\n\n1. **Sunday Rooftop Sessions** (Scheduled, Public)\n - **Date/Time:** Sun 6 Dec 2026, 7:00 pm Lagos time\n - **Location:** Harmattan Club, Victoria Island, Lagos\n - **Tickets:** 2 sold / 60 capacity\n\n2. **Afrobeats Live at Harmattan Hall** (Scheduled, Unlisted)\n - **Date/Time:** Sat 19 Dec 2026, 8:00 pm Lagos time\n - **Location:** Harmattan Hall, Victoria Island, Lagos\n - **Tickets:** 8 sold / 670 capacity\n\n3. **Detty December Weekend** (Scheduled, Unlisted)\n - **Date/Time:** Sat 19 Dec 2026, 9:00 pm Lagos time\n - **Tickets:** 2 sold / 255 capacity\n\n4. **Live payment test (team only)** (Cancelled)\n - **Date/Time:** Wed 16 Dec 2026, 1:00 am Lagos time\n - **Format:** Online";

const repaired = (text: string, hostText: string | null) =>
  repairReadReply({
    text,
    toolName: "list_events",
    result: HARMATTAN,
    brandName: "Harmattan Club",
    hostText,
  });

Deno.test("#4599 a plain list ask answered with most of the card's events is replaced", () => {
  assertFalse(replyRepeatsEventList(LIVE_CHECK_REPLY, HARMATTAN, NOW));
  for (
    const ask of [
      "List my events",
      "Yes, list my Harmattan Club events",
      "show me my events",
      "What events do I have?",
      "Can you show me all my events please",
    ]
  ) {
    assert(
      replyRepeatsEventList(
        LIVE_CHECK_REPLY,
        HARMATTAN,
        NOW,
        ask,
        "Harmattan Club",
      ),
      ask,
    );
    const text = repaired(LIVE_CHECK_REPLY, ask);
    assert(/^You have 5 events: /.test(text), text);
    assertFalse(text.includes("Sunday Rooftop Sessions"));
  }
});

Deno.test("#4599 a specific question keeps its prose list of some events", () => {
  for (
    const ask of [
      "Which events are drafts?",
      "What's on in December?",
      "Which have sold out?",
      "List my upcoming events",
      "Which of my events are scheduled?",
      "List my events and draft a post for each",
      "show my events with their ticket sales",
      // Another brand's name is not part of a plain ask on this chat.
      "List my Lantern Room events",
    ]
  ) {
    assertFalse(isUnfilteredEventListAsk(ask, "Harmattan Club"), ask);
    assertEquals(repaired(LIVE_CHECK_REPLY, ask), LIVE_CHECK_REPLY, ask);
  }
  // No host words (an older caller): only the every-event rule applies.
  assertEquals(repaired(LIVE_CHECK_REPLY, null), LIVE_CHECK_REPLY);
  // A plain ask answered in one sentence, or naming one event, is kept.
  const sentence =
    "You have four events coming up, starting with Sunday Rooftop Sessions on 6 Dec.";
  assertEquals(repaired(sentence, "List my events"), sentence);
  const one = "Here is what is next:\n\n- **Sunday Rooftop Sessions**";
  assertEquals(repaired(one, "List my events"), one);
  // Not about events at all.
  assertFalse(isUnfilteredEventListAsk("show me", "Harmattan Club"));
  assertFalse(isUnfilteredEventListAsk("", null));
});

Deno.test("#4599 agent-chat gives the list repair the host's words on every path", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  // Both repairReadReply calls.
  assertEquals(source.split("repairReadReply({").length - 1, 2);
  assertEquals(source.split("hostText: semanticMessage,").length - 1, 2);
  // The agent loop: only a plain list ask with its events card attached.
  const loop = source.indexOf("const loopReplyText =");
  const commit = source.indexOf('"agent_loop_flow_parked" : "agent_loop"');
  assert(loop > 0 && commit > loop);
  const branch = source.slice(loop, commit);
  for (
    const needle of [
      'loopAnswerRead.tool === "list_events"',
      "loopRendition === shapedLoopRendition",
      "isUnfilteredEventListAsk(",
      "replyRepeatsEventList(",
      ": safeLoopText;",
      ": loopReplyText,",
    ]
  ) assert(branch.includes(needle), needle);
});
