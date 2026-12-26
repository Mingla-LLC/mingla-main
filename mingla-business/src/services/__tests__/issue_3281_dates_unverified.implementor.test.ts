/**
 * issue #3281 (bundle 2) — when Host cannot read a multi-date event's
 * event_dates rows, the event keeps the published copy's days (which carry no
 * cancelled marks) and says so: `multiDatesUnverified`. A failed read is tried
 * once more first. An event that was read, a single-date event, and a publish
 * response (no read attempted) are never flagged.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const fromMock = jest.fn<(table: string) => unknown>();
jest.mock("../supabase", () => ({
  supabase: {
    rpc: jest.fn(),
    from: (table: string) => fromMock(table),
    functions: { invoke: jest.fn() },
  },
}));

// eslint-disable-next-line import/first
import {
  eventFromPublishResponse,
  fetchBusinessEventById,
  type PublishRpcResponse,
} from "../businessEvents";
// eslint-disable-next-line import/first
import { fetchEventDateRowsForEvents } from "../liveWhenDates";

const EVENT_ID = "3014ea7e-f3e0-40d0-b112-a51f4e37e964";
const BRAND_ID = "ca6926ad-6dd7-4e3e-871d-3168d9031179";
const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
// The published copy: both nights, no cancelled mark (it never has one).
const COPY = [
  { id: "n1", date: "2026-12-19", startTime: "20:00", endTime: "23:00", overrides: blank },
  { id: "n2", date: "2026-12-20", startTime: "20:00", endTime: "23:00", overrides: blank },
];
const ROWS = [
  { id: "r1", event_id: EVENT_ID, start_at: "2026-12-19T19:00:00Z", end_at: "2026-12-19T22:00:00Z", timezone: "Africa/Lagos", occurrence_key: "n1", status: "cancelled" },
  { id: "r2", event_id: EVENT_ID, start_at: "2026-12-20T19:00:00Z", end_at: "2026-12-20T22:00:00Z", timezone: "Africa/Lagos", occurrence_key: "n2", status: "active" },
];

const eventRow = (multi = true) => ({
  id: EVENT_ID,
  brand_id: BRAND_ID,
  created_by: "00000000-0000-4000-8000-000000000003",
  title: "Harmattan Weekender",
  description: "Two nights.",
  slug: "harmattan-weekender",
  location_text: "Lagos",
  online_url: null,
  is_online: false,
  is_recurring: false,
  is_multi_date: multi,
  recurrence_rules: null,
  cover_media_url: null,
  cover_media_type: null,
  currency: "NGN",
  visibility: "public",
  status: "scheduled",
  published_at: "2026-12-01T12:00:00.000Z",
  timezone: "Africa/Lagos",
  created_at: "2026-12-01T11:00:00.000Z",
  updated_at: "2026-12-01T12:00:00.000Z",
  theme: {
    business_event: {
      format: "in_person",
      whenMode: multi ? "multi_date" : "single",
      multiDates: multi ? COPY : null,
      location: { venueName: "Venue", address: "Lagos" },
      settings: {},
    },
  },
  city: "Lagos",
});

const managementRow = (multi = true) => {
  const e = eventRow(multi);
  return {
    ...e,
    brand_slug: "harmattan",
    brand_name: "Harmattan Club",
    brand_profile_photo_url: null,
    brand_display_attendee_count: false,
    management_theme: e.theme,
    show_on_discover: true,
    master_start_at: "2026-12-19T19:00:00Z",
    master_end_at: "2026-12-20T22:00:00Z",
    master_timezone: "Africa/Lagos",
    master_event_date_id: "r1",
  };
};

type DatesRead = () => Promise<{ data: unknown; error: unknown }>;
let datesReads: DatesRead[] = [];
let datesReadCount = 0;

const mockTables = (multi = true): void => {
  fromMock.mockImplementation((table) => {
    if (table === "events") {
      return {
        select: () => ({
          // bundle 7e: by id, then the cancelled-dates filter.
          eq: () => ({ eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: { id: EVENT_ID, event_type: "event", pass_tax: null, pass_mingla_fee: null, pass_service_fee: null },
                error: null,
              }),
          }) }),
        }),
      };
    }
    if (table === "business_management_events_view") {
      return {
        select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: managementRow(multi), error: null }) }) }),
      };
    }
    if (table === "ticket_types") {
      return { select: () => ({ eq: () => ({ is: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }) }) };
    }
    if (table === "event_dates") {
      return {
        select: () => ({
          in: () => {
            const read = datesReads[datesReadCount] ?? datesReads[datesReads.length - 1]!;
            datesReadCount += 1;
            return read();
          },
        }),
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  });
};

const failing: DatesRead = () => Promise.resolve({ data: null, error: { message: "network" } });
const throwing: DatesRead = () => Promise.reject(new Error("offline"));
const ok = (rows: unknown[]): DatesRead => () => Promise.resolve({ data: rows, error: null });

beforeEach(() => {
  fromMock.mockReset();
  datesReads = [];
  datesReadCount = 0;
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("#3281 fetchEventDateRowsForEvents tells a failed read from no rows", () => {
  test("a read that fails twice is failed, and is tried exactly twice", async () => {
    mockTables();
    datesReads = [failing, failing];
    const out = await fetchEventDateRowsForEvents([EVENT_ID]);
    expect(out.failed).toBe(true);
    expect(out.rows.size).toBe(0);
    expect(datesReadCount).toBe(2);
  });

  test("a read that throws then works is not failed", async () => {
    mockTables();
    datesReads = [throwing, ok(ROWS)];
    const out = await fetchEventDateRowsForEvents([EVENT_ID]);
    expect(out.failed).toBe(false);
    expect(out.rows.get(EVENT_ID)).toHaveLength(2);
  });

  test("an empty read is not failed, and no ids means no read", async () => {
    mockTables();
    datesReads = [ok([])];
    expect((await fetchEventDateRowsForEvents([EVENT_ID])).failed).toBe(false);
    datesReadCount = 0;
    expect(await fetchEventDateRowsForEvents([])).toEqual({ rows: new Map(), failed: false });
    expect(datesReadCount).toBe(0);
  });
});

describe("#3281 a multi-date event whose dates could not be read is flagged", () => {
  test("read failed twice: the copy's days, flagged unverified", async () => {
    mockTables();
    datesReads = [failing, failing];
    const result = await fetchBusinessEventById(EVENT_ID);
    const event = result!.event;
    expect(event.multiDatesUnverified).toBe(true);
    expect(event.multiDates!.map((d) => d.id)).toEqual(["n1", "n2"]);
  });

  test("read worked: the rows' days with the cancelled mark, no flag", async () => {
    mockTables();
    datesReads = [ok(ROWS)];
    const event = (await fetchBusinessEventById(EVENT_ID))!.event;
    expect("multiDatesUnverified" in event).toBe(false);
    expect(event.multiDates!.map((d) => [d.id, d.cancelled === true])).toEqual([
      ["n1", true],
      ["n2", false],
    ]);
  });

  test("first read failed, retry worked: no flag", async () => {
    mockTables();
    datesReads = [throwing, ok(ROWS)];
    const event = (await fetchBusinessEventById(EVENT_ID))!.event;
    expect("multiDatesUnverified" in event).toBe(false);
  });

  test("no rows (e.g. a draft taken back): the copy, not flagged", async () => {
    mockTables();
    datesReads = [ok([])];
    const event = (await fetchBusinessEventById(EVENT_ID))!.event;
    expect("multiDatesUnverified" in event).toBe(false);
  });

  test("a single-date event is never read and never flagged", async () => {
    mockTables(false);
    datesReads = [failing];
    const event = (await fetchBusinessEventById(EVENT_ID))!.event;
    expect("multiDatesUnverified" in event).toBe(false);
    expect(datesReadCount).toBe(0);
  });

  test("a publish response (no read attempted) is never flagged", () => {
    const response = {
      event: eventRow(true),
      brand: { id: BRAND_ID, slug: "harmattan", name: "Harmattan Club" },
      tickets: [],
      eventDates: [],
      client_revision: 1,
    } as unknown as PublishRpcResponse;
    const published = eventFromPublishResponse(response);
    expect("multiDatesUnverified" in published.event).toBe(false);
  });
});

describe("#3281 the dates module failing to load also flags the event", () => {
  test("import of liveWhenDates throws: the copy's days, flagged", async () => {
    mockTables();
    let fetchById!: typeof fetchBusinessEventById;
    jest.isolateModules(() => {
      jest.doMock("../liveWhenDates", () => {
        throw new Error("chunk load failed");
      });
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      fetchById = require("../businessEvents").fetchBusinessEventById;
    });
    const event = (await fetchById(EVENT_ID))!.event;
    expect(event.multiDatesUnverified).toBe(true);
    expect(event.multiDates!.map((d) => d.id)).toEqual(["n1", "n2"]);
    expect(datesReadCount).toBe(0);
    jest.dontMock("../liveWhenDates");
  });
});
