// #4820 rework after the tester's PASS WITH CONDITIONS (issue comment
// 7536416863). Each test fails on revert of its fix.
//
// RW-1 (P2-1) horizon_end is the last instant a start can be offered (the
//      last call of the scheduler's own last day), so no offered start lies
//      after it, whatever the booker's zone.
// RW-2 (P3-1) the guest limit counts booked AND moved calls, and counts
//      one inbox however it is written (case, a +tag): the invite still goes
//      to the address typed.
// RW-3 (P3-4) a Mingla address with a trailing dot or in any case is refused.
// RW-4 (P3-4) the book action enforces max_open_days like the slot list.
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
  withBackend,
} from "./issue_4820_fake_backend.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", SUPABASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
Deno.env.set("RESEND_API_KEY", "re_test_4820");
const { handler, lastOfferableStart, guestCountKey } = await import(
  "./index.ts"
);
const { parseBookingGuests } = await import("./bookingDetails.ts");
const { legacySchedulerProfile } = await import("./schedulerProfile.ts");

type C = {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
};

Deno.test("#4820 RW-1 horizon_end is the last offerable start; nothing offered lies after it", async () => {
  for (const tz of ["Pacific/Honolulu", "America/New_York", "Asia/Tokyo"]) {
    await withBackend(
      {
        profile: profileRow({ time_zone: tz }, {
          lookahead_days: 14,
          weekdays: [0, 1, 2, 3, 4, 5, 6],
        }),
      },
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
        const end = Date.parse(body.horizon_end);
        const starts = (body.starts as number[]).map((s) => s * 1000);
        assert(starts.length > 0);
        assert(
          starts.every((s) => s <= end),
          `${tz}: a start after horizon_end`,
        );
        assertEquals(
          end,
          starts[starts.length - 1],
          `${tz}: the last start is the horizon`,
        );
      },
    );
  }
  const p = legacySchedulerProfile("creator-call", {})!;
  const now = Date.parse("2026-12-08T13:00:00Z");
  // 14 days on in New York, the last 20-minute call starts at 19:40 EST.
  assertEquals(
    new Date(lastOfferableStart(now, p, 14)).toISOString(),
    "2026-12-23T00:40:00.000Z",
  );
});

Deno.test("#4820 RW-2 the guest limit counts moved calls and one inbox however it is written", async () => {
  assertEquals(
    guestCountKey(" Tolu+Work@LanternRoom.co. "),
    "tolu@lanternroom.co",
  );
  const rows = [
    { guest_emails: ["tolu+a@lanternroom.co"] },
    { guest_emails: ["TOLU@lanternroom.co", "tolu+b@lanternroom.co"] },
  ];
  await withBackend({ guestRows: rows }, async (calls) => {
    const res = await handler(
      post(creatorBook({ guest_emails: ["tolu+c@lanternroom.co"] })),
    );
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "validation", field: "guests" });
    const read = (calls as C[]).find((c) =>
      c.method === "GET" && c.url.includes("/rest/v1/book_call_leads")
    )!;
    assertEquals(
      new URL(read.url).searchParams.get("status"),
      "in.(booked,moved)",
    );
  });
  // One earlier call (counted once even with two spellings on it) is fine; the invite keeps the typed address.
  await withBackend({ guestRows: rows.slice(1) }, async (calls) => {
    const res = await handler(
      post(creatorBook({ guest_emails: ["Tolu+C@LanternRoom.co"] })),
    );
    assertEquals(res.status, 200);
    const insert = (calls as C[]).find((c) =>
      c.method === "POST" && c.url.includes("/calendar/v3/calendars/")
    )!;
    assert(
      JSON.stringify(insert.body?.attendees).includes(
        '"tolu+c@lanternroom.co"',
      ),
    );
  });
});

Deno.test("#4820 RW-3 a Mingla address with a trailing dot, or in any case, is refused", () => {
  for (
    const g of [
      "kemi@usemingla.com.",
      "KEMI@UseMingla.Com",
      "kemi@usemingla.com..",
      " Info@USEMINGLA.COM. ",
    ]
  ) {
    assertEquals(
      parseBookingGuests([g], "ada@harmattan.club"),
      { ok: false },
      g,
    );
  }
  assertEquals(
    parseBookingGuests(["kemi@notusemingla.com"], "ada@harmattan.club"),
    {
      ok: true,
      guests: ["kemi@notusemingla.com"],
    },
  );
});

Deno.test("#4820 RW-4 the book action enforces max_open_days like the slot list", async () => {
  const profile = profileRow({}, {
    max_open_days: 2,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    lookahead_days: 14,
  });
  const at = (days: number) => {
    const d = new Date(Date.now() + days * DAY);
    d.setUTCHours(15, 0, 0, 0);
    return d.toISOString();
  };
  await withBackend({ profile }, async (calls) => {
    const res = await handler(post(creatorBook({ start: at(6) })));
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "validation", field: "start" });
    assert(
      !(calls as C[]).some((c) =>
        c.method === "POST" && c.url.includes("/calendar/v3/calendars/")
      ),
    );
  });
  await withBackend({ profile }, async () => {
    assertEquals(
      (await handler(post(creatorBook({ start: at(1) })))).status,
      200,
    );
  });
  // A wide window needs no extra read: today's 180/120 booking 150 days out books.
  await withBackend({}, async (calls) => {
    const d = new Date(Date.now() + 150 * DAY);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    d.setUTCHours(15, 0, 0, 0);
    assertEquals(
      (await handler(post(creatorBook({ start: d.toISOString() })))).status,
      200,
    );
    assertEquals(
      (calls as C[]).filter((c) => c.url.includes("freeBusy")).length,
      1,
      "only the slot re-check",
    );
  });
});
