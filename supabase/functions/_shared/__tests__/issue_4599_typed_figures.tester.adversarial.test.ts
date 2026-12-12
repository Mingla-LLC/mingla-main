// #4599 follow-up, tester adversarial pass (mingla-tester L3, 11 Dec 2026).
//
// Different angles from the implementor's T1-T13 / S1-S3 / C1-C5 / P1-P2:
// the read shapes Ari really gets (list_events rows with capacity and
// tickets_sold, refunded and cancelled orders, payout releases), derived
// figures, retractions about other facts, and card lists whose lines carry
// detail the card does not show.
//
// "guard" tests hold today and fail on origin/main 3a7c2ff723 (fails-on-revert).
// "DEFECT" tests state the contract the build breaks today; they fail until
// the rework lands. The worst outcome they guard against is a correct figure
// a host sees being made wrong.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { verifyAriTruthClaims } from "../ariClaimCheck.ts";
import {
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
  dropProseListShownOnCard,
} from "../ariRendition.ts";
import { hostNamedTimezone } from "../agentAri10xTools.ts";

const NOT_CONFIRMED =
  "I don't have a confirmed figure for that, so I've left it out.";

function check(
  text: string,
  observations: unknown[],
  ownerTexts: string[] = ["How is it doing?"],
  unverified = false,
) {
  return verifyAriTruthClaims({
    text,
    ownerTexts,
    observations: observations as never,
    unverified,
  });
}

// ── fixtures ────────────────────────────────────────────────────────────────

function order(n: number, fields: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    event_id: "11111111-1111-4111-8111-111111111111",
    total_cents: 0,
    currency: "NGN",
    payment_method: "free",
    payment_status: "paid",
    created_at: "2026-12-02T18:00:00.000Z",
    cancelled_at: null,
    refunded_amount_cents: 0,
    line_count: 1,
    quantity_total: 1,
    ...fields,
  };
}

/** 11 tickets on 7 live orders, 5 free, NGN 110,200 paid. */
const ORDERS = {
  tool: "list_event_orders",
  args: { event_id: "11111111-1111-4111-8111-111111111111" },
  result: {
    event_id: "11111111-1111-4111-8111-111111111111",
    event_title: "Afrobeats Live at Harmattan Hall",
    orders: [
      order(1, {
        payment_method: "card",
        total_cents: 20_000,
        quantity_total: 3,
      }),
      order(2),
      order(3),
      order(4),
      order(5),
      order(6),
      order(7, {
        payment_method: "cash",
        total_cents: 11_000_000,
        quantity_total: 3,
      }),
    ],
  },
};

/** 2 live tickets; one refunded order (3 tickets, NGN 15,000); one cancelled. */
const REFUNDS = {
  tool: "list_event_orders",
  args: { event_id: "11111111-1111-4111-8111-111111111111" },
  result: {
    event_title: "Lantern Jazz Night",
    orders: [
      order(1, {
        payment_method: "card",
        quantity_total: 2,
        total_cents: 1_000_000,
      }),
      order(2, {
        payment_method: "card",
        quantity_total: 3,
        total_cents: 1_500_000,
        refunded_amount_cents: 1_500_000,
        payment_status: "refunded",
      }),
      order(3, {
        payment_method: "card",
        quantity_total: 1,
        total_cents: 500_000,
        cancelled_at: "2026-12-03T00:00:00.000Z",
      }),
    ],
  },
};

function eventRow(title: string, tickets: Record<string, unknown>) {
  return {
    id: crypto.randomUUID(),
    brand_id: "22222222-2222-4222-8222-222222222222",
    event_type: "event",
    title,
    status: "live",
    visibility: "public",
    timezone: "Africa/Lagos",
    city: "Lagos",
    when_mode: "single",
    tickets,
    updated_at: "2026-12-01T00:00:00.000Z",
  };
}

/** list_events off path: the RPC's raw tickets object (count = tiers). */
const EVENTS_RAW = {
  tool: "list_events",
  args: {},
  result: {
    events: [
      eventRow("Afrobeats Live at Harmattan Hall", {
        count: 2,
        capacity: 100,
        free: false,
      }),
      eventRow("Lantern Jazz Night", { count: 1, capacity: 60, free: false }),
    ],
  },
};

/** list_events on path (labelEventTickets): sold not known for Afrobeats. */
const EVENTS_SOLD_UNKNOWN = {
  tool: "list_events",
  args: {},
  result: {
    events: [
      eventRow("Afrobeats Live at Harmattan Hall", {
        ticket_type_count: 2,
        total_capacity: 100,
        all_free: false,
        tickets_sold: null,
        tickets_sold_known: false,
      }),
      eventRow("Lantern Jazz Night", {
        ticket_type_count: 1,
        total_capacity: 60,
        all_free: false,
        tickets_sold: 4,
        tickets_sold_known: true,
      }),
    ],
  },
};

/** list_events on path with both sold counts known. */
const EVENTS_SOLD = {
  tool: "list_events",
  args: {},
  result: {
    events: [
      eventRow("Afrobeats Live at Harmattan Hall", {
        ticket_type_count: 2,
        total_capacity: 100,
        all_free: false,
        tickets_sold: 11,
        tickets_sold_known: true,
      }),
      eventRow("Lantern Jazz Night", {
        ticket_type_count: 1,
        total_capacity: 60,
        all_free: false,
        tickets_sold: 4,
        tickets_sold_known: true,
      }),
    ],
  },
};

const PAYOUTS = {
  tool: "get_brand_balances_reports",
  args: { brand_id: "22222222-2222-4222-8222-222222222222" },
  result: {
    brand_id: "22222222-2222-4222-8222-222222222222",
    balances: {
      currency: "NGN",
      available_minor: 4_500_000,
      pending_minor: 120_000,
      retrieved_at: "2026-12-10T10:00:00.000Z",
    },
    payout_releases: [
      {
        id: "44444444-4444-4444-8444-000000000001",
        event_id: "11111111-1111-4111-8111-111111111111",
        provider: "paystack",
        currency: "NGN",
        status: "released",
        gross_cents: 5_000_000,
        refunded_cents: 0,
        net_release_cents: 4_800_000,
        organiser_cash_delivered_cents: 0,
      },
      {
        id: "44444444-4444-4444-8444-000000000002",
        event_id: "11111111-1111-4111-8111-111111111112",
        provider: "paystack",
        currency: "NGN",
        status: "failed",
        gross_cents: 2_000_000,
        refunded_cents: 0,
        net_release_cents: 1_900_000,
        organiser_cash_delivered_cents: 0,
      },
    ],
  },
};

function brandRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `33333333-3333-4333-8333-${String(index + 1).padStart(12, "0")}`,
    name: `Brand ${index + 1}`,
    slug: `brand-${index + 1}`,
    role: "brand_admin",
    default_currency: "NGN",
    effective_rank: 60,
  }));
}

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

type ListBlock = { id: string; type: string; items: string[] };

function brandsCard(shown: number, total: number) {
  return buildToolReadRendition({
    toolName: "list_brands",
    result: {
      brands: brandRows(shown),
      total,
      has_more: total > shown,
    },
    capabilities: CAPS,
    hostMessage: "Which brands do I have on Mingla?",
  });
}

// ── guards: hold on this build, fail on origin/main ─────────────────────────

Deno.test("#4599 adversarial guard: no date form the host typed backs a count on an unfinished check", () => {
  for (
    const host of [
      "How did the Dec 10th show do?",
      "How did the show on 10/12 do?",
      "How did the 10th December show go?",
      "Anything from 10 Dec 2026?",
    ]
  ) {
    const result = check("You have 10 tickets sold.", [], [host], true);
    assertEquals(result.text, NOT_CONFIRMED, host);
  }
});

Deno.test("#4599 adversarial guard: correct per-event counts on a list_events turn stay, a wrong one is never moved to another event's figure", () => {
  const kept = check(
    "- Afrobeats Live at Harmattan Hall: 11 tickets sold\n- Lantern Jazz Night: 4 tickets sold",
    [EVENTS_SOLD],
  );
  assertEquals(kept.replacements, []);
  const wrong = check(
    "- Afrobeats Live at Harmattan Hall: 11 tickets sold\n- Lantern Jazz Night: 5 tickets sold",
    [EVENTS_SOLD],
  );
  assertMatch(wrong.text, /Afrobeats Live at Harmattan Hall: 11 tickets sold/);
  assertNotMatch(wrong.text, /Lantern Jazz Night: 11/);
  assertNotMatch(wrong.text, /Lantern Jazz Night: 60/);
});

Deno.test("#4599 adversarial guard: money in every currency form the reply uses stays when it is right, and a ticket count never backs money", () => {
  for (
    const text of [
      "It has made ₦110,200 so far.",
      "It has made NGN 110,200.",
      "Paid value is NGN 110,200.00.",
      "Paid value is about NGN 110.2k.",
      "Card brought in NGN 200 and cash NGN 110,000.",
    ]
  ) {
    assertEquals(check(text, [ORDERS]).text, text, text);
  }
  const money = check("It made NGN 11.", [ORDERS]);
  assertEquals(money.text, NOT_CONFIRMED);
  assertEquals(money.replacements[0]?.reason, "unsupported_money_figure");
});

Deno.test("#4599 adversarial guard: limits, remainders, denominators, durations, ordinals and years are never rewritten", () => {
  for (
    const text of [
      "It sold 11 of 100 tickets.",
      "Only 89 tickets left.",
      "It sold 11 tickets in 2 hours.",
      "It sold 11 tickets, the 2nd best this year.",
      "It sold 11 tickets, 3 of them on 10 December 2026.",
      "Order #7 had 3 tickets.",
      "Up to 4 tickets per person.",
    ]
  ) {
    assertEquals(check(text, [ORDERS]).text, text, text);
  }
});

Deno.test("#4599 adversarial guard: the brands card at 0, 1, 12, 13, 50 and 66 brands stays inside the client's parser limits", () => {
  assertEquals(brandsCard(0, 0), null);
  const cases: Array<[number, number, number[], string]> = [
    [1, 1, [1], "Brand 1 · Admin · ₦"],
    [12, 12, [12], "Brand 12 · Admin · ₦"],
    [13, 13, [12, 1], "Brand 13 · Admin · ₦"],
    [50, 50, [12, 12, 12, 12, 2], "Brand 50 · Admin · ₦"],
    // #4599 R4: the rest is a count label and a button, not a list row.
    [50, 66, [12, 12, 12, 12, 2], "Brand 50 · Admin · ₦"],
    [20, 66, [12, 8], "Brand 20 · Admin · ₦"],
  ];
  for (const [shown, total, sizes, last] of cases) {
    const blocks = brandsCard(shown, total)?.blocks as ListBlock[];
    assertEquals(blocks.map((block) => block.items.length), sizes, `${total}`);
    assertEquals(blocks[0].id, "read-brands");
    assertEquals(blocks.at(-1)?.items.at(-1), last);
    // mingla-business ariRenditionProtocol: <= 20 items a block, <= 24 blocks.
    assert(blocks.length <= 24);
    assert(blocks.every((block) => block.items.length <= 20));
  }
});

Deno.test("#4599 adversarial guard: numbered steps that share a word with a brand are not a card list", () => {
  const card = brandsCard(3, 3);
  const text =
    "Your brands are on the card.\n\nNext steps:\n1. Open Brand settings\n2. Tap Payouts\n3. Add your bank";
  assertEquals(dropProseListShownOnCard(text, card), { text, removed: 0 });
});

Deno.test("#4599 adversarial guard: '8pm ET' names a zone; 'Eastern Bypass' and 'Middle Eastern food' at a time do not", () => {
  assert(hostNamedTimezone(["Friday 8pm ET"]));
  assert(hostNamedTimezone(["Show is 8pm in New York"]));
  assertEquals(hostNamedTimezone(["Eastern Bypass at 8pm"]), false);
  assertEquals(
    hostNamedTimezone(["Party near the Eastern Bypass, 8pm"]),
    false,
  );
  assertEquals(hostNamedTimezone(["Middle Eastern food at 7pm"]), false);
  assertEquals(hostNamedTimezone(["Join us at 8pm"]), false);
  assertEquals(hostNamedTimezone(["Lagos Food Fest at 8pm"]), false);
});

// ── DEFECTS: fail on this build; the rework must make them pass ─────────────

Deno.test("#4599 DEFECT X1: a capacity figure is never the number a sold count is corrected to", () => {
  // list_events off path: the row's only ticket-family figure is capacity.
  const raw = check(
    "Afrobeats Live at Harmattan Hall has sold 11 tickets so far.",
    [EVENTS_RAW],
  );
  assertNotMatch(raw.text, /sold 100 tickets/);
  // on path, sold not known for this event.
  const unknown = check(
    "Afrobeats Live at Harmattan Hall has sold 11 tickets.",
    [EVENTS_SOLD_UNKNOWN],
  );
  assertNotMatch(unknown.text, /sold 100 tickets/);
  // list_events beside the orders read: a wrong 10 must become 11, not 100.
  const both = check(
    "Afrobeats Live at Harmattan Hall has sold 10 tickets.",
    [EVENTS_RAW, ORDERS],
  );
  assertNotMatch(both.text, /100 tickets/);
  // guests fall back to tickets; still never capacity.
  const guests = check(
    "Afrobeats Live at Harmattan Hall has 25 guests so far.",
    [EVENTS_RAW],
  );
  assertNotMatch(guests.text, /100 guests/);
});

Deno.test("#4599 DEFECT X2: money on refunded, cancelled and failed rows is still backed by the read (origin/main kept these)", () => {
  for (
    const [text, read] of [
      ["One order of NGN 15,000 was refunded.", REFUNDS],
      ["The cancelled order was worth NGN 5,000.", REFUNDS],
      ["Gross before refunds was NGN 30,000.", REFUNDS],
      ["One payout of NGN 19,000 failed.", PAYOUTS],
    ] as const
  ) {
    assertEquals(check(text, [read]).text, text, text);
  }
});

Deno.test("#4599 DEFECT X3: a count of refunded tickets is never rewritten to the live total", () => {
  const refunded = check("3 tickets were refunded.", [REFUNDS]);
  assertNotMatch(refunded.text, /^2 tickets were refunded/);
  const both = check(
    "Lantern Jazz Night has sold 5 tickets, 3 of which were refunded.",
    [REFUNDS],
  );
  // "sold 2 tickets, 3 of which were refunded" is self-contradictory.
  assertNotMatch(both.text, /sold 2 tickets, 3 of which were refunded/);
});

Deno.test("#4599 DEFECT X4: a total that adds the host's own number is not rewritten to the read's total", () => {
  const result = check(
    "With your 3 crew, that makes 14 people in the room.",
    [ORDERS],
    ["I'll have 3 crew too. How many people in the room?"],
  );
  assertNotMatch(result.text, /11 people/);
});

Deno.test("#4599 DEFECT X5: the retraction clean-up drops only sentences that retract a figure", () => {
  for (
    const other of [
      "Correction: the doors open at 7pm, not 8pm.",
      "Scratch that idea about a second date, the venue is booked.",
      "The total is wrong in the old export, so use the new one.",
      "I was wrong about the payout date, it's Friday.",
    ]
  ) {
    const result = check(`It sold 10 tickets.\n\n${other}`, [ORDERS]);
    assertMatch(result.text, /It sold 11 tickets\./);
    assert(result.text.includes(other), other);
  }
});

Deno.test("#4599 DEFECT X6: card dedupe keeps a list line that says more than the card shows", () => {
  const card = brandsCard(3, 3);
  const text = [
    "Here is where each brand stands:",
    "- Brand 1 is your busiest, with 4 live events",
    "- Brand 2 has no events yet",
    "- Brand 3 still needs payouts set up",
  ].join("\n");
  const result = dropProseListShownOnCard(text, card);
  assertMatch(result.text, /4 live events/);
  assertMatch(result.text, /payouts set up/);
});

Deno.test("#4599 DEFECT X7: 'places' and 'spots' that are not tickets are not checked against ticket reads", () => {
  for (
    const text of [
      "Lagos has 3 places I'd recommend for the after-party.",
      "There are 2 spots to park near the venue.",
    ]
  ) {
    assertEquals(check(text, [ORDERS]).text, text, text);
  }
});

Deno.test("#4599 DEFECT X8: a day-of-month after a weekday is never a count", () => {
  const result = check("The show on Friday 12 sold 11 tickets.", [ORDERS]);
  assertEquals(result.text, "The show on Friday 12 sold 11 tickets.");
});

// ── Retest 1 (after 72fe9d0af4) ─────────────────────────────────────────────

/** list_events on path, both events' sold counts known. */
const EVENTS_BOTH_SOLD = {
  tool: "list_events",
  args: {},
  result: {
    events: [
      eventRow("Afrobeats Live at Harmattan Hall", {
        ticket_type_count: 2,
        total_capacity: 100,
        all_free: false,
        tickets_sold: 11,
        tickets_sold_known: true,
      }),
      eventRow("Lantern Jazz Night", {
        ticket_type_count: 1,
        total_capacity: 60,
        all_free: false,
        tickets_sold: 4,
        tickets_sold_known: true,
      }),
    ],
  },
};

Deno.test("#4599 adversarial guard (retest 1): beside a capacity-only list_events read, a wrong sold count is fixed to the orders' 11", () => {
  const result = check(
    "Afrobeats Live at Harmattan Hall has sold 10 tickets.",
    [EVENTS_RAW, ORDERS],
  );
  assertEquals(
    result.text,
    "Afrobeats Live at Harmattan Hall has sold 11 tickets.",
  );
  const brands = check("You have 48 brands on Mingla.", [{
    tool: "list_brands",
    args: { limit: 50 },
    result: { brands: brandRows(50), total: 50, has_more: false },
  }], ["Which brands do I have on Mingla?"]);
  assertEquals(brands.text, "You have 50 brands on Mingla.");
});

Deno.test("#4599 adversarial guard (retest 1): event-card dedupe removes lines the row shows and keeps lines that say more", () => {
  const text = (lines: string[]) => ["Your events:", ...lines].join("\n");
  const rows = [
    { title: "Afrobeats Live", when: "Sun 20 Dec, 8:00 PM WAT" },
    { title: "Lantern Jazz Night", when: "Sun 20 Dec, 8:00 PM WAT" },
    { title: "Rooftop Brunch", when: "Sun 20 Dec, 8:00 PM WAT" },
  ].map((row) => ({
    ...row,
    status_label: "Live now",
    sold: "11 of 100 sold",
    place: "Lagos",
  }));
  const rich = {
    blocks: [{
      type: "event_list",
      version: 1,
      id: "events",
      total: 3,
      groups: [{ id: "upcoming", label: "Upcoming", rows }],
    }],
  };
  const fallback = {
    blocks: [{
      type: "list",
      version: 1,
      id: "events-upcoming",
      style: "bullet",
      items: rows.map((row) =>
        `${row.title} — ${row.when} · ${row.status_label} · ${row.sold} · ${row.place}`
      ),
    }],
  };
  for (const card of [rich, fallback]) {
    const shown = dropProseListShownOnCard(
      text(rows.map((row) => `- ${row.title} — Sun 20 Dec`)),
      card,
    );
    assertEquals(shown, { text: "Your events.", removed: 3 });
    const more = text([
      "- Afrobeats Live: 11 sold, NGN 110,200",
      "- Lantern Jazz Night: 4 sold",
      "- Rooftop Brunch: 0 sold",
    ]);
    assertEquals(dropProseListShownOnCard(more, card).removed, 0);
  }
});

Deno.test("#4599 DEFECT Y1 (P1): another event's sold count is never rewritten to the total of the event the read covered", () => {
  // Only Afrobeats' orders were read; Lantern's count is not that read's.
  const other = check("Lantern Jazz Night has sold 2 tickets.", [ORDERS]);
  assertNotMatch(other.text, /Lantern Jazz Night has sold 11 tickets/);
  const compared = check(
    "Lantern Jazz Night sold 4 tickets, fewer than Afrobeats Live at Harmattan Hall.",
    [EVENTS_RAW, ORDERS],
  );
  assertNotMatch(compared.text, /Lantern Jazz Night sold 11 tickets/);
  const both = check(
    "Afrobeats Live at Harmattan Hall sold 11 tickets, more than Lantern Jazz Night's 4 tickets.",
    [EVENTS_RAW, ORDERS],
  );
  assertNotMatch(both.text, /Lantern Jazz Night's 11 tickets/);
});

Deno.test("#4599 DEFECT Y2 (P2): ordinary wording does not switch the count check off", () => {
  for (
    const [text, owner] of [
      ["It has sold 10 tickets, including the free ones.", "How many sold?"],
      [
        "It has sold 10 tickets, plus NGN 110,200 in paid value.",
        "How many sold?",
      ],
      ["It has sold 10 tickets across 7 orders.", "Show me the 7 orders"],
    ] as const
  ) {
    const result = check(text, [ORDERS], [owner]);
    assertNotMatch(result.text, /sold 10 tickets/, text);
  }
  // A real derived total with the host's own number still stays.
  const derived = check(
    "With your 3 crew, that makes 14 people in the room.",
    [ORDERS],
    ["I'll have 3 crew too. How many people in the room?"],
  );
  assertMatch(derived.text, /14 people/);
  // Both sold counts known and right: kept.
  assertEquals(
    check(
      "Lantern Jazz Night sold 4 tickets and Afrobeats Live at Harmattan Hall sold 11 tickets.",
      [EVENTS_BOTH_SOLD],
    ).replacements,
    [],
  );
});

Deno.test("#4599 DEFECT Y3 (P2): naming a brand or an event does not exempt the brand or event count", () => {
  const brands = check("Harmattan Club is one of your 48 brands.", [{
    tool: "list_brands",
    args: { limit: 50 },
    result: {
      brands: [
        { ...brandRows(1)[0], name: "Harmattan Club" },
        ...brandRows(50).slice(1),
      ],
      total: 50,
      has_more: false,
    },
  }], ["Which brands do I have?"]);
  assertNotMatch(brands.text, /48 brands/);
  const events = check(
    "You have 5 events, and Lantern Jazz Night is the next one.",
    [EVENTS_BOTH_SOLD],
    ["What events do I have?"],
  );
  assertNotMatch(events.text, /5 events/);
});

Deno.test("#4599 DEFECT Y4 (P2): the retraction clean-up keeps corrections of money and other facts", () => {
  for (
    const other of [
      "I was wrong about the ticket price, it's NGN 200.",
      "Correction: your total revenue is NGN 110,200.",
    ]
  ) {
    const result = check(`It sold 10 tickets. ${other}`, [ORDERS]);
    assertMatch(result.text, /It sold 11 tickets\./);
    assert(result.text.includes(other), other);
  }
});

// ── Retest 2 (after f4ad024b9c) ─────────────────────────────────────────────

/** list_events on path: four events, each with its own sold count. */
const EVENTS_FOUR = {
  tool: "list_events",
  args: {},
  result: {
    events: [
      ["Afrobeats Live at Harmattan Hall", 11, 100],
      ["Lantern Jazz Night", 4, 60],
      ["Rooftop Brunch", 0, 40],
    ].map(([title, sold, capacity]) =>
      eventRow(title as string, {
        ticket_type_count: 2,
        total_capacity: capacity,
        all_free: false,
        tickets_sold: sold,
        tickets_sold_known: true,
      })
    ),
  },
};

Deno.test("#4599 adversarial guard (retest 2): a count about a named event is held to that event's own figure", () => {
  const read = [EVENTS_FOUR];
  for (
    const text of [
      "Lantern Jazz Night has sold 4 tickets.",
      "Lantern Jazz Night has sold 4 tickets and Rooftop Brunch has sold 0 tickets.",
      "- Lantern Jazz Night: 4 tickets sold\n- Rooftop Brunch: 0 tickets sold\n- Afrobeats Live at Harmattan Hall: 11 tickets sold",
    ]
  ) assertEquals(check(text, read).replacements, [], text);
  assertEquals(
    check("Lantern Jazz Night has sold 11 tickets.", read).text,
    "Lantern Jazz Night has sold 4 tickets.",
  );
  assertEquals(
    check(
      "Lantern Jazz Night has sold 4 tickets and Rooftop Brunch has sold 3 tickets.",
      read,
    ).text,
    "Lantern Jazz Night has sold 4 tickets and Rooftop Brunch has sold 0 tickets.",
  );
});

Deno.test("#4599 DEFECT Z1 (P1): a wrong count about the event the read covered is still fixed when the reply shortens its title or names a venue or heading", () => {
  for (
    const text of [
      "Afrobeats Live has sold 10 tickets.",
      "You have sold 10 tickets for Afrobeats Live.",
      "Afrobeats Live sold 10 tickets at Harmattan Hall.",
      "Great News: you sold 10 tickets.",
      "**Ticket Sales:** 10 tickets sold.",
    ]
  ) {
    const result = check(text, [ORDERS], [
      "How many tickets has Afrobeats Live at Harmattan Hall sold?",
    ]);
    assertNotMatch(result.text, /\b10 tickets/, text);
  }
});

Deno.test("#4599 DEFECT Z2 (P1): a correct count is never rewritten to the figure of an event named earlier in the sentence", () => {
  for (
    const text of [
      "Compared with Lantern Jazz Night, your Afrobeats show has sold 11 tickets.",
      "Lantern Jazz Night sold 4 tickets, while Rooftop Brunch sold none and the Afrobeats show sold 11 tickets.",
      "Lantern Jazz Night is quieter than your Afrobeats night, which has sold 11 tickets.",
    ]
  ) {
    const result = check(text, [EVENTS_FOUR]);
    assertMatch(result.text, /sold 11 tickets/, text);
  }
});

// ── Retest 3 (after f24ab3f05e) ─────────────────────────────────────────────

function soldRow(title: string, sold: number) {
  return eventRow(title, {
    ticket_type_count: 2,
    total_capacity: 100,
    all_free: false,
    tickets_sold: sold,
    tickets_sold_known: true,
  });
}

Deno.test("#4599 DEFECT Z3 (P1): a common word from another event's title never moves a correct count to that event's figure", () => {
  // Orders for Afrobeats (11); list_events also returns a Lagos / Jazz event.
  for (
    const [other, text] of [
      ["Lagos Jazz Brunch", "It has sold 11 tickets in Lagos."],
      ["Lantern Jazz Night", "It has sold 11 tickets to jazz lovers."],
    ]
  ) {
    const events = {
      tool: "list_events",
      args: {},
      result: {
        events: [
          eventRow("Afrobeats Live at Harmattan Hall", {
            count: 2,
            capacity: 100,
            free: false,
          }),
          soldRow(other, 40),
        ],
      },
    };
    const result = check(text, [events, ORDERS]);
    assertMatch(result.text, /sold 11 tickets/, text);
  }
});

Deno.test("#4599 DEFECT Z4 (P2): a one-word name for another event is not fixed to the read event's total", () => {
  for (
    const text of ["Lantern has sold 2 tickets.", "- Lantern: 2 tickets sold"]
  ) {
    const result = check(text, [ORDERS]);
    assertNotMatch(result.text, /11 tickets/, text);
  }
});

Deno.test("#4599 DEFECT Z5 (P2): with one event-scoped read, 'it' is that event even when another event is named", () => {
  const result = check(
    "It has sold 10 tickets, more than Lantern Jazz Night.",
    [EVENTS_RAW, ORDERS],
  );
  assertNotMatch(result.text, /sold 10 tickets/);
});

// ── Retest 4 (after 66b3c1abe7) ─────────────────────────────────────────────

Deno.test("#4599 DEFECT Z6 (P1): 'You've' is a pronoun, so a wrong count after it is still fixed", () => {
  for (
    const text of [
      "You've sold 10 tickets.",
      "You’ve sold 10 tickets for Afrobeats.",
      "You've had 10 orders.",
    ]
  ) {
    const result = check(text, [ORDERS], ["How many tickets have I sold?"]);
    assertNotMatch(result.text, /\b10\b/, text);
  }
});
