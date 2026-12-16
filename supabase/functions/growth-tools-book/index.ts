// ISSUE-1078 [Venue Website Grader] — real Google Calendar booking.
//
// PUBLIC edge function (verify_jwt=false). Lets a venue owner book a call on
// seth@usemingla.com's calendar straight from the report — no back-and-forth.
// Uses an OAuth REFRESH TOKEN (calendar scope) minted for seth@ via the OAuth
// Playground on the existing mingla-ads-engine client — NOT a service account,
// NOT Workspace domain-wide delegation. Two actions:
//
//   POST {action:"slots"}                → {slots:[{start,end}]} (UTC ISO)
//   POST {action:"book", start, name, email, icp, social_platform,
//         social_handle, venue?, website?, report_url?, source?}
//                                        → {ok:true, event_url, meet_url, start}
//
// #4339 §6 — `icp`, `social_platform` and `social_handle` are REQUIRED on every
// booking (the /schedule page is the only caller; every funnel reaches it), and
// `website` is optional. They are validated in bookingContext.ts, put at the TOP
// of the calendar description (the social as a working profile link, then the
// website), stored on the event as private extended properties, and shown at the
// top of the "New Mingla call" notification. A booking without them is a 400
// {error:"validation", field}.
//
// #4339 round A — every confirmed booking is also written to
// public.book_call_leads (bookingLead.ts, service role, idempotent on the
// calendar event id), so it shows in Mingla Admin's Inbound leads as
// "Book a call". A failed lead write never fails the booking.
//
// #4339 Creators and Locals calls (Seth approved, 9 Nov): `audience` is host
// (absent, the default, everything above unchanged), creator or local, from
// usemingla.com/schedule/creators and /schedule/locals. Each audience has its
// own required fields (bookingContext.ts parseBookingContext). The invite is
// titled "Mingla Creators call: <name>" or "Mingla Locals call: <name>" and
// lists the city, what they make or their first place, and the social as a
// working link. RECIPIENTS ARE THE SAME FOR EVERY AUDIENCE (Seth, 9 Nov): the
// same calendar and Meet organiser, guests = the booker + info@
// (buildAttendees), the "New Mingla call" email to BOOKING_NOTIFY_TO + info@
// (buildNotifyRecipients), which names the audience, and the booker's own
// confirmation. The lead row carries the audience, the booker's time zone
// (`time_zone`, optional) and the Meet and calendar links.
//
// Config secret GOOGLE_CALENDAR_KEYS = "client_id|client_secret|refresh_token".
// Optional env: BOOKING_TZ (default America/New_York), BOOKING_CALENDAR_ID
// (default "primary"), BOOKING_NOTIFY_TO (default seth@usemingla.com). Bookable
// Mon–Fri 05:00–20:00 in BOOKING_TZ, 20-min slots, 12h min notice, up to a month
// ahead. On a successful book we (best-effort) email BOTH parties via Resend:
// a confirmation to the booker and a notification to BOOKING_NOTIFY_TO.
//
// → 400 {error:"validation"} | 409 {error:"slot_taken"} | 502 {error:"calendar_unavailable"}
//   500 {error:"server"} · OPTIONS → 200 "ok" + CORS

import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { corsHeaders } from "../_shared/cors.ts";
// Branded email shell + senders + escape — reused by import (same infra the
// grader gate uses to email the report). DO-NOT edit those modules here.
import { renderShell, SHELL_TOKENS } from "../_shared/email/shell.ts";
import {
  emailButton,
  renderBookingConfirmation,
} from "./bookingConfirmation.ts";
import { escapeHtml } from "../_shared/email/escape.ts";
import {
  type GrowthToolsEmail,
  sendGrowthToolsEmail,
} from "../_shared/growthToolsResend.ts";
import { minglaLogoUrl } from "../_shared/brandAssets.ts";
import { resolveRuntimeString } from "../_shared/runtimeConfig.ts";
// #3601 — pure, zero-import builders for the calendar description, the guest
// list, and the notification recipient list. Extracted so both regression
// suites can assert on the rendered strings without touching Google or Resend.
import {
  buildAttendees,
  buildNotifyRecipients,
  originLabel,
  parseBookingGuests,
  sanitizeLine,
} from "./bookingDetails.ts";
import {
  AUDIENCE_CALL_LABELS,
  adminBookingUrl,
  type BookingContext,
  buildInviteDescription,
  buildEventSummary,
  buildPrivateProperties,
  CREATOR_MAKES_LABELS,
  ICP_LABELS,
  parseBookingContext,
  parseBookingExtras,
  parseIcp,
  parseTimeZone,
  SOCIAL_LABELS,
} from "./bookingContext.ts";
import {
  buildBookingLead,
  linkDemoFromToken,
  parseScheduleToken,
  recordBookingLead,
} from "./bookingLead.ts";
// #4238 W3-3: a Host booking with the page's ad context is a host lead.
import { recordBookingConversions, resolveFormLink } from "./bookingAdLead.ts";
import { parseHostAdContext } from "../_shared/hostFunnelConversion.ts";
import {
  type CalendarKeys,
  parseCalendarKeys,
  refreshCalendarAccessToken,
} from "../_shared/googleCalendarAuth.ts";
import {
  bookedBookingHandoff,
  claimBookingHandoff,
  handoffConferenceRequestId,
  legacySchedulerProfile,
  loadSchedulerProfileResult,
  markBookingHandoffUsed,
  mergeBookingHandoff,
  releaseBookingHandoff,
  resolveBookingHandoff,
  type SchedulerConfig,
  schedulerKey,
  type SchedulerProfile,
  type SchedulerTeammate,
  startBookingLifecycle,
} from "./schedulerProfile.ts";
import { insideBookerWindow, withinLookahead } from "./bookerWindow.ts";
import { handleHostConfirm } from "./hostConfirm.ts";
import {
  type BookedByDay,
  capDayKeyOf,
  dayIsFull,
  fetchBookedByDay,
  holdDayCapacity,
  releaseDayCapacity,
} from "./dailyCap.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ── Booking config ───────────────────────────────────────────────────────────
const TZ = Deno.env.get("BOOKING_TZ") ?? "America/New_York";
const CALENDAR_ID = Deno.env.get("BOOKING_CALENDAR_ID") ?? "primary";
const WORK_START_MIN = 5 * 60; // 05:00 local
const WORK_END_MIN = 20 * 60; // 20:00 local (last slot starts 19:40)
const SLOT_MIN = 20;
const MIN_NOTICE_MS = 12 * 60 * 60 * 1000; // 12h
const LOOKAHEAD_DAYS = 45; // ~1.5 months of calendar days scanned
const MAX_DAYS = 31; // distinct open weekdays returned (a full month+)
const MAX_SLOTS = 1200; // hard payload ceiling across all days (legacy shape)
// #4820: the compact shape (epoch-second starts) for the whole window, up to
// 180 days ahead with 120 open days (about 5,400 times for a 20-minute call).
const COMPACT_MAX_SLOTS = 6000;
// #4820: a request without `shape` (older pages, the form success-screen
// chips) keeps today's answer: at most 1,200 times over at most 45 days.
const LEGACY_LOOKAHEAD_DAYS = 45;
// #4820: Google is asked for busy times in pieces of 60 days or less (its
// docs name no maximum range; long ranges are reported to fail or shrink).
const FREEBUSY_CHUNK_DAYS = 60;
const GOOGLE_TIMEOUT_MS = 8_000;
const RPC_TIMEOUT_MS = 2_500;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOTIFY_TO = Deno.env.get("BOOKING_NOTIFY_TO") ?? "seth@usemingla.com";
const REPLY_TO = "support@usemingla.com";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ── Timezone math (DST-correct via Intl) ─────────────────────────────────────
// Offset (ms) of `tz` at the instant `date`.
function tzOffsetMs(date: Date, tz: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p: Record<string, number> = {};
  for (const part of dtf.formatToParts(date)) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  const asUTC = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  return asUTC - date.getTime();
}

// Wall-clock time in `tz` → UTC epoch ms.
function wallToUtc(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  tz: string,
): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off = tzOffsetMs(new Date(guess), tz);
  return guess - off;
}

// {year,month,day,weekday} of `date` in `tz`.
function tzYmd(
  date: Date,
  tz: string,
): { y: number; mo: number; d: number; wd: number } {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(date)) p[part.type] = part.value;
  const wdMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    y: Number(p.year),
    mo: Number(p.month),
    d: Number(p.day),
    wd: wdMap[p.weekday] ?? 0,
  };
}

// ── Google OAuth (refresh token → access token) ──────────────────────────────
// #4339 calendar sync — the parser and the refresh are shared with
// growth-tools-calendar-sync (../_shared/googleCalendarAuth.ts); this function
// still reads its own GOOGLE_CALENDAR_KEYS. Governed manifest fields:
// calendar_client_id, calendar_client_secret, calendar_refresh_token.
export { parseCalendarKeys };

function calendarKeys(): CalendarKeys | null {
  return parseCalendarKeys(Deno.env.get("GOOGLE_CALENDAR_KEYS") ?? "");
}

async function getAccessToken(): Promise<string | null> {
  const keys = calendarKeys();
  if (!keys) return null;
  return await refreshCalendarAccessToken(keys, {
    logTag: "growth-tools-book",
  });
}

interface Busy {
  start: number;
  end: number;
}

/** #4820: why Google could not read one calendar (stored on the teammate row). */
type UnreadableReason = "not_found" | "forbidden" | "error";

function unreadableReason(errors: unknown): UnreadableReason {
  const reason =
    Array.isArray(errors) && errors[0] && typeof errors[0] === "object"
      ? String((errors[0] as { reason?: unknown }).reason ?? "")
      : "";
  if (reason === "notFound") return "not_found";
  if (/forbidden|accessdenied|insufficientpermissions/i.test(reason)) {
    return "forbidden";
  }
  return "error";
}

/** One freeBusy read for several calendars: busy blocks and per-calendar errors. */
interface FreeBusyRead {
  busy: Map<string, Busy[]>;
  errors: Map<string, UnreadableReason>;
}

// One freeBusy request. null when the HTTP call fails, times out or throws.
async function freeBusyOnce(
  token: string,
  fromMs: number,
  toMs: number,
  calendarIds: readonly string[],
): Promise<FreeBusyRead | null> {
  try {
    const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        timeMin: new Date(fromMs).toISOString(),
        timeMax: new Date(toMs).toISOString(),
        items: calendarIds.map((id) => ({ id })),
      }),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error("[growth-tools-book] freeBusy failed", res.status);
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const body = await res.json() as {
      calendars?: Record<
        string,
        { busy?: { start: string; end: string }[]; errors?: unknown[] }
      >;
    };
    const out: FreeBusyRead = { busy: new Map(), errors: new Map() };
    for (const id of calendarIds) {
      const cal = body.calendars?.[id];
      if (cal?.errors && Array.isArray(cal.errors) && cal.errors.length > 0) {
        out.errors.set(id, unreadableReason(cal.errors));
        continue;
      }
      out.busy.set(
        id,
        (cal?.busy ?? []).map((b) => ({
          start: Date.parse(b.start),
          end: Date.parse(b.end),
        })),
      );
    }
    return out;
  } catch (err) {
    console.error(
      "[growth-tools-book] freeBusy failed",
      err instanceof Error ? err.name : "error",
    );
    return null;
  }
}

/** Back-to-back [from, to) pieces of at most `days` days. */
function pieces(
  fromMs: number,
  toMs: number,
  days: number,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let a = fromMs; a < toMs; a += days * DAY_MS) {
    out.push([a, Math.min(toMs, a + days * DAY_MS)]);
  }
  return out.length ? out : [[fromMs, toMs]];
}

/**
 * #4820: freeBusy for a whole window, asked in back-to-back pieces of at most
 * FREEBUSY_CHUNK_DAYS days, in parallel. The busy lists are joined; a
 * calendar unreadable in any piece is unreadable. If any piece fails, the
 * whole read is null (the caller answers 502 calendar_unavailable).
 */
export async function fetchBusyRange(
  token: string,
  fromMs: number,
  toMs: number,
  calendarIds: readonly string[],
): Promise<FreeBusyRead | null> {
  const reads = await Promise.all(
    pieces(fromMs, toMs, FREEBUSY_CHUNK_DAYS).map(([a, b]) =>
      freeBusyOnce(token, a, b, calendarIds)
    ),
  );
  const out: FreeBusyRead = { busy: new Map(), errors: new Map() };
  for (const read of reads) {
    if (!read) return null;
    for (const [id, reason] of read.errors) out.errors.set(id, reason);
    for (const [id, busy] of read.busy) {
      out.busy.set(id, [...(out.busy.get(id) ?? []), ...busy]);
    }
  }
  for (const id of out.errors.keys()) out.busy.delete(id);
  return out;
}

/** #4820: one event on the shared booking calendar (events.list). */
interface CalendarEvent extends Busy {
  id: string;
  /** Carries extendedProperties.private.mingla_scheduler_key: a Mingla booking. */
  mingla: boolean;
}

// #4820 §2: only what is needed to count calls; titles, descriptions and
// guests stay inside Google.
const EVENTS_FIELDS =
  "items(id,status,transparency,start,end,attendees(self,responseStatus),extendedProperties/private/mingla_scheduler_key),nextPageToken";

/**
 * #4820 §2: the shared booking calendar's events for a window (in the same
 * 60-day pieces), for a scheduler whose calls at the same time are above 1.
 * Cancelled, transparent ("free") and self-declined events are skipped; an
 * all-day event blocks its whole day in the scheduler's zone. null when any
 * request fails.
 */
export async function fetchEventsRange(
  token: string,
  fromMs: number,
  toMs: number,
  calendarId: string,
  timeZone: string,
): Promise<CalendarEvent[] | null> {
  const one = async (a: number, b: number): Promise<CalendarEvent[] | null> => {
    const out: CalendarEvent[] = [];
    let pageToken = "";
    for (let page = 0; page < 20; page++) {
      const params = new URLSearchParams({
        timeMin: new Date(a).toISOString(),
        timeMax: new Date(b).toISOString(),
        singleEvents: "true",
        showDeleted: "false",
        maxResults: "2500",
        fields: EVENTS_FIELDS,
      });
      if (pageToken) params.set("pageToken", pageToken);
      try {
        const res = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${
            encodeURIComponent(calendarId)
          }/events?${params}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
          },
        );
        if (!res.ok) {
          console.error("[growth-tools-book] events.list failed", res.status);
          await res.body?.cancel().catch(() => undefined);
          return null;
        }
        const body = await res.json() as {
          items?: Array<{
            id?: string;
            status?: string;
            transparency?: string;
            start?: { dateTime?: string; date?: string };
            end?: { dateTime?: string; date?: string };
            attendees?: Array<{ self?: boolean; responseStatus?: string }>;
            extendedProperties?: { private?: Record<string, string> };
          }>;
          nextPageToken?: string;
        };
        for (const ev of body.items ?? []) {
          if (ev.status === "cancelled" || ev.transparency === "transparent") {
            continue;
          }
          if (
            ev.attendees?.some((x) => x.self && x.responseStatus === "declined")
          ) continue;
          const span = eventSpan(ev.start, ev.end, timeZone);
          if (!span) continue;
          out.push({
            id: String(ev.id ?? ""),
            ...span,
            mingla: Boolean(
              ev.extendedProperties?.private?.mingla_scheduler_key,
            ),
          });
        }
        pageToken = body.nextPageToken ?? "";
        if (!pageToken) return out;
      } catch (err) {
        console.error(
          "[growth-tools-book] events.list failed",
          err instanceof Error ? err.name : "error",
        );
        return null;
      }
    }
    return out;
  };
  const reads = await Promise.all(
    pieces(fromMs, toMs, FREEBUSY_CHUNK_DAYS).map(([a, b]) => one(a, b)),
  );
  if (reads.some((r) => r === null)) return null;
  const seen = new Set<string>();
  return (reads as CalendarEvent[][]).flat().filter((e) => {
    const k = `${e.id}:${e.start}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function eventSpan(
  start: { dateTime?: string; date?: string } | undefined,
  end: { dateTime?: string; date?: string } | undefined,
  timeZone: string,
): Busy | null {
  if (start?.dateTime && end?.dateTime) {
    const a = Date.parse(start.dateTime);
    const b = Date.parse(end.dateTime);
    return Number.isFinite(a) && Number.isFinite(b) && b > a
      ? { start: a, end: b }
      : null;
  }
  const day = (d: string | undefined) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d ?? "");
    return m
      ? wallToUtc(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, timeZone)
      : NaN;
  };
  const a = day(start?.date);
  const b = day(end?.date);
  return Number.isFinite(a) && Number.isFinite(b) && b > a
    ? { start: a, end: b }
    : null;
}

// ── #4820 service-role RPCs (best effort, each with its own timeout) ────────
async function serviceRpc(
  name: string,
  args: Record<string, unknown>,
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!base || !key) return { ok: false, status: 0, data: null };
  try {
    const res = await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, status: res.status, data: null };
    }
    return {
      ok: true,
      status: res.status,
      data: await res.json().catch(() => null),
    };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

/** #4820: a Mingla call or hold overlapping a window (booking_overlap_counts). */
interface MinglaOverlap extends Busy {
  teammate: string | null;
  eventId: string | null;
  sameCalendar: boolean;
}

async function fetchOverlaps(
  storedCalendarId: string,
  fromMs: number,
  toMs: number,
): Promise<MinglaOverlap[] | null> {
  const { ok, data } = await serviceRpc("booking_overlap_counts", {
    p_calendar_id: storedCalendarId,
    p_from: new Date(fromMs).toISOString(),
    p_to: new Date(toMs).toISOString(),
  });
  if (!ok || !Array.isArray(data)) {
    console.error("[growth-tools-book] OVERLAP READ FAILED");
    return null;
  }
  const out: MinglaOverlap[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const start = Date.parse(String(r.start ?? ""));
    const end = Date.parse(String(r.end ?? ""));
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    out.push({
      start,
      end,
      teammate: typeof r.teammate_email === "string" ? r.teammate_email : null,
      eventId: typeof r.event_id === "string" ? r.event_id : null,
      sameCalendar: r.same_calendar === true,
    });
  }
  return out;
}

/** #4820: records that a teammate's calendar cannot be read (Admin shows it red). */
async function markUnreadable(
  profile: SchedulerProfile,
  teammates: readonly SchedulerTeammate[],
  errors: Map<string, UnreadableReason>,
): Promise<void> {
  const marks: Promise<unknown>[] = [];
  teammates.forEach((t, index) => {
    const reason = errors.get(t.calendarId);
    if (!reason) return;
    // The scheduler and the row number only: never the calendar id.
    console.error(
      "[growth-tools-book] BUSY CALENDAR UNREADABLE",
      profile.key,
      "row",
      index + 1,
    );
    marks.push(serviceRpc("booking_scheduler_calendar_mark", {
      p_key: profile.key,
      p_calendar_id: t.calendarId,
      p_readable: false,
      p_error: reason,
    }));
  });
  await Promise.all(marks);
}

const overlaps = (a: Busy, startMs: number, endMs: number) =>
  startMs < a.end && endMs > a.start;

/**
 * #4820: what is free between two instants, for the slot list and for the
 * booking re-check. `allow` answers whether a time may be offered beyond the
 * shared calendar's own busy blocks (calls at the same time, a free
 * teammate); `candidates` lists the readable teammates free at a time.
 */
export interface Availability {
  /** Busy blocks on the shared booking calendar (non-Mingla ones above 1). */
  sharedBusy: Busy[];
  hasTeam: boolean;
  effective: number;
  allow: (startMs: number, endMs: number) => boolean;
  candidates: (startMs: number, endMs: number) => string[];
}

export async function readAvailability(
  token: string,
  profile: SchedulerProfile,
  fromMs: number,
  toMs: number,
): Promise<Availability | null> {
  // A teammate Admin already shows as unreadable is not counted until fixed.
  const team = (profile.teammates ?? []).filter((t) => t.readable !== false);
  const hasTeam = (profile.teammates ?? []).length > 0;
  const effective = hasTeam ? Math.max(1, profile.maxConcurrentCalls ?? 1) : 1;
  const stored = profile.storedCalendarId ?? "environment-default";

  let sharedBusy: Busy[];
  let minglaCalls: Busy[] = [];
  let teamRead: FreeBusyRead | null = null;
  let rows: MinglaOverlap[] | null = null;
  if (effective === 1) {
    // Today's read: the shared calendar (Mingla's calls included) blocks.
    const ids = [profile.calendarId, ...team.map((t) => t.calendarId)];
    const [read, overlap] = await Promise.all([
      fetchBusyRange(token, fromMs, toMs, ids),
      hasTeam ? fetchOverlaps(stored, fromMs, toMs) : Promise.resolve(null),
    ]);
    if (!read || read.errors.has(profile.calendarId)) return null;
    sharedBusy = read.busy.get(profile.calendarId) ?? [];
    teamRead = read;
    rows = overlap;
  } else {
    // Above 1: Mingla's own calls are counted, not treated as busy.
    const [events, read, overlap] = await Promise.all([
      fetchEventsRange(
        token,
        fromMs,
        toMs,
        profile.calendarId,
        profile.timeZone,
      ),
      fetchBusyRange(token, fromMs, toMs, team.map((t) => t.calendarId)),
      fetchOverlaps(stored, fromMs, toMs),
    ]);
    if (!events || !read) return null;
    teamRead = read;
    rows = overlap;
    const rowEvents = new Set(
      (overlap ?? []).map((r) => r.eventId).filter(Boolean),
    );
    sharedBusy = events.filter((e) => !e.mingla && !rowEvents.has(e.id));
    minglaCalls = [
      ...(overlap ?? []).filter((r) => r.sameCalendar),
      // A Mingla event whose booking row was never written still counts.
      ...events.filter((e) => e.mingla && !rowEvents.has(e.id)),
    ];
  }
  if (hasTeam && teamRead) await markUnreadable(profile, team, teamRead.errors);
  const readable = team.filter((t) => !teamRead?.errors.has(t.calendarId));
  const assigned = (rows ?? []).filter((r) => r.teammate);
  const candidates = (startMs: number, endMs: number): string[] =>
    readable.filter((t) =>
      !(teamRead?.busy.get(t.calendarId) ?? []).some((b) =>
        overlaps(b, startMs, endMs)
      ) &&
      !assigned.some((r) =>
        r.teammate === t.email && overlaps(r, startMs, endMs)
      )
    ).map((t) => t.email);
  return {
    sharedBusy,
    hasTeam,
    effective,
    candidates,
    allow: (startMs, endMs) => {
      if (effective > 1) {
        const n = minglaCalls.filter((c) => overlaps(c, startMs, endMs)).length;
        if (n >= effective) return false;
      }
      return !hasTeam || candidates(startMs, endMs).length > 0;
    },
  };
}

/**
 * #4820 rework: is the start's scheduler day among the first max_open_days
 * open days the slot list offers? When fewer scheduler weekdays than
 * max_open_days lie between now and that day, it must be (no read). Otherwise
 * the slot list is computed up to that day with the same calendars, cap and
 * rules. A read failure lets the booking through (the other checks stand).
 */
export async function withinOpenDays(
  token: string,
  profile: SchedulerProfile,
  startMs: number,
  bookerTimeZone: string,
  now: number = Date.now(),
): Promise<boolean> {
  const tz = profile.timeZone;
  const target = tzYmd(new Date(startMs), tz);
  const targetKey = capDayKeyOf(target.y, target.mo, target.d);
  const weekdays = new Set(profile.weekdays ?? [1, 2, 3, 4, 5]);
  let days = 0;
  let span = 0;
  for (; span <= 400; span++) {
    const p = tzYmd(new Date(now + span * DAY_MS), tz);
    const k = capDayKeyOf(p.y, p.mo, p.d);
    if (k > targetKey) break;
    if (weekdays.has(p.wd)) days++;
  }
  if (days <= profile.maxOpenDays) return true;
  const toMs = now + (span + 1) * DAY_MS;
  const availability = await readAvailability(token, profile, now, toMs);
  if (!availability) return true;
  const booked = typeof profile.dailyCapMinutes === "number"
    ? await fetchBookedByDay(profile.key, now, toMs, capConfig())
    : null;
  const slots = computeFreeSlots(
    availability.sharedBusy,
    now,
    { ...profile, lookaheadDays: span },
    bookerTimeZone,
    booked,
    {
      maxSlots: Number.MAX_SAFE_INTEGER,
      allow: availability.hasTeam || availability.effective > 1
        ? availability.allow
        : undefined,
    },
  );
  return slots.some((s) => Date.parse(s.start) === startMs);
}

/** #4820 (Q6): a start the slot list itself would offer: a weekday, inside the hours, on the grid. */
export function onOfferedGrid(
  startMs: number,
  profile: SchedulerProfile,
): boolean {
  if (startMs % 60_000 !== 0) return false;
  const tz = profile.timeZone;
  const { wd } = tzYmd(new Date(startMs), tz);
  if (!(profile.weekdays ?? [1, 2, 3, 4, 5]).includes(wd)) return false;
  const m = localMinuteOf(startMs, tz);
  const dur = profile.durationMinutes;
  return m >= profile.startMinute && m + dur <= profile.endMinute &&
    (m - profile.startMinute) % dur === 0;
}

function localMinuteOf(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const mi = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return (h % 24) * 60 + mi;
}

export function computeFreeSlots(
  busy: Busy[],
  now: number,
  profile?: SchedulerProfile,
  bookerTimeZone?: string | null,
  // #4743: booked minutes per scheduler day ("YYYY-MM-DD" in the profile's
  // zone). A day whose booked minutes plus one more call pass the profile's
  // daily cap offers no slots; offered slots never add to the count.
  bookedByDay?: BookedByDay | null,
  // #4820: the times limit (1,200 for the legacy shape) and an extra rule a
  // time must pass (calls at the same time, a free teammate).
  options: {
    maxSlots?: number;
    allow?: (startMs: number, endMs: number) => boolean;
  } = {},
): { start: string; end: string }[] {
  const maxSlots = options.maxSlots ?? MAX_SLOTS;
  const allow = options.allow;
  const slots: { start: string; end: string }[] = [];
  const tz = profile?.timeZone ?? TZ;
  const slotMinutes = profile?.durationMinutes ?? SLOT_MIN;
  const startMinute = profile?.startMinute ?? WORK_START_MIN;
  const endMinute = profile?.endMinute ?? WORK_END_MIN;
  const lookahead = profile?.lookaheadDays ?? LOOKAHEAD_DAYS;
  const maxDays = profile?.maxOpenDays ?? MAX_DAYS;
  const weekdays = new Set(profile?.weekdays ?? [1, 2, 3, 4, 5]);
  // #4238: the booker's own window (in their zone, else the scheduler's).
  const bookerWindow = profile?.bookerWindow ?? null;
  const bookerTz = bookerTimeZone || tz;
  const earliest = now +
    (profile?.minNoticeMinutes ?? MIN_NOTICE_MS / 60_000) * 60_000;
  // Cap by DISTINCT open days, not a flat slot count: a flat cap fills up on the
  // first free day (15h × 20-min ≈ 44 slots) and hides the rest of the month.
  let openDays = 0;
  for (let dayOffset = 0; dayOffset <= lookahead; dayOffset++) {
    const dayInstant = new Date(now + dayOffset * 24 * 60 * 60 * 1000);
    const { y, mo, d, wd } = tzYmd(dayInstant, tz);
    if (!weekdays.has(wd)) continue;
    // #4743: a full day is skipped whole and never uses up maxOpenDays.
    if (
      dayIsFull(
        bookedByDay,
        capDayKeyOf(y, mo, d),
        slotMinutes,
        profile?.dailyCapMinutes,
      )
    ) continue;
    let dayHasSlot = false;
    for (let m = startMinute; m + slotMinutes <= endMinute; m += slotMinutes) {
      const startMs = wallToUtc(y, mo, d, Math.floor(m / 60), m % 60, tz);
      const endMs = startMs + slotMinutes * 60 * 1000;
      if (startMs < earliest) continue;
      if (!insideBookerWindow(startMs, slotMinutes, bookerWindow, bookerTz)) {
        continue;
      }
      const busyNow = busy.some((b) => startMs < b.end && endMs > b.start);
      if (busyNow) continue;
      if (allow && !allow(startMs, endMs)) continue;
      if (!dayHasSlot) {
        if (openDays >= maxDays) return slots;
        openDays++;
        dayHasSlot = true;
      }
      slots.push({
        start: new Date(startMs).toISOString(),
        end: new Date(endMs).toISOString(),
      });
      if (slots.length >= maxSlots) return slots;
    }
  }
  return slots;
}

// ── Confirmation + notification emails (Resend, best-effort) ──────────────────
// Full local-time label, e.g. "Friday, July 24 at 9:00 AM EDT".
// #4820 (Q3, Seth: yes): a call in a later calendar year (in that zone) also
// names the year, "Monday, February 8, 2027 at 10:00 AM EST", so a booking
// months ahead never reads ambiguously. A call this year is unchanged.
export function formatLocal(
  ms: number,
  timeZone: string = TZ,
  nowMs: number = Date.now(),
): string {
  const yearOf = (t: number) =>
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(
      new Date(t),
    );
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(yearOf(ms) !== yearOf(nowMs) ? { year: "numeric" as const } : {}),
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(ms));
}

const { BRAND_ORANGE_BUTTON, BRAND_INK, BRAND_MUTED, BRAND_BORDER } =
  SHELL_TOKENS;

// #4339 calendar sync — the send itself is shared with growth-tools-calendar-sync.
async function sendResend(input: GrowthToolsEmail): Promise<boolean> {
  return await sendGrowthToolsEmail(input, {
    apiKey: Deno.env.get("RESEND_API_KEY") ?? "",
    logTag: "growth-tools-book",
  });
}

// Fire both emails. Never throws — a mail failure must not fail the booking
// (the Google Calendar invite has already gone out via sendUpdates=all).
export async function sendBookingEmails(input: {
  startMs: number;
  name: string;
  email: string;
  venue: string;
  reportUrl: string;
  source: string;
  context: BookingContext;
  timeZone: string | null;
  meetUrl: string | null;
  eventUrl: string | null;
  scheduler?: Pick<SchedulerProfile, "timeZone" | "notifyTo" | "notifyExtra">;
  /** #4820: the guests invited (listed to the booker and the team, never emailed by Mingla). */
  guests?: readonly string[];
  /** #4820 round-robin: the name of the teammate taking the call, when one was picked. */
  teammateName?: string | null;
}): Promise<void> {
  const guests = input.guests ?? [];
  const schedulerTimeZone = input.scheduler?.timeZone ?? TZ;
  const when = formatLocal(input.startMs, schedulerTimeZone);
  const host = input.context.audience === "host";
  const callLabel = AUDIENCE_CALL_LABELS[input.context.audience];
  const logo = minglaLogoUrl();
  const shell = (bodyHtml: string, preheader: string) =>
    renderShell({
      preheader,
      bodyHtml,
      supportEmail: Deno.env.get("SUPPORT_EMAIL") ?? REPLY_TO,
      logoUrl: logo,
      footerAddress: resolveRuntimeString(
        "mingla_footer_address",
        "MINGLA_FOOTER_ADDRESS",
      ) ??
        "Mingla, hello@usemingla.com",
    });
  // 1) Confirmation to the booker: the audience's bar with the app button only (#4452 SC-86).
  const booker = renderBookingConfirmation({
    when,
    meetUrl: input.meetUrl,
    audience: input.context.audience,
    supportEmail: Deno.env.get("SUPPORT_EMAIL") ?? REPLY_TO,
    logoUrl: logo,
    footerAddress:
      resolveRuntimeString("mingla_footer_address", "MINGLA_FOOTER_ADDRESS") ??
        "Mingla, hello@usemingla.com",
    guests,
  });

  // 2) Notification to Seth — reply-to is the lead so a reply reaches them.
  // #4339 §6 — their social (a working profile link) and website come FIRST, so
  // the team can open them before the call.
  const social = input.context.social;
  const socialLabel = social ? SOCIAL_LABELS[social.platform] : "Social";
  // #4339 calls: the second link is the website (Host) or their best work
  // (Creator); a Local has only the social.
  const second = input.context.audience === "host"
    ? { url: input.context.website, label: "Website", none: "No website given" }
    : input.context.audience === "creator"
    ? {
      url: input.context.workUrl,
      label: "Best work",
      none: "No work link given",
    }
    : null;
  const contextLinks = [
    social
      ? `<a href="${
        escapeHtml(social.url)
      }" style="color:${BRAND_ORANGE_BUTTON};font-weight:600;">${
        escapeHtml(socialLabel)
      }: ${escapeHtml(social.display)}</a>`
      : "No social given",
    second === null
      ? ""
      : second.url
      ? `<a href="${
        escapeHtml(second.url)
      }" style="color:${BRAND_ORANGE_BUTTON};font-weight:600;">${second.label}: ${
        escapeHtml(second.url)
      }</a>`
      : `<span style="color:${BRAND_MUTED};">${second.none}</span>`,
  ].filter(Boolean).join(" &nbsp;·&nbsp; ");
  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:${BRAND_MUTED};">${label}</td><td style="color:${BRAND_INK};font-weight:600;">${
      escapeHtml(value)
    }</td></tr>`;
  const theirTime = input.timeZone && input.timeZone !== schedulerTimeZone
    ? formatLocal(input.startMs, input.timeZone)
    : "";
  // The audience's own facts, as rows (Host: what they run).
  const facts: Array<[string, string]> = input.context.audience === "creator"
    ? [["City", input.context.city], [
      "Makes",
      CREATOR_MAKES_LABELS[input.context.makes],
    ]]
    : input.context.audience === "local"
    ? [["City", input.context.city], [
      "First place",
      input.context.firstPlace ?? "none given",
    ]]
    : [["Runs", ICP_LABELS[input.context.icp]]];
  const rows = [
    host ? "" : row("Call", callLabel),
    `<tr><td style="padding:4px 12px 4px 0;color:${BRAND_MUTED};">When</td><td style="color:${BRAND_INK};font-weight:600;">${
      escapeHtml(when)
    }</td></tr>`,
    theirTime ? row("Their time", theirTime) : "",
    `<tr><td style="padding:4px 12px 4px 0;color:${BRAND_MUTED};">Who</td><td style="color:${BRAND_INK};font-weight:600;">${
      escapeHtml(input.name)
    } &lt;${escapeHtml(input.email)}&gt;</td></tr>`,
    guests.length ? row("Guests", guests.join(", ")) : "",
    input.teammateName ? row("Taking the call", input.teammateName) : "",
    input.venue
      ? `<tr><td style="padding:4px 12px 4px 0;color:${BRAND_MUTED};">Venue</td><td style="color:${BRAND_INK};font-weight:600;">${
        escapeHtml(input.venue)
      }</td></tr>`
      : "",
    ...facts.map(([label, value]) => row(label, value)),
    // #3601 — unconditional, matching the calendar: the origin is never blank, so
    // a blank can never be ambiguous between "came in cold" and "we lost the tag".
    `<tr><td style="padding:4px 12px 4px 0;color:${BRAND_MUTED};">Came from</td><td style="color:${BRAND_INK};font-weight:600;">${
      escapeHtml(originLabel(input.source))
    }</td></tr>`,
  ].filter(Boolean).join("");
  const links = [
    input.meetUrl ? `${emailButton(input.meetUrl, "Join the Meet")} ` : "",
    input.reportUrl
      ? `<a href="${
        escapeHtml(input.reportUrl)
      }" style="color:${BRAND_ORANGE_BUTTON};font-weight:600;">Their report</a>`
      : "",
  ].join(" ");
  const ownerBody = `
    <h1 style="margin:0 0 12px;color:${BRAND_INK};font-size:22px;">${
    host ? "New call booked" : `New ${callLabel} booked`
  } 📅</h1>
    <p style="margin:0 0 14px;font-size:15px;">${contextLinks}</p>
    <table role="presentation" style="border-collapse:collapse;font-size:15px;border-top:1px solid ${BRAND_BORDER};border-bottom:1px solid ${BRAND_BORDER};padding:8px 0;">${rows}</table>
    <p style="margin:18px 0 0;">${links}</p>`;
  const ownerText =
    (host
      ? `New Mingla call booked.\n\n`
      : `New Mingla ${callLabel} booked.\n\n`) +
    (social ? `Social: ${social.url} (${socialLabel})\n` : "Social: none given\n") +
    (second === null
      ? ""
      : `${second.label}: ${second.url ?? "none given"}\n`) +
    `\n` +
    `When: ${when}` + (theirTime ? `\nTheir time: ${theirTime}` : "") +
    `\nWho: ${input.name} <${input.email}>` +
    (guests.length ? `\nGuests: ${guests.join(", ")}` : "") +
    (input.teammateName ? `\nTaking the call: ${input.teammateName}` : "") +
    (input.venue ? `\nVenue: ${input.venue}` : "") +
    facts.map(([label, value]) => `\n${label}: ${value}`).join("") +
    `\nCame from: ${originLabel(input.source)}` +
    (input.meetUrl ? `\nMeet: ${input.meetUrl}` : "") +
    (input.reportUrl ? `\nReport: ${input.reportUrl}` : "");

  const results = await Promise.allSettled([
    sendResend({
      to: [input.email],
      subject: "You’re booked — your Mingla call",
      html: booker.html,
      text: booker.text,
      replyTo: REPLY_TO,
    }),
    sendResend({
      to: buildNotifyRecipients(
        input.scheduler?.notifyTo ?? NOTIFY_TO,
        input.scheduler?.notifyExtra ?? [],
      ),
      // #4339 calls: the subject names a Creator or Local call; Host is unchanged.
      subject: host
        ? `New Mingla call — ${input.venue || input.name} (${when})`
        : `New Mingla call — ${callLabel}: ${input.name} (${when})`,
      html: shell(ownerBody, `${input.name} booked a call`),
      text: ownerText,
      replyTo: input.email, // reply lands on the lead
    }),
  ]);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error(
        "[growth-tools-book] booking email threw",
        String(r.reason),
      );
    }
  }
}

// ── Handlers ─────────────────────────────────────────────────────────────────
async function handleSlots(
  token: string,
  profile: SchedulerProfile,
  bookerTimeZone: string | null = null,
  shape: unknown = undefined,
): Promise<Response> {
  const now = Date.now();
  // #4820: the compact shape covers the whole window; a request without
  // `shape` keeps today's answer and horizon (at most 45 days, 1,200 times).
  const compact = shape === "compact";
  const horizonDays = compact
    ? profile.lookaheadDays
    : Math.min(profile.lookaheadDays, LEGACY_LOOKAHEAD_DAYS);
  const timeMaxMs = now + (horizonDays + 1) * DAY_MS;
  const availability = await readAvailability(token, profile, now, timeMaxMs);
  if (availability === null) {
    return json({ error: "calendar_unavailable" }, 502);
  }
  // #4743: each day's booked minutes, only when the profile has a cap. A
  // failed read shows every slot (handleBook still enforces the cap).
  const bookedByDay = typeof profile.dailyCapMinutes === "number"
    ? await fetchBookedByDay(profile.key, now, timeMaxMs, capConfig())
    : null;
  const slots = computeFreeSlots(
    availability.sharedBusy,
    now,
    { ...profile, lookaheadDays: horizonDays },
    bookerTimeZone,
    bookedByDay,
    {
      maxSlots: compact ? COMPACT_MAX_SLOTS : MAX_SLOTS,
      allow: availability.hasTeam || availability.effective > 1
        ? availability.allow
        : undefined,
    },
  );
  if (compact) {
    return json({
      tz: profile.timeZone,
      duration_minutes: profile.durationMinutes,
      // #4820 rework (P2-1): the true last instant a time can start, so a
      // booker east of the scheduler's zone never sees an offered time on a
      // day after horizon_end's local date.
      horizon_end: new Date(lastOfferableStart(now, profile, horizonDays))
        .toISOString(),
      starts: slots.map((slot) => Math.round(Date.parse(slot.start) / 1000)),
      truncated: slots.length >= COMPACT_MAX_SLOTS,
    });
  }
  return json({
    slots,
    tz: profile.timeZone,
    duration_minutes: profile.durationMinutes,
  });
}

/**
 * #4820 rework (P2-1): the last instant the slot list can offer a start: the
 * last call of the scheduler's own last day in the window (the day
 * computeFreeSlots scans last, now + horizonDays in the scheduler's zone).
 */
export function lastOfferableStart(
  now: number,
  profile: SchedulerProfile,
  horizonDays: number,
): number {
  const { y, mo, d } = tzYmd(
    new Date(now + horizonDays * DAY_MS),
    profile.timeZone,
  );
  const m = profile.endMinute - profile.durationMinutes;
  return wallToUtc(y, mo, d, Math.floor(m / 60), m % 60, profile.timeZone);
}

/**
 * #4820 rework: one inbox, however it is written. Lower-case, a "+tag" in the
 * local part dropped and trailing dots on the domain removed, so
 * ada+1@x.com and ADA@x.com. count as one address. Only for counting and the
 * team check: the invite still goes to the address the booker typed.
 */
export function guestCountKey(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  const local = e.slice(0, at).replace(/\+.*$/, "");
  const domain = e.slice(at + 1).replace(/\.+$/, "");
  return `${local}@${domain}`;
}

/**
 * #4820 O-3: a guest address already on 2 or more upcoming booked calls is
 * refused (the public form must not spam one inbox with Mingla invites).
 * One service-role read; any failure lets the booking through (fail open,
 * like the daily cap). Never logs an address.
 */
async function guestsOverused(guests: readonly string[]): Promise<boolean> {
  if (guests.length === 0) return false;
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!base || !key) return false;
  // #4820 rework: every upcoming booked or moved call with guests (a handful),
  // counted here by guestCountKey, so +tags and case cannot dodge the limit.
  const params = new URLSearchParams({
    select: "guest_emails",
    status: "in.(booked,moved)",
    call_at: `gt.${new Date().toISOString()}`,
    guest_emails: "neq.{}",
    limit: "5000",
  });
  try {
    const res = await fetch(`${base}/rest/v1/book_call_leads?${params}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      console.error("[growth-tools-book] GUEST CHECK FAILED", res.status);
      return false;
    }
    const rows = await res.json().catch(() => null) as unknown;
    if (!Array.isArray(rows)) return false;
    const counts = new Map<string, number>();
    for (const r of rows) {
      const list = (r as { guest_emails?: unknown }).guest_emails;
      if (!Array.isArray(list)) continue;
      const seen = new Set(
        list.filter((g): g is string => typeof g === "string").map(
          guestCountKey,
        ),
      );
      for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return guests.some((g) => (counts.get(guestCountKey(g)) ?? 0) >= 2);
  } catch {
    console.error("[growth-tools-book] GUEST CHECK FAILED");
    return false;
  }
}

/**
 * #4820: reserve the time (and pick a teammate) under the database's lock.
 *   - "held": saved; `teammate` is the pick (null without teammates);
 *   - "refused": the time is full or no candidate is left (409 slot_taken);
 *   - "error": no answer (or the function is not there yet): the booking goes
 *     ahead unassigned and without a hold, as before #4820 (fail open).
 */
async function reserveSlot(
  profile: SchedulerProfile,
  startMs: number,
  endMs: number,
  candidates: readonly string[],
  holdId: string,
): Promise<
  | { result: "held"; teammate: string | null; teammateName: string | null }
  | { result: "refused" }
  | { result: "error" }
> {
  const { ok, data } = await serviceRpc("booking_reserve_slot", {
    p_scheduler_key: profile.key,
    p_start: new Date(startMs).toISOString(),
    p_end: new Date(endMs).toISOString(),
    p_candidates: candidates,
    p_hold_id: holdId,
  }, GOOGLE_TIMEOUT_MS);
  const answer = ok && data && typeof data === "object" && !Array.isArray(data)
    ? data as { ok?: unknown; teammate?: unknown; teammate_name?: unknown }
    : null;
  if (answer?.ok === true) {
    return {
      result: "held",
      teammate: typeof answer.teammate === "string" ? answer.teammate : null,
      teammateName: typeof answer.teammate_name === "string"
        ? answer.teammate_name
        : null,
    };
  }
  if (answer?.ok === false) return { result: "refused" };
  console.error(
    "[growth-tools-book] SLOT RESERVE FAILED for scheduler",
    profile.key,
    "(booking goes ahead unassigned)",
  );
  return { result: "error" };
}

async function handleBook(
  token: string,
  body: Record<string, unknown>,
  req: Request,
  profile: SchedulerProfile,
  handoff: {
    token: string;
    claimId: string;
    conferenceRequestId: string;
    eventExists: boolean;
  } | null = null,
  handoffConfig: SchedulerConfig = {},
  staff: StaffBooking | null = null,
): Promise<Response> {
  // #4743: the day's cap hold, from the cap check until the Google event
  // exists. Released on every path that ends before the event (failBeforeEvent
  // and the finally below). Once the event exists the request never releases
  // a saved hold: the booking row carries its id (cap_hold_id) and the insert
  // trigger deletes it in the same transaction; with no row, it expires in 10
  // minutes, so the event still counts toward its day meanwhile. A hold whose
  // answer was lost ("unknown") may or may not exist, so the row cannot name
  // it (the column may not exist yet either); it is released once the row is
  // written, so the call is not counted twice for 10 minutes.
  let holdId: string | null = null;
  let holdSaved = false;
  // #4820: the slot hold (and teammate) from booking_reserve_slot, released
  // the same way as the cap hold until the event exists.
  let slotHoldId: string | null = null;
  const releaseHold = async (): Promise<void> => {
    if (slotHoldId) {
      const id = slotHoldId;
      slotHoldId = null;
      const { ok, status } = await serviceRpc("booking_slot_release", {
        p_hold_id: id,
      });
      if (!ok && status !== 404) {
        console.error("[growth-tools-book] SLOT RELEASE FAILED for hold", id);
      }
    }
    if (!holdId) return;
    const id = holdId;
    holdId = null;
    await releaseDayCapacity(id, capConfig());
  };
  const failBeforeEvent = async (response: Response): Promise<Response> => {
    await releaseHold();
    if (handoff && !handoff.eventExists) {
      await releaseBookingHandoff(
        handoff.token,
        handoff.claimId,
        handoffConfig,
      );
    }
    return response;
  };
  const start = typeof body.start === "string" ? body.start : "";
  // #3601 — sanitizeLine at PARSE TIME, so the event `summary` (which interpolates
  // `venue`) is protected by the same pass as the description, without its format
  // changing. Control characters become a space; non-strings become "".
  const name = sanitizeLine(body.name, 120);
  const email = typeof body.email === "string"
    ? body.email.trim().toLowerCase()
    : "";
  // #4339 calls: venue and report_url belong to Host calls only.
  const hostOnly = body.audience === undefined || body.audience === null ||
    body.audience === "" || body.audience === "host";
  const venue = hostOnly ? sanitizeLine(body.venue, 120) : "";
  const reportUrl = hostOnly ? sanitizeLine(body.report_url, 500) : "";
  // #4571 W4: the host card's scheduler token (`for`), when the page sent a UUID.
  const scheduleToken = hostOnly ? parseScheduleToken(body.for) : null;
  // Optional, and never trusted from the client: the page's own 40-char cap is
  // re-applied server-side. An absent `source` renders the shared-link origin.
  // #4847 S4b: a staff booking's source is always "staff" (no ad event is ever sent for it).
  const source = staff ? "staff" : sanitizeLine(body.source, 40);
  const startMs = Date.parse(start);
  if (
    !Number.isFinite(startMs) || name.length < 2 || !EMAIL_RE.test(email) ||
    email.length > 254
  ) {
    return await failBeforeEvent(json({ error: "validation" }, 400));
  }
  // #4339 §6 — what they run and their main social are required; website is
  // optional but must be a real address when given.
  // #4847 S4b: a flow booking (its response id names a flow response) may leave the social out, and the
  // host type's "Books as" fills a missing booking host type; a staff booking may leave the social out too.
  let socialOptional = staff !== null;
  let contextBody = body;
  if (
    !staff && hostOnly && typeof body.form_submission_id === "string" &&
    UUID_RE.test(body.form_submission_id)
  ) {
    const carry = await serviceRpc("flows_booking_carry", {
      p_submission: body.form_submission_id,
    });
    const c = carry.ok && carry.data && typeof carry.data === "object"
      ? carry.data as { is_flow?: unknown; books_as?: unknown }
      : null;
    if (c?.is_flow === true) {
      socialOptional = true;
      if (parseIcp(body.icp) === null && parseIcp(c.books_as) !== null) {
        contextBody = { ...body, icp: c.books_as };
      }
    }
  }
  const parsedContext = parseBookingContext(contextBody, { socialOptional });
  if (!parsedContext.ok) {
    return await failBeforeEvent(
      json({ error: "validation", field: parsedContext.field }, 400),
    );
  }
  const context = parsedContext.context;
  if (context.audience !== profile.audience) {
    return await failBeforeEvent(
      json({ error: "validation", field: "audience" }, 400),
    );
  }
  // #4452 §4.6: phone (required for Creators and Locals), UTM, click source, form link, consent.
  const parsedExtras = parseBookingExtras(body, context.audience, {
    phoneOptional: staff !== null,
  });
  if (!parsedExtras.ok) {
    return await failBeforeEvent(
      json({ error: "validation", field: parsedExtras.field }, 400),
    );
  }
  const extras = parsedExtras.extras;
  // #4820 guests (G-1 to G-6): parsed with the other fields, before any
  // Google call, cap hold or slot hold. Never logged.
  const parsedGuests = parseBookingGuests(body.guest_emails, email);
  if (!parsedGuests.ok) {
    return await failBeforeEvent(
      json({ error: "validation", field: "guests" }, 400),
    );
  }
  const guests = parsedGuests.guests;
  const timeZone = parseTimeZone(body.time_zone);
  // Slot must be in the future (min notice) and land on a valid grid boundary.
  if (startMs < Date.now() + profile.minNoticeMinutes * 60_000) {
    return await failBeforeEvent(json({ error: "validation" }, 400));
  }
  // #4820 (Q6, Seth: yes): only a start the slot list would offer: one of the
  // scheduler's weekdays, inside its hours, on its call-length grid.
  if (!onOfferedGrid(startMs, profile)) {
    return await failBeforeEvent(
      json({ error: "validation", field: "start" }, 400),
    );
  }
  // #4238: the same booker window and horizon the slot list uses, so a crafted
  // request cannot book outside them.
  if (
    !insideBookerWindow(
      startMs,
      profile.durationMinutes,
      profile.bookerWindow ?? null,
      timeZone || profile.timeZone,
    ) || !withinLookahead(startMs, Date.now(), profile.lookaheadDays)
  ) {
    return await failBeforeEvent(
      json({ error: "validation", field: "start" }, 400),
    );
  }
  const endMs = startMs + profile.durationMinutes * 60 * 1000;

  // #4820 O-3: a guest already on 2 or more upcoming calls is refused, with
  // no detail about which one (fail open on a read failure).
  if (await guestsOverused(guests)) {
    return await failBeforeEvent(
      json({ error: "validation", field: "guests" }, 400),
    );
  }

  // Re-verify the slot is still free (avoid a double-book race). #4820: the
  // same calendars and rules as the slot list (teammates, calls at the same
  // time), so the list and the booking cannot disagree.
  const availability = await readAvailability(token, profile, startMs, endMs);
  if (availability === null) {
    return await failBeforeEvent(
      json({ error: "calendar_unavailable" }, 502),
    );
  }
  if (
    availability.sharedBusy.some((b) => startMs < b.end && endMs > b.start) ||
    !availability.allow(startMs, endMs)
  ) {
    return await failBeforeEvent(json({ error: "slot_taken" }, 409));
  }
  const candidates = availability.hasTeam
    ? availability.candidates(startMs, endMs)
    : [];
  // #4820 rework: the slot list stops after max_open_days open days, so the
  // booking does too.
  if (
    !(await withinOpenDays(
      token,
      profile,
      startMs,
      timeZone || profile.timeZone,
    ))
  ) {
    return await failBeforeEvent(
      json({ error: "validation", field: "start" }, 400),
    );
  }

  // #4743: hold this call's minutes on its day, or refuse a full day. Only an
  // explicit refusal stops the booking; any failure books (fail open).
  if (typeof profile.dailyCapMinutes === "number") {
    const id = crypto.randomUUID();
    const hold = await holdDayCapacity(profile.key, startMs, id, capConfig());
    if (hold === "full") {
      return await failBeforeEvent(json({ error: "daily_cap_reached" }, 409));
    }
    if (hold === "held" || hold === "unknown") holdId = id;
    holdSaved = hold === "held";
  }
  // #4820: hold the time and pick the teammate atomically. The database
  // re-reads the settings and refuses a full time; it never trusts this list.
  let teammate: string | null = null;
  let teammateName: string | null = null;
  let slotHoldSaved: string | null = null;
  {
    const id = crypto.randomUUID();
    const reserved = await reserveSlot(profile, startMs, endMs, candidates, id);
    if (reserved.result === "refused") {
      return await failBeforeEvent(json({ error: "slot_taken" }, 409));
    }
    if (reserved.result === "held") {
      slotHoldId = id;
      slotHoldSaved = id;
      teammate = reserved.teammate;
      teammateName = reserved.teammateName;
    }
  }
  try {
    return await createBookedEvent();
  } finally {
    await releaseHold();
  }

  async function createBookedEvent(): Promise<Response> {
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${
        encodeURIComponent(profile.calendarId)
      }/events?conferenceDataVersion=1&sendUpdates=all`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          summary: buildEventSummary(context, name, venue),
          // #4847 S2: only name, business, the call link and the Admin link (never an answer as free text).
          description: buildInviteDescription({
            name,
            venue,
            adminUrl: adminBookingUrl(context.audience, extras.formSubmissionId ?? null),
          }),
          extendedProperties: {
            private: {
              ...buildPrivateProperties(context, source),
              mingla_scheduler_key: profile.key,
            },
          },
          start: { dateTime: new Date(startMs).toISOString() },
          end: { dateTime: new Date(endMs).toISOString() },
          attendees: buildAttendees(email, name, guests, teammate),
          // #4820: guests cannot invite others onto Mingla's call.
          ...(guests.length ? { guestsCanInviteOthers: false } : {}),
          conferenceData: {
            createRequest: {
              requestId: handoff?.conferenceRequestId ?? crypto.randomUUID(),
              conferenceSolutionKey: { type: "hangoutsMeet" },
            },
          },
          reminders: { useDefault: true },
        }),
      },
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      if (guests.length) {
        // #4820: Google echoes addresses, so only the status and reason are logged.
        let reason = "";
        try {
          reason = String(
            (JSON.parse(detail) as {
              error?: { errors?: { reason?: string }[] };
            })
              ?.error?.errors?.[0]?.reason ?? "",
          );
        } catch { /* not JSON */ }
        console.error(
          "[growth-tools-book] events.insert failed",
          res.status,
          reason,
        );
      } else {
        console.error(
          "[growth-tools-book] events.insert failed",
          res.status,
          detail.slice(0, 200),
        );
      }
      if (res.status === 409) {
        return await failBeforeEvent(json({ error: "slot_taken" }, 409));
      }
      // #4820 G-8: Google refused an attendee; no event exists, the slot is
      // still free, and the booker can fix or remove the address.
      if (res.status === 400 && guests.length) {
        return await failBeforeEvent(
          json({ error: "validation", field: "guests" }, 400),
        );
      }
      return await failBeforeEvent(
        json({ error: "calendar_unavailable" }, 502),
      );
    }
    if (handoff) handoff.eventExists = true;
    // #4743: the event exists, so the hold is no longer this request's to drop
    // before the booking row is written.
    const capHoldId = holdSaved ? holdId : null;
    const unsureHoldId = holdSaved ? null : holdId;
    holdId = null;
    // #4820: the slot hold now belongs to the booking row (or expires).
    slotHoldId = null;
    const ev = await res.json() as {
      id?: string;
      htmlLink?: string;
      hangoutLink?: string;
      conferenceData?: { entryPoints?: { uri?: string }[] };
    };
    const meet = ev.hangoutLink ??
      ev.conferenceData?.entryPoints?.find((e) => e.uri)?.uri ?? null;

    // #4339 round A — the booking becomes an Inbound lead in Mingla Admin. Awaited
    // so the write completes before the isolate is frozen; it never fails the
    // booking (recordBookingLead never throws and logs every failure loudly).
    const leadConfig = {
      supabaseUrl: Deno.env.get("SUPABASE_URL"),
      serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    };
    // #4452 §4.6 A: a booking from a form links to it only with the same email within 7 days.
    const formLink = await resolveFormLink(
      extras.formSubmissionId,
      email,
      leadConfig,
    );
    const leadRow = buildBookingLead({
      eventId: ev.id ?? null,
      startMs,
      name,
      email,
      venue,
      source,
      context,
      timeZone,
      meetUrl: meet,
      eventUrl: ev.htmlLink ?? null,
      extras,
      formSubmissionId: formLink?.id ?? null,
      qualifyAnswers: parseQualifyAnswers(body.qualify_answers),
      schedulerKey: profile.key,
      capHoldId,
      guestEmails: guests,
      assignedTo: teammate,
      slotHoldId: slotHoldSaved,
    });
    const leadWrite = await recordBookingLead(leadRow, leadConfig);
    // #4743: the row now counts the call, so a hold of unknown state can go.
    if (unsureHoldId && leadWrite === "written") {
      await releaseDayCapacity(unsureHoldId, capConfig());
    }
    const anyHold = capHoldId ?? unsureHoldId;
    if (anyHold && leadWrite !== "written") {
      console.error(
        "[growth-tools-book] DAILY CAP: no booking row for this call; hold",
        anyHold,
        "expires in 10 minutes, then the call stops counting toward its day",
      );
    }
    if (handoff && leadWrite === "written") {
      await markBookingHandoffUsed(handoff.token, leadConfig);
    }
    // #4571 W4: a booking from a host card's own link links itself to that card.
    // Awaited, never fails the booking; the booker is never told either way.
    if (scheduleToken && leadWrite === "written") {
      await linkDemoFromToken(leadRow.booking_key, scheduleToken, leadConfig);
    }
    if (
      leadWrite === "written" &&
      !(await startBookingLifecycle(leadRow.booking_key, leadConfig))
    ) {
      console.error(
        "[growth-tools-book] BOOKING LIFECYCLE FAILED for booking",
        leadRow.booking_key,
      );
    }

    // #4452 §4.6 (was #4238 W3-3 host-only): every audience's booking is a
    // labelled Lead (unless the form already fired it) and a call_booked goal.
    // The ad context is read for every audience now. Never fails the booking.
    // #4847 S4b: a staff booking never sends an ad event (no Lead, no Schedule): it was not an ad visit.
    const ad = parseHostAdContext(body.ad, req);
    const conversions = leadWrite === "written" && !staff
      ? await recordBookingConversions(
        leadRow.booking_key,
        context.audience,
        ad,
        formLink,
        leadConfig,
      )
      : { leadEventId: null, goalEventId: null };
    const leadEventId = conversions.leadEventId;
    // #4847 S4b: a staff booking links itself to the card with the staff member's own session
    // (CRM role checked again in SQL), which moves the card to Demo booked on the linked-demo proof.
    const staffLink = staff && leadWrite === "written"
      ? await userRpc(staff.bearer, "flows_staff_book_link", {
        p_record_id: staff.recordId,
        p_booking_key: leadRow.booking_key,
      })
      : null;
    if (staff && !staffLink?.ok) {
      console.error(
        "[growth-tools-book] STAFF BOOKING NOT LINKED; 1 booking",
        leadRow.booking_key,
        "waits on Needs linking",
      );
    }

    // Confirmation to the booker + notification to Seth. Best-effort and awaited
    // so the sends complete before the isolate is frozen; never fails the booking.
    await sendBookingEmails({
      startMs,
      name,
      email,
      venue,
      reportUrl,
      source,
      context,
      timeZone,
      meetUrl: meet,
      eventUrl: ev.htmlLink ?? null,
      scheduler: profile,
      guests,
      teammateName: teammate ? teammateName ?? "A teammate" : null,
    });
    return json({
      ok: true,
      event_url: ev.htmlLink ?? null,
      meet_url: meet,
      start: new Date(startMs).toISOString(),
      lead_event_id: leadEventId,
      goal_event_id: conversions.goalEventId,
      ...(staff ? { linked: staffLink?.ok === true } : {}),
      // #4820 G-9: how many guests were invited; never the addresses. The
      // teammate is never named to the booker.
      guests: guests.length,
    });
  }
}

/** #4743: the service-role REST config the cap calls use. */
function capConfig(): { supabaseUrl?: string; serviceKey?: string } {
  return {
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  };
}

/** #4847 S4b: a staff member booking a demo for a card, from Admin. */
export interface StaffBooking {
  recordId: string;
  bearer: string;
}

/** The bearer token on a request, or "" (the service key itself never counts as a person). */
function bearerOf(req: Request, serviceKey: string): string {
  const bearer = (req.headers.get("authorization") ?? "").replace(
    /^Bearer\s+/i,
    "",
  ).trim();
  return bearer && bearer !== serviceKey ? bearer : "";
}

/** The signed-in user behind a bearer token (Supabase Auth checks the JWT), or "". */
async function userIdOf(bearer: string): Promise<string> {
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!bearer || !base || !key) return "";
  try {
    const res = await fetch(`${base}/auth/v1/user`, {
      headers: { apikey: key, Authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return "";
    }
    const user = await res.json().catch(() => null) as { id?: unknown } | null;
    return typeof user?.id === "string" ? user.id : "";
  } catch {
    return "";
  }
}

/**
 * #4847 S4b: an RPC run AS the signed-in staff member (their JWT is the Authorization), so the
 * database checks their role (crm_ctx) and records them as the actor. Never the service role.
 */
async function userRpc(
  bearer: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!base || !key || !bearer) return { ok: false, status: 0, data: null };
  try {
    const res = await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, status: res.status, data: null };
    }
    return { ok: true, status: res.status, data: await res.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

/** #4847 S4b: why a staff booking was refused, in words Admin shows as they are. */
export const STAFF_BOOK_REFUSALS: Readonly<Record<string, string>> = {
  do_not_contact: "This card is Do not contact, so no demo can be booked for them.",
  no_email: "This card has no email, so the invite has nowhere to go. Add their email first.",
  not_found: "That card is no longer here.",
  not_host: "Only a Hosts card can have a demo booked for it.",
  slot_taken: "That time was just taken. Pick another time.",
};

/**
 * #4847 S4b: POST {action:"staff_book", record_id, start, time_zone?} with a staff member's Admin
 * session. The card's name, email, phone and business carry over (read by the database as that
 * staff member, never from the browser). The same slot rules, calendar event, safe invite and
 * confirmation as a public booking; the source is "staff", so no ad event fires; the booking is
 * linked to the card, which moves to Demo booked on the linked-demo proof.
 */
async function handleStaffBook(
  req: Request,
  body: Record<string, unknown>,
  config: SchedulerConfig,
): Promise<Response> {
  const serviceKey = config.serviceKey ?? "";
  const bearer = bearerOf(req, serviceKey);
  if (!bearer || !(await userIdOf(bearer))) {
    return json({ error: "unauthorized" }, 401);
  }
  const recordId = typeof body.record_id === "string" && UUID_RE.test(body.record_id)
    ? body.record_id
    : null;
  if (!recordId || typeof body.start !== "string") {
    return json({ error: "validation" }, 400);
  }
  const prep = await userRpc(bearer, "flows_staff_book_prepare", {
    p_record_id: recordId,
  });
  if (!prep.ok) {
    return prep.status === 401 || prep.status === 403
      ? json({ error: "forbidden" }, 403)
      : json({ error: "server" }, 500);
  }
  const card = prep.data && typeof prep.data === "object"
    ? prep.data as Record<string, unknown>
    : {};
  if (card.ok !== true) {
    const why = typeof card.error === "string" && card.error in STAFF_BOOK_REFUSALS
      ? card.error
      : "not_found";
    return json({ error: why, message: STAFF_BOOK_REFUSALS[why] }, 409);
  }
  const key = schedulerKey(undefined, "host");
  const loaded = await loadSchedulerProfileResult(key, config);
  if (loaded.status === "disabled") return json({ error: "booking_closed" }, 503);
  const profile = loaded.status === "ok"
    ? loaded.profile
    : legacySchedulerProfile(key, config);
  if (!profile) return json({ error: "booking_unconfigured" }, 503);
  const token = await getAccessToken();
  if (!token) return json({ error: "booking_unconfigured" }, 503);
  const bookBody: Record<string, unknown> = {
    action: "book",
    audience: "host",
    start: body.start,
    name: card.name,
    email: card.email,
    venue: card.business ?? "",
    icp: parseIcp(card.icp) ?? "other",
    ...(typeof card.phone === "string" && card.phone ? { phone: card.phone } : {}),
    ...(typeof card.social_platform === "string" && typeof card.social_handle === "string"
      ? { social_platform: card.social_platform, social_handle: card.social_handle }
      : {}),
    time_zone: body.time_zone ?? card.time_zone ?? null,
  };
  const res = await handleBook(token, bookBody, req, profile, null, config, {
    recordId,
    bearer,
  });
  if (res.status === 409) {
    return json({ error: "slot_taken", message: STAFF_BOOK_REFUSALS.slot_taken }, 409);
  }
  return res;
}

/**
 * #4820 §2.3: POST {action:"probe_calendars", scheduler_key, calendar_ids}
 * with an Admin user's JWT. The function is public (verify_jwt=false), so it
 * checks the caller itself: the user behind the bearer token must be a
 * confirmed, active owner or admin (scheduler_settings_can_edit_uid). Then one
 * freeBusy for the next 24 hours answers, by index, whether each calendar can
 * be read. It never echoes an id or a busy time. A calendar already saved on
 * that scheduler is also marked, so Admin shows its status.
 */
async function handleProbeCalendars(
  req: Request,
  body: Record<string, unknown>,
  key: string,
  config: SchedulerConfig,
): Promise<Response> {
  const base = (config.supabaseUrl ?? "").replace(/\/+$/, "");
  const serviceKey = config.serviceKey ?? "";
  const bearer = (req.headers.get("authorization") ?? "").replace(
    /^Bearer\s+/i,
    "",
  ).trim();
  if (!bearer || bearer === serviceKey || !base || !serviceKey) {
    return json({ error: "unauthorized" }, 401);
  }
  let userId = "";
  try {
    const res = await fetch(`${base}/auth/v1/user`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (res.ok) {
      const user = await res.json().catch(() => null) as
        | { id?: unknown }
        | null;
      userId = typeof user?.id === "string" ? user.id : "";
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch { /* not signed in */ }
  if (!userId) return json({ error: "unauthorized" }, 401);
  const allowed = await serviceRpc("scheduler_settings_can_edit_uid", {
    p_user_id: userId,
  });
  if (!allowed.ok || allowed.data !== true) {
    return json({ error: "forbidden" }, 403);
  }

  const raw = body.calendar_ids;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 11) {
    return json({ error: "validation", field: "calendar_ids" }, 400);
  }
  const ids: string[] = [];
  for (const item of raw) {
    let id = typeof item === "string" ? item.trim() : "";
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id)) id = id.toLowerCase();
    if (
      id.length < 3 || id.length > 300 || /\s/.test(id) ||
      [...id].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
    ) {
      return json({ error: "validation", field: "calendar_ids" }, 400);
    }
    ids.push(id);
  }
  const token = await getAccessToken();
  if (!token) return json({ error: "booking_unconfigured" }, 503);
  const now = Date.now();
  const unique = [...new Set(ids)];
  const read = await freeBusyOnce(token, now, now + DAY_MS, unique);
  if (!read) return json({ error: "calendar_unavailable" }, 502);
  // Saved teammates on this scheduler get their status recorded.
  const loaded = await loadSchedulerProfileResult(key, config);
  const saved = loaded.status === "ok" ? loaded.profile.teammates ?? [] : [];
  await Promise.all(
    saved.filter((t) => unique.includes(t.calendarId)).map((t) => {
      const reason = read.errors.get(t.calendarId);
      return serviceRpc("booking_scheduler_calendar_mark", {
        p_key: key,
        p_calendar_id: t.calendarId,
        p_readable: !reason,
        p_error: reason ?? null,
      });
    }),
  );
  return json({
    results: ids.map((id, index) => {
      const reason = read.errors.get(id);
      return { index, readable: !reason, reason: reason ?? null };
    }),
  });
}

const QUESTION_KEY = /^[a-z][a-z0-9_]{1,39}$/;
const ANSWER_KEY = /^[a-z0-9_]{1,20}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** #4847 M14: the scheduler questions' answers, bounded; anything else is dropped. */
export function parseQualifyAnswers(
  raw: unknown,
): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (
    const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 12)
  ) {
    if (QUESTION_KEY.test(k) && typeof v === "string" && ANSWER_KEY.test(v)) {
      out[k] = v;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * #4847 M14 (S19.14 to S19.17): which rubric questions to ask, then where to go.
 * The server answers a destination (this grade's scheduler, or the walkthrough
 * with a short "Talk to someone anyway" scheduler), never the grade or a score.
 */
export async function handleQualify(
  body: Record<string, unknown>,
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ ok: boolean; status: number; data: unknown }>,
): Promise<Response> {
  const icp = typeof body.booking_icp === "string" &&
      /^[a-z]{2,20}$/.test(body.booking_icp)
    ? body.booking_icp
    : null;
  if (!icp) {
    return json(
      { error: "validation", message: "Pick what you run first." },
      400,
    );
  }
  const sub = typeof body.form_submission_id === "string" &&
      UUID_RE.test(body.form_submission_id)
    ? body.form_submission_id
    : null;
  // orch-strict-grep-allow stripe-country-out-of-scope — the grading money bands'
  // country (naira or dollars), not a payments country list.
  const country = body.country === "NG" || body.country === "US"
    ? body.country
    : null;
  const res = await rpc("scheduler_qualify", {
    p_booking_icp: icp,
    p_answers: parseQualifyAnswers(body.answers) ?? {},
    p_form_submission: sub,
    p_country: country,
  });
  if (!res.ok || !res.data || typeof res.data !== "object") {
    console.error(`[growth-tools-book] qualify_failed status=${res.status}`);
    return json({ error: "qualify_unavailable" }, 503);
  }
  const d = res.data as {
    questions?: unknown;
    next?: unknown;
    answers?: unknown;
  };
  // Only the questions and the destination leave the server (never a grade or a score).
  return json({
    questions: Array.isArray(d.questions) ? d.questions : [],
    next: d.next ?? null,
    answers: d.answers ?? null,
  });
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  // #4847 M6 (S16.3): the Confirm link in a reminder email.
  if (req.method === "GET") {
    const token = new URL(req.url).searchParams.get("confirm");
    if (token !== null) {
      return await handleHostConfirm(
        token,
        (args) => serviceRpc("booking_host_confirm", args),
      );
    }
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body: Record<string, unknown>;
  try {
    const raw = await req.json();
    body = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  } catch {
    return json({ error: "validation" }, 400);
  }

  const profileConfig = {
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    defaultCalendarId: CALENDAR_ID,
  };
  const requestedKey = schedulerKey(body.scheduler_key, body.audience);
  // #4847 S4b: a staff member books a demo for a card (their own Admin session, checked server-side).
  if (body.action === "staff_book") {
    return await handleStaffBook(req, body, profileConfig);
  }
  // #4820: an owner or admin checking whether Mingla can read calendars.
  if (body.action === "probe_calendars") {
    return await handleProbeCalendars(req, body, requestedKey, profileConfig);
  }
  // #4847 M14 (S19.14 to S19.17, SC-29): the questions step before the time picker.
  if (body.action === "qualify") {
    return await handleQualify(body, (name, args) => serviceRpc(name, args));
  }
  // #4820: a switched-off scheduler is closed for slots, book and handoff; it
  // is never answered by the built-in legacy profile.
  const loaded = await loadSchedulerProfileResult(requestedKey, profileConfig);
  if (loaded.status === "disabled") {
    return json({ error: "booking_closed" }, 503);
  }
  if (body.action === "handoff") {
    const handoff = await resolveBookingHandoff(
      body.handoff_token,
      requestedKey,
      profileConfig,
    );
    if (!handoff) return json({ error: "handoff_expired" }, 410);
    return json({
      ok: true,
      scheduler: {
        key: handoff.scheduler.key,
        name: handoff.scheduler.name,
        audience: handoff.scheduler.audience,
        duration_minutes: handoff.scheduler.durationMinutes,
      },
      payload: handoff.payload,
    });
  }

  let bookingBody = body;
  let profile: SchedulerProfile | null = null;
  let activeHandoff: {
    token: string;
    claimId: string;
    conferenceRequestId: string;
    eventExists: boolean;
  } | null = null;
  if (body.action === "book" && body.handoff_token) {
    const handoff = await claimBookingHandoff(
      body.handoff_token,
      requestedKey,
      profileConfig,
    );
    if (!handoff) {
      const booked = await bookedBookingHandoff(
        body.handoff_token,
        profileConfig,
      );
      if (booked) {
        return json({
          ok: true,
          start: booked.start,
          meet_url: booked.meetUrl,
          replay: true,
          lead_event_id: null,
          goal_event_id: null,
        });
      }
      const unresolved = await resolveBookingHandoff(
        body.handoff_token,
        requestedKey,
        profileConfig,
      );
      return unresolved
        ? json({ error: "booking_in_progress" }, 409)
        : json({ error: "handoff_expired" }, 410);
    }
    bookingBody = mergeBookingHandoff(body, handoff);
    profile = handoff.scheduler;
    activeHandoff = {
      token: String(body.handoff_token),
      claimId: handoff.claimId,
      conferenceRequestId: await handoffConferenceRequestId(
        body.handoff_token,
      ),
      eventExists: false,
    };
  } else {
    // The built-in profile stands in only when the database read failed.
    profile = loaded.status === "ok"
      ? loaded.profile
      : loaded.status === "error"
      ? legacySchedulerProfile(requestedKey, profileConfig)
      : null;
  }
  if (!profile) return json({ error: "booking_unconfigured" }, 503);

  const token = await getAccessToken();
  if (!token) {
    // Keys not configured yet (Seth hasn't minted the refresh token) or refresh
    // failed. The UI hides the picker on this signal.
    if (activeHandoff) {
      await releaseBookingHandoff(
        activeHandoff.token,
        activeHandoff.claimId,
        profileConfig,
      );
    }
    return json({ error: "booking_unconfigured" }, 503);
  }

  try {
    if (body.action === "slots") {
      return await handleSlots(
        token,
        profile,
        parseTimeZone(body.time_zone),
        body.shape,
      );
    }
    if (body.action === "book") {
      return await handleBook(
        token,
        bookingBody,
        req,
        profile,
        activeHandoff,
        profileConfig,
      );
    }
    return json({ error: "validation" }, 400);
  } catch (err) {
    if (activeHandoff && !activeHandoff.eventExists) {
      await releaseBookingHandoff(
        activeHandoff.token,
        activeHandoff.claimId,
        profileConfig,
      );
    }
    console.error(
      "[growth-tools-book] unexpected error",
      err instanceof Error ? err.message : String(err),
    );
    return json({ error: "server" }, 500);
  }
}

if (import.meta.main) {
  serve(handler);
}
