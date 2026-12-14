// MINGLA-INVARIANT: I-ARI-ONE-CARD-FROM-ANSWERING-READ | issue #4599 | A turn attaches at most one read card, built from selectAnsweringRead over that turn's reads; a read never carries a decorative graphic.

import {
  assert,
  assertEquals,
  assertExists,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
} from "../ariRendition.ts";
import {
  ARI_ANSWER_READ_RANK,
  eventSalesCard,
  eventTitleLookup,
  selectAnsweringRead,
} from "../ariEventCards.ts";
import { labelEventTickets, withTicketsSold } from "../ariEventSales.ts";
import {
  deterministicReadAnswer,
  isAriFillerOrOfferOnly,
  repairReadReply,
} from "../ariAnswerShape.ts";

const NOW = new Date("2026-11-30T20:00:00.000Z");
const BASE_CAPS: AriUiCapabilitiesV2 = {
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
  platform: "ios",
  app_version: "1.3.0",
  runtime_version: null,
};
const RICH_CAPS: AriUiCapabilitiesV2 = {
  ...BASE_CAPS,
  features: { extra_blocks: ["diff", "checklist", "preview", "event_list"] },
};
const OLD_CAPS: AriUiCapabilitiesV2 = {
  ...BASE_CAPS,
  features: { extra_blocks: ["diff", "checklist", "preview"] },
};

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const LIVE_PAYMENT_TEST = id(2);
const sold = (s: number, cap: number) => ({
  ticket_type_count: 1,
  total_capacity: cap,
  all_free: false,
  tickets_sold: s,
  tickets_sold_known: true,
});
const dates = (...starts: string[]) =>
  starts.map((start, index) => ({
    start_at: start,
    end_at: new Date(Date.parse(start) + 4 * 3600_000).toISOString(),
    is_master: index === 0,
  }));

// The production Harmattan Club rows (30 Nov 2026) with synthetic ids, in
// the RPC's most-recently-edited order.
const HARMATTAN = {
  events: [
    {
      id: id(4),
      event_type: "event",
      title: "Untitled draft",
      status: "draft",
      visibility: "draft",
      timezone: "America/New_York",
      city: "Lagos",
      is_online: false,
      when: null,
      tickets: { count: 0, capacity: null, free: null },
    },
    {
      id: id(2),
      event_type: "event",
      title: "Live payment test (team only)",
      status: "scheduled",
      visibility: "hidden",
      timezone: "America/New_York",
      city: null,
      is_online: true,
      location_text: "1 Secret Street, Brooklyn",
      cover: { type: "video" },
      when: dates("2026-12-16T00:00:00.000Z"),
      tickets: sold(4, 11),
    },
    {
      id: id(5),
      event_type: "trip",
      title: "4420 capture trip",
      status: "draft",
      visibility: "draft",
      timezone: "America/New_York",
      city: null,
      is_online: false,
      when: { date: null, doorsOpen: null, endsAt: null, timezone: null },
      tickets: { count: 0, capacity: null, free: null },
    },
    {
      id: id(6),
      event_type: "event",
      title: "4420 capture event",
      status: "draft",
      visibility: "draft",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: false,
      when: {
        date: "2026-12-14",
        doorsOpen: "21:00",
        endsAt: "03:00",
        timezone: "Africa/Lagos",
      },
      tickets: { count: 1, capacity: 100, free: false },
    },
    {
      id: id(3),
      event_type: "event",
      title: "Detty December Weekend",
      status: "scheduled",
      visibility: "hidden",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: false,
      when: dates("2026-12-19T20:00:00.000Z", "2026-12-20T20:00:00.000Z"),
      tickets: sold(2, 255),
    },
    {
      id: id(1),
      event_type: "event",
      title: "Sunday Rooftop Sessions",
      status: "scheduled",
      visibility: "public",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: false,
      when: dates("2026-12-06T18:00:00.000Z"),
      tickets: sold(2, 60),
    },
    {
      id: id(7),
      event_type: "event",
      title: "Highlife Live: Room + Stream",
      status: "ended",
      visibility: "hidden",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: true,
      when: dates("2026-10-31T19:00:00.000Z"),
      tickets: sold(15, 80),
    },
    {
      id: id(9),
      event_type: "event",
      title: "Harmattan Nights vol. 1",
      status: "ended",
      visibility: "hidden",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: false,
      when: dates("2026-10-24T19:00:00.000Z"),
      tickets: sold(0, 250),
    },
    {
      id: id(8),
      event_type: "event",
      title: "Amapiano Live",
      status: "ended",
      visibility: "hidden",
      timezone: "Africa/Lagos",
      city: null,
      is_online: true,
      when: dates("2026-10-24T20:00:00.000Z"),
      tickets: sold(0, 500),
    },
  ],
};

type Row = Record<string, unknown>;
const EXPECTED: { group: string; row: Row }[] = [
  {
    group: "upcoming",
    row: {
      title: "Sunday Rooftop Sessions",
      when: "Sun 6 Dec, 7:00 PM WAT",
      status_label: "Scheduled",
      sold: "2 of 60 sold",
      place: "Lagos",
    },
  },
  {
    group: "upcoming",
    row: {
      title: "Live payment test (team only)",
      when: "Tue 15 Dec, 7:00 PM EST",
      status_label: "Scheduled · Hidden",
      sold: "4 of 11 sold",
      place: "Online",
    },
  },
  {
    group: "upcoming",
    row: {
      title: "Detty December Weekend",
      when: "Sat 19 Dec, 9:00 PM WAT",
      when_extra: "1 more date",
      status_label: "Scheduled · Hidden",
      sold: "2 of 255 sold",
      place: "Lagos",
    },
  },
  {
    group: "drafts",
    row: {
      title: "Untitled draft",
      when: "No date yet",
      status_label: "Draft",
      place: "Lagos",
    },
  },
  {
    group: "drafts",
    row: {
      title: "4420 capture trip",
      when: "No date yet",
      status_label: "Draft",
    },
  },
  {
    group: "drafts",
    row: {
      title: "4420 capture event",
      when: "Mon 14 Dec, doors 9:00 PM WAT",
      status_label: "Draft",
      place: "Lagos",
    },
  },
  {
    group: "past",
    row: {
      title: "Highlife Live: Room + Stream",
      when: "Sat 31 Oct, 8:00 PM WAT",
      status_label: "Ended · Hidden",
      sold: "15 of 80 sold",
      place: "Lagos + online",
    },
  },
  {
    group: "past",
    row: {
      title: "Amapiano Live",
      when: "Sat 24 Oct, 9:00 PM WAT",
      status_label: "Ended · Hidden",
      sold: "0 of 500 sold",
      place: "Online",
    },
  },
  {
    group: "past",
    row: {
      title: "Harmattan Nights vol. 1",
      when: "Sat 24 Oct, 8:00 PM WAT",
      status_label: "Ended · Hidden",
      sold: "0 of 250 sold",
      place: "Lagos",
    },
  },
];

function eventsCard(
  caps = RICH_CAPS,
  shapesEnabled = false,
  result: unknown = HARMATTAN,
) {
  return buildToolReadRendition({
    toolName: "list_events",
    result,
    capabilities: caps,
    envValue: "true",
    shapesEnabled,
    now: NOW,
  });
}

Deno.test("T1 the worked example: groups, rows, every string, total and meta", () => {
  const card = eventsCard();
  assertExists(card);
  assertEquals(card.kind, "result");
  assertEquals(card.rendition_id, "read:list_events");
  assertEquals(card.title, "Your events");
  assertEquals(card.body, "9 events · 3 upcoming · 3 drafts · 3 past");
  assertEquals(card.eyebrow, undefined);
  assertEquals(card.graphic, undefined);
  assertEquals(card.blocks.length, 1);
  const block = card.blocks[0] as {
    type: string;
    total: number;
    groups: { id: string; label: string; rows: Row[] }[];
  };
  assertEquals(block.type, "event_list");
  assertEquals(block.total, 9);
  assertEquals(block.groups.map((group) => [group.id, group.label]), [
    ["upcoming", "Upcoming"],
    ["drafts", "Drafts"],
    ["past", "Past"],
  ]);
  const flat = block.groups.flatMap((group) =>
    group.rows.map((row) => ({ group: group.id, row }))
  );
  assertEquals(
    flat.map(({ group, row }) => {
      const { id: _id, ref: _ref, ...shown } = row;
      return { group, row: shown };
    }),
    EXPECTED,
  );
  const draftTrip = flat.find(({ row }) => row.title === "4420 capture trip");
  assertEquals(draftTrip?.row.ref, {
    kind: "trip",
    id: id(5),
    status: "draft",
  });
  assertEquals(
    deterministicReadAnswer("list_events", HARMATTAN, "Harmattan Club", NOW),
    "You have 9 events: 3 upcoming, 3 drafts and 3 past.",
  );
});

Deno.test("T2 the wire carries no zone ids, field labels or graphic", () => {
  const wire = JSON.stringify(eventsCard());
  for (
    const banned of [
      "America/New_York",
      "Africa/Lagos",
      "Timezone",
      "Type:",
      "EndsAt",
      "Ticket Type Count",
      '"graphic"',
      "Secret Street",
    ]
  ) assertFalse(wire.includes(banned), banned);
  const card = eventsCard();
  const rows = (card?.blocks[0] as { groups: { rows: Row[] }[] }).groups
    .flatMap((group) => group.rows);
  for (const row of rows) {
    // A title may itself contain a colon ("Highlife Live: Room + Stream");
    // every other string is server-composed and never "Label: value".
    for (const key of ["when", "when_extra", "status_label", "sold", "place"]) {
      const value = row[key];
      if (typeof value === "string") {
        assertFalse(/\b[A-Z][A-Za-z ]+: /.test(value), `${key}: ${value}`);
      }
    }
  }
});

Deno.test("T3 a legacy tickets.count or an unknown sold count never shows sold", () => {
  const base = HARMATTAN.events[5];
  for (
    const tickets of [
      { count: 3, capacity: 60, free: false },
      { ...sold(2, 60), tickets_sold_known: false },
    ]
  ) {
    const card = eventsCard(RICH_CAPS, false, {
      events: [{ ...base, tickets }],
    });
    const row = (card?.blocks[0] as { groups: { rows: Row[] }[] }).groups[0]
      .rows[0];
    assertFalse("sold" in row);
  }
});

Deno.test("T4 an older client gets plain list blocks per group, no graphic", () => {
  const card = eventsCard(OLD_CAPS);
  assertExists(card);
  assertEquals(card.graphic, undefined);
  assertEquals(card.title, "Your events");
  assertEquals(card.body, "9 events · 3 upcoming · 3 drafts · 3 past");
  assertEquals(card.blocks, [
    {
      type: "list",
      version: 1,
      id: "events-upcoming",
      title: "Upcoming",
      style: "bullet",
      items: [
        "Sunday Rooftop Sessions — Sun 6 Dec, 7:00 PM WAT · Scheduled · 2 of 60 sold · Lagos",
        "Live payment test (team only) — Tue 15 Dec, 7:00 PM EST · Scheduled · Hidden · 4 of 11 sold · Online",
        "Detty December Weekend — Sat 19 Dec, 9:00 PM WAT · 1 more date · Scheduled · Hidden · 2 of 255 sold · Lagos",
      ],
    },
    {
      type: "list",
      version: 1,
      id: "events-drafts",
      title: "Drafts",
      style: "bullet",
      items: [
        "Untitled draft — No date yet · Draft · Lagos",
        "4420 capture trip — No date yet · Draft",
        "4420 capture event — Mon 14 Dec, doors 9:00 PM WAT · Draft · Lagos",
      ],
    },
    {
      type: "list",
      version: 1,
      id: "events-past",
      title: "Past",
      style: "bullet",
      items: [
        "Highlife Live: Room + Stream — Sat 31 Oct, 8:00 PM WAT · Ended · Hidden · 15 of 80 sold · Lagos + online",
        "Amapiano Live — Sat 24 Oct, 9:00 PM WAT · Ended · Hidden · 0 of 500 sold · Online",
        "Harmattan Nights vol. 1 — Sat 24 Oct, 8:00 PM WAT · Ended · Hidden · 0 of 250 sold · Lagos",
      ],
    },
  ]);
  // More than 12 rows: the fallback stops at 12 and says how many more.
  const many = {
    events: Array.from({ length: 15 }, (_, index) => ({
      ...HARMATTAN.events[5],
      id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
    })),
  };
  const items = (eventsCard(OLD_CAPS, false, many)?.blocks[0] as {
    items: string[];
  }).items;
  assertEquals(items.length, 13);
  assertEquals(items[12], "and 3 more");
});

Deno.test("T5 shapes on and off give the same events card", () => {
  assertEquals(eventsCard(RICH_CAPS, true), eventsCard(RICH_CAPS, false));
  assertEquals(eventsCard(OLD_CAPS, true), eventsCard(OLD_CAPS, false));
});

Deno.test("T6 an empty events read gets no card (the reply says so)", () => {
  assertEquals(eventsCard(RICH_CAPS, false, { events: [] }), null);
  assertEquals(
    deterministicReadAnswer("list_events", { events: [] }, "Lantern Room"),
    "I couldn't find any events for Lantern Room.",
  );
});

Deno.test("T7 selectAnsweringRead picks the read that answered", () => {
  const ok = (tool: string) => ({ tool, result: { ok: true } });
  const bad = (tool: string) => ({ tool, error: { code: "READ_FAILED" } });
  const pick = (reads: { tool: string }[]) =>
    selectAnsweringRead(reads)?.tool ?? null;
  assertEquals(
    pick([ok("get_event_order_reconciliation"), ok("list_events")]),
    "get_event_order_reconciliation",
  );
  assertEquals(pick([ok("list_events")]), "list_events");
  assertEquals(
    pick([ok("list_events"), ok("get_event_settings")]),
    "get_event_settings",
  );
  assertEquals(
    pick([bad("get_event_order_reconciliation"), ok("list_events")]),
    null,
  );
  assertEquals(
    pick([ok("search_capabilities"), ok("list_events")]),
    "list_events",
  );
  assertEquals(pick([]), null);
  assertEquals(pick([ok("request_tools")]), null);
  assertEquals(ARI_ANSWER_READ_RANK.list_events, 1);
  assert(Object.isFrozen(ARI_ANSWER_READ_RANK));
});

const RECONCILIATION = {
  event_id: LIVE_PAYMENT_TEST,
  sold_count: 4,
  revenue_cents_by_currency: { NGN: 30000 },
  refunded_cents_by_currency: { NGN: 0 },
  net_revenue_cents_by_currency: { NGN: 30000 },
  revenue_cents: 30000,
  refunded_cents: 0,
  net_revenue_cents: 30000,
  currency: "NGN",
  currencies: ["NGN"],
};

Deno.test("T8 the sales card is titled from the event id the read covered", () => {
  const reads = [
    { tool: "list_events", result: HARMATTAN },
    { tool: "get_event_order_reconciliation", result: RECONCILIATION },
  ];
  const titles = eventTitleLookup(reads);
  const card = buildToolReadRendition({
    toolName: "get_event_order_reconciliation",
    result: RECONCILIATION,
    capabilities: RICH_CAPS,
    envValue: "true",
    eventTitles: titles,
  });
  assertExists(card);
  assertEquals(card.title, "Live payment test (team only)");
  assertEquals(card.body, "Ticket sales · from orders");
  assertEquals(card.rendition_id, "read:get_event_order_reconciliation");
  assertEquals(card.eyebrow, undefined);
  assertEquals(card.graphic, undefined);
  const items = card.blocks[0] as {
    id: string;
    items: { label: string; value: string }[];
  };
  assertEquals(items.id, "event-sales");
  assertEquals(
    items.items.map((item) => [item.label, item.value]),
    [["Tickets sold", "4"], ["Gross", "₦300"], ["Net revenue", "₦300"]],
  );
  // Refunded appears only when above zero, between Gross and Net.
  const refunded = eventSalesCard({
    ...RECONCILIATION,
    revenue_cents_by_currency: { NGN: 3_000_000 },
    refunded_cents_by_currency: { NGN: 1_000_000 },
    net_revenue_cents_by_currency: { NGN: 2_000_000 },
  }, titles);
  assertEquals(
    (refunded?.blocks[0] as { items: { label: string }[] }).items.map((
      item,
    ) => item.label),
    ["Tickets sold", "Gross", "Refunded", "Net revenue"],
  );
  // An id that does not resolve to a title: no card.
  assertEquals(eventSalesCard(RECONCILIATION, new Map()), null);
  assertEquals(
    buildToolReadRendition({
      toolName: "get_event_order_reconciliation",
      result: RECONCILIATION,
      capabilities: RICH_CAPS,
      envValue: "true",
    }),
    null,
  );
  // History titles resolve too (an earlier turn's list).
  const fromHistory = eventTitleLookup([], [{
    tool_results: { tool_name: "list_events", result: HARMATTAN },
  }]);
  assertEquals(
    fromHistory.get(LIVE_PAYMENT_TEST),
    "Live payment test (team only)",
  );
});

Deno.test("T9 no read rendition carries a graphic", () => {
  const cases: [string, unknown][] = [
    ["list_events", HARMATTAN],
    ["get_event_settings", {
      event: {
        id: id(1),
        title: "Sunday Rooftop Sessions",
        status: "scheduled",
        timezone: "Africa/Lagos",
      },
    }],
    ["get_brand_site", { status: "not_set_up" }],
    ["inspect_public_social_profile", {
      handle: "@mingla",
      followers: 4200,
    }],
    ["list_brands", { brands: [{ id: id(1), name: "Harmattan Club" }] }],
  ];
  for (const [toolName, result] of cases) {
    for (const shapesEnabled of [true, false]) {
      const card = buildToolReadRendition({
        toolName,
        result,
        capabilities: RICH_CAPS,
        envValue: "true",
        shapesEnabled,
        now: NOW,
      });
      assertFalse(
        JSON.stringify(card ?? {}).includes('"graphic"'),
        `${toolName} shapes=${shapesEnabled}`,
      );
    }
  }
});

Deno.test("T10 a card pointer is not an answer; the sales reply states the number", () => {
  assert(isAriFillerOrOfferOnly("The details are in the card below."));
  assert(isAriFillerOrOfferOnly("See the card below."));
  assert(isAriFillerOrOfferOnly("The current details are in the card below."));
  assertFalse(isAriFillerOrOfferOnly("You have 9 events."));
  const titles = eventTitleLookup([{ tool: "list_events", result: HARMATTAN }]);
  assertEquals(
    repairReadReply({
      text: "The details are in the card below.",
      toolName: "get_event_order_reconciliation",
      result: RECONCILIATION,
      eventTitles: titles,
    }),
    "Live payment test (team only) has sold 4 tickets (₦300 net), from its orders.",
  );
  assertEquals(
    repairReadReply({
      text: "",
      toolName: "get_event_order_reconciliation",
      result: RECONCILIATION,
    }),
    "That event has sold 4 tickets (₦300 net), from its orders.",
  );
  assertEquals(
    deterministicReadAnswer("get_event_order_reconciliation", {
      ...RECONCILIATION,
      net_revenue_cents_by_currency: { NGN: 100, USD: 200 },
    }),
    "That event has sold 4 tickets, from its orders.",
  );
});

Deno.test("T11 agent-chat builds the card from the answering read on both paths", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assert(
    source.includes("const answeringRead = selectAnsweringRead(turnReads);"),
  );
  assert(
    source.includes(
      "observations: turnReads.map((read) => ({",
    ),
    "the general read claim check sees every read of the turn",
  );
  assert(
    source.includes(
      "const loopAnswerRead = selectAnsweringRead(loopResult.observations);",
    ),
  );
  assertFalse(source.includes("lastSuccessfulObservation"));
  assert(source.includes("toolName: answeringRead.tool,"));
});

Deno.test("T12 an unlimited ticket type means no capacity: Highlife Live shows '15 sold'", async () => {
  // Production (1 Dec): Highlife Live: Room + Stream has two tiers, one with
  // quantity_total null; the RPC's sum() skipped it and reported 80.
  const highlife = id(7);
  const rpcRow = {
    ...HARMATTAN.events[6],
    tickets: { count: 2, capacity: 80, free: false },
  };
  const client = {
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        in: () => builder,
        not: () => builder,
        is: () => builder,
        range: () =>
          Promise.resolve({
            data: table === "ticket_types"
              ? [{ event_id: highlife }]
              : Array.from({ length: 15 }, () => ({ event_id: highlife })),
            error: null,
          }),
      };
      return builder;
    },
  } as unknown as Parameters<typeof withTicketsSold>[1];
  const labelled = await withTicketsSold({ events: [rpcRow] }, client) as {
    events: Array<{ tickets: Record<string, unknown> }>;
  };
  assertEquals(labelled.events[0].tickets.total_capacity, null);
  assertEquals(labelled.events[0].tickets.tickets_sold, 15);
  const card = eventsCard(RICH_CAPS, false, labelled);
  const row = (card?.blocks[0] as { groups: { rows: Row[] }[] }).groups[0]
    .rows[0];
  assertEquals(row.sold, "15 sold");
  // A failed unlimited check trusts no capacity either (never understated).
  const failing = {
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        in: () => builder,
        not: () => builder,
        is: () => builder,
        range: () =>
          Promise.resolve(
            table === "ticket_types"
              ? { data: null, error: { message: "denied" } }
              : { data: [{ event_id: highlife }], error: null },
          ),
      };
      return builder;
    },
  } as unknown as Parameters<typeof withTicketsSold>[1];
  const unsure = await withTicketsSold({ events: [rpcRow] }, failing) as {
    events: Array<{ tickets: Record<string, unknown> }>;
  };
  assertEquals(unsure.events[0].tickets.total_capacity, null);
  // Every tier capped: capacity stays.
  assertEquals(
    (labelEventTickets(rpcRow, new Map([[highlife, 15]]), new Set()) as {
      tickets: Record<string, unknown>;
    }).tickets.total_capacity,
    80,
  );
});

Deno.test("#4599 a guest-list event row says 'Guest list only'; a public one has no badge", () => {
  const events = HARMATTAN.events.map((event) => ({
    ...event,
    visibility: event.visibility === "hidden" ? "private" : event.visibility,
  }));
  const card = eventsCard(RICH_CAPS, false, { ...HARMATTAN, events });
  assertExists(card);
  const block = card.blocks[0] as { groups: { rows: Row[] }[] };
  const labels = block.groups.flatMap((g) => g.rows.map((r) => String(r.status_label ?? "")));
  assert(labels.some((label) => label.endsWith(" · Guest list only")));
  assertFalse(labels.some((label) => /Hidden|private/.test(label)));
});
