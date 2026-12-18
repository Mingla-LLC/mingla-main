// #4847 S4b: "Book it for them" (action staff_book) and the flow booking carry (social optional, "Books as").
// Hermetic: the real handler over the #4820 fake backend, plus the S4b RPCs answered here.
// MINGLA-INVARIANT: I-4847-STAFF-BOOK-NO-AD-EVENT | issue #4847 | a staff booking runs as the staff member's own session (never the service role for the card read or the link), keeps the safe invite body, and never sends an ad conversion.
//
// SB-1 happy: details carry over, safe invite, source staff, linked with the staff JWT, no ad event (contrast: a public booking does run it)
// SB-2 no session, the service key as a session, or a bad session: 401, nothing booked
// SB-3 a non-CRM role: 403, nothing booked
// SB-4 Do not contact / no email: 409 with a clear message, nothing booked
// SB-5 a taken slot: 409 slot_taken with a clear message, nothing booked
// FC-1 a flow booking with no social and no host type books, the host type from its card's "Books as"
// FC-2 a plain form's booking still needs its social
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type Call, post, profileRow, SUPABASE, weekdayAt, withBackend } from "./issue_4820_fake_backend.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("SUPABASE_URL", SUPABASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
Deno.env.set("RESEND_API_KEY", "re_test_4847");
const { handler } = await import("./index.ts");

const CARD = "48475400-0000-4000-8000-00000000c001";
const RESP = "48475400-0000-4000-8000-00000000a001";
const STAFF_JWT = "staff-session-jwt";
const hostProfile = profileRow({ key: "host-demo", name: "Host demo", audience: "host" });

type Rpc = (body: Record<string, unknown>, headers: Headers) => Response;
const jsonRes = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** Answers the S4b RPCs; everything else goes to the #4820 fake backend. */
async function withS4b<T>(rpcs: Record<string, Rpc>, backend: Parameters<typeof withBackend>[0], run: (calls: Call[]) => Promise<T>): Promise<T> {
  return await withBackend(backend, async (calls) => {
    const inner = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      for (const [name, answer] of Object.entries(rpcs)) {
        if (url === `${SUPABASE}/rest/v1/rpc/${name}`) {
          const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
          calls.push({ url, method: init?.method ?? "GET", body, headers: new Headers(init?.headers) });
          return Promise.resolve(answer(body, new Headers(init?.headers)));
        }
      }
      return inner(input, init);
    }) as typeof fetch;
    try {
      return await run(calls);
    } finally {
      globalThis.fetch = inner;
    }
  });
}

const card = { ok: true, name: "Kemi Ade", business: "Harmattan Club", email: "kemi@harmattan.club", phone: "+2348031234554", icp: "events" };
const staffRpcs = (prep: Rpc = () => jsonRes(card)): Record<string, Rpc> => ({
  flows_staff_book_prepare: prep,
  flows_staff_book_link: () => jsonRes({ linked: true, stage: "meeting" }),
});
const staffBook = (extra: Record<string, unknown> = {}) =>
  post({ action: "staff_book", record_id: CARD, start: weekdayAt(3), time_zone: "Africa/Lagos", ...extra }, { authorization: `Bearer ${STAFF_JWT}` });

const inserted = (calls: Call[]) => calls.filter((c) => c.method === "POST" && c.url.includes("/calendar/v3/calendars/"));
const leadRow = (calls: Call[]) => calls.find((c) => c.method === "POST" && c.url.startsWith(`${SUPABASE}/rest/v1/book_call_leads`))?.body ?? null;
const adWork = (calls: Call[]) =>
  calls.filter((c) =>
    (c.url.includes("/rest/v1/book_call_leads") && c.url.includes("booking_key=eq.") && c.method === "GET") ||
    (c.method === "PATCH" && JSON.stringify(c.body ?? {}).includes("lead_event_id")) ||
    c.url.includes("/rpc/forms_booking_stops_runs")
  );

Deno.test("#4847 SB-1 a staff booking carries the card, keeps the safe invite, is linked as the staff member and sends no ad event", async () => {
  await withS4b(staffRpcs(), { profile: hostProfile, user: { id: "staff-user" } }, async (calls) => {
    const res = await handler(staffBook());
    const out = await res.json();
    assertEquals(res.status, 200, JSON.stringify(out));
    assertEquals(out.linked, true);
    assertEquals(out.lead_event_id, null);
    assertEquals(out.goal_event_id, null);
    const ev = inserted(calls)[0]?.body as { description?: string; attendees?: { email: string }[] };
    assertEquals(
      ev.description,
      "Mingla call\nName: Kemi Ade\nBusiness: Harmattan Club\nJoin with the Google Meet link on this invite.\nIn Mingla Admin: https://admin.usemingla.com/#/work-board?view=pipeline&tab=hosts&demos=1",
    );
    assert(!ev.description?.includes("+234"), "the phone is never in the invite");
    assert(ev.attendees?.some((a) => a.email === "kemi@harmattan.club"));
    const row = leadRow(calls) as Record<string, unknown>;
    assertEquals([row.source, row.name, row.venue, row.phone_e164, row.social_url], ["staff", "Kemi Ade", "Harmattan Club", "+2348031234554", null]);
    // The card read and the link run AS the staff member, never with the service key.
    for (const name of ["flows_staff_book_prepare", "flows_staff_book_link"]) {
      const c = calls.find((x) => x.url.endsWith(`/rpc/${name}`));
      assertEquals(c?.headers.get("authorization"), `Bearer ${STAFF_JWT}`, name);
    }
    assertEquals(calls.find((x) => x.url.endsWith("/rpc/flows_staff_book_link"))?.body?.p_booking_key, "gcal:evt_4820");
    assertEquals(adWork(calls).length, 0, "no Lead, no Schedule, no conversion bookkeeping");
    assert(calls.some((c) => c.url.startsWith("https://api.resend.com/")), "the lead gets the normal confirmation");
  });
  // Contrast: the same fake runs the conversion bookkeeping for a public booking, so the check above can fail.
  await withS4b({}, { profile: hostProfile }, async (calls) => {
    const res = await handler(post({
      action: "book", audience: "host", start: weekdayAt(3), name: "Kemi Ade", email: "kemi@harmattan.club", phone: "+2348031234554",
      icp: "events", social_platform: "instagram", social_handle: "harmattanclub", time_zone: "Africa/Lagos",
    }));
    assertEquals(res.status, 200);
    assert(adWork(calls).length > 0, "a public booking does the conversion bookkeeping");
  });
});

Deno.test("#4847 SB-2 no session, the service key, or a bad session is refused and nothing is booked", async () => {
  const tries: Record<string, string>[] = [{}, { authorization: "Bearer service-role-test-key" }, { authorization: "Bearer not-a-real-jwt" }];
  for (const headers of tries) {
    await withS4b(staffRpcs(), { profile: hostProfile, user: null }, async (calls) => {
      const res = await handler(post({ action: "staff_book", record_id: CARD, start: weekdayAt(3) }, headers));
      assertEquals(res.status, 401);
      assertEquals(inserted(calls).length, 0);
      assert(!calls.some((c) => c.url.includes("flows_staff_book")), "the card is never read");
    });
  }
});

Deno.test("#4847 SB-3 a staff member without the CRM area is refused (the database says so) and nothing is booked", async () => {
  await withS4b(staffRpcs(() => jsonRes({ code: "42501", message: "forbidden" }, 403)), { profile: hostProfile, user: { id: "web-only" } }, async (calls) => {
    const res = await handler(staffBook());
    assertEquals(res.status, 403);
    assertEquals(await res.json(), { error: "forbidden" });
    assertEquals(inserted(calls).length, 0);
  });
});

Deno.test("#4847 SB-4 Do not contact and no email are refused with a clear message", async () => {
  for (const [error, words] of [["do_not_contact", "Do not contact"], ["no_email", "no email"]]) {
    await withS4b(staffRpcs(() => jsonRes({ ok: false, error })), { profile: hostProfile, user: { id: "staff-user" } }, async (calls) => {
      const res = await handler(staffBook());
      const out = await res.json();
      assertEquals(res.status, 409);
      assertEquals(out.error, error);
      assert(String(out.message).includes(words), out.message);
      assertEquals(inserted(calls).length, 0);
    });
  }
});

Deno.test("#4847 SB-5 a taken slot is refused with a clear message and nothing is linked", async () => {
  const start = weekdayAt(3);
  const busy = (b: { items: { id: string }[] }) => ({
    calendars: Object.fromEntries(b.items.map((i) => [i.id, { busy: [{ start, end: new Date(Date.parse(start) + 20 * 60_000).toISOString() }] }])),
  });
  await withS4b(staffRpcs(), { profile: hostProfile, user: { id: "staff-user" }, freeBusy: busy }, async (calls) => {
    const res = await handler(staffBook({ start }));
    const out = await res.json();
    assertEquals(res.status, 409);
    assertEquals(out.error, "slot_taken");
    assert(String(out.message).includes("Pick another time"));
    assertEquals(inserted(calls).length, 0);
    assert(!calls.some((c) => c.url.endsWith("/rpc/flows_staff_book_link")));
  });
});

const flowBook = (extra: Record<string, unknown> = {}) =>
  post({
    action: "book", audience: "host", start: weekdayAt(3), name: "Tolu Bakare", email: "tolu@lantern.room", phone: "+2348031234418",
    venue: "Lantern Room", form_submission_id: RESP, time_zone: "Africa/Lagos", ...extra,
  });

Deno.test("#4847 FC-1 a flow booking with name, email, phone and business books without a social, as its host type's Books as", async () => {
  await withS4b({ flows_booking_carry: () => jsonRes({ is_flow: true, books_as: "hotels" }) }, { profile: hostProfile }, async (calls) => {
    const res = await handler(flowBook());
    assertEquals(res.status, 200, JSON.stringify(await res.clone().json()));
    const row = leadRow(calls) as Record<string, unknown>;
    assertEquals([row.icp, row.social_platform, row.social_url], ["hotels", null, null]);
    const ev = inserted(calls)[0]?.body as { description?: string };
    assert(ev.description?.includes(`&response=${RESP}`), "the Admin link opens the response");
  });
});

Deno.test("#4847 FC-2 a plain form's booking (not a flow response) still needs its social and host type", async () => {
  await withS4b({ flows_booking_carry: () => jsonRes(null) }, { profile: hostProfile }, async (calls) => {
    const res = await handler(flowBook({ icp: "events" }));
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "validation", field: "social" });
    assertEquals(inserted(calls).length, 0);
  });
  // A flow booking that gives a social must still give a real one.
  await withS4b({ flows_booking_carry: () => jsonRes({ is_flow: true, books_as: "hotels" }) }, { profile: hostProfile }, async () => {
    const res = await handler(flowBook({ social_platform: "instagram", social_handle: "my password is hunter2" }));
    assertEquals(res.status, 400);
  });
});
