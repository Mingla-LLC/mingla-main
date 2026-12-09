// #4238 wave 2 — the host demo's booker-local window. availability.booker_window
// {start_minute, end_minute} keeps every offered slot (and every accepted
// booking) inside 11:00–20:00 in the BOOKER's own zone; lookahead_days 14 caps
// the horizon; profiles without a booker window behave exactly as before.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  insideBookerWindow,
  localMinute,
  parseBookerWindow,
  withinLookahead,
} from "./bookerWindow.ts";
import type { SchedulerProfile } from "./schedulerProfile.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", "https://stub-project.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
const { computeFreeSlots, handler } = await import("./index.ts");
const { legacySchedulerProfile } = await import("./schedulerProfile.ts");

const DAY = 24 * 60 * 60 * 1000;
const BASE: SchedulerProfile = {
  key: "host-demo",
  name: "Host demo",
  audience: "host",
  calendarId: "primary",
  timeZone: "America/New_York",
  notifyTo: "seth@usemingla.com",
  durationMinutes: 20,
  weekdays: [1, 2, 3, 4, 5],
  startMinute: 300,
  endMinute: 1200,
  minNoticeMinutes: 720,
  lookaheadDays: 45,
  maxOpenDays: 31,
};
const HOST_DEMO: SchedulerProfile = {
  ...BASE,
  lookaheadDays: 14,
  bookerWindow: { startMinute: 660, endMinute: 1200 },
};
// A Monday, 09:00 UTC, in December (no DST anywhere that matters).
const NOW = Date.parse("2026-12-07T09:00:00Z");

function inZone(slots: { start: string; end: string }[], tz: string) {
  return slots.map((s) => ({
    start: localMinute(Date.parse(s.start), tz),
    end: localMinute(Date.parse(s.end), tz) || 1440,
    startMs: Date.parse(s.start),
  }));
}

Deno.test("#4238 parseBookerWindow: absent or malformed is no window", () => {
  assertEquals(parseBookerWindow({ start_minute: 660, end_minute: 1200 }), {
    startMinute: 660,
    endMinute: 1200,
  });
  for (
    const bad of [
      undefined,
      null,
      [],
      { start_minute: 660 },
      { start_minute: 1200, end_minute: 660 },
      { start_minute: -1, end_minute: 600 },
      { start_minute: 0, end_minute: 1441 },
      { start_minute: 660.5, end_minute: 1200 },
      { start_minute: "660", end_minute: 1200 },
    ]
  ) assertEquals(parseBookerWindow(bad), null);
});

Deno.test("#4238 a Lagos booker: nothing before 11:00 or ending after 20:00 Lagos, nothing beyond 14 days", () => {
  const slots = computeFreeSlots([], NOW, HOST_DEMO, "Africa/Lagos");
  assert(slots.length > 0);
  for (const s of inZone(slots, "Africa/Lagos")) {
    assert(s.start >= 660, `starts ${s.start} Lagos`);
    assert(s.start + 20 <= 1200, `ends after 20:00 Lagos (${s.start})`);
    assert(s.startMs <= NOW + 15 * DAY, "beyond the 14-day horizon");
  }
  // The scheduler window still applies: NY 05:00–20:00 is Lagos 11:00–02:00,
  // so the Lagos window is the binding one: 11:00 to 19:40 starts.
  const starts = new Set(inZone(slots, "Africa/Lagos").map((s) => s.start));
  assert(starts.has(660) && starts.has(1180) && !starts.has(1200));
  // Before: the same profile without the booker window offered late-night Lagos times.
  const before = inZone(
    computeFreeSlots([], NOW, BASE, "Africa/Lagos"),
    "Africa/Lagos",
  );
  assert(before.some((s) => s.start >= 1200 || s.start < 120));
});

Deno.test("#4238 a New York booker gets only slots inside both windows", () => {
  const slots = computeFreeSlots([], NOW, HOST_DEMO, "America/New_York");
  assert(slots.length > 0);
  for (const s of inZone(slots, "America/New_York")) {
    assert(s.start >= 660 && s.start + 20 <= 1200, `NY ${s.start}`);
    assert(s.start >= 300 && s.start + 20 <= 1200);
  }
});

Deno.test("#4238 no booker zone falls back to the scheduler zone", () => {
  const slots = computeFreeSlots([], NOW, HOST_DEMO, null);
  for (const s of inZone(slots, "America/New_York")) {
    assert(s.start >= 660 && s.start + 20 <= 1200);
  }
});

Deno.test("#4238 a profile without booker_window is unchanged by the booker's zone", () => {
  const ny = computeFreeSlots([], NOW, BASE, null);
  const lagos = computeFreeSlots([], NOW, BASE, "Africa/Lagos");
  const tokyo = computeFreeSlots([], NOW, BASE, "Asia/Tokyo");
  assertEquals(lagos, ny);
  assertEquals(tokyo, ny);
  assertEquals(
    computeFreeSlots([], NOW, { ...BASE, bookerWindow: null }, "Asia/Tokyo"),
    ny,
  );
});

Deno.test("#4238 insideBookerWindow and withinLookahead", () => {
  const w = { startMinute: 660, endMinute: 1200 };
  // 10:00 UTC = 11:00 Lagos (in), 18:40 UTC = 19:40 Lagos (in, ends 20:00), 18:50 UTC (out).
  assert(
    insideBookerWindow(
      Date.parse("2026-12-08T10:00:00Z"),
      20,
      w,
      "Africa/Lagos",
    ),
  );
  assert(
    insideBookerWindow(
      Date.parse("2026-12-08T18:40:00Z"),
      20,
      w,
      "Africa/Lagos",
    ),
  );
  assert(
    !insideBookerWindow(
      Date.parse("2026-12-08T18:50:00Z"),
      20,
      w,
      "Africa/Lagos",
    ),
  );
  assert(
    !insideBookerWindow(
      Date.parse("2026-12-08T09:40:00Z"),
      20,
      w,
      "Africa/Lagos",
    ),
  );
  assert(
    insideBookerWindow(
      Date.parse("2026-12-08T03:00:00Z"),
      20,
      null,
      "Africa/Lagos",
    ),
  );
  assert(withinLookahead(NOW + 14 * DAY, NOW, 14));
  assert(!withinLookahead(NOW + 16 * DAY, NOW, 14));
});

Deno.test("#4238 the built-in host-demo fallback matches the registry row; the others are unchanged", () => {
  const host = legacySchedulerProfile("host-demo", {})!;
  assertEquals(host.bookerWindow, { startMinute: 660, endMinute: 1200 });
  // [TEST-MOD] #4820 T7: every scheduler reads 180 days ahead, 120 open days.
  assertEquals(host.lookaheadDays, 180);
  assertEquals(host.maxOpenDays, 120);
  for (const key of ["creator-call", "local-call"]) {
    const p = legacySchedulerProfile(key, {})!;
    assertEquals(p.bookerWindow, null);
    assertEquals(p.lookaheadDays, 180);
    assertEquals(p.maxOpenDays, 120);
  }
});

// The server re-checks a booking: a crafted out-of-window time is refused
// before Google is asked about it.
function nextWeekdayUtc(hourUtc: number, minute = 0): string {
  const d = new Date(Date.now() + 3 * DAY);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setTime(d.getTime() + DAY);
  }
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}

async function book(start: string, timeZone: string, availability: unknown) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    calls.push(url);
    if (url.includes("/rest/v1/booking_scheduler_profiles")) {
      return Promise.resolve(Response.json([{
        key: "host-demo",
        name: "Host demo",
        audience: "host",
        calendar_id: "primary",
        time_zone: "America/New_York",
        notify_to: "seth@usemingla.com",
        duration_minutes: 20,
        availability,
      }]));
    }
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return Promise.resolve(Response.json({ access_token: "stub" }));
    }
    if (url.startsWith("https://www.googleapis.com/calendar/v3/freeBusy")) {
      // Busy all day: an in-window request gets past the window check and stops here.
      return Promise.resolve(Response.json({
        calendars: {
          primary: {
            busy: [{
              start: "2000-01-01T00:00:00Z",
              end: "2100-01-01T00:00:00Z",
            }],
          },
        },
      }));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;
  try {
    const res = await handler(
      new Request("https://x.supabase.co/functions/v1/growth-tools-book", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://usemingla.com",
        },
        body: JSON.stringify({
          action: "book",
          scheduler_key: "host-demo",
          start,
          time_zone: timeZone,
          name: "Ada Host",
          email: "ada@adaevents.ng",
          phone: "+2348012345678",
          icp: "events",
          social_platform: "website",
          social_handle: "https://adahall.example",
          venue: "Ada Hall",
        }),
      }),
    );
    return { status: res.status, body: await res.json(), calls };
  } finally {
    globalThis.fetch = original;
  }
}

const WINDOWED = {
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  start_minute: 0,
  end_minute: 1440,
  min_notice_minutes: 720,
  lookahead_days: 14,
  max_open_days: 31,
  booker_window: { start_minute: 660, end_minute: 1200 },
};

Deno.test("#4238 the server refuses a crafted booking outside the booker's window", async () => {
  // 22:20 Lagos (21:20 UTC) and 01:20 Lagos (00:20 UTC): the real bad bookings.
  for (const start of [nextWeekdayUtc(21, 20), nextWeekdayUtc(0, 20)]) {
    const r = await book(start, "Africa/Lagos", WINDOWED);
    assertEquals(r.status, 400, start);
    assertEquals(r.body, { error: "validation", field: "start" });
    assert(
      !r.calls.some((u) => u.includes("freeBusy")),
      "refused before Google",
    );
  }
  // Beyond 14 days is refused too.
  const far = new Date(Date.now() + 20 * DAY);
  far.setUTCHours(12, 0, 0, 0);
  const r = await book(far.toISOString(), "Africa/Lagos", WINDOWED);
  assertEquals(r.status, 400);
});

Deno.test("#4238 an in-window booking passes the window check; no booker_window keeps the old rule", async () => {
  // 12:00 Lagos (11:00 UTC) gets past the window and reaches the calendar (busy → 409).
  const ok = await book(nextWeekdayUtc(11), "Africa/Lagos", WINDOWED);
  assertEquals(ok.status, 409);
  assert(ok.calls.some((u) => u.includes("freeBusy")));
  // Without booker_window a 22:20 Lagos booking is not refused by the window (old behaviour).
  const { booker_window: _w, ...plain } = WINDOWED;
  const old = await book(nextWeekdayUtc(21, 20), "Africa/Lagos", {
    ...plain,
    lookahead_days: 45,
  });
  assertEquals(old.status, 409);
});
