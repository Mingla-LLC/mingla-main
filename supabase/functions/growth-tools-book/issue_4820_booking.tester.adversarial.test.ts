// #4820 tester (adversarial), on angles the implementor suites do not take.
// Every profile here keeps its hours in America/New_York, so the 180-day
// window always crosses a daylight-saving change (March or November).
//
// A-DST1  the book action's horizon edge across a DST change: the last
//         offered day's first start books; a grid start more than 181 days out
//         is refused 400 field start with no Google call.
// A-DST2  every compact start before and after the DST change sits on the
//         scheduler's own 20-minute grid between 05:00 and 20:00 New York wall
//         time (no start shifted by the clock change), and a start 10:00 EDT
//         (14:00 UTC) after the change books while 10:00 EST's 15:00 UTC slot
//         is still on the grid too.
// A-EAST  a booker east of the scheduler: no offered start may fall on a
//         booker-local date after horizon_end's booker-local date (the month
//         calendar greys out every day after that date, ScheduleClient
//         lastDay = dayKey(horizon_end)). Profile window shortened to 14 days
//         in Admin, booker in Asia/Tokyo, page opened at 08:00 New York.
// A-G1    guests crafted with case and whitespace duplicates of each other
//         and of the booker: counted after dedupe (5 distinct → books, the
//         booker never twice); a 6th distinct address hidden behind
//         duplicates is refused before any Google call or hold.
// A-H1    a switched-off scheduler reached through the embedded handoff path
//         (handoff and book with a handoff_token) answers 503 booking_closed
//         and never claims the handoff or calls Google.
// A-OLD   an old client: any shape other than the exact string "compact"
//         keeps the legacy {slots:[{start,end}]} answer, and the compact
//         answer never carries a `slots` key an old reader could misread.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  creatorBook,
  DAY,
  post,
  profileRow,
  withBackend,
} from "./issue_4820_fake_backend.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", "https://stub-project.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
Deno.env.set("RESEND_API_KEY", "re_test_4820");
const { handler } = await import("./index.ts");

const NY = "America/New_York";
const nyProfile = (availability: Record<string, unknown> = {}) =>
  profileRow({ time_zone: NY }, availability);

const parts = (ms: number, tz: string) => {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return {
    date: `${g("year")}-${g("month")}-${g("day")}`,
    minute: Number(g("hour")) * 60 + Number(g("minute")),
    weekday: g("weekday"),
  };
};
/** The UTC instant of a New York wall time on a New York date. */
const nyWall = (date: string, h: number, m = 0): number => {
  const [y, mo, d] = date.split("-").map(Number);
  let guess = Date.UTC(y, mo - 1, d, h, m);
  for (let i = 0; i < 3; i++) {
    const p = parts(guess, NY);
    const want = h * 60 + m;
    const dayShift = p.date === date ? 0 : p.date < date ? 1440 : -1440;
    guess += (want - p.minute + dayShift) * 60_000;
  }
  return guess;
};
// Calendar calls (freeBusy, events.list, events.insert); the access token
// itself is fetched before the request is read, as before #4820.
const googleCalls = (calls: { url: string }[]) =>
  calls.filter((c) => c.url.startsWith("https://www.googleapis.com/"));
const isWeekend = (ms: number) =>
  ["Sat", "Sun"].includes(parts(ms, NY).weekday);

/** Runs `fn` with Date.now() pinned to `fixed` (the handler reads Date.now()). */
async function at<T>(fixed: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => fixed;
  try {
    return await fn();
  } finally {
    Date.now = real;
  }
}

Deno.test("#4820 A-DST1 the horizon edge across a DST change: the last offered day books, a start beyond 181 days is refused with no Google call", async () => {
  // The last New York weekday whose 10:00 start is inside now + 180 days.
  // [TEST-MOD] #4820 rework (max_open_days now enforced at booking): a
  // Monday/Tuesday scheduler, so day 180 is inside its 120 open days.
  let edge = Date.now() + 180 * DAY;
  while (!["Mon", "Tue"].includes(parts(edge, NY).weekday)) edge -= DAY;
  const edgeDate = parts(edge, NY).date;
  const inside = nyWall(edgeDate, 10, 0);
  assert(inside <= Date.now() + 181 * DAY);
  await withBackend(
    { profile: nyProfile({ weekdays: [1, 2] }) },
    async (calls) => {
      const res = await handler(
        post(creatorBook({ start: new Date(inside).toISOString() })),
      );
      assertEquals(res.status, 200, await res.clone().text());
      assert(googleCalls(calls).length > 0);
    },
  );
  // A grid start strictly beyond now + 181 days (a weekday, 10:00 New York).
  let beyond = Date.now() + 182 * DAY;
  while (isWeekend(beyond)) beyond += DAY;
  const out = nyWall(parts(beyond, NY).date, 10, 0);
  assert(out > Date.now() + 181 * DAY);
  await withBackend({ profile: nyProfile() }, async (calls) => {
    const res = await handler(
      post(creatorBook({ start: new Date(out).toISOString() })),
    );
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "validation", field: "start" });
    assertEquals(googleCalls(calls).length, 0, "no Google call");
    assertEquals(
      calls.filter((c) => c.url.includes("/rpc/booking_reserve_slot")).length,
      0,
      "no slot hold",
    );
  });
});

Deno.test("#4820 A-DST2 every compact start stays on the New York grid on both sides of the clock change, and a post-change start books", async () => {
  await withBackend({ profile: nyProfile() }, async () => {
    const res = await handler(
      post({
        action: "slots",
        scheduler_key: "creator-call",
        shape: "compact",
      }),
    );
    assertEquals(res.status, 200);
    const starts = ((await res.json()).starts as number[]).map((s) => s * 1000);
    for (const ms of starts) {
      const p = parts(ms, NY);
      assert(
        p.minute >= 300 && p.minute + 20 <= 1200 && (p.minute - 300) % 20 === 0,
        `${new Date(ms).toISOString()} is ${p.minute} min New York`,
      );
      assert(!["Sat", "Sun"].includes(p.weekday), "weekdays only");
    }
    // Both offsets of New York appear (the window crosses a change), and
    // every open day still offers the full 45 starts.
    const byDay = new Map<string, number>();
    for (const ms of starts) {
      const d = parts(ms, NY).date;
      byDay.set(d, (byDay.get(d) ?? 0) + 1);
    }
    const utcHoursOfTen = new Set(
      [...byDay.keys()].map((d) => new Date(nyWall(d, 10)).getUTCHours()),
    );
    assertEquals(
      [...utcHoursOfTen].sort(),
      [14, 15],
      "EST and EDT days both offered",
    );
    const counts = [...byDay.values()];
    // The first day may be cut by "now"; every other day is whole.
    assert(counts.slice(1).every((n) => n === 45), `per-day ${counts}`);
  });
  // 10:00 New York on a day after the change, as the slot list offers it.
  const days = [100, 130, 160].map((n) => {
    let t = Date.now() + n * DAY;
    while (isWeekend(t)) t += DAY;
    return parts(t, NY).date;
  });
  for (const d of days) {
    await withBackend({ profile: nyProfile() }, async () => {
      const res = await handler(
        post(creatorBook({ start: new Date(nyWall(d, 10)).toISOString() })),
      );
      assertEquals(res.status, 200, `${d}: ${await res.clone().text()}`);
    });
  }
});

Deno.test("#4820 A-EAST a booker east of the scheduler: no start falls after horizon_end's local date (the month calendar would grey it out)", async () => {
  // 08:00 New York on a weekday, window shortened to 14 days in Admin.
  let day = Date.now() + 2 * DAY;
  while (isWeekend(day)) day += DAY;
  const now = nyWall(parts(day, NY).date, 8, 0);
  await at(now, () =>
    withBackend(
      { profile: nyProfile({ lookahead_days: 14 }) },
      async () => {
        const res = await handler(
          post({
            action: "slots",
            scheduler_key: "creator-call",
            shape: "compact",
            time_zone: "Asia/Tokyo",
          }),
        );
        assertEquals(res.status, 200);
        const body = await res.json();
        const lastDay = parts(Date.parse(body.horizon_end), "Asia/Tokyo").date;
        const hidden = (body.starts as number[])
          .map((s) => s * 1000)
          .filter((ms) => parts(ms, "Asia/Tokyo").date > lastDay);
        assertEquals(
          hidden.length,
          0,
          `${hidden.length} offered starts fall on a Tokyo date after ${lastDay}, so the calendar shows them as "no times" (first ${
            hidden[0] ? new Date(hidden[0]).toISOString() : ""
          })`,
        );
      },
    ));
});

Deno.test("#4820 A-G1 crafted guests: case and whitespace duplicates count once; a 6th distinct address behind them is refused before any Google call", async () => {
  const five = [
    " Kofi@Lantern.Room ",
    "kofi@lantern.room",
    "ADA@HARMATTAN.CLUB", // the booker, any case: dropped
    "b@lantern.room",
    "\tc@lantern.room\n",
    "d@lantern.room",
    "e@lantern.room",
    "",
    "B@LANTERN.ROOM",
  ];
  await withBackend({ profile: nyProfile() }, async (calls) => {
    let t = Date.now() + 20 * DAY;
    while (isWeekend(t)) t += DAY;
    const res = await handler(
      post(
        creatorBook({
          start: new Date(nyWall(parts(t, NY).date, 11)).toISOString(),
          guest_emails: five,
        }),
      ),
    );
    assertEquals(res.status, 200, await res.clone().text());
    assertEquals((await res.json()).guests, 5);
    const insert = calls.find((c) =>
      c.method === "POST" && c.url.includes("/calendar/v3/calendars/")
    )!;
    const emails = (insert.body?.attendees as { email: string }[]).map((a) =>
      a.email
    );
    assertEquals(
      emails.filter((e) => e === "ada@harmattan.club").length,
      1,
      "the booker once",
    );
    assertEquals(new Set(emails).size, emails.length, "no repeats");
    assertEquals(emails.length, 1 + 5 + 1, "booker, 5 guests, info@");
    const lead = calls.find((c) =>
      c.method === "POST" && c.url.includes("/rest/v1/book_call_leads")
    )!;
    assertEquals(lead.body?.guest_emails, [
      "kofi@lantern.room",
      "b@lantern.room",
      "c@lantern.room",
      "d@lantern.room",
      "e@lantern.room",
    ]);
  });
  await withBackend({ profile: nyProfile() }, async (calls) => {
    const res = await handler(
      post(creatorBook({ guest_emails: [...five, "F@lantern.room "] })),
    );
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "validation", field: "guests" });
    assertEquals(googleCalls(calls).length, 0, "no Google call");
    assertEquals(
      calls.filter((c) => c.url.includes("/rpc/")).length,
      0,
      "no hold of any kind",
    );
  });
});

Deno.test("#4820 A-H1 a switched-off scheduler through the embedded handoff path answers 503 and never claims the handoff", async () => {
  const off = profileRow({ time_zone: NY, enabled: false });
  for (
    const body of [
      {
        action: "handoff",
        scheduler_key: "creator-call",
        handoff_token: "h".repeat(43),
      },
      {
        ...creatorBook(),
        handoff_token: "h".repeat(43),
      },
      { action: "slots", scheduler_key: "creator-call", shape: "compact" },
    ]
  ) {
    await withBackend({ profile: off }, async (calls) => {
      const res = await handler(post(body));
      assertEquals(res.status, 503, String(body.action));
      assertEquals(await res.json(), { error: "booking_closed" });
      assertEquals(googleCalls(calls).length, 0);
      assertEquals(
        calls.filter((c) => c.url.includes("/rpc/booking_handoff")).length,
        0,
        "the handoff is neither claimed nor resolved",
      );
    });
  }
});

Deno.test("#4820 A-OLD an old client keeps the legacy answer for any shape but the exact string; compact never carries slots", async () => {
  for (const shape of ["COMPACT", " compact", 1, true, { compact: true }]) {
    await withBackend({ profile: nyProfile() }, async () => {
      const res = await handler(
        post({ action: "slots", scheduler_key: "creator-call", shape }),
      );
      assertEquals(res.status, 200);
      const body = await res.json();
      assert(Array.isArray(body.slots), JSON.stringify(shape));
      assertEquals("starts" in body, false);
      assert(body.slots.length <= 1200);
      const last = Date.parse(body.slots[body.slots.length - 1].start);
      assert(last <= Date.now() + 46 * DAY, "legacy horizon at most 45 days");
    });
  }
  await withBackend({ profile: nyProfile() }, async () => {
    const res = await handler(
      post({
        action: "slots",
        scheduler_key: "creator-call",
        shape: "compact",
      }),
    );
    const body = await res.json();
    assertEquals("slots" in body, false);
  });
});
