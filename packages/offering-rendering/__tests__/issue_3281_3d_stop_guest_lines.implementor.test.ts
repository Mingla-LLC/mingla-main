/**
 * issue #3281 3d/3e (wave 2, shared renderer) — the guest's lines per stop
 * setting, the booked view, and the "Message {Brand}" contact path.
 *
 *   PRE      Show address → street + exact pin; Share after booking → area +
 *            "Address shared after you book"; I'll send it → area + "Your host
 *            will send the meeting point"; no area → the sentence alone.
 *   OLD      a payload with no setting keeps today's rule (street shown when
 *            sent, else "Address shared after you book").
 *   BOOKED   street for public / after booking; calm / due / sent for the first
 *            "I'll send it" stop; unknown settings fail closed (no street, no pin).
 *   CONTACT  takes messages → enquiry; else email; else phone; else support.
 *   OWNER    the client sentence equals the server email's
 *            EXPERIENCE_HOST_SENDS_MEETING_POINT (one sentence, two runtimes).
 *   WIRED    StopSpine renders through experienceStopGuestLines; only a "Show
 *            address" stop gets a map tile; the body has no separate "Where
 *            you'll start" map (Seth's decision on #3281).
 *
 * FAILS-ON-REVERT: let experienceStopGuestLines return the street for a
 * withheld stop (PRE red), drop the `?? "host_sends"` fail-closed default in
 * parseBookedExperienceStops (BOOKED red), drop the `guest.exactPin` check on the
 * spine's tile, or put a separate start map back in the body (WIRED red).
 */
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK,
  EXPERIENCE_HOST_SENDS_MEETING_POINT,
  experienceStopGuestLines,
} from "../experienceStopAddress.ts";
import {
  EXPERIENCE_MEETING_POINT_NOT_SENT,
  bookedStopView,
  meetingPointContactPath,
  meetingPointMailto,
  meetingPointTel,
  parseBookedExperienceStops,
} from "../experienceBookedStops.ts";

const read = async (rel: string): Promise<string> =>
  await Deno.readTextFile(new URL(rel, import.meta.url));

Deno.test("#3281 3d PRE: each setting's pre-booking lines", () => {
  assertEquals(
    experienceStopGuestLines({ address: "1 Hospital Rd", areaLine: "Lagos Island, NG", addressVisibility: "public" }),
    { street: "1 Hospital Rd", area: null, notice: null, exactPin: true },
  );
  assertEquals(
    experienceStopGuestLines({ address: null, areaLine: "Victoria Island, NG", addressVisibility: "after_booking" }),
    { street: null, area: "Victoria Island, NG", notice: EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK, exactPin: false },
  );
  assertEquals(
    experienceStopGuestLines({ address: null, areaLine: "Lekki, NG", addressVisibility: "host_sends" }),
    { street: null, area: "Lekki, NG", notice: EXPERIENCE_HOST_SENDS_MEETING_POINT, exactPin: false },
  );
  // A street that reaches a withheld stop is still never shown.
  assertEquals(
    experienceStopGuestLines({ address: "Five Cowries Terminal", areaLine: null, addressVisibility: "host_sends" }).street,
    null,
  );
  // No area known: only the sentence (never invented).
  assertEquals(
    experienceStopGuestLines({ address: null, areaLine: null, addressVisibility: "after_booking" }),
    { street: null, area: null, notice: EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK, exactPin: false },
  );
});

Deno.test("#3281 3d OLD: an older payload keeps today's rule", () => {
  assertEquals(experienceStopGuestLines({ address: "12 Old St" }).street, "12 Old St");
  assertEquals(experienceStopGuestLines({ address: null }).notice, EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK);
  assertEquals(experienceStopGuestLines({ address: "  " }).exactPin, false);
});

const raw = (third: unknown, mp: Record<string, unknown>) => ({
  orderId: "o1",
  eventId: "e1",
  bookedStartAt: "2026-12-14T10:00:00Z",
  stops: [
    { id: "s2", stopOrder: 1, placeName: "B", areaLine: "Lekki, NG", addressVisibility: third, address: "Secret St", lat: 6.4, lng: 3.4 },
    { id: "s1", stopOrder: 0, placeName: "A", areaLine: "VI, NG", addressVisibility: "after_booking", address: "1 Road", lat: 6.43, lng: 3.42 },
    { id: "s3", stopOrder: 2, placeName: "C", areaLine: null, addressVisibility: "host_sends", address: null, lat: null, lng: null },
  ],
  meetingPoint: { state: "not_sent", text: null, sentAt: null, revision: null, dueSoon: false, ...mp },
});

Deno.test("#3281 3e BOOKED: views per stop, first 'I'll send it' carries the meeting point", () => {
  const calm = parseBookedExperienceStops(raw("host_sends", {}));
  assert(calm !== null);
  assertEquals(calm.stops.map((s) => s.id), ["s1", "s2", "s3"]);
  assertEquals(calm.stops.map((s) => bookedStopView(calm, s)), ["street", "calm", "area"]);
  assertEquals(calm.stops[1].address, null);
  const due = parseBookedExperienceStops(raw("host_sends", { dueSoon: true }));
  assert(due !== null);
  assertEquals(bookedStopView(due, due.stops[1]), "due");
  const sent = parseBookedExperienceStops(raw("host_sends", { state: "sent", text: "Gate 2", sentAt: "2026-12-13T17:40:00Z", revision: 1, dueSoon: true }));
  assert(sent !== null);
  assertEquals(bookedStopView(sent, sent.stops[1]), "sent");
  assertEquals(sent.meetingPoint.dueSoon, false);
  assertEquals(EXPERIENCE_MEETING_POINT_NOT_SENT, "Your host hasn't sent the meeting point yet. Message them");
});

Deno.test("#3281 3e BOOKED: an unknown setting fails closed", () => {
  const parsed = parseBookedExperienceStops(raw("mystery", {}));
  assert(parsed !== null);
  const stop = parsed.stops.find((s) => s.id === "s2");
  assertEquals(stop?.addressVisibility, "host_sends");
  assertEquals(stop?.address, null);
  assertEquals(stop?.lat, null);
  assertEquals(parseBookedExperienceStops(null), null);
  assertEquals(parseBookedExperienceStops([]), null);
});

Deno.test("#3281 3e CONTACT: never a dead tap", () => {
  assertEquals(meetingPointContactPath({ takesMessages: true, email: "a@b.co", phone: "1" }), "enquiry");
  assertEquals(meetingPointContactPath({ takesMessages: false, email: "a@b.co", phone: "+234 1" }), "email");
  assertEquals(meetingPointContactPath({ takesMessages: false, email: " ", phone: "+234 803 555 0100" }), "phone");
  assertEquals(meetingPointContactPath({ takesMessages: false, email: null, phone: null }), "support");
  // Rework (tester P3-4): a value that cannot form a link falls through.
  assertEquals(meetingPointContactPath({ takesMessages: false, email: "hello at harmattan", phone: "+234 803 555 0100" }), "phone");
  assertEquals(meetingPointContactPath({ takesMessages: false, email: "hello at harmattan", phone: "call me" }), "support");
  assertEquals(meetingPointContactPath({ takesMessages: false, email: null, phone: "ext" }), "support");
  assertEquals(meetingPointMailto("hello@harmattanclub.ng", "About my booking"), "mailto:hello@harmattanclub.ng?subject=About%20my%20booking");
  assertEquals(meetingPointMailto("not an email", "x"), null);
  assertEquals(meetingPointTel("+234 803 555 0100"), "tel:+2348035550100");
  assertEquals(meetingPointTel("call me"), null);
});

Deno.test("#3281 3e OWNER: client and server say the same sentence", async () => {
  const server = await read("../../../supabase/functions/_shared/buyerConfirmationPayload.ts");
  const match = /EXPERIENCE_HOST_SENDS_MEETING_POINT =\s*"([^"]+)"/.exec(server);
  assert(match !== null, "server constant missing");
  assertEquals(match[1], EXPERIENCE_HOST_SENDS_MEETING_POINT);
});

Deno.test("#3281 3d WIRED: spine lines and map tiles follow the setting; no separate start map", async () => {
  const spine = await read("../StopSpine.tsx");
  assertStringIncludes(spine, "experienceStopGuestLines(stop)");
  assert(!spine.includes("{stop.address}"), "the spine must not print the raw address");
  // Only a "Show address" stop (exact pin) asks for its map tile.
  assert(
    /stopMapUrl !== undefined && guest\.exactPin && stop\.lat !== null && stop\.lng !== null/.test(spine),
    "the spine's map tile must be gated on the stop's exact pin",
  );
  const body = await read("../ExperienceOfferingBody.tsx");
  assertStringIncludes(body, "stopMapUrl={(stop) =>");
  // The separate "Where you'll start" map is gone: one map per public stop only.
  assert(!body.includes("Where you&rsquo;ll start"), "the body must not render a separate start map");
  assert(!body.includes('testID="experience-body-map"'), "the body must not render a separate start map");
  assert(!body.includes("StaticMapImage"), "the body must draw no map of its own");
});
