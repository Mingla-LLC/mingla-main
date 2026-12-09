// #4820 — anyone can book a call months ahead (main spec §7, SC-1..SC-10).
//
// INVARIANT booking-horizon-chunked: gate fetchBusyRange + fetchBookedByDay chunking; test supabase/functions/growth-tools-book/issue_4820_booking_horizon.implementor.test.ts
//
// T1 happy path (fails on revert of the compact shape): a 180/120 profile
//    with no busy times answers more than 1,200 starts over 120 scheduler days,
//    the last at least 160 days ahead.
// T2 Google is asked in pieces of 60 days or less, back to back from now to
//    now + 181 days; a busy block only the last piece returns removes its time.
// T3 one piece failing answers 502 calendar_unavailable.
// T4 adversarial: a day 150 days out already holding 240 minutes offers no
//    time, although the database refuses any range over 93 days.
// T5 adversarial: a booking 183 days ahead is refused 400 field start with no
//    Google call; one 150 days ahead books.
// T6 legacy (no shape): today's {slots:[{start,end}]} shape, at most 1,200
//    times, one freeBusy over at most 46 days.
// T7 the built-in profile reads 180/120 for every audience.
// SC-10 the booking emails name the year only for a call in a later year.
// Q6 a crafted weekend or off-grid start is refused 400 field start.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  creatorBook,
  DAY,
  post,
  profileRow,
  weekdayAt,
  withBackend,
} from "./issue_4820_fake_backend.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", "https://stub-project.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
Deno.env.set("RESEND_API_KEY", "re_test_4820");
const { handler, formatLocal } = await import("./index.ts");
const { legacySchedulerProfile } = await import("./schedulerProfile.ts");

const freeBusyCalls = (
  calls: { url: string; body: Record<string, unknown> | null }[],
) =>
  calls.filter((c) =>
    c.url.startsWith("https://www.googleapis.com/calendar/v3/freeBusy")
  )
    .map((c) =>
      c.body as { timeMin: string; timeMax: string; items: { id: string }[] }
    );
const googleCalls = (calls: { url: string }[]) =>
  calls.filter((c) =>
    c.url.startsWith("https://www.googleapis.com/") ||
    c.url.startsWith("https://oauth2.googleapis.com/")
  );

Deno.test("#4820 T1 compact slots cover the whole 180-day window: >1,200 starts, 120 days, the last 160+ days out", async () => {
  await withBackend({}, async () => {
    const res = await handler(
      post({
        action: "slots",
        scheduler_key: "creator-call",
        shape: "compact",
      }),
    );
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.tz, "UTC");
    assertEquals(body.duration_minutes, 20);
    assertEquals(body.truncated, false);
    const starts = body.starts as number[];
    assert(
      Array.isArray(starts) && starts.length > 1200,
      `got ${starts?.length} starts`,
    );
    assert(
      starts.every((s, i) =>
        Number.isInteger(s) && (i === 0 || s > starts[i - 1])
      ),
      "ascending epoch seconds",
    );
    const days = new Set(
      starts.map((s) => new Date(s * 1000).toISOString().slice(0, 10)),
    );
    assertEquals(days.size, 120);
    assert(
      starts[starts.length - 1] * 1000 >= Date.now() + 160 * DAY,
      "the last start is 160+ days ahead",
    );
    // [TEST-MOD] #4820 rework (P2-1): horizon_end is the last call of the
    // scheduler's last day (now + 180 days in its zone), never before a start.
    assert(
      Date.parse(body.horizon_end) >= starts[starts.length - 1] * 1000 &&
        Date.parse(body.horizon_end) <= Date.now() + 181 * DAY,
      "horizon_end is the last offerable start of day 180",
    );
    assert(!("slots" in body), "the compact shape sends no slot objects");
  });
});

Deno.test("#4820 T2 freeBusy is asked in back-to-back pieces of 60 days or less; the last piece's busy block counts", async () => {
  // A busy block that only the last piece reports: every weekday 15:00-16:00 UTC from day 150.
  const lateBusy = (
    b: { timeMin: string; timeMax: string; items: { id: string }[] },
  ) => {
    const busy: { start: string; end: string }[] = [];
    if (Date.parse(b.timeMin) > Date.now() + 100 * DAY) {
      for (let t = Date.parse(b.timeMin); t < Date.parse(b.timeMax); t += DAY) {
        const d = new Date(t);
        d.setUTCHours(15, 0, 0, 0);
        if (d.getTime() >= Date.now() + 150 * DAY) {
          busy.push({
            start: d.toISOString(),
            end: new Date(d.getTime() + 3600_000).toISOString(),
          });
        }
      }
    }
    return {
      calendars: Object.fromEntries(b.items.map((i) => [i.id, { busy }])),
    };
  };
  await withBackend({ freeBusy: lateBusy }, async (calls) => {
    const before = Date.now();
    const res = await handler(
      post({
        action: "slots",
        scheduler_key: "creator-call",
        shape: "compact",
      }),
    );
    assertEquals(res.status, 200);
    const pieces = freeBusyCalls(calls).map((
      b,
    ) => [Date.parse(b.timeMin), Date.parse(b.timeMax)])
      .sort((a, b) => a[0] - b[0]);
    assert(pieces.length >= 3, `expected 3+ pieces, got ${pieces.length}`);
    for (const [a, b] of pieces) {
      assert(b - a <= 60 * DAY, "each piece is 60 days or less");
    }
    for (let i = 1; i < pieces.length; i++) {
      assertEquals(pieces[i][0], pieces[i - 1][1], "back to back");
    }
    assert(Math.abs(pieces[0][0] - before) < 60_000, "starts now");
    assert(
      Math.abs(pieces[pieces.length - 1][1] - (before + 181 * DAY)) < 60_000,
      "ends at now + 181 days",
    );
    const starts = ((await res.json()).starts as number[]).map((s) => s * 1000);
    const late = starts.filter((s) => s >= Date.now() + 151 * DAY);
    assert(late.length > 0);
    assert(
      !late.some((s) => new Date(s).getUTCHours() === 15),
      "15:00-16:00 is busy from day 150",
    );
    assert(
      starts.some((s) =>
        s < Date.now() + 140 * DAY && new Date(s).getUTCHours() === 15
      ),
      "but free earlier",
    );
  });
});

Deno.test("#4820 T3 one freeBusy piece failing answers 502 calendar_unavailable", async () => {
  const failLast = (b: { timeMin: string; items: { id: string }[] }) =>
    Date.parse(b.timeMin) > Date.now() + 100 * DAY
      ? new Response('{"error":"backendError"}', { status: 500 })
      : {
        calendars: Object.fromEntries(b.items.map((i) => [i.id, { busy: [] }])),
      };
  await withBackend({ freeBusy: failLast }, async () => {
    const res = await handler(
      post({
        action: "slots",
        scheduler_key: "creator-call",
        shape: "compact",
      }),
    );
    assertEquals(res.status, 502);
    assertEquals((await res.json()).error, "calendar_unavailable");
  });
});

Deno.test("#4820 T4 adversarial: a full day 150 days out shows no times (the cap is read in pieces of 92 days or less)", async () => {
  const fullDay = new Date(weekdayAt(150)).toISOString().slice(0, 10);
  const reads: Array<[number, number]> = [];
  const dayMinutes = (b: Record<string, unknown>) => {
    const from = Date.parse(String(b.p_from));
    const to = Date.parse(String(b.p_to));
    reads.push([from, to]);
    // Like the database: more than 93 days is refused (22023 → HTTP 400).
    if (to - from > 93 * DAY) {
      return new Response('{"code":"22023","message":"invalid_range"}', {
        status: 400,
      });
    }
    return from <= Date.parse(fullDay) && Date.parse(fullDay) < to + DAY
      ? { [fullDay]: 240 }
      : {};
  };
  const host = profileRow({
    key: "host-demo",
    name: "Host demo",
    audience: "host",
  }, { daily_cap_minutes: 240 });
  await withBackend({ profile: host, dayMinutes }, async () => {
    const res = await handler(
      post({ action: "slots", scheduler_key: "host-demo", shape: "compact" }),
    );
    assertEquals(res.status, 200);
    const starts = ((await res.json()).starts as number[]).map((s) =>
      new Date(s * 1000).toISOString().slice(0, 10)
    );
    assert(
      reads.length >= 2 && reads.every(([a, b]) => b - a <= 92 * DAY),
      "read in pieces of 92 days or less",
    );
    assert(
      !starts.includes(fullDay),
      `${fullDay} holds 240 minutes and must offer nothing`,
    );
    const nextDay = new Date(Date.parse(weekdayAt(151))).toISOString().slice(
      0,
      10,
    );
    assert(
      starts.includes(nextDay) || starts.some((d) => d > fullDay),
      "later days still offer times",
    );
  });
});

Deno.test("#4820 T5 adversarial: 183 days ahead is refused before any Google call; 150 days ahead books", async () => {
  await withBackend({}, async (calls) => {
    const far = await handler(post(creatorBook({ start: weekdayAt(183) })));
    assertEquals(far.status, 400);
    assertEquals(await far.json(), { error: "validation", field: "start" });
    assertEquals(
      googleCalls(calls).filter((c) => !c.url.includes("oauth2")).length,
      0,
      "no freeBusy, no event",
    );
  });
  await withBackend({}, async (calls) => {
    const ok = await handler(post(creatorBook({ start: weekdayAt(150) })));
    assertEquals(ok.status, 200);
    const body = await ok.json();
    assertEquals(body.ok, true);
    assertEquals(body.start, weekdayAt(150));
    assert(
      calls.some((c) =>
        c.method === "POST" && c.url.includes("/calendar/v3/calendars/")
      ),
      "the event was created",
    );
    assert(
      calls.some((c) =>
        c.method === "POST" && c.url.includes("/rest/v1/book_call_leads")
      ),
      "the lead row was written",
    );
  });
});

Deno.test("#4820 Q6 a crafted weekend, off-hours or off-grid start is refused 400 field start", async () => {
  const sat = new Date(Date.now() + 10 * DAY);
  while (sat.getUTCDay() !== 6) sat.setUTCDate(sat.getUTCDate() + 1);
  sat.setUTCHours(15, 0, 0, 0);
  for (
    const start of [
      sat.toISOString(),
      weekdayAt(10, 3, 0),
      weekdayAt(10, 15, 7),
      weekdayAt(10, 19, 50),
    ]
  ) {
    await withBackend({}, async (calls) => {
      const res = await handler(post(creatorBook({ start })));
      assertEquals(res.status, 400, start);
      assertEquals((await res.json()).field, "start");
      assertEquals(calls.filter((c) => c.url.includes("freeBusy")).length, 0);
    });
  }
});

Deno.test("#4820 T6 a request without shape keeps today's answer: slots, ≤1,200 times, one freeBusy over ≤46 days", async () => {
  await withBackend({}, async (calls) => {
    const res = await handler(
      post({ action: "slots", scheduler_key: "creator-call" }),
    );
    assertEquals(res.status, 200);
    const body = await res.json();
    assert(
      Array.isArray(body.slots) && body.slots.length > 0 &&
        body.slots.length <= 1200,
    );
    assert(
      typeof body.slots[0].start === "string" &&
        typeof body.slots[0].end === "string",
    );
    assert(!("starts" in body));
    const fb = freeBusyCalls(calls);
    assertEquals(fb.length, 1);
    assert(Date.parse(fb[0].timeMax) - Date.parse(fb[0].timeMin) <= 46 * DAY);
    assert(
      Date.parse(body.slots[body.slots.length - 1].start) <=
        Date.now() + 46 * DAY,
    );
  });
});

Deno.test("#4820 T7 the built-in profile reads 180 days and 120 open days for every audience", () => {
  for (const key of ["host-demo", "creator-call", "local-call"]) {
    const p = legacySchedulerProfile(key, {})!;
    assertEquals([p.lookaheadDays, p.maxOpenDays], [180, 120], key);
    assertEquals(p.teammates, []);
    assertEquals(p.maxConcurrentCalls, 1);
  }
});

Deno.test("#4820 SC-10 a call in a later year names the year; a call this year does not", () => {
  const now = Date.parse("2026-12-08T15:00:00Z");
  assertEquals(
    formatLocal(Date.parse("2026-12-21T15:00:00Z"), "America/New_York", now),
    "Monday, December 21 at 10:00 AM EST",
  );
  assertEquals(
    formatLocal(Date.parse("2027-02-08T15:00:00Z"), "America/New_York", now),
    "Monday, February 8, 2027 at 10:00 AM EST",
  );
  // The year is the zone's: 31 Dec 23:30 in New York is still this year there.
  assertEquals(
    formatLocal(Date.parse("2027-01-01T04:30:00Z"), "America/New_York", now),
    "Thursday, December 31 at 11:30 PM EST",
  );
});

Deno.test("#4820 SC-10 the confirmation, the team email and its subject carry the year for a booking next year", async () => {
  const next = new Date(Date.now() + 150 * DAY);
  const crossesYear = next.getUTCFullYear() !== new Date().getUTCFullYear();
  await withBackend({}, async (calls) => {
    const res = await handler(post(creatorBook({ start: weekdayAt(150) })));
    assertEquals(res.status, 200);
    const emails = calls.filter((c) =>
      c.url.startsWith("https://api.resend.com/")
    ).map((c) => JSON.stringify(c.body));
    assertEquals(emails.length, 2);
    const year = String(new Date(weekdayAt(150)).getUTCFullYear());
    for (const e of emails) {
      assertEquals(e.includes(`, ${year} at`), crossesYear, e.slice(0, 200));
    }
  });
});

Deno.test("#4820 SC-31 a switched-off scheduler answers 503 booking_closed and never the built-in profile; a failed read still does", async () => {
  await withBackend(
    { profile: profileRow({ enabled: false }) },
    async (calls) => {
      for (
        const body of [{
          action: "slots",
          scheduler_key: "creator-call",
          shape: "compact",
        }, creatorBook()]
      ) {
        const res = await handler(post(body));
        assertEquals(res.status, 503);
        assertEquals(await res.json(), { error: "booking_closed" });
      }
      assertEquals(googleCalls(calls).length, 0);
    },
  );
  await withBackend({ profile: 500 }, async () => {
    const res = await handler(
      post({
        action: "slots",
        scheduler_key: "creator-call",
        shape: "compact",
      }),
    );
    assertEquals(
      res.status,
      200,
      "a failed profile read falls back to the built-in profile",
    );
  });
});
