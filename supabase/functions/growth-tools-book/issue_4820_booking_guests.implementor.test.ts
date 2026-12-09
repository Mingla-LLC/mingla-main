// #4820 guests (addendum §6, SC-11..SC-19): the booker invites up to 5 people.
//
// INVARIANT booking-guests-server-capped: gate parseBookingGuests (max 5, EMAIL_RE, no team domain, body-only); test supabase/functions/growth-tools-book/issue_4820_booking_guests.implementor.test.ts
//
// T-G1 happy path (fails on revert of the guests wiring): the event's
//      attendees are booker, guests, info@ with guestsCanInviteOthers false
//      and sendUpdates=all; the lead row and the response carry the guests.
// T-G2 adversarial: a 6th guest is refused 400 field guests with no Google call.
// T-G3 adversarial: a malformed, a team or a non-array list is refused.
// T-G4 the booker's own address and duplicates are dropped silently.
// T-G5 Google refusing an attendee (400) answers field guests, releases the
//      cap hold and logs no address.
// T-G6 a handoff payload cannot add guests; the page's own guests are kept.
// T-G7 no guests: today's row and attendees, no guestsCanInviteOthers.
// O-3  an address already on 2 upcoming calls is refused; a failed check books.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  creatorBook,
  post,
  profileRow,
  SUPABASE,
  withBackend,
} from "./issue_4820_fake_backend.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", SUPABASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
Deno.env.set("RESEND_API_KEY", "re_test_4820");
const { handler } = await import("./index.ts");
const { buildAttendees, parseBookingGuests, buildNotifyRecipients } =
  await import("./bookingDetails.ts");
const { mergeBookingHandoff } = await import("./schedulerProfile.ts");

type C = { url: string; method: string; body: Record<string, unknown> | null };
const insertOf = (calls: C[]) =>
  calls.find((c) =>
    c.method === "POST" && c.url.includes("/calendar/v3/calendars/")
  );
const leadOf = (calls: C[]) =>
  calls.find((c) =>
    c.method === "POST" && c.url.includes("/rest/v1/book_call_leads")
  );
const google = (calls: C[]) =>
  calls.filter((c) => c.url.startsWith("https://www.googleapis.com/"));

Deno.test("#4820 T-G1 guests are invited on the event, saved on the lead and counted in the answer", async () => {
  await withBackend({}, async (calls) => {
    const res = await handler(
      post(
        creatorBook({
          guest_emails: ["Tolu@LanternRoom.co ", "femi@lanternroom.co"],
        }),
      ),
    );
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.guests, 2);
    assert(
      !JSON.stringify(body).includes("lanternroom"),
      "the answer never echoes the addresses",
    );
    const insert = insertOf(calls)!;
    assert(insert.url.includes("sendUpdates=all"));
    assertEquals(insert.body?.attendees, [
      { email: "ada@harmattan.club", displayName: "Ada Harmattan" },
      { email: "tolu@lanternroom.co" },
      { email: "femi@lanternroom.co" },
      { email: "info@usemingla.com" },
    ]);
    assertEquals(insert.body?.guestsCanInviteOthers, false);
    assertEquals(leadOf(calls)!.body?.guest_emails, [
      "tolu@lanternroom.co",
      "femi@lanternroom.co",
    ]);
    const emails = calls.filter((c) =>
      c.url.startsWith("https://api.resend.com/")
    );
    const booker = emails.find((c) =>
      JSON.stringify(c.body?.to) === '["ada@harmattan.club"]'
    )!;
    assert(
      String(booker.body?.html).includes(
        "Also invited: tolu@lanternroom.co, femi@lanternroom.co",
      ),
    );
    const team = emails.find((c) => c !== booker)!;
    assert(
      String(team.body?.text).includes(
        "Guests: tolu@lanternroom.co, femi@lanternroom.co",
      ),
    );
    assertEquals(emails.length, 2, "no Mingla email goes to a guest");
    assert(
      emails.every((c) => !JSON.stringify(c.body?.to).includes("lanternroom")),
    );
  });
});

Deno.test("#4820 T-G2 adversarial: a 6th guest is refused before any Google call", async () => {
  const six = ["a", "b", "c", "d", "e", "f"].map((x) => `${x}@lanternroom.co`);
  await withBackend({}, async (calls) => {
    const res = await handler(post(creatorBook({ guest_emails: six })));
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "validation", field: "guests" });
    assertEquals(google(calls).length, 0);
    assert(
      !calls.some((c) =>
        c.url.includes("booking_cap_hold") ||
        c.url.includes("booking_reserve_slot")
      ),
    );
  });
  // Five plus a duplicate is five.
  assertEquals(
    parseBookingGuests(
      [...six.slice(0, 5), "A@lanternroom.co"],
      "ada@harmattan.club",
    ),
    { ok: true, guests: six.slice(0, 5) },
  );
});

Deno.test("#4820 T-G3 adversarial: malformed, team or non-array guests are refused before any Google call", async () => {
  for (
    const guest_emails of [
      ["not-an-email"],
      ["kunle@usemingla.com"],
      ["INFO@usemingla.com"],
      "a@b.co",
      [42],
      { 0: "a@b.co" },
      ["x".repeat(250) + "@b.co"],
    ]
  ) {
    await withBackend({}, async (calls) => {
      const res = await handler(post(creatorBook({ guest_emails })));
      assertEquals(res.status, 400, JSON.stringify(guest_emails));
      assertEquals((await res.json()).field, "guests");
      assertEquals(google(calls).length, 0);
    });
  }
});

Deno.test("#4820 T-G4 the booker's own address and duplicates are dropped; empty rows ignored", () => {
  assertEquals(
    parseBookingGuests([
      "ADA@harmattan.club",
      "tolu@lanternroom.co",
      " Tolu@lanternroom.co",
      "",
    ], "ada@harmattan.club"),
    { ok: true, guests: ["tolu@lanternroom.co"] },
  );
  for (const none of [undefined, null, []]) {
    assertEquals(parseBookingGuests(none, "a@b.co"), { ok: true, guests: [] });
  }
  assertEquals(
    buildAttendees("info@usemingla.com", "Info", ["info@usemingla.com"]),
    [{ email: "info@usemingla.com", displayName: "Info" }],
  );
  assertEquals(
    buildNotifyRecipients("seth@usemingla.com", [
      "kunle@usemingla.com",
      "INFO@usemingla.com",
    ]),
    ["seth@usemingla.com", "kunle@usemingla.com", "INFO@usemingla.com"],
    "info@ once (first spelling kept)",
  );
});

Deno.test("#4820 T-G5 Google refusing an attendee answers field guests, releases the hold and logs no address", async () => {
  const host = profileRow({
    key: "host-demo",
    name: "Host demo",
    audience: "host",
  }, { daily_cap_minutes: 240 });
  const insertBody = JSON.stringify({
    error: {
      code: 400,
      errors: [{
        reason: "invalid",
        message: "Invalid attendee email tolu@lanternroom",
      }],
    },
  });
  await withBackend(
    { profile: host, insertStatus: 400, insertBody },
    async (calls, errors) => {
      const res = await handler(post({
        ...creatorBook({ guest_emails: ["tolu@lanternroom.co"] }),
        scheduler_key: "host-demo",
        audience: undefined,
        city: undefined,
        makes: undefined,
        icp: "events",
        social_platform: "instagram",
        social_handle: "harmattanclub",
      }));
      assertEquals(res.status, 400);
      assertEquals(await res.json(), { error: "validation", field: "guests" });
      assert(
        calls.some((c) => c.url.endsWith("/rpc/booking_cap_release")),
        "the cap hold is released",
      );
      assert(
        calls.some((c) => c.url.endsWith("/rpc/booking_slot_release")),
        "the slot hold is released",
      );
      assert(
        errors.length > 0 && errors.every((e) => !e.includes("@")),
        errors.join("\n"),
      );
    },
  );
});

Deno.test("#4820 T-G6 a handoff payload cannot add guests; the page's own guests are kept", () => {
  const handoff = {
    submissionId: "48200000-0000-4000-8000-000000000001",
    scheduler: { key: "host-demo", audience: "host" } as never,
    payload: { name: "Ada Harmattan", guest_emails: ["evil@z.com"] },
  };
  assertEquals(
    mergeBookingHandoff({ start: "x" }, handoff).guest_emails,
    undefined,
  );
  assertEquals(
    mergeBookingHandoff({ guest_emails: ["tolu@lanternroom.co"] }, handoff)
      .guest_emails,
    ["tolu@lanternroom.co"],
  );
  assertEquals(
    mergeBookingHandoff({ guest_emails: null }, handoff).guest_emails,
    null,
  );
});

Deno.test("#4820 T-G7 no guests: the row has no guest_emails key and the event no guest flag", async () => {
  await withBackend({}, async (calls) => {
    const res = await handler(post(creatorBook()));
    assertEquals(res.status, 200);
    assertEquals((await res.json()).guests, 0);
    const insert = insertOf(calls)!;
    assertEquals(
      insert.body?.attendees,
      buildAttendees("ada@harmattan.club", "Ada Harmattan"),
    );
    assertEquals(insert.body?.attendees, [{
      email: "ada@harmattan.club",
      displayName: "Ada Harmattan",
    }, { email: "info@usemingla.com" }]);
    assert(!("guestsCanInviteOthers" in (insert.body ?? {})));
    assert(!("guest_emails" in (leadOf(calls)!.body ?? {})));
    assert(
      !calls.some((c) =>
        c.method === "GET" && c.url.includes("guest_emails.cs")
      ),
      "no guest check without guests",
    );
  });
});

Deno.test("#4820 O-3 a guest already on 2 upcoming calls is refused; a failed check books", async () => {
  const rows = [{ guest_emails: ["tolu@lanternroom.co"] }, {
    guest_emails: ["tolu@lanternroom.co", "x@y.co"],
  }];
  await withBackend({ guestRows: rows }, async (calls) => {
    const res = await handler(
      post(
        creatorBook({
          guest_emails: ["femi@lanternroom.co", "tolu@lanternroom.co"],
        }),
      ),
    );
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "validation", field: "guests" });
    const check = calls.find((c) =>
      c.method === "GET" && c.url.includes("/rest/v1/book_call_leads") &&
      c.url.includes("guest_emails")
    )!;
    const q = new URL(check.url).searchParams;
    // [TEST-MOD] #4820 rework: booked and moved calls with guests, counted here.
    assertEquals(q.get("status"), "in.(booked,moved)");
    assertEquals(q.get("guest_emails"), "neq.{}");
    assertEquals(google(calls).length, 0, "no Google call");
  });
  await withBackend({ guestRows: rows.slice(0, 1) }, async () => {
    assertEquals(
      (await handler(
        post(creatorBook({ guest_emails: ["tolu@lanternroom.co"] })),
      )).status,
      200,
      "one upcoming call is fine",
    );
  });
});
