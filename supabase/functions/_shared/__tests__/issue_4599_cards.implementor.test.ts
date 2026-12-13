// MINGLA-INVARIANT: I-ARI-CARD-ONLY-WHEN-IT-EARNS-IT | issue #4599 | An answer's card is kept only for a list of more than five the host asked to see, three or more figures, a checklist or cited research; counts, yes/no, single figures, short lists, label/value dumps, the generic workspace card and agent-run plan cards are text only; a receipt is a card only when the write made something to open; every record a reply names that this turn read links to its Host screen, and money never breaks across lines.
//
// Live failures this guards (12-12, demo brand Harmattan Club):
// - "How many events do I have coming up?" got prose plus a six-event card;
// - 82% of replies carried a card, 145 of them under a reply < 200 chars;
// - a "From your Mingla workspace" card sat under a question, empty;
// - a two-page brand read showed only page 2 in its card, so the prose list
//   of all 75 brands was not recognised as repeating it.
//
// FAILS-ON-REVERT: C1–C4 fail without ariCardDecision; L1–L3 without
// ariLinkTargets / ariReplyLinks; M1 without ariMoneyOneLine; R1 without
// ariReceiptOpenPath; P1 without the merged brand pages.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariCardDecision,
  ariLinkTargets,
  ariMoneyOneLine,
  ariReceiptOpenPath,
  ariReplyLinks,
} from "../ariCardRule.ts";
import { selectAnsweringRead } from "../ariEventCards.ts";
import { dropProseListShownOnCard } from "../ariRendition.ts";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const eventsCard = (rows: number) => ({
  schema_version: 2,
  rendition_id: "read:list_events",
  kind: "result",
  title: "Your events",
  body: "",
  blocks: [{ type: "event_list", version: 1, id: "events", total: rows }],
});
const metricsCard = (items: number) => ({
  kind: "result",
  title: "Ticket sales",
  blocks: [{
    type: "metrics",
    id: "event-sales",
    items: Array.from({ length: items }, (_, i) => ({ label: `m${i}` })),
  }],
});

Deno.test("#4599 C1: counts and yes/no answers are text only", () => {
  for (
    const owner of [
      "How many events do I have coming up?",
      "How many tickets has Afrobeats Live at Harmattan Hall sold?",
      "Is Detty December Weekend published?",
      "Did anyone buy a VIP ticket?",
    ]
  ) {
    assertEquals(
      ariCardDecision({ ownerText: owner, rendition: eventsCard(6) }).keep,
      false,
      owner,
    );
    assertEquals(
      ariCardDecision({ ownerText: owner, rendition: metricsCard(4) }).keep,
      false,
      owner,
    );
  }
});

Deno.test("#4599 C2: a long list the host asked to see is a card; a short one is bullets", () => {
  assertEquals(
    ariCardDecision({ ownerText: "List my events", rendition: eventsCard(6) }),
    { keep: true, reason: "list_to_browse" },
  );
  assertEquals(
    ariCardDecision({
      ownerText: "Which brands do I have on Mingla?",
      rendition: {
        kind: "result",
        title: "Your brands",
        blocks: [{
          type: "list",
          items: [
            ...Array.from({ length: 12 }, (_, i) => `B${i}`),
            "and 63 more",
          ],
        }],
      },
    }).keep,
    true,
  );
  assertEquals(
    ariCardDecision({ ownerText: "List my events", rendition: eventsCard(5) })
      .keep,
    false,
  );
  // Not asked to see them: the text carries it.
  assertEquals(
    ariCardDecision({
      ownerText: "Help me plan next weekend",
      rendition: eventsCard(9),
    }).keep,
    false,
  );
});

Deno.test("#4599 C3: figures, checklists and cited research keep their card", () => {
  assertEquals(
    ariCardDecision({
      ownerText: "How are sales doing this month?",
      rendition: metricsCard(4),
    }).reason,
    "figures",
  );
  assertEquals(
    ariCardDecision({
      ownerText: "Is my brand ready to sell?",
      rendition: { kind: "result", blocks: [{ type: "checklist" }] },
    }).keep,
    false, // a yes/no question: the answer is a sentence
  );
  assertEquals(
    ariCardDecision({
      ownerText: "Show my readiness checklist",
      rendition: { kind: "result", blocks: [{ type: "checklist" }] },
    }).reason,
    "checklist",
  );
  assertEquals(
    ariCardDecision({
      ownerText: "What do people say about Afrobeats nights in Lagos?",
      rendition: { kind: "research", blocks: [{ type: "sources" }] },
    }).keep,
    true,
  );
});

Deno.test("#4599 C4: the generic workspace card and plan cards are retired; writes and setup are decided elsewhere", () => {
  for (
    const rendition of [
      {
        kind: "result",
        title: "From your Mingla workspace",
        blocks: [{ type: "key_value" }],
      },
      { kind: "result", title: "Your events", blocks: [] },
      {
        kind: "plan",
        title: "Here's Ari's answer",
        blocks: [{ type: "timeline" }],
      },
      { kind: "blocked", title: "Ari reached a clear blocker", blocks: [] },
      {
        kind: "result",
        title: "Event settings",
        blocks: [{ type: "key_value" }],
      },
    ]
  ) {
    assertEquals(
      ariCardDecision({ ownerText: "Show my settings", rendition }).keep,
      false,
      String(rendition.title),
    );
  }
  for (const kind of ["proposal", "receipt", "event-setup", "website-setup"]) {
    assertEquals(
      ariCardDecision({ ownerText: "How many?", rendition: { kind } }).keep,
      true,
      kind,
    );
  }
});

const OBS = [
  {
    tool: "list_events",
    args: { brand_id: uuid(900) },
    result: {
      events: [
        {
          id: uuid(1),
          title: "Afrobeats Live at Harmattan Hall",
          event_type: "event",
        },
        { id: uuid(2), title: "Detty December Weekend", event_type: "event" },
        { id: uuid(3), title: "Harmattan Club Test: Two-Night Weekend" },
        { id: uuid(4), title: "Snowed In Cabins", event_type: "trip" },
        { id: "not-a-uuid", title: "Ghost Event" },
      ],
    },
  },
  {
    tool: "list_brands",
    result: { brands: [{ id: uuid(900), name: "Harmattan Club" }] },
  },
  {
    tool: "list_discounts",
    args: { brand_id: uuid(900) },
    result: { discounts: [{ code: "DETTY10" }] },
  },
  {
    tool: "list_events",
    error: { code: "X" },
    result: { events: [{ id: uuid(9), title: "Failed Read" }] },
  },
];

Deno.test("#4599 L1: link targets come only from real records this turn read", () => {
  const targets = ariLinkTargets(OBS);
  const byName = Object.fromEntries(targets.map((t) => [t.name, t.path]));
  assertEquals(byName["Afrobeats Live at Harmattan Hall"], `/event/${uuid(1)}`);
  assertEquals(byName["Snowed In Cabins"], `/trip/${uuid(4)}`);
  assertEquals(byName["Harmattan Club"], `/brand/${uuid(900)}`);
  assertEquals(byName["DETTY10"], `/brand/${uuid(900)}/discounts`);
  assertEquals(byName["Ghost Event"], undefined);
  assertEquals(byName["Failed Read"], undefined);
});

Deno.test("#4599 L2: first mention, longest name first, never overlapping, text unchanged", () => {
  const text =
    "You have 2 events coming up for Harmattan Club: Afrobeats Live at Harmattan Hall and Detty December Weekend. Harmattan Club Test: Two-Night Weekend was cancelled. Use DETTY10 at Detty December Weekend.";
  const links = ariReplyLinks(text, ariLinkTargets(OBS));
  assertEquals(links.map((l) => l.text), [
    "Harmattan Club",
    "Afrobeats Live at Harmattan Hall",
    "Detty December Weekend",
    "Harmattan Club Test: Two-Night Weekend",
    "DETTY10",
  ]);
  for (const link of links) assert(text.includes(link.text));
  // A name inside a longer word is not a mention.
  assertEquals(
    ariReplyLinks("The DETTY10X code", [{
      name: "DETTY10",
      path: "/brand/x/discounts",
    }]),
    [],
  );
});

Deno.test("#4599 L3: at most eight links", () => {
  const targets = Array.from({ length: 12 }, (_, i) => ({
    name: `Placeholder Event ${String.fromCharCode(65 + i)}`,
    path: `/event/${uuid(i)}`,
  }));
  const text = targets.map((t) => t.name).join(", ");
  assertEquals(ariReplyLinks(text, targets).length, 8);
});

Deno.test("#4599 M1: money never breaks across lines", () => {
  assertEquals(
    ariMoneyOneLine("It made NGN 110,200 and USD 5.00, about ₦ 7,347 each."),
    "It made NGN 110,200 and USD 5.00, about ₦7,347 each.",
  );
  assertEquals(
    ariMoneyOneLine("Sat 19 Dec, 11 of 690 sold"),
    "Sat 19 Dec, 11 of 690 sold",
  );
});

Deno.test("#4599 R1: a receipt card only when the write made something to open", () => {
  // #4599 follow-up (12-13): Ari creates offerings as drafts, and a draft
  // opens in its editor (routeForEventRow); a plain /event/{id} for a draft
  // showed "Event not found".
  assertEquals(
    ariReceiptOpenPath(
      "create_event",
      { event: { id: uuid(5), title: "X" } },
      {},
    ),
    `/event/${uuid(5)}/edit`,
  );
  assertEquals(
    ariReceiptOpenPath(
      "create_event",
      { event: { id: uuid(5), status: "scheduled" } },
      {},
    ),
    `/event/${uuid(5)}`,
  );
  assertEquals(
    ariReceiptOpenPath("create_trip", { event: { id: uuid(6) } }, {}),
    `/trip/${uuid(6)}/edit`,
  );
  assertEquals(
    ariReceiptOpenPath("create_rsvp", { event: { id: uuid(7) } }, {}),
    `/rsvp/${uuid(7)}/edit`,
  );
  assertEquals(
    ariReceiptOpenPath(
      "create_experience",
      { experience: { id: uuid(8) } },
      {},
    ),
    `/experience/${uuid(8)}`,
  );
  assertEquals(
    ariReceiptOpenPath("create_discount", { code: "DETTY10" }, {
      brand_id: uuid(900),
    }),
    `/brand/${uuid(900)}/discounts`,
  );
  assertEquals(
    ariReceiptOpenPath("update_event", { event: { id: uuid(5) } }, {}),
    null,
  );
  assertEquals(
    ariReceiptOpenPath("propose_site_change_set", { ok: true }, {}),
    null,
  );
  assertEquals(
    ariReceiptOpenPath("create_event", { event: { id: "nope" } }, {}),
    null,
  );
});

Deno.test("#4599 P1: two brand pages answer as one, so the prose list is recognised", () => {
  const brands = Array.from({ length: 75 }, (_, i) => ({
    id: uuid(i),
    name: `Placeholder Brand ${String(i + 1).padStart(2, "0")}`,
    role: "brand_admin",
    default_currency: "NGN",
  }));
  const reads = [
    {
      tool: "list_brands",
      result: { brands: brands.slice(0, 50), total: 75, has_more: true },
    },
    {
      tool: "list_brands",
      result: {
        brands: brands.slice(50),
        total: 75,
        has_more: false,
        offset: 50,
      },
    },
  ];
  const answer = selectAnsweringRead(reads) as {
    result: {
      brands: unknown[];
      total: number;
      has_more: boolean;
      offset?: number;
    };
  };
  assertEquals(answer.result.brands.length, 75);
  assertEquals(answer.result.has_more, false);
  assertEquals(answer.result.offset, undefined);
  const card = {
    kind: "result",
    blocks: [{
      type: "list",
      items: brands.map((b) => `${b.name} · Admin · ₦`),
    }],
  };
  const prose = `You have 75 brands.\n\n**Brand admin:**\n${
    brands.map((b) => `- ${b.name} (NGN)`).join("\n")
  }`;
  const out = dropProseListShownOnCard(prose, card);
  assertEquals(out.removed, 76);
  assertEquals(out.text, "You have 75 brands.");
});
