/**
 * issue #3281 3d/3e — tester adversarial cases for the Host's meeting point and
 * the booked view every guest surface reads.
 *
 *   CODES   every error the two send RPCs can raise (read from the migration
 *           itself) maps to plain words, and is found inside a real PostgREST
 *           error shape; nothing reaches the screen as a snake_case code.
 *   DATE    "Send to everyone on {date}" picks the day in the experience's zone,
 *           the same way the server does (Pacific/Auckland near midnight), and an
 *           unknown zone falls back to UTC, never the phone's.
 *   CLOSED  the booked view fails closed: an unknown or missing setting shows no
 *           street or pin; only the first "I'll send it" stop carries the
 *           meeting point; a "sent" state with no words is not "sent".
 *   CONTACT the "Message {brand}" chain: enquiry, then email, then phone, then
 *           support; malformed mailto / tel targets are refused.
 *
 * FAILS-ON-REVERT: drop a code from MEETING_POINT_ERROR_CODES or its copy (CODES);
 * replace localDateInZone's zone formatting with toISOString().slice(0, 10)
 * (DATE); drop `?? "host_sends"` in parseBookedExperienceStops (CLOSED).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, jest, test } from "@jest/globals";

jest.mock("../supabase", () => ({ supabase: { rpc: jest.fn() } }));

import {
  MEETING_POINT_ERROR_CODES,
  MEETING_POINT_ERROR_COPY,
  MeetingPointError,
  localDateInZone,
  meetingPointErrorCode,
  meetingPointErrorMessage,
} from "../meetingPointService";
import {
  bookedStopView,
  meetingPointContactPath,
  meetingPointMailto,
  meetingPointTel,
  parseBookedExperienceStops,
} from "@mingla/offering-rendering/experienceBookedStops";

const MIGRATION = path.resolve(
  __dirname,
  "../../../../supabase/migrations/20290102013281_issue_3281_meeting_point.sql",
);

/** The RAISE codes inside one CREATE FUNCTION body of the migration. */
const raisedCodes = (sql: string, fn: string): string[] => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  expect(start).toBeGreaterThan(-1);
  const end = sql.indexOf("$function$;", start);
  const body = sql.slice(start, end);
  return [...body.matchAll(/RAISE EXCEPTION '([a-z_]+)'/g)].map((m) => m[1]);
};

describe("CODES", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");
  const codes = [
    ...raisedCodes(sql, "biz_experience_send_meeting_point"),
    ...raisedCodes(sql, "biz_experience_send_meeting_point_to_date"),
  ];

  test("the migration raises the codes this test expects (non-vacuous)", () => {
    expect(new Set(codes).size).toBeGreaterThanOrEqual(10);
  });

  test.each([...new Set(codes)])("%s has plain words and is found in a PostgREST error", (code) => {
    expect(MEETING_POINT_ERROR_CODES as readonly string[]).toContain(code);
    const copy = MEETING_POINT_ERROR_COPY[code as keyof typeof MEETING_POINT_ERROR_COPY];
    expect(typeof copy).toBe("string");
    expect(copy).not.toMatch(/[a-z]+_[a-z]+/);
    // PostgREST: { code: "P0001", message: "<code>", details: null, hint: null }
    expect(meetingPointErrorCode({ message: code, details: null })).toBe(code);
    // ... and wrapped by a gateway or a later RAISE with context.
    expect(meetingPointErrorCode({ message: `Error: ${code}`, details: "CONTEXT: PL/pgSQL" })).toBe(code);
    expect(meetingPointErrorMessage(new MeetingPointError(code as never))).toBe(copy);
  });

  test("an unknown failure, a network error and a near-miss code read as the generic words", () => {
    expect(meetingPointErrorCode({ message: "fetch failed" })).toBe("unknown");
    expect(meetingPointErrorCode({ message: "meeting_point_text_invalid_extra" })).toBe("unknown");
    expect(meetingPointErrorCode(null)).toBe("unknown");
    expect(meetingPointErrorMessage(new Error("meeting_point_forbidden"))).toBe(
      MEETING_POINT_ERROR_COPY.unknown,
    );
  });

  test("too long gets its own words; blank keeps 'Write the meeting point first.'", () => {
    const tooLong = meetingPointErrorMessage(
      new MeetingPointError("meeting_point_text_invalid"),
      `  ${"x".repeat(501)}  `,
    );
    expect(tooLong).toMatch(/500 characters/);
    expect(
      meetingPointErrorMessage(new MeetingPointError("meeting_point_text_invalid"), "   "),
    ).toBe("Write the meeting point first.");
  });
});

describe("DATE", () => {
  test("near midnight the day is the experience's local day, not UTC's", () => {
    // 00:15 on 11 Jan in Auckland (UTC+13) is still 10 Jan in UTC.
    expect(localDateInZone("2030-01-10T11:15:00.000Z", "Pacific/Auckland")).toBe("2030-01-11");
    // 00:30 on 10 Jan in Auckland is 9 Jan in UTC.
    expect(localDateInZone("2030-01-09T11:30:00.000Z", "Pacific/Auckland")).toBe("2030-01-10");
    // 23:30 on 10 Jan in Auckland.
    expect(localDateInZone("2030-01-10T10:30:00.000Z", "Pacific/Auckland")).toBe("2030-01-10");
    // West of UTC: 23:30 on 10 Jan in Honolulu is 11 Jan in UTC.
    expect(localDateInZone("2030-01-11T09:30:00.000Z", "Pacific/Honolulu")).toBe("2030-01-10");
  });

  test("an unknown or missing zone is UTC; a bad instant is null", () => {
    expect(localDateInZone("2030-01-10T23:30:00.000Z", "Mars/Olympus")).toBe("2030-01-10");
    expect(localDateInZone("2030-01-10T23:30:00.000Z", null)).toBe("2030-01-10");
    expect(localDateInZone("not a date", "UTC")).toBeNull();
  });
});

describe("CLOSED", () => {
  const raw = (overrides: Record<string, unknown>[], meetingPoint: Record<string, unknown>) => ({
    orderId: "o",
    eventId: "e",
    bookedStartAt: "2030-01-10T10:00:00.000Z",
    stops: overrides,
    meetingPoint,
  });

  test("an unknown, missing or mis-cased setting shows no street and no pin", () => {
    const parsed = parseBookedExperienceStops(
      raw(
        [
          { id: "a", stopOrder: 0, addressVisibility: "PUBLIC", address: "1 Leak St", lat: -36.8, lng: 174.7 },
          { id: "b", stopOrder: 1, address: "2 Leak St", lat: -36.9, lng: 174.8 },
          { id: "c", stopOrder: 2, addressVisibility: "everyone", address: "3 Leak St", lat: 1, lng: 2 },
        ],
        { state: "not_sent" },
      ),
    );
    expect(parsed).not.toBeNull();
    for (const stop of parsed!.stops) {
      expect(stop.address).toBeNull();
      expect(stop.lat).toBeNull();
      expect(stop.lng).toBeNull();
    }
    expect(JSON.stringify(parsed)).not.toMatch(/Leak St/);
  });

  test("only the first I'll send it stop carries the meeting point; the rest show their area", () => {
    const parsed = parseBookedExperienceStops(
      raw(
        [
          { id: "late", stopOrder: 2, addressVisibility: "host_sends" },
          { id: "street", stopOrder: 0, addressVisibility: "after_booking", address: "1 Real St", lat: 1, lng: 2 },
          { id: "first", stopOrder: 1, addressVisibility: "host_sends", address: "should not show" },
        ],
        { state: "sent", text: "Blue door", sentAt: "2030-01-09T10:00:00.000Z", revision: 2 },
      ),
    )!;
    expect(parsed.stops.map((s) => s.id)).toEqual(["street", "first", "late"]);
    expect(parsed.stops.map((s) => bookedStopView(parsed, s))).toEqual(["street", "sent", "area"]);
    expect(parsed.stops[1].address).toBeNull();
  });

  test("a 'sent' state with no words is not shown as sent; dueSoon only while unsent", () => {
    const empty = parseBookedExperienceStops(
      raw([{ id: "x", stopOrder: 0, addressVisibility: "host_sends" }], { state: "sent", text: "   ", dueSoon: true }),
    )!;
    expect(empty.meetingPoint.dueSoon).toBe(false);
    expect(bookedStopView(empty, empty.stops[0])).not.toBe("sent");
    const leaked = parseBookedExperienceStops(
      raw([{ id: "x", stopOrder: 0, addressVisibility: "host_sends" }], { state: "not_sent", text: "Secret", dueSoon: true }),
    )!;
    expect(leaked.meetingPoint.text).toBeNull();
    expect(bookedStopView(leaked, leaked.stops[0])).toBe("due");
  });

  test("anything that is not an object is null (the card's error state)", () => {
    expect(parseBookedExperienceStops(null)).toBeNull();
    expect(parseBookedExperienceStops("oops")).toBeNull();
    expect(parseBookedExperienceStops([])).toBeNull();
  });
});

describe("CONTACT", () => {
  test("enquiry, then email, then phone, then support", () => {
    expect(meetingPointContactPath({ takesMessages: true, email: "a@b.co", phone: "+234801" })).toBe("enquiry");
    expect(meetingPointContactPath({ takesMessages: false, email: "a@b.co", phone: "+234801" })).toBe("email");
    expect(meetingPointContactPath({ takesMessages: false, email: "  ", phone: "+2348012345678" })).toBe("phone");
    expect(meetingPointContactPath({ takesMessages: false, email: null, phone: undefined })).toBe("support");
  });

  test("malformed targets are refused so the caller falls through, never a dead link", () => {
    expect(meetingPointMailto("not an email", "Hi")).toBeNull();
    expect(meetingPointMailto("a@b", "Hi")).toBeNull();
    expect(meetingPointMailto(" host@brand.co ", "About my booking & more")).toBe(
      "mailto:host@brand.co?subject=About%20my%20booking%20%26%20more",
    );
    expect(meetingPointTel("12")).toBeNull();
    expect(meetingPointTel("+234 (801) 234-5678")).toBe("tel:+2348012345678");
  });
});
