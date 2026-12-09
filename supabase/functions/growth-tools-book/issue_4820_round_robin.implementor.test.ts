// #4820 round-robin and calls at the same time (spec updates 3 and 4).
//
// INVARIANT disabled-scheduler-never-legacy: gate loadSchedulerProfile status; test supabase/functions/growth-tools-book/issue_4820_round_robin.implementor.test.ts (T-R5)
//
// T-R1 happy path (fails on revert of the round-robin wiring): with A busy
//      and B free a time is offered; booking it reserves with candidate B,
//      invites B, and writes assigned_to B by round-robin.
// T-R2 both busy: the time is not offered.
// T-R3 adversarial: A's calendar cannot be read: A is never a candidate or an
//      attendee, A is marked, and no log names A's calendar.
// T-R4 no teammates: today's request and row.
// T-R5 a switched-off scheduler is closed (503), never the legacy profile.
// T-R6 the scheduler's extra recipients get the "new call" email, once.
// T-R13 at setting 2 the shared calendar is read with events.list: a Mingla
//      call does not block, an ordinary event does; at 1 only freeBusy.
// SC-37 at setting 2 a time already holding 2 Mingla calls is not offered.
// SC-25 every teammate unreadable: no times.
// SC-24 the database refusing the reservation answers 409 with no event.
// SC-34 an after-form booking uses the claimed teammates.
// T-S4 probe_calendars: no JWT 401, not an owner/admin 403, 12 ids 400, each
//      with no Google call; an owner gets answers by index and saved rows marked.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  creatorBook,
  DAY,
  post,
  profileRow,
  SUPABASE,
  weekdayAt,
  withBackend,
} from "./issue_4820_fake_backend.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", SUPABASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
Deno.env.set("RESEND_API_KEY", "re_test_4820");
const { handler } = await import("./index.ts");

type C = { url: string; method: string; body: Record<string, unknown> | null };
const A = {
  teammate_email: "ana@usemingla.com",
  calendar_id: "ana.cal@group.calendar.google.com",
  readable: true,
};
const B = {
  teammate_email: "kemi@usemingla.com",
  calendar_id: "kemi@usemingla.com",
  readable: null,
};
const X = weekdayAt(10, 15, 0);
const XEND = new Date(Date.parse(X) + 20 * 60_000).toISOString();
const busyAt = (ids: string[], start = X, end = XEND) =>
(
  b: { items: { id: string }[] },
) => ({
  calendars: Object.fromEntries(
    b.items.map((
      i,
    ) => [i.id, { busy: ids.includes(i.id) ? [{ start, end }] : [] }]),
  ),
});
const team = (extra: Record<string, unknown> = {}, people = [A, B]) =>
  profileRow({ booking_scheduler_teammates: people, ...extra });
const offered = async (res: Response) =>
  ((await res.json()).starts as number[]).map((s) => s * 1000);
const slots = () =>
  post({ action: "slots", scheduler_key: "creator-call", shape: "compact" });
const rpcBody = (calls: C[], name: string) =>
  calls.find((c) => c.url.endsWith(`/rpc/${name}`))?.body;
const insertOf = (calls: C[]) =>
  calls.find((c) =>
    c.method === "POST" && c.url.includes("/calendar/v3/calendars/")
  );
const leadOf = (calls: C[]) =>
  calls.find((c) =>
    c.method === "POST" && c.url.includes("/rest/v1/book_call_leads")
  );

Deno.test("#4820 T-R1 A busy, B free: the time is offered and the booking goes to B", async () => {
  await withBackend(
    { profile: team(), freeBusy: busyAt([A.calendar_id]) },
    async () => {
      const res = await handler(slots());
      assertEquals(res.status, 200);
      assert(
        (await offered(res)).includes(Date.parse(X)),
        "offered while B is free",
      );
    },
  );
  await withBackend(
    { profile: team(), freeBusy: busyAt([A.calendar_id]) },
    async (calls) => {
      const res = await handler(post(creatorBook({ start: X })));
      assertEquals(res.status, 200);
      const body = await res.json();
      assert(
        !JSON.stringify(body).includes("kemi"),
        "the booker is never told who takes the call",
      );
      const fb = calls.find((c) => c.url.includes("freeBusy"))!.body as {
        items: { id: string }[];
      };
      assertEquals(fb.items.map((i) => i.id), [
        "primary",
        A.calendar_id,
        B.calendar_id,
      ]);
      assertEquals(rpcBody(calls, "booking_reserve_slot")?.p_candidates, [
        "kemi@usemingla.com",
      ]);
      assertEquals(insertOf(calls)!.body?.attendees, [
        { email: "ada@harmattan.club", displayName: "Ada Harmattan" },
        { email: "kemi@usemingla.com" },
        { email: "info@usemingla.com" },
      ]);
      const lead = leadOf(calls)!.body!;
      assertEquals([lead.assigned_to, lead.assigned_by], [
        "kemi@usemingla.com",
        "round-robin",
      ]);
      assertEquals(typeof lead.slot_hold_id, "string");
      assertEquals(
        lead.slot_hold_id,
        rpcBody(calls, "booking_reserve_slot")?.p_hold_id,
      );
      const team = calls.filter((c) =>
        c.url.startsWith("https://api.resend.com/")
      ).find((c) => !JSON.stringify(c.body?.to).includes("ada@"))!;
      assert(String(team.body?.text).includes("Taking the call: Kemi Lantern"));
    },
  );
});

Deno.test("#4820 T-R2 both teammates busy: the time is not offered (the shared calendar free)", async () => {
  await withBackend({
    profile: team(),
    freeBusy: busyAt([A.calendar_id, B.calendar_id]),
  }, async () => {
    const got = await offered(await handler(slots()));
    assert(!got.includes(Date.parse(X)));
    assert(got.includes(Date.parse(XEND)), "the next time is free again");
  });
  await withBackend({
    profile: team(),
    freeBusy: busyAt([A.calendar_id, B.calendar_id]),
  }, async (calls) => {
    const res = await handler(post(creatorBook({ start: X })));
    assertEquals(res.status, 409);
    assertEquals((await res.json()).error, "slot_taken");
    assert(!insertOf(calls));
  });
  // The shared calendar busy blocks even with a free teammate.
  await withBackend(
    { profile: team(), freeBusy: busyAt(["primary"]) },
    async () => {
      assert(!(await offered(await handler(slots()))).includes(Date.parse(X)));
    },
  );
});

Deno.test("#4820 T-R3 adversarial: an unreadable teammate is never offered or assigned, is marked, and is never logged", async () => {
  const errorsFor = (b: { items: { id: string }[] }) => ({
    calendars: Object.fromEntries(
      b.items.map((i) => [
        i.id,
        i.id === A.calendar_id
          ? { errors: [{ domain: "global", reason: "notFound" }] }
          : { busy: i.id === B.calendar_id ? [{ start: X, end: XEND }] : [] },
      ]),
    ),
  });
  await withBackend(
    { profile: team(), freeBusy: errorsFor },
    async (calls, errors) => {
      const got = await offered(await handler(slots()));
      assert(
        !got.includes(Date.parse(X)),
        "B is busy and A cannot be read: nobody is free",
      );
      const mark = rpcBody(calls, "booking_scheduler_calendar_mark")!;
      assertEquals([
        mark.p_key,
        mark.p_calendar_id,
        mark.p_readable,
        mark.p_error,
      ], ["creator-call", A.calendar_id, false, "not_found"]);
      assert(
        errors.some((e) =>
          e.includes("BUSY CALENDAR UNREADABLE creator-call row 1")
        ),
      );
      assert(
        errors.every((e) => !e.includes(A.calendar_id) && !e.includes("ana@")),
      );
    },
  );
  const later = new Date(Date.parse(X) + 60 * 60_000).toISOString(); // B is free at 16:00
  await withBackend({ profile: team(), freeBusy: errorsFor }, async (calls) => {
    const res = await handler(post(creatorBook({ start: later })));
    assertEquals(res.status, 200);
    assertEquals(rpcBody(calls, "booking_reserve_slot")?.p_candidates, [
      "kemi@usemingla.com",
    ]);
    assert(!JSON.stringify(insertOf(calls)!.body?.attendees).includes("ana@"));
  });
  // Admin already shows A red: A is not even read.
  await withBackend(
    { profile: team({}, [{ ...A, readable: false }, B]) },
    async (calls) => {
      await handler(slots());
      const fb = calls.find((c) => c.url.includes("freeBusy"))!.body as {
        items: { id: string }[];
      };
      assert(!fb.items.some((i) => i.id === A.calendar_id));
    },
  );
});

Deno.test("#4820 SC-25 every teammate unreadable: no times are offered", async () => {
  const allBad = (b: { items: { id: string }[] }) => ({
    calendars: Object.fromEntries(
      b.items.map((
        i,
      ) => [
        i.id,
        i.id === "primary"
          ? { busy: [] }
          : { errors: [{ reason: "notFound" }] },
      ]),
    ),
  });
  await withBackend({ profile: team(), freeBusy: allBad }, async () => {
    const res = await handler(slots());
    assertEquals(res.status, 200);
    assertEquals((await res.json()).starts, []);
  });
});

Deno.test("#4820 T-R4 no teammates: the shared calendar only, no assignee, today's attendees", async () => {
  await withBackend({}, async (calls) => {
    const res = await handler(post(creatorBook({ start: X })));
    assertEquals(res.status, 200);
    const fb = calls.find((c) => c.url.includes("freeBusy"))!.body as {
      items: { id: string }[];
    };
    assertEquals(fb.items, [{ id: "primary" }]);
    assert(
      !calls.some((c) => c.url.endsWith("/rpc/booking_overlap_counts")),
      "no overlap read at setting 1 without teammates",
    );
    assertEquals(rpcBody(calls, "booking_reserve_slot")?.p_candidates, []);
    const lead = leadOf(calls)!.body!;
    assert(!("assigned_to" in lead) && !("assigned_by" in lead));
    assertEquals(insertOf(calls)!.body?.attendees, [{
      email: "ada@harmattan.club",
      displayName: "Ada Harmattan",
    }, { email: "info@usemingla.com" }]);
  });
});

Deno.test("#4820 SC-24 the database refusing the reservation answers 409 slot_taken and makes no event", async () => {
  await withBackend({
    profile: team(),
    reserve: () => ({ ok: false, reason: "full" }),
  }, async (calls) => {
    const res = await handler(post(creatorBook({ start: X })));
    assertEquals(res.status, 409);
    assertEquals((await res.json()).error, "slot_taken");
    assert(!insertOf(calls));
  });
  // No answer at all: the booking goes ahead unassigned (fail open, as before #4820).
  await withBackend(
    { profile: team(), reserve: () => "nonsense" },
    async (calls, errors) => {
      assertEquals(
        (await handler(post(creatorBook({ start: X })))).status,
        200,
      );
      assert(!("assigned_to" in (leadOf(calls)!.body ?? {})));
      assert(errors.some((e) => e.includes("SLOT RESERVE FAILED")));
    },
  );
});

Deno.test("#4820 T-R5 switched off: 503 booking_closed with no legacy fallback; a REST failure falls back", async () => {
  await withBackend({ profile: team({ enabled: false }) }, async (calls) => {
    for (
      const body of [creatorBook(), {
        action: "slots",
        scheduler_key: "creator-call",
      }, {
        action: "handoff",
        scheduler_key: "creator-call",
        handoff_token: "x".repeat(45),
      }]
    ) {
      const res = await handler(post(body));
      assertEquals(res.status, 503);
      assertEquals((await res.json()).error, "booking_closed");
    }
    assert(!calls.some((c) => c.url.startsWith("https://www.googleapis.com/")));
  });
  await withBackend({ profile: 500 }, async () => {
    assertEquals(
      (await handler(post({ action: "slots", scheduler_key: "creator-call" })))
        .status,
      200,
    );
  });
});

Deno.test("#4820 T-R6 the extra recipients get the new-call email, once each, with info@", async () => {
  await withBackend({
    profile: profileRow({
      notify_extra: ["kunle@usemingla.com", "info@usemingla.com"],
    }),
  }, async (calls) => {
    assertEquals((await handler(post(creatorBook({ start: X })))).status, 200);
    const team = calls.filter((c) =>
      c.url.startsWith("https://api.resend.com/")
    ).find((c) => !JSON.stringify(c.body?.to).includes("ada@"))!;
    assertEquals(team.body?.to, [
      "seth@usemingla.com",
      "kunle@usemingla.com",
      "info@usemingla.com",
    ]);
  });
});

Deno.test("#4820 T-R13 at setting 2 Mingla calls are counted (events.list), ordinary events block; at 1 only freeBusy", async () => {
  const M = weekdayAt(12, 15, 0);
  const O = weekdayAt(12, 16, 0);
  const plus20 = (t: string) =>
    new Date(Date.parse(t) + 20 * 60_000).toISOString();
  const events = () => [
    {
      id: "evt_mingla",
      status: "confirmed",
      start: { dateTime: M },
      end: { dateTime: plus20(M) },
    },
    {
      id: "evt_tagged",
      status: "confirmed",
      start: { dateTime: weekdayAt(12, 17, 0) },
      end: { dateTime: plus20(weekdayAt(12, 17, 0)) },
      extendedProperties: { private: { mingla_scheduler_key: "creator-call" } },
    },
    {
      id: "evt_dentist",
      status: "confirmed",
      start: { dateTime: O },
      end: { dateTime: plus20(O) },
    },
    {
      id: "evt_free",
      status: "confirmed",
      transparency: "transparent",
      start: { dateTime: weekdayAt(12, 18, 0) },
      end: { dateTime: plus20(weekdayAt(12, 18, 0)) },
    },
  ];
  const overlaps = [{
    start: M,
    end: plus20(M),
    teammate_email: "ana@usemingla.com",
    event_id: "evt_mingla",
    same_calendar: true,
    hold: false,
  }];
  await withBackend({
    profile: team({ max_concurrent_calls: 2 }),
    events,
    overlaps,
  }, async (calls) => {
    const got = await offered(await handler(slots()));
    assert(
      got.includes(Date.parse(M)),
      "a Mingla call (with its row) does not block at setting 2: Kemi is free",
    );
    assert(
      got.includes(Date.parse(weekdayAt(12, 17, 0))),
      "a tagged Mingla event does not block either",
    );
    assert(!got.includes(Date.parse(O)), "an ordinary event blocks");
    assert(
      got.includes(Date.parse(weekdayAt(12, 18, 0))),
      "a transparent event does not block",
    );
    const list = calls.filter((c) =>
      c.method === "GET" &&
      c.url.includes("/calendar/v3/calendars/primary/events")
    );
    assert(list.length >= 3, "events.list in 60-day pieces");
    const fields = new URL(list[0].url).searchParams.get("fields")!;
    assert(
      !fields.includes("summary") && !fields.includes("description"),
      fields,
    );
    assertEquals(new URL(list[0].url).searchParams.get("singleEvents"), "true");
    const fb = calls.find((c) => c.url.includes("freeBusy"))!.body as {
      items: { id: string }[];
    };
    assert(
      !fb.items.some((i) => i.id === "primary"),
      "the shared calendar is not asked through freeBusy at 2",
    );
  });
  await withBackend(
    { profile: team({ max_concurrent_calls: 1 }), events },
    async (calls) => {
      await handler(slots());
      assert(
        !calls.some((c) => c.method === "GET" && c.url.includes("/events")),
        "setting 1: no events.list",
      );
    },
  );
});

Deno.test("#4820 SC-37 at setting 2 a time already holding 2 Mingla calls is not offered; Ana's own call keeps her out", async () => {
  const plus20 = (t: string) =>
    new Date(Date.parse(t) + 20 * 60_000).toISOString();
  const two = [
    {
      start: X,
      end: XEND,
      teammate_email: "ana@usemingla.com",
      event_id: "e1",
      same_calendar: true,
      hold: false,
    },
    {
      start: X,
      end: XEND,
      teammate_email: "kemi@usemingla.com",
      event_id: null,
      same_calendar: true,
      hold: true,
    },
  ];
  await withBackend({
    profile: team({ max_concurrent_calls: 2 }),
    overlaps: two,
  }, async () => {
    assert(!(await offered(await handler(slots()))).includes(Date.parse(X)));
  });
  const one = [two[0]];
  await withBackend({
    profile: team({ max_concurrent_calls: 2 }),
    overlaps: one,
  }, async (calls) => {
    assert((await offered(await handler(slots()))).includes(Date.parse(X)));
    calls.length = 0;
    const res = await handler(post(creatorBook({ start: X })));
    assertEquals(res.status, 200);
    assertEquals(rpcBody(calls, "booking_reserve_slot")?.p_candidates, [
      "kemi@usemingla.com",
    ], "Ana already has a call then");
    assert(plus20(X) === XEND);
  });
});

Deno.test("#4820 SC-34 an after-form booking reads the claimed teammates", async () => {
  const token = "a_secure_random_handoff_token_4820_ABCDEFGHIJ";
  const claim = {
    submission_id: "48200000-0000-4000-8000-000000000001",
    claim_id: "48200000-0000-4000-8000-0000000000c1",
    scheduler: {
      ...profileRow(),
      booking_scheduler_teammates: undefined,
      teammates: [B],
    },
    payload: {
      name: "Ada Harmattan",
      email: "ada@harmattan.club",
      guest_emails: ["evil@z.com"],
    },
  };
  await withBackend({ handoff: claim }, async (calls) => {
    const res = await handler(
      post({ ...creatorBook({ start: X }), handoff_token: token }),
    );
    assertEquals(res.status, 200);
    assertEquals(rpcBody(calls, "booking_reserve_slot")?.p_candidates, [
      "kemi@usemingla.com",
    ]);
    assert(
      !JSON.stringify(insertOf(calls)!.body?.attendees).includes("evil@"),
      "the payload cannot add guests",
    );
  });
});

Deno.test("#4820 T-S4 probe_calendars refuses before any Google call; an owner gets answers by index", async () => {
  const ids = (n: number) =>
    Array.from({ length: n }, (_, i) => `cal${i}@group.calendar.google.com`);
  const probe = (calendar_ids: unknown, auth?: string) =>
    post({
      action: "probe_calendars",
      scheduler_key: "creator-call",
      calendar_ids,
    }, auth ? { Authorization: `Bearer ${auth}` } : {});
  await withBackend({ user: null }, async (calls) => {
    assertEquals((await handler(probe(ids(1)))).status, 401);
    assertEquals(
      (await handler(probe(ids(1), "service-role-test-key"))).status,
      401,
      "the service key is not a person",
    );
    assertEquals((await handler(probe(ids(1), "bad.jwt.token"))).status, 401);
    assert(!calls.some((c) => c.url.startsWith("https://www.googleapis.com/")));
  });
  await withBackend({
    user: { id: "48200000-0000-4000-d000-000000000003" },
    canEdit: false,
  }, async (calls) => {
    const res = await handler(probe(ids(1), "partner.jwt.token"));
    assertEquals(res.status, 403);
    assertEquals(
      rpcBody(calls, "scheduler_settings_can_edit_uid")?.p_user_id,
      "48200000-0000-4000-d000-000000000003",
    );
    assert(!calls.some((c) => c.url.startsWith("https://www.googleapis.com/")));
  });
  await withBackend({ user: { id: "owner" }, canEdit: true }, async (calls) => {
    assertEquals((await handler(probe(ids(12), "owner.jwt"))).status, 400);
    assertEquals((await handler(probe([], "owner.jwt"))).status, 400);
    assertEquals((await handler(probe("x@y.co", "owner.jwt"))).status, 400);
    assert(!calls.some((c) => c.url.startsWith("https://www.googleapis.com/")));
  });
  const probeFb = (b: { items: { id: string }[] }) => ({
    calendars: Object.fromEntries(
      b.items.map((i) => [
        i.id,
        i.id === "Missing@Example.com".toLowerCase()
          ? { errors: [{ reason: "notFound" }] }
          : { busy: [{ start: X, end: XEND }] },
      ]),
    ),
  });
  await withBackend({
    user: { id: "owner" },
    canEdit: true,
    profile: team(),
    freeBusy: probeFb,
  }, async (calls) => {
    const res = await handler(
      probe([B.calendar_id, "Missing@Example.com"], "owner.jwt"),
    );
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body, {
      results: [{ index: 0, readable: true, reason: null }, {
        index: 1,
        readable: false,
        reason: "not_found",
      }],
    });
    const fb = calls.find((c) => c.url.includes("freeBusy"))!.body as {
      timeMin: string;
      timeMax: string;
    };
    assert(Date.parse(fb.timeMax) - Date.parse(fb.timeMin) <= DAY);
    const mark = rpcBody(calls, "booking_scheduler_calendar_mark")!;
    assertEquals(
      [mark.p_calendar_id, mark.p_readable],
      [B.calendar_id, true],
      "a saved teammate is marked",
    );
  });
});
