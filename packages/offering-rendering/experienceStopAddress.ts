/**
 * experienceStopAddress — issue #3281 3d + 3e (client side).
 *
 * The ONE client owner of a stop's address choice: who sees its street
 * (`experience_stops.address_visibility`), the guest's words for each choice,
 * and the booked view of the stops (`pg_my_experience_stops` and the
 * confirmation payload's `experienceStops`, which share one shape).
 *
 * Pure + dep-free (I-MOR-0827-PACKAGE-ISOLATION): no React, no app src. Kept OFF
 * the package barrel except for the copy constants, so the booked-view helpers
 * never ride a page's boot chunk; deep-import it:
 *   import { … } from "@mingla/offering-rendering/experienceStopAddress";
 *
 * The server's confirmation email owns the same "I'll send it" sentence
 * (supabase/functions/_shared/buyerConfirmationPayload.ts
 * EXPERIENCE_HOST_SENDS_MEETING_POINT); a Deno test pins the two equal.
 */

export type StopAddressVisibility = "public" | "after_booking" | "host_sends";

export const STOP_ADDRESS_VISIBILITIES: readonly StopAddressVisibility[] = [
  "public",
  "after_booking",
  "host_sends",
];

/** The default for every new stop, and the reading of an absent value. */
export const DEFAULT_STOP_ADDRESS_VISIBILITY: StopAddressVisibility = "after_booking";

/** Approved guest words (Seth, 2 Dec 2026). */
export const EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK = "Address shared after you book";
export const EXPERIENCE_HOST_SENDS_MEETING_POINT = "Your host will send the meeting point";
export const EXPERIENCE_MEETING_POINT_NOT_SENT =
  "Your host hasn't sent the meeting point yet. Message them";

/** START HERE / THEN / END WITH from index + count (single owner). */
export function stopLabelForIndex(index: number, total: number): string {
  if (index === 0) return "START HERE";
  if (index === total - 1 && total > 1) return "END WITH";
  return "THEN";
}

/** Narrow an untrusted value; anything unknown is null (callers decide). */
export const parseStopAddressVisibility = (
  raw: unknown,
): StopAddressVisibility | null =>
  raw === "public" || raw === "after_booking" || raw === "host_sends" ? raw : null;

/** The Host's three choices: label, helper line, admin label. */
export interface StopAddressChoice {
  value: StopAddressVisibility;
  label: string;
  helper: string;
  adminLabel: string;
}

export const STOP_ADDRESS_CHOICES: readonly StopAddressChoice[] = [
  {
    value: "public",
    label: "Show address",
    helper: "Anyone can see the street and map pin.",
    adminLabel: "Show address",
  },
  {
    value: "after_booking",
    label: "Share after booking",
    helper: "Guests see the area until they book, then the street and map pin.",
    adminLabel: "After booking",
  },
  {
    value: "host_sends",
    label: "I'll send it",
    helper: "Guests see the area. You send each booking the meeting point from their order.",
    adminLabel: "Host sends it",
  },
];

export const stopAddressChoice = (
  value: StopAddressVisibility,
): StopAddressChoice =>
  STOP_ADDRESS_CHOICES.find((c) => c.value === value) ?? STOP_ADDRESS_CHOICES[1];

export interface StopGuestLinesInput {
  address: string | null;
  areaLine?: string | null;
  addressVisibility?: StopAddressVisibility | null;
}

export interface StopGuestLines {
  /** The street, only when the guest may see it. */
  street: string | null;
  /** "Lekki, NG" for a withheld stop; never invented (null when unknown). */
  area: string | null;
  /** The sentence under the area for a withheld stop. */
  notice: string | null;
  /** True only when the exact pin may be drawn. */
  exactPin: boolean;
}

const text = (value: string | null | undefined): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/**
 * The guest's pre-booking lines for one stop (spec §7 table).
 *
 * An old payload with no `addressVisibility` keeps today's rule: a street the
 * reader sent is shown; a null street reads as "Share after booking".
 */
export const experienceStopGuestLines = (
  stop: StopGuestLinesInput,
): StopGuestLines => {
  const street = text(stop.address);
  const area = text(stop.areaLine);
  const visibility =
    stop.addressVisibility ?? (street !== null ? "public" : DEFAULT_STOP_ADDRESS_VISIBILITY);
  if (visibility === "public") {
    return street !== null
      ? { street, area: null, notice: null, exactPin: true }
      : { street: null, area, notice: null, exactPin: false };
  }
  return {
    street: null,
    area,
    notice:
      visibility === "host_sends"
        ? EXPERIENCE_HOST_SENDS_MEETING_POINT
        : EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK,
    exactPin: false,
  };
};

// ---------------------------------------------------------------------------
// Booked view (pg_my_experience_stops / confirmation payload experienceStops)
// ---------------------------------------------------------------------------

export interface BookedExperienceStop {
  id: string;
  stopOrder: number;
  label: string | null;
  placeName: string | null;
  areaLine: string | null;
  addressVisibility: StopAddressVisibility;
  /** Street and pin: public and after_booking stops only. */
  address: string | null;
  lat: number | null;
  lng: number | null;
}

export type MeetingPointState = "not_needed" | "not_sent" | "sent";

export interface BookedExperienceMeetingPoint {
  state: MeetingPointState;
  text: string | null;
  sentAt: string | null;
  revision: number | null;
  /** Unsent and the booked start is within 24 hours (or past) — server-decided. */
  dueSoon: boolean;
}

export interface BookedExperienceStops {
  orderId: string;
  eventId: string;
  bookedStartAt: string | null;
  stops: BookedExperienceStop[];
  meetingPoint: BookedExperienceMeetingPoint;
}

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Narrow the booked view. A stop whose setting is unknown is read as
 * "I'll send it" for its street (no street, no pin): fail closed, like the
 * server's own parser. Not an object → null (the caller shows its error state).
 */
export const parseBookedExperienceStops = (
  raw: unknown,
): BookedExperienceStops | null => {
  const value = record(raw);
  if (value === null) return null;
  const stops = Array.isArray(value.stops) ? value.stops : [];
  const mp = record(value.meetingPoint) ?? {};
  const state: MeetingPointState =
    mp.state === "sent" || mp.state === "not_sent" ? mp.state : "not_needed";
  return {
    orderId: typeof value.orderId === "string" ? value.orderId : "",
    eventId: typeof value.eventId === "string" ? value.eventId : "",
    bookedStartAt: text(value.bookedStartAt as string | null),
    stops: stops
      .map(record)
      .filter((stop): stop is Record<string, unknown> => stop !== null)
      .map((stop, index) => {
        const visibility = parseStopAddressVisibility(stop.addressVisibility) ?? "host_sends";
        const withheld = visibility === "host_sends";
        return {
          id: typeof stop.id === "string" ? stop.id : `stop-${index}`,
          stopOrder: finite(stop.stopOrder) ?? index,
          label: text(stop.label as string | null),
          placeName: text(stop.placeName as string | null),
          areaLine: text(stop.areaLine as string | null),
          addressVisibility: visibility,
          address: withheld ? null : text(stop.address as string | null),
          lat: withheld ? null : finite(stop.lat),
          lng: withheld ? null : finite(stop.lng),
        };
      })
      .sort((a, b) => a.stopOrder - b.stopOrder),
    meetingPoint: {
      state,
      text: state === "sent" ? text(mp.text as string | null) : null,
      sentAt: state === "sent" ? text(mp.sentAt as string | null) : null,
      revision: state === "sent" ? finite(mp.revision) : null,
      dueSoon: state === "not_sent" && mp.dueSoon === true,
    },
  };
};

/**
 * What one booked stop shows (design §8):
 *   street  — public / after booking: street + Open in maps
 *   calm    — I'll send it, not sent, more than 24 h out
 *   due     — I'll send it, not sent, within 24 h (or past): warning + contact
 *   sent    — the host's meeting point
 *   area    — a later "I'll send it" stop: its area only (the one meeting point
 *             shows on the FIRST "I'll send it" stop — accepted design call)
 */
export type BookedStopView = "street" | "calm" | "due" | "sent" | "area";

export const bookedStopView = (
  booked: BookedExperienceStops,
  stop: BookedExperienceStop,
): BookedStopView => {
  if (stop.addressVisibility !== "host_sends") return "street";
  const first = booked.stops.find((s) => s.addressVisibility === "host_sends");
  if (first !== undefined && first.id !== stop.id) return "area";
  const mp = booked.meetingPoint;
  if (mp.state === "sent" && mp.text !== null) return "sent";
  return mp.dueSoon ? "due" : "calm";
};

/** The stop whose card carries the meeting point (first "I'll send it" stop). */
export const meetingPointStop = <T extends { addressVisibility?: StopAddressVisibility | null }>(
  stops: readonly T[],
): T | null => stops.find((s) => s.addressVisibility === "host_sends") ?? null;

/**
 * "Message {Brand}" never dead-ends (spec §7): the first path that applies.
 */
export type MeetingPointContactPath = "enquiry" | "email" | "phone" | "support";

export const meetingPointContactPath = (input: {
  takesMessages: boolean;
  email: string | null | undefined;
  phone: string | null | undefined;
}): MeetingPointContactPath => {
  if (input.takesMessages) return "enquiry";
  if (text(input.email) !== null) return "email";
  if (text(input.phone) !== null) return "phone";
  return "support";
};

/** "About my booking for {title} on {date}" — the contact prefill line. */
export const meetingPointContactSubject = (title: string, dateLabel: string | null): string =>
  dateLabel !== null && dateLabel.trim().length > 0
    ? `About my booking for ${title} on ${dateLabel}`
    : `About my booking for ${title}`;

/** mailto: / tel: targets; null when the value cannot form one. */
export const meetingPointMailto = (email: string, subject: string): string | null => {
  const address = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return null;
  return `mailto:${address}?subject=${encodeURIComponent(subject)}`;
};

export const meetingPointTel = (phone: string): string | null => {
  const digits = phone.replace(/[^\d+]/g, "");
  return digits.replace(/\D/g, "").length >= 5 ? `tel:${digits}` : null;
};
