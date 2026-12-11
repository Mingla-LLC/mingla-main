// MINGLA-INVARIANT: I-ARI-FIGURE-MATCHES-ITS-KIND | issue #4599 | On every turn (claim check finished or not), a count in Ari's reply is compared only with figures of the same noun family (tickets, orders, brands, events, …) that this turn's reads returned, and money only with money figures; a date, year, clock time, list marker or title number is never a count, a count never backs money, and a contradicted count is corrected to the single figure the reads support or the sentence is replaced.
// #4599 follow-up (spec §4.1, §4.2, §4.5, §6 T1-T13): Ari's truth check
// compares each count in a reply with figures of the same kind from this
// turn's reads, and money only with money. Invariant
// I-ARI-FIGURE-MATCHES-ITS-KIND is declared beside the code in
// ../ariClaimCheck.ts and enforced here. The Afrobeats and brands fixtures
// are the 10 Dec live-check turns (comment 7597496553) with names and ids
// replaced.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  correctSoldCountClaims,
  typedReadFigures,
  verifyAriTruthClaims,
} from "../ariClaimCheck.ts";
import { soldCountFacts } from "../ariEventSales.ts";

const EVENT = "11111111-1111-4111-8111-111111111111";
const BRAND = "22222222-2222-4222-8222-222222222222";

function order(n: number, fields: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    event_id: EVENT,
    total_cents: 0,
    currency: "NGN",
    payment_method: "free",
    payment_status: "paid",
    confirmed_at: "2026-12-02T18:00:00.000Z",
    created_at: `2026-12-02T18:0${n}:00.000Z`,
    cancelled_at: null,
    refunded_amount_cents: 0,
    line_count: 1,
    quantity_total: 1,
    ...fields,
  };
}

/** 7 orders, quantities 3,1,1,1,1,1,3 = 11 tickets, 5 free, NGN 110,200. */
const ORDERS = {
  tool: "list_event_orders",
  args: { brand_id: BRAND, event_id: EVENT },
  result: {
    event_id: EVENT,
    event_title: "Afrobeats Live at Harmattan Hall",
    orders: [
      order(1, {
        payment_method: "card",
        total_cents: 20_000,
        quantity_total: 3,
        created_at: "2026-12-10T09:00:00.000Z",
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

const SALES_HOST =
  "How many tickets has Afrobeats Live at Harmattan Hall sold, and how much has it made?";

/** The stored 10 Dec reply, markdown bold included. */
const SALES_REPLY = [
  "Afrobeats Live at Harmattan Hall has sold **10 tickets** and brought in NGN 110,200.00 in paid value, from your orders.",
  "",
  "- Online card order (2 Dec... no, 10 Dec): 3 tickets, NGN 200.00",
  "- Cash order (2 Dec): 3 tickets, NGN 110,000.00",
  "- Four free guest-list orders (2 Dec): 4 tickets, NGN 0",
  "- Paid value: NGN 200.00 + NGN 110,000.00 = NGN 110,200.00",
  "- Refunded: NGN 0",
  "- Net: NGN 110,200.00 (before any Mingla or processing fees, which I can't see here)",
  "",
  "Tickets held count is 10 across all non-cancelled orders. I haven't included crew or comp places, so I can't give places left yet. Tell me the capacity and any crew or performer places and I'll work that out.",
].join("\n");

function brandRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `33333333-3333-4333-8333-${String(index + 1).padStart(12, "0")}`,
    name: `Brand ${index + 1}`,
    slug: `brand-${index + 1}`,
    role: "brand_admin",
    default_currency: index % 2 === 0 ? "NGN" : "USD",
    effective_rank: 60,
  }));
}

const BRANDS_HOST = "Which brands do I have on Mingla?";

function salesCheck(unverified: boolean) {
  return verifyAriTruthClaims({
    text: SALES_REPLY,
    ownerTexts: [SALES_HOST],
    observations: [ORDERS],
    unverified,
  });
}

function assertSalesRepaired(
  result: ReturnType<typeof verifyAriTruthClaims>,
): void {
  // The headline and the "Tickets held" sentence say the read's 11.
  assertMatch(
    result.text,
    // The reply's bold is kept on the fixed count (#4599 retest 2, R1).
    /^Afrobeats Live at Harmattan Hall has sold \*\*11 tickets\*\* and brought in NGN 110,200\.00 in paid value, from your orders\./,
  );
  assertMatch(
    result.text,
    /Tickets held count is 11 across all non-cancelled orders\./,
  );
  assertNotMatch(result.text, /\b10 tickets\b|\bcount is 10\b/);
  // The free line says the read's 5 orders and 5 tickets (or is replaced).
  assert(
    result.text.includes(
      "- 5 free guest-list orders (2 Dec): 5 tickets, NGN 0",
    ) ||
      result.text.includes(
        "- I don't have a confirmed figure for that, so I've left it out.",
      ),
    result.text,
  );
  assertNotMatch(result.text, /Four free|: 4 tickets/);
  // The card and cash lines and every money line stay verbatim.
  for (
    const line of [
      "- Online card order (2 Dec... no, 10 Dec): 3 tickets, NGN 200.00",
      "- Cash order (2 Dec): 3 tickets, NGN 110,000.00",
      "- Paid value: NGN 200.00 + NGN 110,000.00 = NGN 110,200.00",
      "- Refunded: NGN 0",
      "- Net: NGN 110,200.00 (before any Mingla or processing fees, which I can't see here)",
    ]
  ) assert(result.text.includes(line), line);
  assert(
    result.replacements.some((item) => item.reason === "count_corrected"),
  );
  assert(
    !result.replacements.some((item) =>
      item.reason === "unsupported_money_figure"
    ),
  );
}

Deno.test("#4599 T1: the Afrobeats reply is corrected to the read's 11 tickets on a finished check", () => {
  assertSalesRepaired(salesCheck(false));
});

Deno.test("#4599 T2: the same correction happens when the claim check did not finish", () => {
  const verified = salesCheck(false);
  const unverified = salesCheck(true);
  assertSalesRepaired(unverified);
  assertEquals(unverified.text, verified.text);
});

Deno.test("#4599 T3: a sold count from list_event_orders backs and fixes 'sold **10 tickets**'", () => {
  const facts = soldCountFacts([ORDERS]);
  assertEquals(facts, [{
    title: "Afrobeats Live at Harmattan Hall",
    sold: 11,
  }]);
  const sold = correctSoldCountClaims({
    text: "It has sold **10 tickets**.",
    facts,
  });
  assertEquals(sold.text, "It has sold **11 tickets**.");
  assertEquals(sold.corrected, ["It has sold **10 tickets**."]);
  const truth = verifyAriTruthClaims({
    text: "It has sold **10 tickets**.",
    ownerTexts: [SALES_HOST],
    observations: [ORDERS],
  });
  assertMatch(truth.text, /\b11 tickets\b/);
  // Cancelled orders and a capped read never count.
  const cancelled = {
    ...ORDERS,
    result: {
      ...ORDERS.result,
      orders: [
        ...ORDERS.result.orders,
        order(8, {
          cancelled_at: "2026-12-03T00:00:00.000Z",
          quantity_total: 4,
        }),
        order(9, { payment_status: "refunded", quantity_total: 2 }),
      ],
    },
  };
  assertEquals(soldCountFacts([cancelled])[0]?.sold, 11);
  const capped = {
    ...ORDERS,
    args: { ...ORDERS.args, limit: 7 },
  };
  assertEquals(soldCountFacts([capped]), []);
});

Deno.test("#4599 T4: a capped list_brands read never keeps 48 and never says exactly 50", () => {
  const result = verifyAriTruthClaims({
    text:
      "You have 48 brands on Mingla, and you are a brand admin on all of them. Here they are with their default currency:",
    ownerTexts: [BRANDS_HOST],
    observations: [{
      tool: "list_brands",
      args: { limit: 50 },
      result: { brands: brandRows(50) },
    }],
  });
  assertNotMatch(result.text, /\b48\b/);
  assertNotMatch(result.text, /\b50 brands\b/);
  assertEquals(result.replacements[0]?.reason, "unsupported_count_figure");
  // The default cap (20) with no limit is partial too: "at least" holds.
  const defaultCap = verifyAriTruthClaims({
    text: "You have 30 brands.",
    ownerTexts: [BRANDS_HOST],
    observations: [{ tool: "list_brands", result: { brands: brandRows(20) } }],
  });
  assertEquals(defaultCap.text, "You have 30 brands.");
});

Deno.test("#4599 T5: a list_brands read with its total corrects the count to the total", () => {
  const result = verifyAriTruthClaims({
    text: "You have 48 brands.",
    ownerTexts: [BRANDS_HOST],
    observations: [{
      tool: "list_brands",
      args: { limit: 50 },
      result: { brands: brandRows(50), total: 66, has_more: true },
    }],
  });
  assertEquals(result.text, "You have 66 brands.");
  // The 50 rows shown are not the total.
  const fifty = verifyAriTruthClaims({
    text: "You have 50 brands.",
    ownerTexts: [BRANDS_HOST],
    observations: [{
      tool: "list_brands",
      args: { limit: 50 },
      result: { brands: brandRows(50), total: 66, has_more: true },
    }],
  });
  assertEquals(fifty.text, "You have 66 brands.");
});

Deno.test("#4599 T6: a date in the host's message never backs a count (no reads, unfinished check)", () => {
  const result = verifyAriTruthClaims({
    text: "You have 10 tickets sold.",
    ownerTexts: ["How did the 10 Dec show do?"],
    observations: [],
    unverified: true,
  });
  assertEquals(
    result.text,
    "I don't have a confirmed figure for that, so I've left it out.",
  );
  assertEquals(result.replacements[0]?.reason, "unverified_count_figure");
  for (const host of ["How did the Dec 10 show do?", "How did 10/12 go?"]) {
    assertNotMatch(
      verifyAriTruthClaims({
        text: "You have 10 tickets sold.",
        ownerTexts: [host],
        observations: [],
        unverified: true,
      }).text,
      /\b10 tickets\b/,
      host,
    );
  }
  // A number the host typed that is not a date still backs it.
  assertEquals(
    verifyAriTruthClaims({
      text: "You have 10 tickets sold.",
      ownerTexts: ["I think we sold 10 on the door"],
      observations: [],
      unverified: true,
    }).text,
    "You have 10 tickets sold.",
  );
});

Deno.test("#4599 T7: with a ticket read, 'sold 10' beside the host's '10 Dec' becomes the read's 11", () => {
  const result = verifyAriTruthClaims({
    text: "It sold 10 tickets.",
    ownerTexts: ["10 Dec show?"],
    observations: [ORDERS],
  });
  assertEquals(result.text, "It sold 11 tickets.");
  // A date inside the reply is never a count either.
  assertEquals(
    verifyAriTruthClaims({
      text: "The 11 Dec show sold 11 tickets.",
      ownerTexts: ["10 Dec show?"],
      observations: [ORDERS],
    }).text,
    "The 11 Dec show sold 11 tickets.",
  );
});

Deno.test("#4599 T8: an order count never backs a ticket count", () => {
  const result = verifyAriTruthClaims({
    text: "It has sold 7 tickets.",
    ownerTexts: [SALES_HOST],
    observations: [ORDERS],
  });
  assertEquals(result.text, "It has sold 11 tickets.");
  // The order count itself is still right as an order count.
  assertEquals(
    verifyAriTruthClaims({
      text: "There are 7 orders.",
      ownerTexts: [SALES_HOST],
      observations: [ORDERS],
    }).text,
    "There are 7 orders.",
  );
});

Deno.test("#4599 T9: a count never backs money", () => {
  const result = verifyAriTruthClaims({
    text: "It made NGN 11.",
    ownerTexts: [SALES_HOST],
    observations: [ORDERS],
  });
  assertEquals(result.replacements[0]?.reason, "unsupported_money_figure");
  assertNotMatch(result.text, /NGN 11\b/);
  // Shown arithmetic over read money still passes.
  assertEquals(
    verifyAriTruthClaims({
      text: "Paid value: NGN 200 + NGN 110,000 = NGN 110,200.",
      ownerTexts: [SALES_HOST],
      observations: [ORDERS],
    }).replacements,
    [],
  );
});

Deno.test("#4599 T10: list markers and digits in titles are never counts", () => {
  const brands = brandRows(48);
  brands.push({
    ...brands[0],
    id: "33333333-3333-4333-8333-999999999999",
    name: "District10 (The Fusion Kitchen)",
  });
  const events = {
    tool: "list_events",
    result: {
      events: [
        { id: EVENT, title: "District10 Launch", status: "published" },
        { id: BRAND, title: "Supper Club", status: "published" },
      ],
    },
  };
  const result = verifyAriTruthClaims({
    text: "48. National Gallery of Art (NGN)\nDistrict10 has 2 events.",
    ownerTexts: [BRANDS_HOST],
    observations: [
      { tool: "list_brands", args: { limit: 50 }, result: { brands } },
      events,
    ],
  });
  assertEquals(
    result.text,
    "48. National Gallery of Art (NGN)\nDistrict10 has 2 events.",
  );
  assertEquals(result.replacements, []);
  // "2 events" is checked: 5 events is not what the read returned.
  assertMatch(
    verifyAriTruthClaims({
      text: "District10 has 5 events.",
      ownerTexts: [BRANDS_HOST],
      observations: [events],
    }).text,
    /District10 has 2 events\./,
  );
});

Deno.test("#4599 T11: a group count ('2 draft events') is backed by its group", () => {
  const events = {
    tool: "list_events",
    result: {
      events: [
        { title: "Alpha Night", status: "draft" },
        { title: "Beta Night", status: "draft" },
        { title: "Gamma Night", status: "published" },
      ],
    },
  };
  assertEquals(
    verifyAriTruthClaims({
      text: "You have 2 draft events.",
      ownerTexts: ["how are my events"],
      observations: [events],
    }).text,
    "You have 2 draft events.",
  );
  // A wrong group count is fixed to the group, not to the total.
  assertEquals(
    verifyAriTruthClaims({
      text: "You have 4 draft events.",
      ownerTexts: ["how are my events"],
      observations: [events],
    }).text,
    "You have 2 draft events.",
  );
});

Deno.test("#4599 T12: a count of a kind no read returned is left alone on a finished check", () => {
  const result = verifyAriTruthClaims({
    text: "There are 18 places and the date is 20 Dec.",
    ownerTexts: ["what's left?"],
    observations: [],
  });
  assertEquals(result.text, "There are 18 places and the date is 20 Dec.");
  assertEquals(result.replacements, []);
});

Deno.test("#4599 T13: a pure retraction sentence goes once the count it retracts is fixed", () => {
  const result = verifyAriTruthClaims({
    text:
      "You have 48 brands on Mingla. Here they are.\nThat is 50 entries, so my count of 48 above was off. The list is complete.",
    ownerTexts: [BRANDS_HOST],
    observations: [{
      tool: "list_brands",
      args: { limit: 50 },
      result: { brands: brandRows(50), total: 50, has_more: false },
    }],
  });
  assertEquals(
    result.text,
    "You have 50 brands on Mingla. Here they are.\nThe list is complete.",
  );
  assert(
    result.replacements.some((item) => item.reason === "retraction_removed"),
  );
  // With nothing fixed, a retraction is only flagged (grader), never removed.
  const untouched =
    "You have 50 brands. That is 50 entries, so my count of 48 above was off.";
  assertEquals(
    verifyAriTruthClaims({
      text: untouched,
      ownerTexts: [BRANDS_HOST],
      observations: [{
        tool: "list_brands",
        args: { limit: 50 },
        result: { brands: brandRows(50), total: 50, has_more: false },
      }],
    }).text,
    untouched,
  );
});

Deno.test("#4599 typed figures: limits, remainders and capacity are never rewritten as totals", () => {
  const events = {
    tool: "list_events",
    result: {
      events: [{
        title: "Alpha Night",
        status: "published",
        tickets: { ticket_type_count: 2, total_capacity: 80, tickets_sold: 15 },
      }],
    },
  };
  for (
    const text of [
      "Alpha Night has sold 15 of 80 tickets.",
      "Alpha Night has 65 tickets left.",
      "Guests can buy up to 4 tickets per person.",
      "Alpha Night has 2 ticket types.",
      "If you sell 30 tickets, you break even.",
      "Should I hold 10 tickets for the crew?",
    ]
  ) {
    assertEquals(
      verifyAriTruthClaims({
        text,
        ownerTexts: ["how is Alpha Night doing"],
        observations: [events],
      }).text,
      text,
      text,
    );
  }
  // A per-event count is fixed from the row the sentence names.
  assertEquals(
    verifyAriTruthClaims({
      text: "Alpha Night has sold 16 tickets.",
      ownerTexts: ["how is Alpha Night doing"],
      observations: [events],
    }).text,
    "Alpha Night has sold 15 tickets.",
  );
});

Deno.test("#4599 typed figures: the read side knows what each figure counts", () => {
  const { figures } = typedReadFigures([ORDERS]);
  const of = (family: string, headline: boolean) =>
    figures.filter((figure) =>
      figure.kind === "count" && figure.family === family &&
      figure.headline === headline
    ).map((figure) => figure.value);
  assertEquals(of("order", true), [7]);
  assertEquals(of("ticket", true), [11]);
  assert(
    figures.some((figure) =>
      figure.family === "order" && figure.qualifier === "free" &&
      figure.value === 5
    ),
  );
  assert(
    figures.some((figure) =>
      figure.kind === "money" && figure.headline && figure.value === 110_200
    ),
  );
  // ids, timestamps and line counts are never figures.
  assert(
    !figures.some((figure) =>
      figure.qualifier?.includes("2026") || figure.qualifier?.includes("0000")
    ),
  );
});

Deno.test("#4599 rework 2: wording alone never switches the count check off, and an unrelated 'failed' is not a refund sentence", () => {
  for (
    const [text, fixed] of [
      [
        "Altogether it has sold 10 tickets.",
        "Altogether it has sold 11 tickets.",
      ],
      [
        "Combined, it has sold 10 tickets.",
        "Combined, it has sold 11 tickets.",
      ],
      ["Sold = 10 tickets.", "Sold = 11 tickets."],
      [
        "It has sold 10 tickets; the promo email failed to send.",
        "It has sold 11 tickets; the promo email failed to send.",
      ],
    ]
  ) {
    assertEquals(
      verifyAriTruthClaims({
        text,
        ownerTexts: ["How many sold?"],
        observations: [ORDERS],
      }).text,
      fixed,
      text,
    );
  }
  // A payment that failed is about money: never fixed to the live total.
  assertNotMatch(
    verifyAriTruthClaims({
      text: "It sold 10 tickets and 1 payment failed.",
      ownerTexts: ["How many sold?"],
      observations: [ORDERS],
    }).text,
    /sold 11 tickets and 1 payment failed/,
  );
});

function eventsRead(rows: Array<[string, number]>) {
  return {
    tool: "list_events",
    args: {},
    result: {
      events: rows.map(([title, sold]) => ({
        id: crypto.randomUUID(),
        title,
        status: "live",
        city: "Lagos",
        venue_name: "Lagos Island Arena",
        tickets: {
          ticket_type_count: 2,
          total_capacity: 100,
          tickets_sold: sold,
          tickets_sold_known: true,
        },
      })),
    },
  };
}

const THREE_EVENTS = eventsRead([
  ["Afrobeats Live at Harmattan Hall", 11],
  ["Lantern Jazz Night", 4],
  ["Rooftop Brunch", 0],
]);

Deno.test("#4599 rework 3 (Z1): a short title, a venue, a label or an app name never hides the read's event", () => {
  for (
    const [text, fixed] of [
      [
        "Afrobeats Live has sold 10 tickets.",
        "Afrobeats Live has sold 11 tickets.",
      ],
      [
        "You have sold 10 tickets for Afrobeats Live.",
        "You have sold 11 tickets for Afrobeats Live.",
      ],
      [
        "Afrobeats Live sold 10 tickets at Harmattan Hall.",
        "Afrobeats Live sold 11 tickets at Harmattan Hall.",
      ],
      [
        "At Harmattan Hall, it has sold 10 tickets.",
        "At Harmattan Hall, it has sold 11 tickets.",
      ],
      [
        "In Lagos Island, Afrobeats sold 10 tickets.",
        "In Lagos Island, Afrobeats sold 11 tickets.",
      ],
      [
        "Your Lagos Island show has sold 10 tickets.",
        "Your Lagos Island show has sold 11 tickets.",
      ],
      ["Great News: you sold 10 tickets.", "Great News: you sold 11 tickets."],
      [
        "**Ticket Sales:** 10 tickets sold.",
        "**Ticket Sales:** 11 tickets sold.",
      ],
      [
        "On Mingla Host, it has sold 10 tickets.",
        "On Mingla Host, it has sold 11 tickets.",
      ],
      [
        "Friday Night Afrobeats has sold 10 tickets.",
        "Friday Night Afrobeats has sold 11 tickets.",
      ],
      [
        "Afrobeats Live's sales are at 10 tickets.",
        "Afrobeats Live's sales are at 11 tickets.",
      ],
    ]
  ) {
    assertEquals(
      verifyAriTruthClaims({
        text,
        ownerTexts: [SALES_HOST],
        observations: [ORDERS],
      }).text,
      fixed,
      text,
    );
  }
  // Another event as the count's own subject stays unchecked (Y1).
  for (
    const text of [
      "Lantern Jazz Night has sold 2 tickets.",
      "You sold 2 tickets for Lantern Jazz Night.",
    ]
  ) {
    assertEquals(
      verifyAriTruthClaims({
        text,
        ownerTexts: [SALES_HOST],
        observations: [ORDERS],
      }).text,
      text,
    );
  }
});

Deno.test("#4599 rework 3 (Z2): each count belongs to the title in its own clause", () => {
  const check = (text: string) =>
    verifyAriTruthClaims({
      text,
      ownerTexts: ["How are my events doing?"],
      observations: [THREE_EVENTS],
    });
  for (
    const text of [
      "Compared with Lantern Jazz Night, your Afrobeats show has sold 11 tickets.",
      "Lantern Jazz Night sold 4 tickets, while Rooftop Brunch sold none and the Afrobeats show sold 11 tickets.",
      "Lantern Jazz Night is quieter than your Afrobeats night, which has sold 11 tickets.",
    ]
  ) assertEquals(check(text).replacements, [], text);
  // No title in the count's clause among several events: never rewritten.
  const ambiguous =
    "Lantern Jazz Night is quieter than your Afrobeats night, which has sold 12 tickets.";
  assertEquals(check(ambiguous).text, ambiguous);
  // A partial title in the count's clause is that row: fixed to its figure.
  assertEquals(
    check("Your Lantern show has sold 7 tickets.").text,
    "Your Lantern show has sold 4 tickets.",
  );
  // A venue the read returned is not another event.
  assertEquals(
    check("At Lagos Island Arena, Lantern Jazz Night sold 5 tickets.").text,
    "At Lagos Island Arena, Lantern Jazz Night sold 4 tickets.",
  );
});

Deno.test("#4599 rework 3: a retraction pointing back at the fixed count goes, money corrections stay", () => {
  const brands = {
    tool: "list_brands",
    args: { limit: 50 },
    result: { brands: brandRows(50), total: 50, has_more: false },
  };
  for (
    const retraction of [
      "Sorry, my count above was off.",
      "I miscounted the brands earlier.",
    ]
  ) {
    assertEquals(
      verifyAriTruthClaims({
        text: `You have 48 brands. ${retraction}`,
        ownerTexts: [BRANDS_HOST],
        observations: [brands],
      }).text,
      "You have 50 brands.",
      retraction,
    );
  }
  for (
    const money of [
      "Correction: your total revenue is NGN 110,200.",
      "I was wrong about the ticket price, it's NGN 200.",
    ]
  ) {
    const result = verifyAriTruthClaims({
      text: `You have 48 brands. ${money}`,
      ownerTexts: [BRANDS_HOST],
      observations: [brands, ORDERS],
    });
    assertEquals(result.text, `You have 50 brands. ${money}`, money);
  }
});

function ladderRow(title: string, sold: number | null) {
  return {
    id: crypto.randomUUID(),
    title,
    status: "live",
    city: "Lagos",
    tickets: sold === null ? { count: 2, capacity: 100, free: false } : {
      ticket_type_count: 2,
      total_capacity: 100,
      tickets_sold: sold,
      tickets_sold_known: true,
    },
  };
}

function ladderEvents(...rows: ReturnType<typeof ladderRow>[]) {
  return { tool: "list_events", args: {}, result: { events: rows } };
}

function ladderCheck(text: string, observations: unknown[]) {
  return verifyAriTruthClaims({
    text,
    ownerTexts: ["How is it doing?"],
    observations: observations as never,
  }).text;
}

Deno.test("#4599 rework 4 (Z3): a lowercase word, a read place or a word elsewhere in the clause never picks a row", () => {
  const reads = [
    ladderEvents(
      ladderRow("Afrobeats Live at Harmattan Hall", null),
      ladderRow("Lagos Jazz Brunch", 40),
    ),
    ORDERS,
  ];
  for (
    const text of [
      "It has sold 11 tickets in Lagos.",
      "It has sold 11 tickets to jazz lovers.",
      "It has sold 11 tickets to Jazz fans.",
      "Lagos has sold 11 tickets.",
    ]
  ) assertEquals(ladderCheck(text, reads), text, text);
  // "Lagos" is the read's city: never the Lagos Jazz Brunch row.
  assertNotMatch(ladderCheck("Lagos has sold 12 tickets.", reads), /\b40\b/);
  // A capitalised title word as the direct subject does pick its row.
  assertEquals(
    ladderCheck("Jazz Brunch has sold 12 tickets.", reads),
    "Jazz Brunch has sold 40 tickets.",
  );
});

Deno.test("#4599 rework 4 (Z4): a one-word name for another event is left unchecked", () => {
  for (
    const text of ["Lantern has sold 2 tickets.", "- Lantern: 2 tickets sold"]
  ) {
    assertEquals(ladderCheck(text, [ORDERS]), text, text);
  }
  // The same word as a known row's direct subject is that row.
  const three = ladderEvents(
    ladderRow("Afrobeats Live at Harmattan Hall", 11),
    ladderRow("Lantern Jazz Night", 4),
    ladderRow("Rooftop Brunch", 0),
  );
  assertEquals(
    ladderCheck("Lantern has sold 7 tickets.", [three]),
    "Lantern has sold 4 tickets.",
  );
});

Deno.test("#4599 rework 4 (Z5): a pronoun is the one event a read covered; with no such read it is held", () => {
  const reads = [
    ladderEvents(
      ladderRow("Afrobeats Live at Harmattan Hall", null),
      ladderRow("Lantern Jazz Night", null),
    ),
    ORDERS,
  ];
  assertEquals(
    ladderCheck("It has sold 10 tickets, more than Lantern Jazz Night.", reads),
    "It has sold 11 tickets, more than Lantern Jazz Night.",
  );
  assertEquals(
    ladderCheck("In Lagos, it has sold 10 tickets.", reads),
    "In Lagos, it has sold 11 tickets.",
  );
  // No event-scoped read and several events: held, never rewritten.
  const three = ladderEvents(
    ladderRow("Afrobeats Live at Harmattan Hall", 11),
    ladderRow("Lantern Jazz Night", 4),
    ladderRow("Rooftop Brunch", 0),
  );
  assertEquals(
    ladderCheck("It has sold 12 tickets.", [three]),
    "It has sold 12 tickets.",
  );
});

Deno.test("#4599 rework 5 (Z6): a contracted pronoun is still a pronoun; '<Name>'s N' is still a name", () => {
  for (
    const [text, fixed] of [
      ["You've sold 10 tickets.", "You've sold 11 tickets."],
      [
        "You’ve sold 10 tickets for Afrobeats.",
        "You’ve sold 11 tickets for Afrobeats.",
      ],
      ["You've had 10 orders.", "You've had 7 orders."],
      ["We've sold 10 tickets.", "We've sold 11 tickets."],
      ["There're 10 orders.", "There're 7 orders."],
      ["Y'all sold 10 tickets.", "Y'all sold 11 tickets."],
      ["It's sold 10 tickets.", "It's sold 11 tickets."],
      ["They'd sold 10 tickets.", "They'd sold 11 tickets."],
      ["We'll have 10 orders.", "We'll have 7 orders."],
      ["I'm at 10 tickets sold.", "I'm at 11 tickets sold."],
    ]
  ) assertEquals(ladderCheck(text, [ORDERS]), fixed, text);
  // Another event's possessive stays another event: unchecked.
  for (
    const text of [
      "Lantern's 2 tickets sold out fast.",
      "Lantern’s 2 tickets sold out fast.",
    ]
  ) assertEquals(ladderCheck(text, [ORDERS]), text, text);
});
