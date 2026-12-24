// MINGLA-INVARIANT: I-4931-NOTHING-WAITS-FOR-MORNING | issue #4931 | Mingla never holds, drops or mutes a push, an email or a text because it is night, in any country, Nigeria included.
// Drives the real dispatcher and adapters at 3 in the morning, with fake providers. Campaigns are
// checked the same way in marketing-send/issue_4892_sms_reach, the queue in issue_4255_team_push,
// booking reminders in unfinished-checkout-remind, and the database in issue_4931_no_quiet_hours (pg17).
// FAILS-ON-REVERT: any hour check put back in notifyV2 or an adapter keeps one of the three home.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { FakeTime } from "https://deno.land/std@0.224.0/testing/time.ts";
import { dispatchV2, type MinimalClient } from "../notifyV2.ts";

const USER = "49310000-0000-4000-8000-000000000001";
const FORM = "49310000-0000-4000-8000-0000000000f1";
const EVENT = "49310000-0000-4000-8000-0000000000e1";
const ENV: Record<string, string> = {
  DENO_TESTING: "1",
  ONESIGNAL_APP_ID: "app",
  ONESIGNAL_REST_API_KEY: "key",
  RESEND_API_KEY: "key",
  SMS_LIVE_ENABLED_US: "true",
  SMS_LIVE_ENABLED_NG: "true",
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "token",
  TWILIO_MESSAGING_SERVICE_SID: "MGtest",
  TERMII_API_KEY: "key",
  TERMII_BASE_URL: "https://v3.api.termii.com",
  TERMII_SENDER_ID: "Mingla",
};

// Set by other suites in the same run: with them, a push first asks the database about our own sender.
const UNSET = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];

// deno-lint-ignore no-explicit-any
const client: any = {
  from: (table: string) => {
    const answer = {
      data: table === "notification_categories"
        ? { key: "brand_form_request", is_transactional: true, active: true, default_channels: ["push", "email", "sms"] }
        : null,
      error: null,
    };
    // deno-lint-ignore no-explicit-any
    const q: any = Object.assign(Promise.resolve({ data: null, error: null }), {
      select: () => q,
      eq: () => q,
      update: () => q,
      insert: () => q,
      maybeSingle: () => Promise.resolve(answer),
      single: () => Promise.resolve({ data: { id: USER }, error: null }),
    });
    return q;
  },
  rpc: (fn: string) => Promise.resolve({ data: fn === "can_send" ? true : null, error: null }),
};

/** Sends one message at `at` and says which provider was called and what the delivery says. */
async function sendAt(at: string, channel: "push" | "email" | "sms", contact: string | null, country: string | null = null) {
  const called: string[] = [];
  const realFetch = globalThis.fetch;
  const before = Object.fromEntries([...Object.keys(ENV), ...UNSET].map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(ENV)) Deno.env.set(k, v);
  for (const k of UNSET) Deno.env.delete(k);
  globalThis.fetch = ((input: string | URL | Request) => {
    const host = new URL(input instanceof Request ? input.url : String(input)).hostname;
    called.push(["onesignal", "resend", "twilio", "termii"].find((p) => host.includes(p)) ?? host);
    return Promise.resolve(
      new Response(JSON.stringify({ id: "m1", sid: "SM1", code: "ok", message_id: "m1", recipients: 1 }), { status: 200 }),
    );
  }) as typeof fetch;
  const time = new FakeTime(at);
  try {
    const result = await dispatchV2(client as MinimalClient, {
      user_id: channel === "push" ? USER : null,
      contact,
      country_code: country,
      category_key: "brand_form_request",
      payload: { form_id: FORM, event_id: EVENT, brand_name: "Harmattan Club", event_title: "Supper", form_url: `https://host.usemingla.com/form/${FORM}` },
      idempotency_key: `t4931:${channel}:${at}`,
      requested_channel: channel === "push" ? "push" : undefined,
    });
    return { called, status: result.deliveries?.find((d) => d.channel === channel)?.status };
  } finally {
    time.restore();
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(before)) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
}

Deno.test("#4931 at 3 AM a push, an email and a US text all go at once", async () => {
  const threeInNewYork = "2026-12-24T08:00:00Z";
  assertEquals(await sendAt(threeInNewYork, "push", null), { called: ["onesignal"], status: "sent" });
  assertEquals(await sendAt(threeInNewYork, "email", "ada@example.test"), { called: ["resend"], status: "sent" });
  assertEquals(await sendAt(threeInNewYork, "sms", "+12125550123", "US"), { called: ["twilio"], status: "sent" });
});

Deno.test("#4931 at 3 AM in Lagos a push, an email and a Nigerian text all go at once", async () => {
  const threeInLagos = "2026-12-24T02:00:00Z";
  assertEquals(await sendAt(threeInLagos, "push", null), { called: ["onesignal"], status: "sent" });
  assertEquals(await sendAt(threeInLagos, "email", "ada@example.test"), { called: ["resend"], status: "sent" });
  assertEquals(await sendAt(threeInLagos, "sms", "+2348030000001", "NG"), { called: ["termii"], status: "sent" });
});
