// #4743 — the scheduler's daily cap. availability.daily_cap_minutes (240 on the
// host demo) closes a scheduler day once its booked call minutes plus one more
// call would pass the cap. The slot list hides a full day; a booking holds its
// minutes in the database before the Google event exists and is refused with
// 409 daily_cap_reached on a full day. Every other failure books (fail open).
import {
  assert,
  assertEquals,
  assertMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  bookedMinutesOn,
  capDayKey,
  capDayKeyOf,
  dayIsFull,
} from "./dailyCap.ts";
import type { SchedulerProfile } from "./schedulerProfile.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", "https://stub-project.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
const { computeFreeSlots, handler } = await import("./index.ts");
const { legacySchedulerProfile, parseDailyCap } = await import(
  "./schedulerProfile.ts"
);

const SUPABASE = "https://stub-project.supabase.co";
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
  startMinute: 540,
  endMinute: 1020,
  minNoticeMinutes: 0,
  lookaheadDays: 7,
  maxOpenDays: 31,
};
const CAPPED: SchedulerProfile = { ...BASE, dailyCapMinutes: 240 };
// Monday 7 Dec 2026, 09:00 UTC (04:00 New York).
const NOW = Date.parse("2026-12-07T09:00:00Z");

function daysOf(slots: { start: string }[], tz = "America/New_York") {
  return [...new Set(slots.map((s) => capDayKey(Date.parse(s.start), tz)))];
}

// ─────────────────────────── PARSE ───────────────────────────
Deno.test("#4743 parseDailyCap: an integer 10..1440, anything else is no cap", () => {
  assertEquals(parseDailyCap(240), 240);
  assertEquals(parseDailyCap(10), 10);
  assertEquals(parseDailyCap(1440), 1440);
  for (const bad of [undefined, null, 9, 1441, 240.5, "240", -10, NaN, {}]) {
    assertEquals(parseDailyCap(bad), null, String(bad));
  }
});

Deno.test("#4743 the fallback host demo profile keeps the 4-hour cap; the others have none", () => {
  assertEquals(legacySchedulerProfile("host-demo", {})?.dailyCapMinutes, 240);
  assertEquals(
    legacySchedulerProfile("creator-call", {})?.dailyCapMinutes,
    null,
  );
  assertEquals(legacySchedulerProfile("local-call", {})?.dailyCapMinutes, null);
});

// ─────────────────────────── DAY KEYS ───────────────────────────
Deno.test("#4743 day keys are the scheduler's own day, zero-padded", () => {
  // 04:50Z on 8 Dec is 23:50 on 7 Dec in New York.
  assertEquals(
    capDayKey(Date.parse("2026-12-08T04:50:00Z"), "America/New_York"),
    "2026-12-07",
  );
  assertEquals(
    capDayKey(Date.parse("2026-12-08T05:10:00Z"), "America/New_York"),
    "2026-12-08",
  );
  assertEquals(capDayKeyOf(2027, 1, 5), "2027-01-05");
  assertEquals(
    capDayKey(Date.parse("2027-01-05T15:00:00Z"), "America/New_York"),
    "2027-01-05",
  );
});

Deno.test("#4743 day keys around the clock changes: New York's evening is still its own day", () => {
  // 14 Mar 2027 (clocks forward) and 7 Nov 2027 (clocks back) are New York
  // days whose evening calls fall on the next UTC day.
  const spring = Date.parse("2027-03-15T02:30:00Z"); // 22:30 EDT on the 14th
  const autumn = Date.parse("2027-11-08T03:00:00Z"); // 22:00 EST on the 7th
  assertEquals(capDayKey(spring, "America/New_York"), "2027-03-14");
  assertEquals(capDayKey(spring, "UTC"), "2027-03-15");
  assertEquals(capDayKey(autumn, "America/New_York"), "2027-11-07");
  assertEquals(capDayKey(autumn, "UTC"), "2027-11-08");
  // The cap reads the scheduler's day: 230 booked on the 14th fills it for
  // a 22:30 call, while the UTC day next to it is untouched.
  const booked = { "2027-03-14": 230 };
  assert(dayIsFull(booked, capDayKey(spring, "America/New_York"), 20, 240));
  assert(!dayIsFull(booked, capDayKey(spring, "UTC"), 20, 240));
});

Deno.test("#4743 dayIsFull: booked + one call must fit inside the cap", () => {
  assertEquals(dayIsFull({ "2026-12-08": 220 }, "2026-12-08", 20, 240), false);
  assertEquals(dayIsFull({ "2026-12-08": 221 }, "2026-12-08", 20, 240), true);
  assertEquals(dayIsFull({ "2026-12-08": 240 }, "2026-12-08", 20, 240), true);
  assertEquals(dayIsFull({ "2026-12-08": 999 }, "2026-12-08", 20, null), false);
  assertEquals(dayIsFull(null, "2026-12-08", 20, 240), false);
  // Junk values count as nothing booked (fail open).
  for (const junk of ["240", NaN, -5, null, {}]) {
    assertEquals(
      bookedMinutesOn({ d: junk as unknown as number }, "d"),
      0,
      String(junk),
    );
  }
  // A cap smaller than one call closes every day.
  assertEquals(dayIsFull({}, "2026-12-08", 20, 10), true);
});

// ─────────────────────────── SLOTS (pure) ───────────────────────────
Deno.test("#4743 computeFreeSlots: no map, or no cap, changes nothing", () => {
  const plain = computeFreeSlots([], NOW, BASE);
  assertEquals(computeFreeSlots([], NOW, CAPPED), plain);
  assertEquals(computeFreeSlots([], NOW, CAPPED, null, null), plain);
  assertEquals(
    computeFreeSlots([], NOW, BASE, null, { "2026-12-08": 240 }),
    plain,
    "a map without a cap on the profile is ignored",
  );
});

Deno.test("#4743 computeFreeSlots: a full day offers nothing; 220 booked still offers it whole", () => {
  const plain = computeFreeSlots([], NOW, CAPPED);
  const full = computeFreeSlots([], NOW, CAPPED, null, { "2026-12-08": 240 });
  assert(daysOf(plain).includes("2026-12-08"));
  assert(!daysOf(full).includes("2026-12-08"), "Tuesday is full");
  assertEquals(
    full,
    plain.filter((s) =>
      capDayKey(Date.parse(s.start), BASE.timeZone) !== "2026-12-08"
    ),
    "only Tuesday goes",
  );
  const edge = computeFreeSlots([], NOW, CAPPED, null, { "2026-12-08": 220 });
  assertEquals(edge, plain, "220 + 20 fits exactly");
  const over = computeFreeSlots([], NOW, CAPPED, null, { "2026-12-08": 221 });
  assertEquals(over, full, "221 + 20 does not");
});

Deno.test("#4743 computeFreeSlots: a full day does not use up maxOpenDays", () => {
  const two = { ...CAPPED, maxOpenDays: 2 };
  const slots = computeFreeSlots([], NOW, two, null, { "2026-12-08": 240 });
  assertEquals(daysOf(slots), ["2026-12-07", "2026-12-09"]);
});

Deno.test("#4743 computeFreeSlots: the day is the scheduler's, not the booker's", () => {
  // A Lagos booker sees Tuesday New York slots as Tuesday: the cap key stays NY.
  const plain = computeFreeSlots([], NOW, CAPPED, "Africa/Lagos");
  const full = computeFreeSlots([], NOW, CAPPED, "Africa/Lagos", {
    "2026-12-08": 240,
  });
  assertEquals(
    full,
    plain.filter((s) =>
      capDayKey(Date.parse(s.start), BASE.timeZone) !== "2026-12-08"
    ),
  );
});

// ─────────────────────────── HANDLER stub ───────────────────────────
type Answer =
  | "ok"
  | "500"
  | "throw"
  | "reject"
  | "null"
  | "array"
  | "empty"
  | "text"
  | "otherReason"
  | "noReason"
  | "404";
interface Stub {
  availability?: Record<string, unknown>;
  dayMinutes?: Record<string, number> | Answer | "hang";
  hold?: "held" | "full" | Answer;
  busy?: boolean;
  insert?: "ok" | "409" | "502" | "throw";
  lead?: "201" | "500";
  release?: "ok" | "500";
  handoff?: boolean;
}
interface Call {
  url: string;
  body: Record<string, unknown> | null;
}
const HANDOFF_CLAIM = "47430000-0000-4000-8000-0000000000c1";
const HANDOFF_TOKEN = "a_secure_random_handoff_token_4743_ABCDEFGHIJ";
const AVAILABILITY = {
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  start_minute: 0,
  end_minute: 1440,
  min_notice_minutes: 0,
  lookahead_days: 7,
  max_open_days: 31,
  daily_cap_minutes: 240,
};

function answer(kind: Answer, ok: unknown): Promise<Response> {
  switch (kind) {
    case "500":
      return Promise.resolve(
        new Response('{"message":"boom"}', { status: 500 }),
      );
    case "reject":
      return Promise.reject(new Error("network down"));
    case "throw":
      throw new Error("synchronous stub throw");
    case "null":
      return Promise.resolve(Response.json(null));
    case "array":
      return Promise.resolve(Response.json([]));
    case "empty":
      return Promise.resolve(Response.json({}));
    case "text":
      return Promise.resolve(new Response("not json", { status: 200 }));
    case "otherReason":
      return Promise.resolve(Response.json({ ok: false, reason: "nope" }));
    case "noReason":
      return Promise.resolve(Response.json({ ok: false }));
    case "404":
      return Promise.resolve(
        new Response('{"code":"PGRST202"}', { status: 404 }),
      );
    default:
      return Promise.resolve(Response.json(ok));
  }
}

async function run(stub: Stub, body: Record<string, unknown>) {
  const calls: Call[] = [];
  const errors: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    } catch { /* not JSON */ }
    calls.push({ url, body: parsed });
    const profileRow = (key: string) => ({
      key,
      name: key,
      audience: key === "creator-call" ? "creator" : "host",
      calendar_id: "primary",
      time_zone: "America/New_York",
      notify_to: "seth@usemingla.com",
      duration_minutes: 20,
      availability: key === "creator-call"
        ? { ...AVAILABILITY, daily_cap_minutes: undefined }
        : (stub.availability ?? AVAILABILITY),
    });
    if (url.includes("/rest/v1/booking_scheduler_profiles")) {
      const key = String(url.match(/key=eq\.([^&]+)/)?.[1] ?? "host-demo");
      return Promise.resolve(Response.json([profileRow(key)]));
    }
    if (url === `${SUPABASE}/rest/v1/rpc/booking_handoff_claim`) {
      return Promise.resolve(Response.json(
        stub.handoff
          ? {
            submission_id: "47430000-0000-4000-8000-000000000001",
            claim_id: HANDOFF_CLAIM,
            scheduler: profileRow("host-demo"),
            payload: {},
          }
          : null,
      ));
    }
    if (url === `${SUPABASE}/rest/v1/rpc/booking_handoff_release`) {
      return Promise.resolve(Response.json(true));
    }
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return Promise.resolve(Response.json({ access_token: "stub" }));
    }
    if (url.startsWith("https://www.googleapis.com/calendar/v3/freeBusy")) {
      return Promise.resolve(Response.json({
        calendars: {
          primary: {
            busy: stub.busy
              ? [{ start: "2000-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" }]
              : [],
          },
        },
      }));
    }
    if (url === `${SUPABASE}/rest/v1/rpc/booking_day_minutes`) {
      const dm = stub.dayMinutes ?? {};
      if (dm === "hang") {
        // Never answers; only the caller's own timeout ends the wait.
        return new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          if (!signal) return; // no timeout: the test's own guard fails it
          signal.addEventListener("abort", () => reject(signal.reason));
        });
      }
      return typeof dm === "string"
        ? answer(dm, {})
        : Promise.resolve(Response.json(dm));
    }
    if (url === `${SUPABASE}/rest/v1/rpc/booking_cap_hold`) {
      const h = stub.hold ?? "held";
      if (h === "held") {
        return Promise.resolve(Response.json({ ok: true, capped: true }));
      }
      if (h === "full") {
        return Promise.resolve(Response.json({
          ok: false,
          reason: "daily_cap_reached",
          booked_minutes: 240,
          cap_minutes: 240,
        }));
      }
      return answer(h, {});
    }
    if (url === `${SUPABASE}/rest/v1/rpc/booking_cap_release`) {
      return Promise.resolve(
        stub.release === "500"
          ? new Response('{"message":"boom"}', { status: 500 })
          : Response.json(true),
      );
    }
    if (url.includes("/calendar/v3/calendars/")) {
      if (stub.insert === "throw") throw new Error("google exploded");
      if (stub.insert === "409") {
        return Promise.resolve(new Response("{}", { status: 409 }));
      }
      if (stub.insert === "502") {
        return Promise.resolve(new Response("{}", { status: 502 }));
      }
      return Promise.resolve(Response.json({
        id: "evt_4743",
        htmlLink: "https://calendar.example/event",
        hangoutLink: "https://meet.example/abc",
      }));
    }
    if (url.startsWith(`${SUPABASE}/rest/v1/book_call_leads`)) {
      return Promise.resolve(
        new Response(null, { status: stub.lead === "500" ? 500 : 201 }),
      );
    }
    if (url.startsWith("https://api.resend.com/emails")) {
      return Promise.resolve(Response.json({ id: "email-1" }));
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  }) as typeof fetch;
  try {
    const res = await handler(
      new Request("https://x.supabase.co/functions/v1/growth-tools-book", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://usemingla.com",
        },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: await res.json(), calls, errors };
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
}

function bookingStart(): string {
  const d = new Date(Date.now() + 3 * DAY);
  d.setUTCHours(16, 0, 0, 0);
  return d.toISOString();
}

function bookBody(extra: Record<string, unknown> = {}) {
  return {
    action: "book",
    scheduler_key: "host-demo",
    start: bookingStart(),
    time_zone: "Africa/Lagos",
    name: "Ada Host",
    email: "ada@adaevents.ng",
    phone: "+2348012345678",
    icp: "events",
    social_platform: "website",
    social_handle: "https://adahall.example",
    venue: "Ada Hall",
    ...extra,
  };
}

const at = (calls: Call[], part: string) =>
  calls.findIndex((c) => c.url.includes(part));
const count = (calls: Call[], part: string) =>
  calls.filter((c) => c.url.includes(part)).length;

// ─────────────────────────── SLOTS (handler) ───────────────────────────
Deno.test("#4743 slots: one day-minutes read for a capped profile, and a full day is hidden", async () => {
  const today = capDayKey(Date.now() + 2 * DAY, "America/New_York");
  const open = await run({ dayMinutes: {} }, {
    action: "slots",
    scheduler_key: "host-demo",
  });
  const full = await run({ dayMinutes: { [today]: 240 } }, {
    action: "slots",
    scheduler_key: "host-demo",
  });
  assertEquals(open.status, 200);
  assertEquals(Object.keys(full.body).sort(), [
    "duration_minutes",
    "slots",
    "tz",
  ]);
  assertEquals(count(full.calls, "rpc/booking_day_minutes"), 1);
  const read = full.calls.find((c) =>
    c.url.includes("rpc/booking_day_minutes")
  )!;
  assertEquals(read.body?.p_scheduler_key, "host-demo");
  assert(
    typeof read.body?.p_from === "string" &&
      typeof read.body?.p_to === "string",
  );
  const openDays = daysOf(open.body.slots);
  assert(openDays.includes(today), "the day is offered when it has room");
  assert(!daysOf(full.body.slots).includes(today), "and hidden when full");
  assertEquals(
    full.body.slots,
    open.body.slots.filter((s: { start: string }) =>
      capDayKey(Date.parse(s.start), "America/New_York") !== today
    ),
  );
});

Deno.test("#4743 slots: a profile without a cap never reads the day minutes", async () => {
  const r = await run({}, { action: "slots", scheduler_key: "creator-call" });
  assertEquals(r.status, 200);
  assertEquals(count(r.calls, "rpc/booking_day_minutes"), 0);
});

Deno.test("#4743 slots: an unreadable day count shows every slot (fail open) and says so once", async () => {
  const base = await run({ dayMinutes: {} }, {
    action: "slots",
    scheduler_key: "host-demo",
  });
  for (const bad of ["500", "throw", "reject", "null", "array"] as const) {
    const r = await run({ dayMinutes: bad }, {
      action: "slots",
      scheduler_key: "host-demo",
    });
    assertEquals(r.status, 200, bad);
    assertEquals(r.body.slots.length, base.body.slots.length, bad);
    assertEquals(
      r.errors.filter((e) => e.includes("DAILY CAP READ FAILED")).length,
      1,
      bad,
    );
  }
});

Deno.test("#4743 slots: a day count that never answers is given up after 2.5 s, and every slot shows", async () => {
  const base = await run({ dayMinutes: {} }, {
    action: "slots",
    scheduler_key: "host-demo",
  });
  let guard: ReturnType<typeof setTimeout> | undefined;
  const started = Date.now();
  const r = await Promise.race([
    run({ dayMinutes: "hang" }, {
      action: "slots",
      scheduler_key: "host-demo",
    }),
    new Promise<never>((_, reject) => {
      guard = setTimeout(
        () => reject(new Error("slots still waiting after 6 s")),
        6_000,
      );
    }),
  ]);
  clearTimeout(guard);
  const took = Date.now() - started;
  assert(took >= 2_000 && took < 4_500, `took ${took} ms`);
  assertEquals(r.status, 200);
  assertEquals(r.body.slots.length, base.body.slots.length);
  assertEquals(
    r.errors.filter((e) => e.includes("DAILY CAP READ FAILED")).length,
    1,
  );
});

// ─────────────────────────── BOOK ───────────────────────────
Deno.test("#4743 book: hold after free/busy, before the event; the booking row carries the hold id and nothing releases it", async () => {
  const r = await run({}, bookBody());
  assertEquals(r.status, 200, JSON.stringify(r.body));
  const fb = at(r.calls, "freeBusy");
  const hold = at(r.calls, "rpc/booking_cap_hold");
  const ev = at(r.calls, "/calendar/v3/calendars/");
  const lead = at(r.calls, "/rest/v1/book_call_leads");
  assert(
    fb >= 0 && fb < hold && hold < ev && ev < lead,
    `order ${fb} ${hold} ${ev} ${lead}`,
  );
  const holdBody = r.calls[hold].body!;
  assertEquals(holdBody.p_scheduler_key, "host-demo");
  assertEquals(holdBody.p_call_at, bookingStart());
  assertMatch(String(holdBody.p_hold_id), /^[0-9a-f-]{36}$/);
  // The database deletes the hold when this row lands (or when its
  // duplicate is ignored): the request itself never releases it once the
  // Google event exists, so the event counts toward its day throughout.
  assertEquals(r.calls[lead].body?.cap_hold_id, holdBody.p_hold_id);
  assertEquals(count(r.calls, "rpc/booking_cap_release"), 0);
  assertEquals(r.errors.filter((e) => e.includes("DAILY CAP")).length, 0);
});

Deno.test("#4743 book: a booking that was never held writes no cap_hold_id", async () => {
  for (
    const stub of [{ hold: "500" as const }, {
      availability: { ...AVAILABILITY, daily_cap_minutes: undefined },
    }]
  ) {
    const r = await run(stub, bookBody());
    assertEquals(r.status, 200, JSON.stringify(stub));
    const lead = r.calls[at(r.calls, "/rest/v1/book_call_leads")];
    assert(lead, "the booking row is written");
    assert(!("cap_hold_id" in (lead.body ?? {})), JSON.stringify(stub));
  }
});

Deno.test("#4743 book: a full day is 409 daily_cap_reached before Google is asked to book", async () => {
  const r = await run({ hold: "full" }, bookBody());
  assertEquals(r.status, 409);
  assertEquals(r.body, { error: "daily_cap_reached" });
  assertEquals(count(r.calls, "/calendar/v3/calendars/"), 0);
  assertEquals(count(r.calls, "/rest/v1/book_call_leads"), 0);
  assertEquals(count(r.calls, "api.resend.com"), 0);
  assertEquals(count(r.calls, "rpc/booking_cap_release"), 0);
});

Deno.test("#4743 book: an unclear cap answer books anyway (fail open), says so once, and releases the maybe-saved hold after the row", async () => {
  for (
    const bad of [
      "500",
      "throw",
      "reject",
      "null",
      "array",
      "empty",
      "text",
      "otherReason",
      "noReason",
    ] as const
  ) {
    const r = await run({ hold: bad }, bookBody());
    assertEquals(r.status, 200, `${bad}: ${JSON.stringify(r.body)}`);
    const lines = r.errors.filter((e) => e.includes("DAILY CAP CHECK FAILED"));
    assertEquals(lines.length, 1, bad);
    assert(!lines[0].includes("@"), "no email in the log line");
    // The hold may have been saved before its answer was lost: the row
    // cannot name it, so it is released once the row counts the call.
    const hold = at(r.calls, "rpc/booking_cap_hold");
    const lead = at(r.calls, "/rest/v1/book_call_leads");
    const rel = at(r.calls, "rpc/booking_cap_release");
    assert(hold < lead && lead < rel, `${bad}: order ${hold} ${lead} ${rel}`);
    assertEquals(count(r.calls, "rpc/booking_cap_release"), 1, bad);
    assertEquals(
      r.calls[rel].body?.p_hold_id,
      r.calls[hold].body?.p_hold_id,
      bad,
    );
    assert(!("cap_hold_id" in (r.calls[lead].body ?? {})), bad);
  }
});

Deno.test("#4743 book: a 404 (the cap functions are not there yet) books with no hold, no release and no cap_hold_id", async () => {
  const r = await run({ hold: "404" }, bookBody());
  assertEquals(r.status, 200);
  assertEquals(
    r.errors.filter((e) => e.includes("DAILY CAP CHECK FAILED")).length,
    1,
  );
  assertEquals(count(r.calls, "rpc/booking_cap_release"), 0);
  const lead = r.calls[at(r.calls, "/rest/v1/book_call_leads")];
  assert(!("cap_hold_id" in (lead.body ?? {})));
});

Deno.test("#4743 book: no hold call without a cap, and none before a slot_taken or a validation error", async () => {
  const noCap = await run({
    availability: { ...AVAILABILITY, daily_cap_minutes: undefined },
  }, bookBody());
  assertEquals(noCap.status, 200);
  assertEquals(count(noCap.calls, "rpc/booking_cap_hold"), 0);
  const taken = await run({ busy: true }, bookBody());
  assertEquals(taken.status, 409);
  assertEquals(taken.body, { error: "slot_taken" });
  assertEquals(count(taken.calls, "rpc/booking_cap_hold"), 0);
  const invalid = await run({}, bookBody({ social_platform: "" }));
  assertEquals(invalid.status, 400);
  assertEquals(count(invalid.calls, "rpc/booking_cap_hold"), 0);
});

Deno.test("#4743 book: a failed Google insert releases the hold exactly once", async () => {
  for (
    const [insert, status] of [["409", 409], ["502", 502], [
      "throw",
      500,
    ]] as const
  ) {
    const r = await run({ insert }, bookBody());
    assertEquals(r.status, status, insert);
    assertEquals(count(r.calls, "rpc/booking_cap_hold"), 1, insert);
    assertEquals(count(r.calls, "rpc/booking_cap_release"), 1, insert);
    const hold = r.calls.find((c) => c.url.includes("rpc/booking_cap_hold"))!;
    const rel = r.calls.find((c) => c.url.includes("rpc/booking_cap_release"))!;
    assertEquals(rel.body?.p_hold_id, hold.body?.p_hold_id, insert);
  }
});

Deno.test("#4743 book: when the booking row cannot be written, the hold is kept to expire (the event exists) and that is logged by hold id", async () => {
  for (const hold of ["held", "500"] as const) {
    const r = await run({ lead: "500", hold }, bookBody());
    assertEquals(r.status, 200, hold);
    assertEquals(count(r.calls, "rpc/booking_cap_hold"), 1, hold);
    assertEquals(count(r.calls, "rpc/booking_cap_release"), 0, hold);
    const id = String(
      r.calls.find((c) => c.url.includes("rpc/booking_cap_hold"))!.body
        ?.p_hold_id,
    );
    const lines = r.errors.filter((e) =>
      e.includes("DAILY CAP: no booking row")
    );
    assertEquals(lines.length, 1, hold);
    assert(lines[0].includes(id), lines[0]);
    assert(!lines[0].includes("@"), "no email in the log line");
  }
  const ok = await run({}, bookBody());
  assertEquals(
    ok.errors.filter((e) => e.includes("DAILY CAP: no booking row")).length,
    0,
  );
});

Deno.test("#4743 book: a full day on a handed-off booking gives the handoff claim back", async () => {
  const r = await run(
    { hold: "full", handoff: true },
    bookBody({ handoff_token: HANDOFF_TOKEN }),
  );
  assertEquals(r.status, 409);
  assertEquals(r.body, { error: "daily_cap_reached" });
  assertEquals(count(r.calls, "/calendar/v3/calendars/"), 0);
  assertEquals(count(r.calls, "rpc/booking_handoff_release"), 1);
  const rel = r.calls.find((c) =>
    c.url.includes("rpc/booking_handoff_release")
  )!;
  assertEquals(rel.body?.p_claim_id, HANDOFF_CLAIM);
  assertEquals(count(r.calls, "rpc/booking_cap_release"), 0);
});

Deno.test("#4743 book: a release that fails is logged once, by hold id, with no email", async () => {
  const r = await run({ insert: "502", release: "500" }, bookBody());
  assertEquals(r.status, 502);
  const hold = r.calls.find((c) => c.url.includes("rpc/booking_cap_hold"))!;
  const lines = r.errors.filter((e) => e.includes("DAILY CAP RELEASE FAILED"));
  assertEquals(lines.length, 1);
  assert(lines[0].includes(String(hold.body?.p_hold_id)), lines[0]);
  assert(!lines[0].includes("@"), "no email in the log line");
});
