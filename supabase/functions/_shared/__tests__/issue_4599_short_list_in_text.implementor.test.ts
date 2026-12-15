// MINGLA-INVARIANT: I-ARI-SHORT-LIST-IN-TEXT | issue #4599 | When an answer's list card is dropped as a short list and the host asked to see the list, the reply names every row it does not already name as a bullet, so a short "List my events" answer never stops at counts; count and yes/no questions and unasked lists get no bullets.
//
// Live failure this guards (12-15, demo brand Harmattan Club, 5 events):
// "List my events" dropped its five-row card (short_or_unasked_list) and the
// reply was only "You have 5 events: 2 upcoming, 2 drafts and 1 past.".
//
// FAILS-ON-REVERT: S1 and S2 fail without ariShortListReply; S4 fails if
// agent-chat's commit point stops applying it.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ariCardDecision, ariShortListReply } from "../ariCardRule.ts";
import { eventListCard } from "../ariEventCards.ts";

const uuid = (n: number) =>
  `3f2b8d4e-1c6a-4d2b-9e7f-${String(n).padStart(12, "0")}`;

const fiveEvents = {
  events: [
    { id: uuid(1), title: "Detty December Weekend", status: "scheduled", event_type: "event" },
    { id: uuid(2), title: "Afrobeats Live at Harmattan Hall", status: "scheduled", event_type: "event" },
    { id: uuid(3), title: "Comma check", status: "draft", event_type: "event" },
    { id: uuid(4), title: "Receipt check", status: "draft", event_type: "event" },
    { id: uuid(5), title: "Team payment test", status: "cancelled", event_type: "event" },
  ],
};
const COUNTS = "You have 5 events: 2 upcoming, 2 drafts and 1 past.";
const titles = fiveEvents.events.map((event) => event.title);
const now = new Date("2026-12-15T00:00:00Z");

for (
  const [label, caps] of [
    ["rich client", { features: { extra_blocks: ["event_list"] } }],
    ["plain client", null],
  ] as const
) {
  Deno.test(`#4599 S1 (${label}): a dropped five-event card is named in the reply`, () => {
    const card = eventListCard(fiveEvents, caps, now);
    assert(card, "the events card builds");
    const decision = ariCardDecision({ ownerText: "List my events", rendition: card });
    assertEquals(decision, { keep: false, reason: "short_or_unasked_list" });
    const text = ariShortListReply({
      ownerText: "List my events",
      rendition: card,
      text: COUNTS,
    });
    assert(text, "bullets are added");
    assert(text.startsWith(COUNTS), "the counts sentence stays first");
    for (const title of titles) assert(text.includes(`- ${title}`), title);
  });
}

Deno.test("#4599 S2: rows the reply already names are not repeated", () => {
  const card = eventListCard(fiveEvents, null, now);
  const named = `${COUNTS} Detty December Weekend and Afrobeats Live at Harmattan Hall are coming up.`;
  const text = ariShortListReply({ ownerText: "Show my events", rendition: card, text: named });
  assert(text);
  assertEquals((text.match(/Detty December Weekend/g) ?? []).length, 1);
  assert(text.includes("- Comma check"));
  const all = `${COUNTS} ${titles.join(", ")}.`;
  assertEquals(ariShortListReply({ ownerText: "List my events", rendition: card, text: all }), null);
});

Deno.test("#4599 S3: counts, yes/no and unasked lists get no bullets", () => {
  const card = eventListCard(fiveEvents, null, now);
  for (
    const owner of [
      "How many events do I have?",
      "Is Detty December Weekend published?",
      "Create a draft event called Comma check",
    ]
  ) {
    assertEquals(
      ariShortListReply({ ownerText: owner, rendition: card, text: COUNTS }),
      null,
      owner,
    );
  }
});

Deno.test("#4599 S4: agent-chat applies it where a short list's card is dropped", async () => {
  const chat = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const at = chat.indexOf("ariShortListReply({");
  assert(at > 0, "agent-chat calls ariShortListReply");
  const window = chat.slice(Math.max(0, at - 400), at + 600);
  assert(window.includes('cardDecision.reason === "short_or_unasked_list"'));
  assert(window.includes("shortListText ?? codeStrip.text"));
});
