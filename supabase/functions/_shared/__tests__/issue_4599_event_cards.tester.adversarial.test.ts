// #4599 tester (adversarial): the event cards against real Harmattan Club row
// shapes (read-only production SELECT, 1 Dec 2026), daylight-saving and
// foreign zones, invalid zones, multi-date counting, failed answering reads in
// either order, multi-currency sales, the server caps and the older-client
// fallback. Angles the implementor's T1-T11 do not cover.
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
} from "../ariRendition.ts";
import {
  eventListCard,
  eventSalesCard,
  selectAnsweringRead,
} from "../ariEventCards.ts";
import { deterministicReadAnswer } from "../ariAnswerShape.ts";
import { withTicketsSold } from "../ariEventSales.ts";

const NOW = new Date("2026-12-01T12:00:00.000Z");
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
const OLD_CAPS: AriUiCapabilitiesV2 = {
  ...CAPS,
  platform: "ios",
  features: { extra_blocks: ["diff", "checklist", "preview"] },
};

const uid = (n: number) =>
  `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tickets = (sold: number, cap: number | null, free = false) => ({
  ticket_type_count: 1,
  total_capacity: cap,
  all_free: free,
  tickets_sold: sold,
  tickets_sold_known: true,
});
const dates = (...starts: string[]) =>
  starts.map((start, index) => ({
    start_at: start,
    end_at: new Date(Date.parse(start) + 4 * 3600_000).toISOString(),
    is_master: index === 0,
  }));

// Production rows (ids replaced), labelled by ariEventSales.labelEventTickets.
const HARMATTAN = {
  events: [
    {
      id: uid(1),
      event_type: "event",
      title: "Sunday Rooftop Sessions",
      status: "scheduled",
      visibility: "public",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: false,
      when: dates(
        "2026-11-22T18:00:00+00:00",
        "2026-11-29T18:00:00+00:00",
        "2026-12-06T18:00:00+00:00",
      ),
      tickets: tickets(2, 60),
    },
    {
      id: uid(2),
      event_type: "event",
      title: "Live payment test (team only)",
      status: "scheduled",
      visibility: "hidden",
      timezone: "America/New_York",
      city: null,
      is_online: true,
      when: [{
        start_at: "2026-12-16T00:00:00+00:00",
        end_at: "2026-12-16T02:00:00+00:00",
        is_master: true,
      }],
      tickets: tickets(4, 11),
    },
    {
      id: uid(3),
      event_type: "event",
      title: "Amapiano Live",
      status: "scheduled",
      visibility: "hidden",
      timezone: "Africa/Lagos",
      city: null,
      is_online: true,
      when: dates("2026-10-24T20:00:00+00:00"),
      tickets: tickets(0, 500),
    },
    {
      id: uid(4),
      event_type: "event",
      title: "Detty December Weekend",
      status: "scheduled",
      visibility: "hidden",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: false,
      when: dates("2026-12-19T20:00:00+00:00", "2026-12-20T16:00:00+00:00"),
      tickets: tickets(2, 255),
    },
    {
      id: uid(5),
      event_type: "trip",
      title: "4420 capture trip",
      status: "draft",
      visibility: "draft",
      timezone: "UTC",
      city: null,
      is_online: false,
      when: null,
      // A draft never shows sold, even when a count is present.
      tickets: tickets(0, 1, true),
    },
    {
      id: uid(6),
      event_type: "event",
      title: "Highlife Live: Room + Stream",
      status: "scheduled",
      visibility: "hidden",
      timezone: "Africa/Lagos",
      city: "Lagos",
      is_online: true,
      when: dates("2026-10-31T19:00:00+00:00"),
      tickets: tickets(15, 80),
    },
  ],
};

type Row = Record<string, unknown> & { title: string };
type Group = { id: string; label: string; rows: Row[] };

function rows(card: { blocks: Record<string, unknown>[] } | null): Group[] {
  assert(card, "expected a card");
  const block = card.blocks[0];
  assertEquals(block.type, "event_list");
  return block.groups as Group[];
}
const row = (groups: Group[], title: string) =>
  groups.flatMap((group) => group.rows).find((item) => item.title === title)!;

Deno.test("A1 production Harmattan rows: groups, the New York event in its own zone, drafts without sold", () => {
  const groups = rows(eventListCard(HARMATTAN, CAPS, NOW));
  assertEquals(groups.map((group) => group.id), ["upcoming", "drafts", "past"]);
  assertEquals(groups[0].rows.map((item) => item.title), [
    "Sunday Rooftop Sessions",
    "Live payment test (team only)",
    "Detty December Weekend",
  ]);
  const live = row(groups, "Live payment test (team only)");
  assertEquals(live.when, "Tue 15 Dec, 7:00 PM EST");
  assertEquals(live.status_label, "Scheduled · Hidden");
  assertEquals(live.sold, "4 of 11 sold");
  assertEquals(live.place, "Online");
  // Two past Sundays are ignored: the next date, nothing after it.
  const rooftop = row(groups, "Sunday Rooftop Sessions");
  assertEquals(rooftop.when, "Sun 6 Dec, 7:00 PM WAT");
  assertFalse("when_extra" in rooftop);
  assertEquals(row(groups, "Detty December Weekend").when_extra, "1 more date");
  const trip = row(groups, "4420 capture trip");
  assertEquals(trip.when, "No date yet");
  assertEquals(trip.ref, { kind: "trip", id: uid(5), status: "draft" });
  assertFalse("sold" in trip);
  assertFalse("place" in trip);
  // Past: last start descending.
  assertEquals(groups[2].rows.map((item) => item.title), [
    "Highlife Live: Room + Stream",
    "Amapiano Live",
  ]);
  assertEquals(
    row(groups, "Highlife Live: Room + Stream").place,
    "Lagos + online",
  );
  assertEquals(
    deterministicReadAnswer("list_events", HARMATTAN, "Harmattan Club", NOW),
    "You have 6 events: 3 upcoming, 1 draft and 2 past.",
  );
});

Deno.test("A2 zones: daylight saving, next year, a non-IANA-looking zone, an invalid zone", () => {
  const event = (n: number, zone: string, start: string) => ({
    id: uid(n),
    event_type: "event",
    title: `Event ${n}`,
    status: "scheduled",
    visibility: "public",
    timezone: zone,
    city: "X",
    when: dates(start),
  });
  const groups = rows(eventListCard(
    {
      events: [
        event(1, "America/New_York", "2027-07-04T23:00:00Z"),
        event(2, "Europe/London", "2027-06-01T18:00:00Z"),
        event(3, "Asia/Kolkata", "2026-12-24T13:30:00Z"),
        event(4, "Mars/Phobos", "2026-12-10T18:00:00Z"),
        event(5, "Africa/Lagos", "2026-12-31T23:30:00Z"),
      ],
    },
    CAPS,
    NOW,
  ));
  const all = groups.flatMap((group) => group.rows);
  const by = (n: number) => all.find((item) => item.title === `Event ${n}`)!;
  assertEquals(by(1).when, "Sun 4 Jul 2027, 7:00 PM EDT");
  assertEquals(by(2).when, "Tue 1 Jun 2027, 7:00 PM GMT+1");
  assertEquals(by(3).when, "Thu 24 Dec, 7:00 PM GMT+5:30");
  // An invalid zone omits `when` but keeps the row.
  assertFalse("when" in by(4));
  assertEquals(by(4).status_label, "Scheduled");
  // 23:30 UTC on 31 Dec is 00:30 on 1 Jan 2027 in Lagos: the year shows.
  assertEquals(by(5).when, "Fri 1 Jan 2027, 12:30 AM WAT");
  for (const item of all) {
    assertFalse(String(item.when ?? "").includes("/"), String(item.when));
  }
});

Deno.test("A3 multi-date: the first ended date is skipped and later ones counted; live with no future date stays upcoming", () => {
  const groups = rows(eventListCard(
    {
      events: [{
        id: uid(1),
        event_type: "event",
        title: "Series",
        status: "scheduled",
        timezone: "Africa/Lagos",
        when: dates(
          "2026-11-20T18:00:00Z",
          "2026-12-03T18:00:00Z",
          "2026-12-10T18:00:00Z",
          "2026-12-17T18:00:00Z",
        ),
      }, {
        id: uid(2),
        event_type: "event",
        title: "On now",
        status: "live",
        timezone: "Africa/Lagos",
        when: dates("2026-11-01T10:00:00Z"),
      }, {
        id: uid(3),
        event_type: "event",
        title: "Called off",
        status: "cancelled",
        timezone: "Africa/Lagos",
        when: dates("2026-12-20T18:00:00Z"),
      }],
    },
    CAPS,
    NOW,
  ));
  const series = row(groups, "Series");
  assertEquals(series.when, "Thu 3 Dec, 7:00 PM WAT");
  assertEquals(series.when_extra, "2 more dates");
  assertEquals(row(groups, "On now").status_label, "Live now");
  assertEquals(groups[0].id, "upcoming");
  // A cancelled future event is Past, labelled Cancelled, never Upcoming.
  const cancelled = groups.find((group) => group.id === "past")!.rows[0];
  assertEquals(cancelled.title, "Called off");
  assertEquals(cancelled.status_label, "Cancelled");
});

Deno.test("A4 sold is never fabricated: unknown, null, negative, string, legacy count, free", () => {
  const event = (n: number, ticketsValue: unknown) => ({
    id: uid(n),
    event_type: "event",
    title: `E${n}`,
    status: "scheduled",
    timezone: "Africa/Lagos",
    when: dates("2026-12-12T18:00:00Z"),
    tickets: ticketsValue,
  });
  const groups = rows(eventListCard(
    {
      events: [
        event(1, { tickets_sold_known: true, tickets_sold: null }),
        event(2, { tickets_sold_known: true, tickets_sold: -1 }),
        event(3, { tickets_sold_known: true, tickets_sold: "4" }),
        event(4, { count: 3, capacity: 100, free: false }),
        event(5, { tickets_sold_known: false, tickets_sold: 7 }),
        event(6, tickets(3, null, true)),
        event(7, tickets(1200, 5000)),
      ],
    },
    CAPS,
    NOW,
  ));
  for (const n of [1, 2, 3, 4, 5]) assertFalse("sold" in row(groups, `E${n}`));
  assertEquals(row(groups, "E6").sold, "3 claimed");
  assertEquals(row(groups, "E7").sold, "1,200 of 5,000 sold");
});

Deno.test("A5 selectAnsweringRead: a failed answer read in either order gives no card", () => {
  const ok = (tool: string) => ({ tool, result: { ok: true } });
  const bad = (tool: string) => ({ tool, error: { code: "READ_FAILED" } });
  assertEquals(
    selectAnsweringRead([
      ok("list_events"),
      bad("get_event_order_reconciliation"),
    ]),
    null,
  );
  assertEquals(
    selectAnsweringRead([
      bad("get_event_order_reconciliation"),
      ok("list_events"),
    ]),
    null,
  );
  // Two answer reads at the top rank, the later one failed: no card. The
  // earlier answer read must not stand in for the one that failed.
  assertEquals(
    selectAnsweringRead([
      ok("get_event_order_reconciliation"),
      bad("get_event_settings"),
    ]),
    null,
  );
  // A failed lookup under a successful answer read does not block the card.
  assertEquals(
    selectAnsweringRead([
      bad("list_events"),
      ok("get_event_order_reconciliation"),
    ])?.tool,
    "get_event_order_reconciliation",
  );
  // Two answer reads: the last one answers.
  assertEquals(
    selectAnsweringRead([
      ok("get_event_settings"),
      ok("get_event_order_reconciliation"),
    ])?.tool,
    "get_event_order_reconciliation",
  );
  // An unranked read (2) beats a lookup (1).
  assertEquals(
    selectAnsweringRead([ok("list_discounts"), ok("list_events")])?.tool,
    "list_discounts",
  );
  // A read with no result is not an answer.
  assertEquals(selectAnsweringRead([{ tool: "list_events" }]), null);
  assertEquals(
    selectAnsweringRead([ok("request_tools"), ok("search_capabilities")]),
    null,
  );
});

Deno.test("A6 sales: two currencies get one suffixed set each, three get Tickets sold only, refunds only above zero", () => {
  const titles = new Map([[uid(9), "Detty December Weekend"]]);
  const two = eventSalesCard({
    event_id: uid(9),
    sold_count: 3,
    revenue_cents_by_currency: { NGN: 3_000_000, USD: 2_500 },
    refunded_cents_by_currency: { NGN: 1_000_000, USD: 0 },
    net_revenue_cents_by_currency: { NGN: 2_000_000, USD: 2_500 },
  }, titles);
  assert(two);
  assertEquals(two.title, "Detty December Weekend");
  assertEquals(two.body, "Ticket sales · from orders");
  const items = two.blocks[0].items as { label: string; value: string }[];
  assertEquals(items.map((item) => `${item.label}=${item.value}`), [
    "Tickets sold=3",
    "Gross (NGN)=₦30,000",
    "Refunded (NGN)=₦10,000",
    "Net revenue (NGN)=₦20,000",
    "Gross (USD)=$25",
    "Net revenue (USD)=$25",
  ]);
  const three = eventSalesCard({
    event_id: uid(9),
    sold_count: 0,
    net_revenue_cents_by_currency: { NGN: 1, USD: 1, GBP: 1 },
  }, titles);
  assertEquals(
    (three!.blocks[0].items as { label: string }[]).map((item) => item.label),
    ["Tickets sold"],
  );
  // No id that resolves and no title on the result: no card.
  assertEquals(
    eventSalesCard({ event_id: uid(8), sold_count: 4 }, titles),
    null,
  );
  assertEquals(eventSalesCard({ sold_count: 4 }, new Map()), null);
  // The title comes from the id, not from a different title on the result.
  assertEquals(
    eventSalesCard(
      {
        event_id: uid(9),
        event_title: "Something the host typed",
        sold_count: 1,
      },
      titles,
    )!.title,
    "Detty December Weekend",
  );
  // Through the rendition builder, shapes off: still the sales card, no graphic.
  const card = buildToolReadRendition({
    toolName: "get_event_order_reconciliation",
    result: { event_id: uid(9), sold_count: 2 },
    capabilities: CAPS,
    checkedAt: NOW.toISOString(),
    shapesEnabled: false,
    eventTitles: titles,
  });
  assert(card);
  assertFalse("graphic" in card);
  assertFalse("eyebrow" in card);
});

Deno.test("A7 server caps: 25 events send 20 rows with total 25, long text clipped", () => {
  const long = "x".repeat(300);
  const events = Array.from({ length: 25 }, (_, index) => ({
    id: uid(index + 1),
    event_type: "event",
    title: index === 0 ? long : `E${index}`,
    status: "scheduled",
    timezone: "Africa/Lagos",
    city: index === 0 ? long : "Lagos",
    when: dates(
      `2026-12-${String(2 + (index % 27)).padStart(2, "0")}T18:00:00Z`,
    ),
  }));
  const card = eventListCard({ events }, CAPS, NOW);
  const block = card!.blocks[0] as { total: number; groups: Group[] };
  assertEquals(block.total, 25);
  const sent = block.groups.flatMap((group) => group.rows);
  assertEquals(sent.length, 20);
  for (const item of sent) {
    assert(item.title.length <= 120);
    assert(String(item.place ?? "").length <= 60);
  }
  assertEquals(card!.body, "25 events · 25 upcoming");
});

Deno.test("A8 older clients: grouped plain strings, 12 items then 'and N more', no dump, no banner", () => {
  const events = Array.from({ length: 15 }, (_, index) => ({
    id: uid(index + 1),
    event_type: "event",
    title: `Night ${index + 1}`,
    status: "scheduled",
    visibility: "hidden",
    timezone: "America/New_York",
    is_online: true,
    when: dates(`2026-12-${String(2 + index).padStart(2, "0")}T23:00:00Z`),
    tickets: tickets(1, 10),
  }));
  const card = buildToolReadRendition({
    toolName: "list_events",
    result: { events },
    capabilities: OLD_CAPS,
    checkedAt: NOW.toISOString(),
    shapesEnabled: false,
    now: NOW,
  });
  assert(card);
  assertFalse("graphic" in card);
  assertFalse("eyebrow" in card);
  assertEquals(card.blocks.map((block) => block.type), ["list"]);
  const items = (card.blocks[0] as unknown as { items: string[] }).items;
  assertEquals(items.length, 13);
  assertEquals(items[12], "and 3 more");
  assertEquals(
    items[0],
    "Night 1 — Wed 2 Dec, 6:00 PM EST · Scheduled · Hidden · 1 of 10 sold · Online",
  );
  const wire = JSON.stringify(card);
  for (
    const banned of ["America/New_York", "Timezone", "Type:", "event_list"]
  ) {
    assertFalse(wire.includes(banned), banned);
  }
  for (const item of items) assertFalse(/\b[A-Z][A-Za-z ]+: /.test(item), item);
});

// ── Retest 1: capacity with unlimited tiers (P2-1 rework) ───────────────────

type Client = Parameters<typeof withTicketsSold>[1];
function mockClient(
  tables: Record<string, { data: unknown; error: unknown } | "throw">,
): Client {
  return {
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        in: () => builder,
        not: () => builder,
        is: () => builder,
        range: () => {
          const answer = tables[table];
          if (answer === "throw") return Promise.reject(new Error("network"));
          return Promise.resolve(answer);
        },
      };
      return builder;
    },
  } as unknown as Client;
}
const rpcRow = (n: number, capacity: number | null, free = false) => ({
  id: uid(n),
  event_type: "event",
  title: `Cap ${n}`,
  status: "scheduled",
  visibility: "public",
  timezone: "Africa/Lagos",
  when: dates("2026-12-12T18:00:00Z"),
  // The RPC's raw shape: count of types, sum of non-null capacities.
  tickets: { count: 2, capacity, free },
});
const soldRows = (counts: Record<number, number>) => ({
  data: Object.entries(counts).flatMap(([n, count]) =>
    Array.from({ length: count }, () => ({ event_id: uid(Number(n)) }))
  ),
  error: null,
});
const soldLabels = async (client: Client) => {
  const labelled = await withTicketsSold({
    events: [rpcRow(1, 100), rpcRow(2, 80), rpcRow(3, 40, true)],
  }, client);
  const groups = rows(eventListCard(labelled, CAPS, NOW));
  return [1, 2, 3].map((n) => row(groups, `Cap ${n}`).sold ?? null);
};

Deno.test("A9 capacity: all tiers capped keeps it, one unlimited tier drops it, free events say claimed", async () => {
  assertEquals(
    await soldLabels(mockClient({
      tickets: soldRows({ 1: 10, 2: 15, 3: 5 }),
      // Event 2 (paid, mixed tiers) and event 3 (free) each have an unlimited tier.
      ticket_types: {
        data: [{ event_id: uid(2) }, { event_id: uid(3) }],
        error: null,
      },
    })),
    ["10 of 100 sold", "15 sold", "5 claimed"],
  );
});

Deno.test("A10 a failed or throwing tier check trusts no capacity, and the sold count still shows", async () => {
  for (
    const ticketTypes of [
      { data: null, error: { message: "permission denied" } },
      { data: "not-an-array", error: null },
      "throw" as const,
    ]
  ) {
    assertEquals(
      await soldLabels(mockClient({
        tickets: soldRows({ 1: 10, 2: 15, 3: 5 }),
        ticket_types: ticketTypes,
      })),
      ["10 sold", "15 sold", "5 claimed"],
    );
  }
  // A failed sold read shows nothing at all, whatever the capacity check says.
  assertEquals(
    await soldLabels(mockClient({
      tickets: { data: null, error: { message: "denied" } },
      ticket_types: { data: [], error: null },
    })),
    [null, null, null],
  );
});
