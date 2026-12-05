/**
 * issue #3281 3e — the Host's meeting point: send it to one booking, or to
 * every booking on a date, and read which stops are "I'll send it".
 *
 * Server contract (migration 20290102013281):
 *   biz_experience_send_meeting_point(p_order_id, p_text)
 *     → { status: "sent" | "updated" | "unchanged", sentAt, revision }
 *   biz_experience_send_meeting_point_to_date(p_event_id, p_date, p_text)
 *     → { status: "sent" | "unchanged", orders, sent, updated, unchanged, kept }
 * Every error code the two RPCs raise maps to plain words here (one owner);
 * nothing reaches the screen as a raw code, and nothing fails silently.
 *
 * Loaded only by the order screens (route chunks), never at boot.
 */
import { supabase } from "./supabase";

export const MEETING_POINT_MAX_LENGTH = 500;

export const MEETING_POINT_ERROR_CODES = [
  "not_authenticated",
  "order_not_found",
  "meeting_point_forbidden",
  "meeting_point_not_experience",
  "meeting_point_order_inactive",
  "meeting_point_not_needed",
  "meeting_point_text_invalid",
  "experience_not_found",
  "meeting_point_date_invalid",
  "meeting_point_no_bookings",
] as const;

export type MeetingPointErrorCode = (typeof MEETING_POINT_ERROR_CODES)[number];

/** Approved Host words first (design §4), then the rest of the server's codes. */
export const MEETING_POINT_ERROR_COPY: Record<MeetingPointErrorCode | "unknown", string> = {
  meeting_point_forbidden: "You need event manager access to send this.",
  meeting_point_order_inactive: "This order is cancelled.",
  meeting_point_text_invalid: "Write the meeting point first.",
  unknown: "Couldn't send. Try again.",
  not_authenticated: "Your session ended. Sign in again, then send it.",
  order_not_found: "This order is no longer available.",
  meeting_point_not_experience: "Only experience bookings take a meeting point.",
  meeting_point_not_needed: "No stop on this experience is set to I'll send it any more.",
  experience_not_found: "This experience is no longer available.",
  meeting_point_date_invalid: "This booking has no date to send to.",
  meeting_point_no_bookings: "No paid bookings on this date to send to.",
};

export const MEETING_POINT_TOO_LONG_COPY = `Keep it to ${MEETING_POINT_MAX_LENGTH} characters.`;

export class MeetingPointError extends Error {
  readonly code: MeetingPointErrorCode | "unknown";
  constructor(code: MeetingPointErrorCode | "unknown", detail?: string) {
    super(MEETING_POINT_ERROR_COPY[code]);
    this.name = "MeetingPointError";
    this.code = code;
    if (detail !== undefined) this.cause = detail;
  }
}

/** The server code inside a PostgREST error message, or "unknown". */
export const meetingPointErrorCode = (
  error: { message?: unknown; details?: unknown } | null | undefined,
): MeetingPointErrorCode | "unknown" => {
  const haystack = `${String(error?.message ?? "")} ${String(error?.details ?? "")}`;
  return MEETING_POINT_ERROR_CODES.find((code) => new RegExp(`\\b${code}\\b`).test(haystack)) ?? "unknown";
};

/** The copy for any failure, by code; too-long text gets its own words. */
export const meetingPointErrorMessage = (error: unknown, text?: string): string => {
  if (error instanceof MeetingPointError) {
    if (
      error.code === "meeting_point_text_invalid" &&
      typeof text === "string" &&
      text.trim().length > MEETING_POINT_MAX_LENGTH
    ) {
      return MEETING_POINT_TOO_LONG_COPY;
    }
    return error.message;
  }
  return MEETING_POINT_ERROR_COPY.unknown;
};

export interface MeetingPointSendResult {
  status: "sent" | "updated" | "unchanged";
  sentAt: string | null;
  revision: number | null;
}

export interface MeetingPointDateSendResult {
  status: "sent" | "unchanged";
  orders: number;
  sent: number;
  updated: number;
  unchanged: number;
  kept: number;
}

const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** Send (or resend) one booking's meeting point. Throws MeetingPointError. */
export const sendMeetingPoint = async (
  orderId: string,
  text: string,
): Promise<MeetingPointSendResult> => {
  const { data, error } = await supabase.rpc("biz_experience_send_meeting_point", {
    p_order_id: orderId,
    p_text: text,
  });
  if (error) throw new MeetingPointError(meetingPointErrorCode(error), error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  const status =
    row.status === "sent" || row.status === "updated" || row.status === "unchanged"
      ? row.status
      : null;
  if (status === null) throw new MeetingPointError("unknown", "unexpected_reply");
  return {
    status,
    sentAt: typeof row.sentAt === "string" ? row.sentAt : null,
    revision: typeof row.revision === "number" ? row.revision : null,
  };
};

/**
 * Send one meeting point to every active booking whose booked start falls on
 * `localDate` (YYYY-MM-DD in the experience's zone). A booking that already
 * has its own per-booking send is kept (counted in `kept`).
 */
export const sendMeetingPointToDate = async (
  eventId: string,
  localDate: string,
  text: string,
): Promise<MeetingPointDateSendResult> => {
  const { data, error } = await supabase.rpc("biz_experience_send_meeting_point_to_date", {
    p_event_id: eventId,
    p_date: localDate,
    p_text: text,
  });
  if (error) throw new MeetingPointError(meetingPointErrorCode(error), error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  if (row.status !== "sent" && row.status !== "unchanged") {
    throw new MeetingPointError("unknown", "unexpected_reply");
  }
  return {
    status: row.status,
    orders: num(row.orders),
    sent: num(row.sent),
    updated: num(row.updated),
    unchanged: num(row.unchanged),
    kept: num(row.kept),
  };
};

export interface HostSendsStop {
  id: string;
  stopOrder: number;
  placeName: string;
}

/**
 * The experience's "I'll send it" stops, in order (the brand team reads every
 * stop row). Empty → the experience needs no meeting point. Throws on error.
 */
export const fetchHostSendsStops = async (eventId: string): Promise<HostSendsStop[]> => {
  const { data, error } = await supabase
    .from("experience_stops")
    .select("id, stop_order, place_name")
    .eq("event_id", eventId)
    .eq("address_visibility", "host_sends")
    .order("stop_order", { ascending: true });
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; stop_order: number; place_name: string | null }>).map(
    (row) => ({
      id: row.id,
      stopOrder: row.stop_order,
      placeName: (row.place_name ?? "").trim(),
    }),
  );
};

/** YYYY-MM-DD of an instant in a zone (UTC for an unknown zone, never the phone's). */
export const localDateInZone = (iso: string, timeZone: string | null | undefined): string | null => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = (zone: string): string =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  try {
    return parts(timeZone || "UTC");
  } catch {
    return parts("UTC");
  }
};

/** "Sat 14 Dec" in the zone, for "Send to everyone on {date}". */
export const meetingPointDayLabel = (iso: string, timeZone: string | null | undefined): string | null => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const shape: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" };
  try {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone: timeZone || "UTC" }).format(d);
  } catch {
    return new Intl.DateTimeFormat(undefined, { ...shape, timeZone: "UTC" }).format(d);
  }
};

/**
 * The order takes a meeting point: its experience has an "I'll send it" stop
 * and the booking is live (paid or partly refunded, not cancelled). Same rule
 * as the server's send check and reminder sweep.
 */
export const orderTakesMeetingPoint = (
  order: { status: string; cancelledAt: string | null },
  hostSendsStopCount: number,
): boolean =>
  hostSendsStopCount > 0 &&
  (order.status === "paid" || order.status === "refunded_partial") &&
  order.cancelledAt === null;

/** "Needs meeting point" pill: takes one, and none has been sent yet. */
export const orderNeedsMeetingPoint = (
  order: { status: string; cancelledAt: string | null; meetingPoint?: unknown },
  hostSendsStopCount: number,
): boolean =>
  orderTakesMeetingPoint(order, hostSendsStopCount) &&
  (order.meetingPoint === null || order.meetingPoint === undefined);
