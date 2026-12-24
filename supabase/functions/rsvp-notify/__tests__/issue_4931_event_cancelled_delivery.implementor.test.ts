// Issue #4931 — the REAL rsvp-notify worker telling guests an event, or one
// of its dates, is cancelled. The real handler, dispatcher, email and SMS
// adapters run; only the network and Deno.env are replaced, and any request
// the fixture does not recognise fails the test. Nothing is sent.
//
//   W-01 before the migration (the functions are missing) the tick is as today
//   W-02 one email per guest, worded for that guest, on the new category
//   W-03 the text, with the short event link
//   W-04 in-app keeps ids only and links to the guest's order in the app
//   W-05 a cancelled trip and a private listing link to the guest's own
//        order; when no link can be made there is no button
//   W-06 one date: only while the event itself is on
//   W-07 switched off, put back on sale, withdrawn or unreadable: no send
//   W-08 cancel copies go five at a time and never ask for the edit rail's
//        check or alert
//   W-09 a cancellation whose notice failed raises one ops email, marked only
//        after it went
//
// fails-on-revert: before #4931 a buyer_event_cancelled row goes out as a
// generic RSVP message (W-02) and nothing calls event_cancel_notice_fanout.
//
// Run: deno test --allow-env --allow-net --allow-read --no-check <this file>
import { importWithStdServe, invokeStdServe } from "../../_shared/__tests__/_stdServeHarness.ts";

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const same = (actual: unknown, expected: unknown, message: string): void =>
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );

const ORIGIN = "https://fixture.invalid";
const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const NOTICE_ID = "44444444-4444-4444-8444-444444444444";
const ORDER_ID = "55555555-5555-4555-8555-555555555555";
const USER_ID = "66666666-6666-4666-8666-666666666666";
const env: Record<string, string> = {
  SUPABASE_URL: ORIGIN,
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service-only",
  RESEND_API_KEY: "fixture-resend-only",
  DENO_TESTING: "1",
  "app.qr_token_pepper": "fixture-pepper-4931-not-a-real-secret-123456789",
  SMS_LIVE_ENABLED_US: "true",
  TWILIO_ACCOUNT_SID: "ACfixture",
  TWILIO_AUTH_TOKEN: "fixture-only",
  TWILIO_MESSAGING_SERVICE_SID: "MGfixture",
  API_HEALTH_ALERT_EMAILS: "ops@example.invalid",
};

type Row = Record<string, unknown>;
interface World {
  migrated: boolean;
  claims: Row[];
  notice: Row | null | "error";
  event: Row | null;
  check: string | "error";
  claimLink: boolean;
  failures: Row[];
  mailStatus: number;
}
const baseEvent = (): Row => ({
  id: EVENT_ID,
  title: "Sunset Sessions",
  slug: "sunset-sessions",
  timezone: "Africa/Lagos",
  event_type: "event",
  status: "cancelled",
  visibility: "public",
  deleted_at: null,
  brands: { name: "Casa Lenta", slug: "casa-lenta", contact_email: "hello@casalenta.example", deleted_at: null },
});
const baseNotice = (): Row => ({
  id: NOTICE_ID,
  event_id: EVENT_ID,
  state: "fanned_out",
  kind: "event_cancelled",
  reason: null,
  after_snapshot: {
    timezone: "Africa/Lagos",
    dates: [{ s: "2099-05-16T20:00:00Z", e: "2099-05-16T23:00:00Z", tz: "Africa/Lagos" }],
    dates_n: 1,
    other_dates_n: 0,
  },
});
const defaults = (): World => ({
  migrated: true,
  claims: [],
  notice: baseNotice(),
  event: baseEvent(),
  check: "ok",
  claimLink: true,
  failures: [],
  mailStatus: 200,
});
let world = defaults();
let rpc: Array<{ name: string; body: Row }> = [];
let emails: Row[] = [];
let texts: Array<Record<string, string>> = [];
let inbox: Row[] = [];
let categories: string[] = [];
let rejected: string[] = [];
let inFlight = 0;
let maxInFlight = 0;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const missing = (name: string): Response =>
  json({ code: "PGRST202", message: `Could not find the function public.${name} in the schema cache` }, 404);

Deno.env.get = (name: string) => env[name];
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin === ORIGIN) {
    const leaf = url.pathname.split("/").at(-1) ?? "";
    const body = req.method === "GET" ? {} : await req.json();
    if (url.pathname.includes("/rpc/")) {
      rpc.push({ name: leaf, body });
      if (leaf.startsWith("event_cancel_notice_") && !world.migrated) return missing(leaf);
      switch (leaf) {
        case "event_edit_notice_fanout":
        case "event_cancel_notice_fanout":
          return json({ notices: 0, rows: 0 });
        case "event_cancel_notice_send_check":
          return world.check === "error" ? json({ code: "57014", message: "cancelled" }, 500) : json(world.check);
        case "event_cancel_notice_list_failures":
          return json(world.failures);
        case "event_cancel_notice_mark_failures_reported":
          return json(world.failures.length);
        case "claim_rsvp_notification_deliveries":
          return json(world.claims);
        case "mint_redirect_link":
          return json({ code: "EVT4931ABC", expiresAt: body.p_expires_at });
        case "can_send":
        case "mark_rsvp_notification_provider_io":
        case "finish_rsvp_notification_delivery":
          return json(true);
        case "push_alert_rule_v1":
          return json({ on: true, sound: "sound" });
        case "push_picture_v1":
          return json(null);
        case "rsvp_enqueue_guest_reminders":
          return json(0);
        case "issue_4422_claim_unreached_guest_alerts":
        case "issue_4508_take_guest_notices":
        case "issue_4508_take_friend_going_notices":
        case "issue_4508_list_friend_going_failures":
        case "issue_4508_list_ceiling_hits":
          return json([]);
      }
      if (leaf.includes("claim_link")) {
        return world.claimLink ? json({ code: "OWN4931ABC", claimed: false }) : json({ code: "XX000", message: "no" }, 500);
      }
    }
    if (leaf === "notification_categories") {
      const key = (url.searchParams.get("key") ?? "").replace(/^eq\./, "");
      categories.push(key);
      return json({ key, active: true, default_channels: ["inapp", "push", "email", "sms"] });
    }
    if (leaf === "event_edit_notices") {
      return world.notice === "error" ? json({ code: "57014", message: "cancelled" }, 500) : json(world.notice);
    }
    if (leaf === "events") return json(world.event);
    if (leaf === "profiles") return json({ preferred_language: "en" });
    if (leaf === "notifications") {
      inbox.push(body as Row);
      return json({ id: "49310000-0000-4000-8000-0000000000e1" }, 201);
    }
  }
  if (url.href === "https://api.resend.com/emails") {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const body = await req.json();
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    emails.push(body);
    return world.mailStatus === 200 ? json({ id: "fixture" }) : json({ message: "down" }, world.mailStatus);
  }
  if (url.href.startsWith("https://api.twilio.com/")) {
    texts.push(Object.fromEntries(new URLSearchParams(await req.text())));
    return json({ sid: "fixture-sms" });
  }
  rejected.push(`${req.method} ${url.origin}${url.pathname}`);
  throw new Error("Unexpected external request blocked");
};
await importWithStdServe(new URL("../index.ts", import.meta.url).href);

async function tick(next: Partial<World> = {}): Promise<void> {
  world = { ...defaults(), ...next };
  rpc = [];
  emails = [];
  texts = [];
  inbox = [];
  categories = [];
  rejected = [];
  maxInFlight = 0;
  const response = await invokeStdServe(
    new Request("http://localhost/rsvp-notify", {
      method: "POST",
      headers: { Authorization: "Bearer fixture-service-only", "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  assert(response.status === 200, `worker answered ${response.status}`);
  await response.body?.cancel();
  same(rejected, [], "no unrecognised outbound request");
}
const claim = (channel: string, payload: Row = {}, n = 1): Row => ({
  delivery_id: `delivery-${channel}-${n}`,
  notification_id: `notification-${n}`,
  channel,
  attempt_count: 1,
  lease_id: `lease-${n}`,
  template_key: "buyer_event_cancelled",
  idempotency_key: `event_cancel:${NOTICE_ID}:hash-${n}`,
  payload: {
    template_key: "buyer_event_cancelled",
    event_id: EVENT_ID,
    noticeId: NOTICE_ID,
    recipientEmail: `guest-${n}@example.invalid`,
    recipientPhone: "+14155550123",
    recipientName: "Ada",
    primaryUserId: USER_ID,
    money: "none",
    linkKind: "order",
    linkId: ORDER_ID,
    ...payload,
  },
});
const finished = (): unknown[] =>
  rpc.filter((r) => r.name === "finish_rsvp_notification_delivery")
    .map((r) => [r.body.p_status, r.body.p_safe_error_code]);
const called = (name: string): number => rpc.filter((r) => r.name === name).length;
const test = (name: string, fn: () => Promise<void>): void =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn });

test("W-01 before the migration the tick claims as today and asks for no alert", async () => {
  await tick({ migrated: false });
  same(called("event_cancel_notice_fanout"), 1, "asked once");
  same(called("claim_rsvp_notification_deliveries"), 1, "the claim still runs");
  same(called("event_cancel_notice_list_failures"), 0, "no failure list");
  same(emails.length, 0, "nothing sent");
});

test("W-02 each guest gets one email, worded for them", async () => {
  await tick({ claims: [claim("email", { money: "review_email" }, 1), claim("email", {}, 2)] });
  same(categories, ["buyer_event_cancelled", "buyer_event_cancelled"], "category");
  same(emails.length, 2, "two emails");
  const paid = emails.find((e) => (e.to as string[])[0] === "guest-1@example.invalid");
  const free = emails.find((e) => (e.to as string[])[0] === "guest-2@example.invalid");
  assert(paid && free, "both guests");
  same(paid.subject, "Cancelled: Sunset Sessions", "subject");
  same(paid.from, "Mingla <tickets@usemingla.com>", "sender");
  same(paid.reply_to, "hello@casalenta.example", "reply-to");
  assert(String(paid.text).includes("Sunset Sessions on Sat 16 May 2099, 9:00 PM has been cancelled."), String(paid.text));
  assert(String(paid.text).includes("your refund is being checked. We'll email you when it's on its way."), "payer words");
  assert(String(free.text).includes("There's nothing you need to do.") && !/refund/i.test(String(free.text)), "free words");
  assert(String(free.html).includes("https://host.usemingla.com/e/casa-lenta/sunset-sessions"), "the event page");
  same(finished(), [["sent", null], ["sent", null]], "completed");
});

test("W-03 the text", async () => {
  await tick({ claims: [claim("sms", { money: "review" })] });
  same(
    texts.map((t) => t.Body),
    ["Mingla: Sunset Sessions, Sat 16 May 2099, is cancelled. Your refund is being checked. Details: usemingla.com/c/EVT4931ABC Reply STOP to opt out."],
    "text",
  );
});

test("W-04 the in-app copy holds ids only and opens the guest's order", async () => {
  await tick({ claims: [claim("in_app", { money: "review_email" })] });
  same(inbox.length, 1, "one inbox row");
  same(
    [inbox[0].type, inbox[0].title, inbox[0].body, inbox[0].data],
    [
      "buyer_event_cancelled",
      "Cancelled: Sunset Sessions",
      "Sunset Sessions on Sat 16 May 2099, 9:00 PM has been cancelled. Your refund is being checked.",
      {
        event_id: EVENT_ID,
        order_id: ORDER_ID,
        category_key: "buyer_event_cancelled",
        type: "buyer_event_cancelled",
        deepLink: `com.mingla.app.v2://purchases/order/${ORDER_ID}`,
        eventId: EVENT_ID,
        orderId: ORDER_ID,
      },
    ],
    "inbox row",
  );
  for (
    const [payload, event, link] of [
      [{ linkKind: "rsvp" }, baseEvent(), `com.mingla.app.v2://purchases/rsvp/${ORDER_ID}`],
      [{ linkKind: "ticket" }, baseEvent(), `mingla://event/${EVENT_ID}`],
      [{ linkKind: "ticket" }, { ...baseEvent(), event_type: "trip" }, "mingla://calendar"],
      [{ linkKind: "ticket" }, { ...baseEvent(), event_type: "rsvp", visibility: "hidden" }, "mingla://calendar"],
    ] as const
  ) {
    await tick({ claims: [claim("in_app", payload)], event });
    same((inbox[0].data as Row).deepLink, link, "app link");
  }
});

test("W-05 a page that does not open is replaced by the guest's own order, or left out", async () => {
  for (const event of [{ ...baseEvent(), event_type: "trip" }, { ...baseEvent(), visibility: "private" }, { ...baseEvent(), deleted_at: "2026-01-01" }]) {
    await tick({ claims: [claim("email"), claim("sms", {}, 2)], event });
    const html = String(emails[0].html);
    assert(html.includes("https://usemingla.com/c/OWN4931ABC") && html.includes("View your order"), "own order link");
    assert(!html.includes("host.usemingla.com/"), "no dead page");
    assert(String(texts[0].Body).includes("Details: usemingla.com/c/OWN4931ABC"), "own order in the text");
    await tick({ claims: [claim("email"), claim("sms", {}, 2)], event, claimLink: false });
    assert(!String(emails[0].html).includes("border-radius:999px"), "no button");
    assert(!String(texts[0].Body).includes("Details:"), "no link in the text");
  }
});

test("W-06 one date is told while the event is on, and not once the event is off too", async () => {
  const notice: Row = { ...baseNotice(), kind: "date_cancelled", reason: "The venue flooded" };
  notice.after_snapshot = { ...(notice.after_snapshot as Row), other_dates_n: 2 };
  await tick({ claims: [claim("email", { money: "host" })], notice, event: { ...baseEvent(), status: "live", event_type: "trip" } });
  const body = String(emails[0].text);
  assert(body.includes("has cancelled the Sat 16 May 2099 date of Sunset Sessions. The other dates are still on."), body);
  assert(body.includes('"The venue flooded"') && body.includes("Reply to this email to ask Casa Lenta about your refund."), body);
  await tick({ claims: [claim("email")], notice });
  same([emails.length, finished()], [0, [["failed_terminal", "event_not_cancelled"]]], "event off too");
});

test("W-07 nothing is sent when it is switched off, no longer true, or unreadable", async () => {
  const cases: Array<[Partial<World>, string, string]> = [
    [{ check: "held_feature_off" }, "failed_terminal", "held_feature_off"],
    [{ check: "notice_missing" }, "failed_terminal", "event_notice_missing"],
    [{ check: "error" }, "failed_retryable", "event_notice_check_unavailable"],
    [{ event: { ...baseEvent(), status: "scheduled" } }, "failed_terminal", "event_not_cancelled"],
    [{ notice: { ...baseNotice(), state: "held" } }, "failed_terminal", "event_not_cancelled"],
    [{ notice: { ...baseNotice(), kind: "edit" } }, "failed_terminal", "event_not_cancelled"],
    [{ notice: "error" }, "failed_retryable", "event_notice_unavailable"],
  ];
  for (const [next, status, code] of cases) {
    await tick({ ...next, claims: [claim("email"), claim("sms", {}, 2), claim("in_app", {}, 3)] });
    same([emails.length, texts.length, inbox.length], [0, 0, 0], `${code}: nothing sent`);
    same(finished(), [[status, code], [status, code], [status, code]], code);
  }
  await tick({ claims: [claim("email", { noticeId: null })] });
  same([emails.length, finished()], [0, [["failed_terminal", "event_notice_missing"]]], "a row with no notice");
});

test("W-08 five at a time, and never through the edit rail's check or alert", async () => {
  await tick({ claims: Array.from({ length: 12 }, (_, i) => claim("email", {}, i + 1)) });
  same(emails.length, 12, "all sent");
  assert(maxInFlight <= 5, `at most five at once, saw ${maxInFlight}`);
  same([called("event_edit_notice_send_check"), called("event_edit_notice_legacy_alert")], [0, 0], "edit rail untouched");
});

test("W-09 a failed recording raises one ops email, marked only after it went", async () => {
  const failures = [{ notice_id: NOTICE_ID, event_id: EVENT_ID, event_date_id: null, sql_state: "P4931" }];
  await tick({ failures });
  same(emails.length, 1, "one ops email");
  same(emails[0].subject, "Guests not told about a cancellation (1)", "ops subject");
  assert(String(emails[0].html).includes(EVENT_ID) && String(emails[0].html).includes("P4931"), "ids and state");
  same(rpc.filter((r) => r.name === "event_cancel_notice_mark_failures_reported").map((r) => r.body), [{ p_ids: [NOTICE_ID] }], "marked");
  await tick({ failures, mailStatus: 500 });
  same(called("event_cancel_notice_mark_failures_reported"), 0, "a failed email leaves it for the next tick");
});
