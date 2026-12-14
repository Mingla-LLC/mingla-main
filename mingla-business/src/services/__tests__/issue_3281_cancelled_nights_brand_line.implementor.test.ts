/**
 * issue #3281 — the public brand page (/b/<brand>) led with a cancelled night.
 *
 * Its card date line is formatDraftDateLine(event) over the event the public
 * view row maps to (publicEventViewRowToEvent). That reader already skips a
 * `cancelled: true` entry, but the server copy never carried one: migration
 * 20290119003281 now marks a cancelled night's entry in
 * theme.business_event.multiDates, and public_theme passes it through. This
 * pins the seam: a server-shaped copy, through the real mapper, gives the line
 * of the first night that is not cancelled.
 *
 * This is the client half of the contract; the server half (the copy really
 * carries the mark, and business_public_events_view.public_theme passes it
 * to the web) is proved in pg17 by
 * supabase/migrations/__tests__/issue_3281_cancelled_nights_server.implementor.pg17.test.sql
 * (C-1, C-8). The `unmarked` case below is the copy the server stored before
 * 20290119003281: it still gives the cancelled night's line, so the client
 * alone never fixed the card.
 */
import { describe, expect, jest, test } from "@jest/globals";

jest.mock("../supabase", () => ({ supabase: { from: jest.fn(), rpc: jest.fn() } }));

import { publicEventViewRowToEvent } from "../publicEventsService";
import { formatDraftDateLine, formatSingleDateLine } from "../../utils/eventDateDisplay";
import { multiDatesWithoutCancelledFlag } from "../../utils/multiDatePricingMode";

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
// Exactly what issue_3281_when_snapshot_from_dates stores: the key only on a
// cancelled night.
const night = (n: number, date: string, cancelled = false) => ({
  id: `k${n}`,
  date,
  startTime: "20:00",
  endTime: "23:00",
  overrides: blank,
  ...(cancelled ? { cancelled: true } : {}),
});

const viewRow = (multiDates: unknown[]): Record<string, unknown> => ({
  id: "event-1",
  brand_id: "brand-1",
  brand_slug: "harmattan",
  brand_name: "Harmattan",
  title: "Three nights",
  description: null,
  slug: "three-nights",
  event_type: "event",
  location_text: null,
  online_url: null,
  is_online: false,
  is_recurring: false,
  is_multi_date: true,
  recurrence_rules: null,
  visibility: "public",
  show_on_discover: true,
  status: "scheduled",
  published_at: "2026-12-01T10:00:00.000Z",
  timezone: "Africa/Lagos",
  // is_master stays the earliest row, so the master is the cancelled night.
  master_start_at: "2026-12-19T19:00:00.000Z",
  master_end_at: "2026-12-19T22:00:00.000Z",
  master_timezone: "Africa/Lagos",
  created_at: "2026-12-01T09:00:00.000Z",
  updated_at: "2026-12-01T10:00:00.000Z",
  public_theme: {
    business_event: { format: "in_person", whenMode: "multi_date", multiDates },
  },
});

const lineOf = (date: string): string =>
  formatSingleDateLine(date, "20:00", "23:00", null, null, "Africa/Lagos");

describe("#3281 the brand page card skips a night the server marked cancelled", () => {
  const marked = [night(1, "2026-12-19", true), night(2, "2026-12-20"), night(3, "2026-12-21")];
  const unmarked = marked.map(({ cancelled: _c, ...rest }) => rest);

  test("a cancelled first night: the card leads with the second", () => {
    const event = publicEventViewRowToEvent(viewRow(marked) as never, []);
    expect(event.multiDates?.[0]).toMatchObject({ id: "k1", cancelled: true });
    expect(formatDraftDateLine(event)).toBe(lineOf("2026-12-20"));
  });

  test("before the server marked it, the card led with the cancelled night", () => {
    const event = publicEventViewRowToEvent(viewRow(unmarked) as never, []);
    expect(formatDraftDateLine(event)).toBe(lineOf("2026-12-19"));
  });

  test("Host still sends every night without the mark", () => {
    const event = publicEventViewRowToEvent(viewRow(marked) as never, []);
    const sent = multiDatesWithoutCancelledFlag(event.multiDates);
    expect(sent?.map((d) => d.id)).toEqual(["k1", "k2", "k3"]);
    expect(sent?.some((d) => "cancelled" in d)).toBe(false);
  });
});
