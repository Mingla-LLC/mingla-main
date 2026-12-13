// MINGLA-INVARIANT: I-ARI-CARD-LIST-NOT-REPEATED | issue #4599 | When a reply's card shows a list, the reply text does not repeat that list: list lines in the text whose item the card shows are removed (only when at least 60% of the run is on the card), lines the card does not show stay.
// #4599 follow-up (spec §4.4, §4.6, §4.7, §4.8, §6 C1-C5, P1, P2): the
// brands card shows every brand the read returned, the reply text does not
// repeat a list its card shows, and the two final-gate P3 leftovers (Seth's
// answers to §9 Q1/Q2, 11 Dec). Invariant I-ARI-CARD-LIST-NOT-REPEATED is
// declared beside dropProseListShownOnCard in ../ariRendition.ts and
// enforced here.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
  dropProseListShownOnCard,
} from "../ariRendition.ts";
import { asksWhichBrand, guardActiveBrandQuestion } from "../ariOwnerCopy.ts";
import { hostNamedTimezone } from "../agentAri10xTools.ts";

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
};

function brandRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `33333333-3333-4333-8333-${String(index + 1).padStart(12, "0")}`,
    name: `Brand ${index + 1}`,
    slug: `brand-${index + 1}`,
    role: "brand_admin",
    default_currency: index % 2 === 0 ? "USD" : "NGN",
    effective_rank: 60,
  }));
}

function brandsCard(result: Record<string, unknown>) {
  const card = buildToolReadRendition({
    toolName: "list_brands",
    result,
    capabilities: CAPS,
    hostMessage: "Which brands do I have on Mingla?",
  });
  assert(card);
  return card;
}

type ListBlock = { id: string; type: string; items: string[] };

/** The stored 10 Dec brands reply, with generic names. */
const BRANDS_TEXT = [
  "You have 48 brands on Mingla, and you are a brand admin on all of them. Here they are with their default currency:",
  ...brandRows(50).map((brand, index) =>
    `${index + 1}. ${brand.name} (${brand.default_currency})`
  ),
  "That is 50 entries, so my count of 48 above was off. The list is complete.",
].join("\n");

Deno.test("#4599 SC-7: the brands card shows every brand returned, 12 per block", () => {
  const card = brandsCard({
    brands: brandRows(50),
    total: 50,
    has_more: false,
  });
  const blocks = card.blocks as ListBlock[];
  assertEquals(blocks.length, 5);
  assertEquals(blocks.map((block) => block.id), [
    "read-brands",
    "read-brands-2",
    "read-brands-3",
    "read-brands-4",
    "read-brands-5",
  ]);
  assertEquals(blocks.map((block) => block.items.length), [12, 12, 12, 12, 2]);
  assertEquals(blocks[0].items[0], "Brand 1 · Admin · $");
  assertEquals(blocks[4].items.at(-1), "Brand 50 · Admin · ₦");
  // More brands than the read returned (Seth §9 Q5). #4599 R4 (design
  // contract): the card says "50 of 66" and offers the other 16 as a button
  // instead of an "and 16 more" row that read like a brand.
  const more = brandsCard({ brands: brandRows(50), total: 66, has_more: true });
  assertEquals(
    (more.blocks as ListBlock[]).at(-1)?.items.at(-1),
    "Brand 50 · Admin · ₦",
  );
  assertEquals((more as { count_label?: string }).count_label, "50 of 66");
  assertEquals(
    (more as { actions?: Array<{ label: string }> }).actions?.[0]?.label,
    "Show the other 16",
  );
  const unknown = brandsCard({ brands: brandRows(50), has_more: true });
  assertEquals(
    (unknown.blocks as ListBlock[]).at(-1)?.items.at(-1),
    "and more",
  );
  // A short list is one block, as before.
  const short = brandsCard({ brands: brandRows(3), total: 3, has_more: false });
  assertEquals((short.blocks as ListBlock[]).length, 1);
  assertEquals((short.blocks as ListBlock[])[0].items.length, 3);
});

Deno.test("#4599 C1: the brands reply keeps no list line the card shows", () => {
  const card = brandsCard({
    brands: brandRows(50),
    total: 50,
    has_more: false,
  });
  const result = dropProseListShownOnCard(BRANDS_TEXT, card);
  assertEquals(result.removed, 50);
  assert(!/^\s*\d+\.\s/m.test(result.text), result.text);
  assertEquals(
    result.text,
    [
      "You have 48 brands on Mingla, and you are a brand admin on all of them. Here they are with their default currency.",
      "That is 50 entries, so my count of 48 above was off. The list is complete.",
    ].join("\n"),
  );
});

Deno.test("#4599 C2: lines the card does not show stay", () => {
  const titles = Array.from({ length: 15 }, (_, index) => `Event ${index + 1}`);
  const text = [
    "Here are your events:",
    ...titles.map((title, index) => `- ${title} - Sat ${index + 1} Dec`),
  ].join("\n");
  const listCard = {
    blocks: [{
      type: "list",
      version: 1,
      id: "read-list",
      style: "bullet",
      // The events fallback card's own item shape (ariEventCards).
      items: [
        ...titles.slice(0, 12).map((title, index) =>
          `${title} — Sat ${index + 1} Dec`
        ),
        "and 3 more",
      ],
    }],
  };
  const eventListCard = {
    blocks: [{
      type: "event_list",
      version: 1,
      id: "events",
      total: 15,
      groups: [{
        id: "upcoming",
        label: "Upcoming",
        rows: titles.slice(0, 12).map((title, index) => ({
          title,
          when: `Sat ${index + 1} Dec`,
        })),
      }],
    }],
  };
  for (const card of [listCard, eventListCard]) {
    const result = dropProseListShownOnCard(text, card);
    assertEquals(result.removed, 12);
    assertEquals(
      result.text,
      [
        "Here are your events:",
        "- Event 13 - Sat 13 Dec",
        "- Event 14 - Sat 14 Dec",
        "- Event 15 - Sat 15 Dec",
      ].join("\n"),
    );
  }
  // #4599 rework (tester X6): a card that shows only the names does not
  // show the dates, so the dated lines stay.
  const namesOnly = {
    blocks: [{
      type: "list",
      version: 1,
      id: "read-list",
      style: "bullet",
      items: titles.slice(0, 12),
    }],
  };
  assertEquals(dropProseListShownOnCard(text, namesOnly), {
    text,
    removed: 0,
  });
});

Deno.test("#4599 C3: a list the card does not show is unchanged", () => {
  const card = brandsCard({
    brands: brandRows(50),
    total: 50,
    has_more: false,
  });
  for (
    const text of [
      "1. Open Events 2. Tap Orders 3. Export",
      "To export:\n1. Open Events\n2. Tap Orders\n3. Export",
    ]
  ) {
    assertEquals(dropProseListShownOnCard(text, card), { text, removed: 0 });
  }
  // "Brand 1" on the card never removes "Brand 10" by prefix.
  const one = brandsCard({ brands: brandRows(1), total: 1, has_more: false });
  const text = "Others:\n- Brand 10 (USD)\n- Brand 11 (NGN)";
  assertEquals(dropProseListShownOnCard(text, one), { text, removed: 0 });
});

Deno.test("#4599 C4: a run mostly off the card is unchanged", () => {
  const card = brandsCard({ brands: brandRows(2), total: 2, has_more: false });
  const text = [
    "Ideas:",
    "- Brand 1 (USD)",
    "- Brand 2 (NGN)",
    "- Run a raffle",
    "- Post a reel",
    "- Email past guests",
  ].join("\n");
  assertEquals(dropProseListShownOnCard(text, card), { text, removed: 0 });
  // Nothing left would mean the input stays as it was.
  const only = "- Brand 1 (USD)\n- Brand 2 (NGN)";
  assertEquals(dropProseListShownOnCard(only, card), {
    text: only,
    removed: 0,
  });
});

Deno.test("#4599 C5: commitTextTurnBase drops card lists between the code strip and the owner gate", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const start = source.indexOf("async function commitTextTurnBase(");
  assert(start > 0);
  const body = source.slice(
    start,
    source.indexOf("\nasync function ", start + 10),
  );
  const strip = body.indexOf("stripCodesFromProseCounted(");
  const dedupe = body.indexOf("dropProseListShownOnCard(");
  const emit = body.indexOf("emitOwnerText(");
  assert(strip > 0 && dedupe > strip && emit > dedupe, "order");
  // Off the legacy path only, and recorded as a shape repair.
  const wiring = body.slice(strip, emit);
  assert(/legacyText\s*\|\|\s*!cardRendition/.test(wiring));
  assert(
    wiring.includes('noteAriRuntimeQualitySignal("answer_shape_repaired")'),
  );
  // #4599 card spec: the deduped text then has its money kept on one line.
  assert(/text:\s*(?:ariMoneyOneLine\()?cardDedupe\.text/.test(wiring));
});

Deno.test("#4599 P1: a brand-fit question is content, not a 'which brand' question", () => {
  const active = { name: "Harmattan Club" };
  for (
    const text of [
      "What brand is the best fit for your crowd?",
      "Which brand would be a good match for your audience?",
      "Which brand fits your crowd?",
    ]
  ) {
    assertEquals(asksWhichBrand(text), false, text);
    assertEquals(guardActiveBrandQuestion(text, active), {
      text,
      repaired: false,
    });
  }
  for (
    const text of [
      "Which brand is this for?",
      "What brand should this event be under?",
    ]
  ) {
    assertEquals(asksWhichBrand(text), true, text);
    assertEquals(guardActiveBrandQuestion(text, active).repaired, true, text);
  }
});

Deno.test("#4599 P2: '8pm ET', '8pm Eastern' and 'Lagos 8pm' name a zone; 'Eastern' alone does not", () => {
  for (
    const text of [
      "8pm ET",
      "start at 8pm Eastern",
      "Lagos 8pm",
      "I'm in Lagos, start 8pm",
      "Friday 7:30pm PT",
    ]
  ) assertEquals(hostNamedTimezone([text]), true, text);
  for (
    const text of [
      "Eastern",
      "Lagos Food Fest at 8pm",
      "Show time is 8pm",
      "party at 8pm in the garden",
      "Join us at 8pm",
      "Meet at the Eastern Bypass, Lekki-Epe",
      "Middle Eastern food from 8",
      // #4599 rework: a zone word names a zone only after a clock time.
      "Middle Eastern night 7pm",
      "Mountain 6pm",
      "Pacific Lounge at 9pm",
    ]
  ) assertEquals(hostNamedTimezone([text]), false, text);
});
