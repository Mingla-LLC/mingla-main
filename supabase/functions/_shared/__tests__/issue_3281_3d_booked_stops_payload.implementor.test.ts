// issue #3281 3d/3e — the buyer confirmation payload carries the booked view of an
// experience's stops (issue_3281_booked_experience_stops), and the confirmation
// email prints each stop per its setting: a street for "Show address" and "Share
// after booking", "Your host will send the meeting point" for "I'll send it",
// never the stored street of an "I'll send it" stop.
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildBuyerConfirmationPayload,
  EXPERIENCE_HOST_SENDS_MEETING_POINT,
  experienceConfirmationPlace,
  experienceItineraryLines,
  bookedStopsReaderMissing,
  parseBookedExperienceStops,
} from "../buyerConfirmationPayload.ts";

const ORDER_ID = "32813d00-aaaa-bbbb-cccc-dddddddddddd";
const EVENT_ID = "32813d00-2222-3333-4444-555555555555";

function view(state: "not_needed" | "not_sent" | "sent", firstVisibility = "public") {
  return {
    orderId: ORDER_ID,
    eventId: EVENT_ID,
    bookedStartAt: "2099-12-14T10:00:00Z",
    stops: [
      {
        id: "s0", stopOrder: 0, label: "Harbour steps", placeName: "Harbour steps",
        areaLine: "Lagos, NG", addressVisibility: firstVisibility,
        address: firstVisibility === "host_sends" ? null : "1 Public Road",
        lat: firstVisibility === "host_sends" ? null : 6.45, lng: firstVisibility === "host_sends" ? null : 3.39,
      },
      {
        id: "s1", stopOrder: 1, label: "Back bar", placeName: "Back bar", areaLine: "Lagos, NG",
        addressVisibility: "after_booking", address: "2 After Lane", lat: 6.46, lng: 3.4,
      },
      {
        id: "s2", stopOrder: 2, label: "Secret garden", placeName: "Secret garden", areaLine: "Lagos, NG",
        addressVisibility: "host_sends", address: null, lat: null, lng: null,
      },
    ],
    meetingPoint: {
      state,
      text: state === "sent" ? "Blue gate, side door" : null,
      sentAt: state === "sent" ? "2099-12-13T10:00:00Z" : null,
      revision: state === "sent" ? 1 : null,
      dueSoon: state === "not_sent",
    },
  };
}

Deno.test("#3281 3d the email prints each stop per its setting", () => {
  const booked = parseBookedExperienceStops(view("not_sent"));
  assert(booked !== null);
  assertEquals(experienceConfirmationPlace(booked), "1 Public Road");
  assertEquals(experienceItineraryLines(booked), [
    "Harbour steps: 1 Public Road",
    "Back bar: 2 After Lane",
    `Secret garden: ${EXPERIENCE_HOST_SENDS_MEETING_POINT}`,
  ]);
});

Deno.test("#3281 3d an I'll send it first stop never prints a street", () => {
  const booked = parseBookedExperienceStops(view("not_sent", "host_sends"));
  assertEquals(experienceConfirmationPlace(booked), EXPERIENCE_HOST_SENDS_MEETING_POINT);
  const sent = parseBookedExperienceStops(view("sent", "host_sends"));
  assertEquals(experienceConfirmationPlace(sent), "Blue gate, side door");
  assertEquals(experienceItineraryLines(sent)[2], "Secret garden: Meeting point: Blue gate, side door");
});

Deno.test("#3281 3d the parser fails closed: an unknown setting shows no street", () => {
  const raw = view("not_needed");
  raw.stops[0].addressVisibility = "everyone";
  const booked = parseBookedExperienceStops(raw);
  assert(booked !== null);
  assertEquals(booked.stops[0].addressVisibility, "host_sends");
  assertEquals(booked.stops[0].address, null);
  assertEquals(booked.stops[0].lat, null);
  assertEquals(parseBookedExperienceStops(null), null);
  assertEquals(parseBookedExperienceStops("nope"), null);
  // A meeting point that is not sent never carries words.
  const notSent = view("not_sent");
  (notSent.meetingPoint as Record<string, unknown>).text = "leaked";
  assertEquals(parseBookedExperienceStops(notSent)?.meetingPoint.text, null);
});

// ---------------------------------------------------------------------------
// The payload builder: experiences read the booked view; other offerings do not.
// ---------------------------------------------------------------------------
interface Result {
  data: unknown;
  error: { message: string; code?: string } | null;
}

function fakeClient(eventType: string, rpcResult: Result, calls: string[]) {
  class Q implements PromiseLike<Result> {
    private single = false;
    constructor(private readonly table: string) {}
    select(): this { return this; }
    eq(): this { return this; }
    order(): this { return this; }
    maybeSingle(): Promise<Result> {
      this.single = true;
      return Promise.resolve(this.result());
    }
    then<A = Result, B = never>(
      ok?: ((value: Result) => A | PromiseLike<A>) | null,
      bad?: ((reason: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
      return Promise.resolve(this.result()).then(ok, bad);
    }
    private result(): Result {
      if (this.table === "orders") {
        return {
          data: {
            buyer_email: "buyer@example.test", buyer_phone_e164: null, buyer_user_id: null,
            purchased_by_user_id: null, total_cents: 0, tax_amount_cents: 0, buyer_fees_cents: 0,
            tax_cents: 0, buyer_total_cents: 0, event_date_id: null,
            booked_start_at: "2099-12-14T10:00:00Z",
          },
          error: null,
        };
      }
      if (this.table === "events") return { data: { event_type: eventType }, error: null };
      if (this.single) return { data: null, error: null };
      return { data: [], error: null };
    }
  }
  return {
    from: (table: string) => new Q(table),
    rpc(name: string): Promise<Result> {
      calls.push(name);
      if (name === "issue_3281_booked_experience_stops") return Promise.resolve(rpcResult);
      return Promise.resolve({ data: null, error: null });
    },
  };
}

const build = (client: ReturnType<typeof fakeClient>) =>
  buildBuyerConfirmationPayload(client, {
    orderId: ORDER_ID,
    eventId: EVENT_ID,
    currency: "NGN",
    logPrefix: "[test]",
  });

Deno.test("#3281 3d an experience confirmation carries the booked stops", async () => {
  const calls: string[] = [];
  const payload = await build(fakeClient("experience", { data: view("not_sent"), error: null }, calls));
  assert(payload !== null);
  assert(calls.includes("issue_3281_booked_experience_stops"));
  assertFalse(payload.experienceStopsUnavailable);
  assertEquals(payload.experienceStops?.stops.length, 3);
  assertEquals(payload.experienceStops?.stops[2].address, null);
  assertEquals(payload.experienceStops?.meetingPoint.state, "not_sent");
});

Deno.test("#3281 3d other offerings do not read experience stops", async () => {
  const calls: string[] = [];
  const payload = await build(fakeClient("event", { data: view("not_sent"), error: null }, calls));
  assert(payload !== null);
  assertFalse(calls.includes("issue_3281_booked_experience_stops"));
  assertEquals(payload.experienceStops, null);
  assertFalse(payload.experienceStopsUnavailable);
});

Deno.test("#3281 3d a failed stops read is reported, never silently empty", async () => {
  const calls: string[] = [];
  const payload = await build(
    fakeClient("experience", { data: null, error: { message: "boom" } }, calls),
  );
  assert(payload !== null);
  assertEquals(payload.experienceStops, null);
  assert(payload.experienceStopsUnavailable);
});

Deno.test("#3281 release order: before the migrations the confirmation still sends, without stop streets", async () => {
  const calls: string[] = [];
  const payload = await build(fakeClient("experience", {
    data: null,
    error: {
      code: "PGRST202",
      message: "Could not find the function public.issue_3281_booked_experience_stops(p_order_id) in the schema cache",
    },
  }, calls));
  assert(payload !== null);
  assertEquals(payload.experienceStops, null);
  assertFalse(payload.experienceStopsUnavailable);
  assertEquals(experienceConfirmationPlace(payload.experienceStops), null);
  assertEquals(experienceItineraryLines(payload.experienceStops), []);
});

Deno.test("#3281 release order: only a missing reader degrades; other errors still retry", () => {
  assert(bookedStopsReaderMissing({ code: "PGRST202", message: "x" }));
  assert(bookedStopsReaderMissing({
    code: "42883",
    message: "function public.issue_3281_booked_experience_stops(uuid) does not exist",
  }));
  assertFalse(bookedStopsReaderMissing({ code: "42883", message: "function public.other(uuid) does not exist" }));
  assertFalse(bookedStopsReaderMissing({ code: "57014", message: "canceling statement" }));
  assertFalse(bookedStopsReaderMissing(null));
});
