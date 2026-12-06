/**
 * experienceBookedStops — issue #3281 3d/3e. The booked view of an experience
 * order's stops (pg_my_experience_stops and the confirmation payload's
 * `experienceStops`, one shape), what each stop shows, and the "Message
 * {Brand}" contact path. Loaded only by the ticket and confirmation screens,
 * never by the public page's boot chunk. Pure + dep-free.
 */
import {
  parseStopAddressVisibility,
  type StopAddressVisibility,
} from "./experienceStopAddress.ts";

/** Approved guest words (Seth, 2 Dec 2026): the "not sent yet" warning. */
export const EXPERIENCE_MEETING_POINT_NOT_SENT =
  "Your host hasn't sent the meeting point yet. Message them";

const text = (value: string | null | undefined): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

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
  // A value that cannot form a mailto: / tel: link falls through to the next
  // path (a malformed brand email goes to the phone, then to Mingla support).
  const email = text(input.email);
  if (email !== null && meetingPointMailto(email, "") !== null) return "email";
  const phone = text(input.phone);
  if (phone !== null && meetingPointTel(phone) !== null) return "phone";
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
