// MINGLA-INVARIANT: I-4931-GUEST-MOMENTS-WIRING | issue #4931 | The daily nudge job runs with no type; a queued guest moment gets its inbox row; only the server can ask to ring at night; with every switch off no response changes.
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { handler as lifecycle } from "./index.ts";
import { handler as reminders } from "../notify-reminders/index.ts";
import { processGenericOutcome } from "../notify-outbox-drain/index.ts";
import { guestMomentsKinds } from "../_shared/push/kinds/guestMoments.ts";
import { getTranslatedNotification } from "../_shared/push-translations.ts";

Deno.env.set("SUPABASE_URL", "http://supabase.test");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-key");

const call = (body: string, key = "service-key") =>
  new Request("http://x.test", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body });

function admin(answer: Record<string, { data?: unknown; error?: { message: string } }>) {
  const calls: string[] = [];
  return {
    calls,
    rpc: (fn: string) => {
      calls.push(fn);
      return Promise.resolve({ data: answer[fn]?.data ?? null, error: answer[fn]?.error ?? null });
    },
  };
}

Deno.test("the daily job, which sends no type, runs the nudges", async () => {
  for (const body of ['{"source":"pg_cron"}', "", '{"lifecycleType":"re_engagement"}', '{"lifecycleType":"onboarding_incomplete"}']) {
    const a = admin({ guest_lifecycle_nudges_v1: { data: { idle: true } } });
    const res = await lifecycle(call(body), () => a);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { success: true, nudges: { idle: true } });
    assertEquals(a.calls, ["guest_lifecycle_nudges_v1"]);
  }
});

Deno.test("the daily job still refuses strangers, unknown types, and reports a failure", async () => {
  const a = admin({ guest_lifecycle_nudges_v1: { error: { message: "boom" } } });
  assertEquals((await lifecycle(call("{}", "someone"), () => a)).status, 401);
  assertEquals((await lifecycle(call('{"lifecycleType":"nope"}'), () => a)).status, 400);
  assertEquals(a.calls, []);
  assertEquals((await lifecycle(call("{}"), () => a)).status, 500);
});

const quietDispatch = () => Promise.resolve({ sent: true } as never);

Deno.test("the reminder run: idle moments change nothing, sent ones and failures are reported", async () => {
  const run = async (answer: { data?: unknown; error?: { message: string } }) => {
    const a = admin({ guest_moments_tick_v1: answer });
    const res = await reminders(call("{}"), { createAdmin: () => a, dispatch: quietDispatch } as never);
    assertEquals(a.calls.filter((c) => c === "guest_moments_tick_v1").length, 1);
    assert(a.calls.indexOf("guest_moments_tick_v1") > a.calls.lastIndexOf("pg_notify_reminders_enqueue"));
    return { status: res.status, body: await res.json() };
  };
  assertEquals("guestMoments" in (await run({ data: { idle: true } })).body, false);
  const sent = await run({ data: { event_reminders: 2 } });
  assertEquals([sent.status, sent.body.guestMoments], [200, { event_reminders: 2 }]);
  const part = await run({ data: { event_reminders: 0, errors: ["plan_reminders: x"] } });
  assertEquals([part.status, part.body.ok], [207, false]);
  assertEquals((await run({ error: { message: "gone" } })).status, 207);
});

Deno.test("the drain: a new moment asks for its inbox row; a held push reuses the one it has", async () => {
  const real = globalThis.fetch;
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Promise.resolve(new Response('{"success":true}'));
  }) as typeof fetch;
  const db = { from: () => ({ update: () => ({ eq: () => Promise.resolve({ error: null }) }) }) };
  try {
    for (const extra of [{ quietHoursRetry: false, ringAtNight: true }, { quietHoursRetry: true }, {}]) {
      const row = { id: "1", category_key: "legacy_quiet_hours_push", payload: { legacy: { type: "t", ...extra } } };
      assertEquals(await processGenericOutcome(db, row, "http://supabase.test", "k"), "done");
    }
  } finally {
    globalThis.fetch = real;
  }
  assertEquals(sent.map((s) => s.quietHoursRetry), [false, true, true]);
  assertEquals(sent[0].ringAtNight, true);
});

Deno.test("only the server can ask a push to ring at night, and it never skips the person's settings", () => {
  const src = Deno.readTextFileSync(new URL("../notify-dispatch/index.ts", import.meta.url));
  assert(src.includes("const asked = isExactServiceBearer(authHeader, SUPABASE_SERVICE_ROLE_KEY) ? ringAtNight : undefined;"));
  assert(src.includes("const quietNow = asked !== true && isQuietHours(userTimezone);"));
  // Every other read of the flag goes through that one line.
  assertEquals(src.match(/\bringAtNight\b/g)?.length, 2);
  assert(src.indexOf('reason: "user_disabled"') < src.indexOf("const asked ="));
  for (const [type, pref] of [
    ["event_reminder_guest", "reminders"], ["stay_check_in_tomorrow", "reminders"],
    ["followed_brand_event", "marketing"], ["onboarding_incomplete", "marketing"],
  ]) assert(src.includes(`"${type}": "${pref}"`), type);
});

Deno.test("each new kind opens something the installed app knows, and only the followed-brand one is a promo", () => {
  const ids = { eventId: "e", orderId: "o", guestId: "g", registrationId: "r", venueOrderId: "v", brandId: "b" };
  const link = (k: string, d: Record<string, unknown> = ids) => guestMomentsKinds[k].link?.(d);
  assertEquals(link("event_reminder_guest"), "mingla://purchases/rsvp/g");
  assertEquals(link("event_reminder_guest", { registrationId: "r", eventId: "e" }), "mingla://purchases/rsvp/r");
  assertEquals(link("event_reminder_guest", { eventId: "e" }), "mingla://event/e");
  assertEquals(link("ticket_from_friend"), "mingla://event/e");
  assertEquals(link("ticket_claimed_by_friend"), "mingla://purchases/order/o");
  assertEquals(link("venue_order_ready"), "mingla://purchases/venue_order/v");
  assertEquals(link("venue_order_cancelled"), "mingla://purchases/venue_order/v");
  assertEquals(link("followed_brand_event"), "mingla://event/e");
  assertEquals(link("stay_request_expired"), "mingla://likes?tab=calendar");
  assertEquals(link("ticket_from_friend", {}), null);
  for (const [k, v] of Object.entries(guestMomentsKinds)) {
    assertEquals(v.purpose, k === "followed_brand_event" ? "promo" : "update", k);
    // Their words are written with the inbox row they push for.
    if (["rsvp_guest_pass_removed", "venue_membership_ended", "venue_membership_lapsed"].includes(k)) continue;
    const es = getTranslatedNotification(k, "es", { eventTitle: "E", venueName: "V", brandName: "B", friendName: "F", whenText: "W" });
    assert(es && es.title && es.body, k);
  }
  assertEquals([guestMomentsKinds.followed_brand_event.loud, guestMomentsKinds.followed_brand_event.night], ["quiet", "wait"]);
});
