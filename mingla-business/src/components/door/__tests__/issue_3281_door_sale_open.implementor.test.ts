/**
 * issue #3281 (bundle 5) — G5: one predicate says whether an event can take a
 * door sale at all, and the server's door_event_unavailable reads as the same
 * closed sentence on every door rail.
 *
 *   O1–O7 isDoorSaleOpen: every date cancelled (before and after the last
 *         night's end), operator-cancelled, mixed, ended with live dates,
 *         single date, no dates; candidates keep excluding a closed event.
 *   C1    pay code: doorPayCodeCreateErrorCopy("door_event_unavailable");
 *   C2    Tap to Pay: door-tap-intent's 400 door_event_unavailable keeps its
 *         code (doorTapEdge allow-list) and the flow says the closed sentence;
 *   C3    the English sentence is Door mode's closed body (cash uses that).
 *
 * FAILS-ON-REVERT: make isDoorSaleOpen read the phase (time) → O2 fails;
 * drop the operator check → O3; drop the pay-code case → C1; drop the code
 * from KNOWN_CODES or the flow's case → C2.
 *
 *   cd mingla-business && npx jest src/components/door/__tests__/issue_3281_door_sale_open.implementor.test.ts
 */
import { describe, expect, jest, test } from "@jest/globals";

import type { MultiDateEntry } from "../../../store/draftEventStore";
import type { LiveEvent } from "../../../store/liveEventStore";
import { deriveLiveStatus } from "../../../utils/eventLifecycle";
import { doorSaleCandidates, isDoorSaleOpen } from "../doorSaleCandidates";
import {
  DOOR_EVENT_CLOSED,
  doorPayCodeCreateErrorCopy,
  doorPayCodeRefusalCopy,
  doorPayNewCodeErrorCopy,
} from "../doorPaymentOptions";
import { DOOR_MODE_COPY } from "../doorModeCopy";
import { createDoorTapIntent, DoorTapError } from "../../../services/terminal/doorTapEdge";
import {
  TapToPaySaleFlow,
  type TapSaleState,
  type TapToPayTerminalClient,
} from "../../../services/terminal/tapToPayFlow";

const mockInvoke = jest.fn<(fn: string, options: unknown) => Promise<{ data: unknown; error: unknown }>>();
jest.mock("../../../services/supabase", () => ({
  supabase: { functions: { invoke: (fn: string, options: unknown) => mockInvoke(fn, options) } },
}));

// Event zone Africa/Lagos (UTC+1); each night runs 20:00–23:00 local (19:00Z–22:00Z).
const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const night = (id: string, date: string, cancelled = false): MultiDateEntry => ({
  id,
  date,
  startTime: "20:00",
  endTime: "23:00",
  overrides: blank,
  ...(cancelled ? { cancelled: true as const } : {}),
});
const event = (over: Partial<LiveEvent> = {}): LiveEvent =>
  ({
    id: "e1",
    name: "Harmattan Weekender",
    status: "scheduled",
    endedAt: null,
    whenMode: "multi_date",
    date: "2026-12-19",
    doorsOpen: "20:00",
    endsAt: "23:00",
    timezone: "Africa/Lagos",
    recurrenceRule: null,
    multiDates: [night("d1", "2026-12-19"), night("d2", "2026-12-20")],
    masterStartAtUtc: null,
    masterEndAtUtc: null,
    ...over,
  }) as unknown as LiveEvent;
const at = (iso: string): number => Date.parse(iso);

describe("#3281 bundle 5 — isDoorSaleOpen", () => {
  const allCancelled = event({ multiDates: [night("d1", "2026-12-19", true), night("d2", "2026-12-20", true)] });

  test("O1: every date cancelled, before the last night would have ended → closed", () => {
    expect(deriveLiveStatus(allCancelled, at("2026-12-19T10:00:00Z"))).toBe("cancelled");
    expect(isDoorSaleOpen(allCancelled)).toBe(false);
  });

  test("O2: every date cancelled, after the last night would have ended → still closed (the phase says past)", () => {
    expect(deriveLiveStatus(allCancelled, at("2026-12-21T10:00:00Z"))).toBe("past");
    expect(isDoorSaleOpen(allCancelled)).toBe(false);
  });

  test("O3: operator-cancelled → closed, with or without dates", () => {
    expect(isDoorSaleOpen(event({ status: "cancelled" }))).toBe(false);
    expect(isDoorSaleOpen(event({ status: "cancelled", whenMode: "single", multiDates: null }))).toBe(false);
  });

  test("O4: one live date among cancelled ones → open", () => {
    expect(isDoorSaleOpen(event({ multiDates: [night("d1", "2026-12-19", true), night("d2", "2026-12-20")] }))).toBe(true);
  });

  test("O5: an event that has ended with live dates stays open (a late sale; the server owns ended status)", () => {
    const ended = event({ multiDates: [night("d1", "2020-01-01"), night("d2", "2020-01-02")], date: "2020-01-01" });
    expect(deriveLiveStatus(ended, at("2026-12-21T10:00:00Z"))).toBe("past");
    expect(isDoorSaleOpen(ended)).toBe(true);
  });

  test("O6: a single-date event → open", () => {
    expect(isDoorSaleOpen(event({ whenMode: "single", multiDates: null }))).toBe(true);
  });

  test("O7: no dates at all → open (nothing says it is closed)", () => {
    expect(isDoorSaleOpen(event({ multiDates: [] }))).toBe(true);
    expect(isDoorSaleOpen(event({ whenMode: "single", multiDates: null, date: null as never }))).toBe(true);
  });

  test("O8: the brand pickers still leave a closed event out", () => {
    expect(doorSaleCandidates([allCancelled], at("2026-12-19T19:30:00Z"))).toEqual([]);
    expect(doorSaleCandidates([allCancelled], at("2026-12-21T19:30:00Z"))).toEqual([]);
  });
});

describe("#3281 bundle 5 — door_event_unavailable reads as the closed sentence", () => {
  test("C1: pay code", () => {
    expect(doorPayCodeCreateErrorCopy("door_event_unavailable")).toBe(DOOR_EVENT_CLOSED);
    expect(doorPayCodeCreateErrorCopy("invalid_lines")).toBe("Pick at least one ticket.");
  });

  // One list of refusal words for the sale sheet, Tap to Pay and "Show a new
  // code". Every sentence is pinned whole, so a change to the list is a choice.
  const NAMED: [string, string][] = [
    ["door_ticket_capacity_exceeded", "Not enough tickets left for this sale."],
    ["ticket_not_valid_on_chosen_days", "One of these tickets isn't valid on that date."],
    ["door_access_denied", "Ask the brand owner to let you take payments."],
    ["stripe_account_not_ready", "Card payments aren't set up for this brand yet. Take cash or manual instead."],
    [
      "door_tax_added_at_checkout",
      "Card payments at the door aren't available for this event yet because tax is added at checkout. Take cash, or send guests to the event page.",
    ],
    ["invalid_lines", "Pick at least one ticket."],
    ["door_event_unavailable", "This event is cancelled, so it can't take door sales."],
  ];
  const UNNAMED = ["network", "server_error", "request_failed", "not_found", "empty_response", "invalid_response", "unknown", ""];

  test.each(NAMED)("C1a: making a code refused with %s says its own sentence", (code, sentence) => {
    expect(doorPayCodeRefusalCopy(code)).toBe(sentence);
    expect(doorPayCodeCreateErrorCopy(code)).toBe(sentence);
  });

  test.each(UNNAMED)("C1b: a failure the server didn't name (%p) says to check the connection", (code) => {
    expect(doorPayCodeRefusalCopy(code)).toBeNull();
    expect(doorPayCodeCreateErrorCopy(code)).toBe("Couldn't make a pay code. Check your connection and try again.");
  });

  test.each(NAMED.filter(([code]) => code !== "invalid_lines"))(
    "C1c: Show a new code refused with %s says the same sentence",
    (code, sentence) => {
      expect(doorPayNewCodeErrorCopy(code)).toBe(sentence);
    },
  );

  test.each([...UNNAMED, "invalid_lines", null])("C1d: Show a new code that failed with %p says to try again", (code) => {
    expect(doorPayNewCodeErrorCopy(code)).toBe("Couldn't make a new code. Try again.");
  });

  test("C2: Tap to Pay — the edge code survives the client and the flow says the closed sentence", async () => {
    mockInvoke.mockResolvedValueOnce({
      data: null,
      error: { context: new Response(JSON.stringify({ error: "door_event_unavailable" }), { status: 400 }) },
    });
    const draft = { lines: [{ ticketTypeId: "tier-1", quantity: 1 }], eventDateId: null, buyerPhone: null, phoneCountryIso: null, buyerName: null };
    const refusal = await createDoorTapIntent({ eventId: "e1", clientRequestId: "req-1", ...draft }).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(DoorTapError);
    expect((refusal as DoorTapError).code).toBe("door_event_unavailable");

    const states: TapSaleState[] = [];
    const terminal = {
      ensureReaderConnected: jest.fn(async () => ({})),
      retrievePaymentIntent: jest.fn(async () => ({})),
      collectPaymentMethod: jest.fn(async () => ({})),
      confirmPaymentIntent: jest.fn(async () => ({})),
      cancelCollectPaymentMethod: jest.fn(async () => ({})),
    } as unknown as TapToPayTerminalClient;
    const flow = new TapToPaySaleFlow({
      eventId: "e1",
      draft,
      clientRequestId: "req-1",
      terminal,
      server: {
        createIntent: async () => {
          throw refusal;
        },
        completeIntent: jest.fn(async () => {
          throw new Error("never");
        }),
        cancelIntent: jest.fn(async () => undefined),
      },
      onState: (state) => states.push(state),
    });
    await flow.start();
    expect(flow.getState()).toEqual({ kind: "failed", message: DOOR_EVENT_CLOSED });
    expect(terminal.collectPaymentMethod).not.toHaveBeenCalled();
  });

  test("C3: the same English sentence as Door mode's closed body (the cash banner)", () => {
    expect(DOOR_MODE_COPY.closedBody).toBe(DOOR_EVENT_CLOSED);
  });
});
