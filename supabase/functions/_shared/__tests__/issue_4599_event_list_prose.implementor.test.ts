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
import { repairReadReply, replyRepeatsEventList } from "../ariAnswerShape.ts";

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
