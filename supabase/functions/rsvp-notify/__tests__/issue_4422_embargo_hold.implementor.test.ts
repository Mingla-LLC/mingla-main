// Issue #4422 — the REAL rsvp-notify worker sends a Nigerian text claimed at 23:00 at once (#4931 ended
// the hold until 08:00), and raises one ops alert for a guest reached on no channel.
//
// MINGLA-INVARIANT: I-4422-UNREACHED-GUEST-ALERTED-ONCE | issue #4422 | A guest with no reached channel and nothing still owed produces exactly one ops alert email to the existing API_HEALTH_ALERT_EMAILS recipients, holding ids and safe codes only, never a contact; a second tick sends nothing.
//
// Runs the actual handler (std serve() driven in memory by _stdServeHarness,
// so the CI lane needs no import map), the real dispatcher and the real SMS
// adapter. Only the network and Deno.env are
// replaced: every request goes to an in-memory fixture, and any request it
// does not recognise fails the test.
//
// fails-on-revert:
//   - a night hold put back in the adapter   -> T-1 sees defer, not sent
//   - the tick's alert call removed            -> T-3 sees no alert email
//
// Run: deno test --allow-env --allow-net --allow-read --no-check <this file>
import {
  importWithStdServe,
  invokeStdServe,
} from "../../_shared/__tests__/_stdServeHarness.ts";

const assert: (condition: unknown, message: string) => asserts condition = (
  condition,
  message,
) => {
  if (!condition) throw new Error(message);
};
const same = (actual: unknown, expected: unknown, message: string): void =>
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: expected ${JSON.stringify(expected)}, got ${
      JSON.stringify(actual)
    }`,
  );

const ORIGIN = "https://fixture.invalid";
const TERMII = "https://termii.fixture.invalid";
const RSVP_ID = "22222222-2222-4222-8222-222222222222";
const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const GUEST_PHONE = "+2348030000001";
const GUEST_EMAIL = "guest-4422@example.invalid";

const fixtureEnv: Record<string, string> = {
  SUPABASE_URL: ORIGIN,
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service-only",
  RESEND_API_KEY: "fixture-resend-only",
  DENO_TESTING: "1",
  "app.qr_token_pepper": "fixture-pepper-4422-not-a-real-secret-123456789",
  SMS_LIVE_ENABLED_NG: "true",
  TERMII_API_KEY: "fixture-only",
  TERMII_BASE_URL: TERMII,
  TERMII_SENDER_ID: "Mingla",
  API_HEALTH_ALERT_EMAILS: "ops-a@example.invalid,ops-b@example.invalid",
};

interface Seen {
  rpc: Array<{ name: string; body: Record<string, unknown> }>;
  sms: string[];
  emails: Array<Record<string, unknown>>;
  rejected: string[];
}

interface Scenario {
  claims: unknown[];
  unreached: unknown[];
}

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });

function smsClaim(): Record<string, unknown> {
  return {
    delivery_id: "fixture-delivery",
    notification_id: "fixture-notification",
    channel: "sms",
    attempt_count: 1,
    lease_id: "fixture-lease",
    template_key: "rsvp_pass",
    idempotency_key: "fixture-key",
    payload: {
      rsvpId: RSVP_ID,
      entityId: RSVP_ID,
      role: "primary",
      recipientPhone: GUEST_PHONE,
      eventName: "Lagos Rooftop",
      brandName: "Fixture host",
      recipientName: "Ada",
      qrCode: "fixture-qr",
    },
  };
}

function install(scenario: () => Scenario, seen: Seen): () => void {
  const previousFetch = globalThis.fetch;
  const previousGet = Deno.env.get;
  Deno.env.get = (name: string) => fixtureEnv[name];
  globalThis.fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const s = scenario();
    if (url.origin === ORIGIN) {
      const leaf = url.pathname.split("/").at(-1) ?? "";
      const body = req.method === "GET" ? {} : await req.json();
      if (url.pathname.includes("/rpc/")) {
        seen.rpc.push({ name: leaf, body });
        if (leaf === "claim_rsvp_notification_deliveries") {
          return json(s.claims);
        }
        if (leaf === "issue_4422_claim_unreached_guest_alerts") {
          return json(s.unreached);
        }
        if (leaf === "event_edit_notice_fanout") return json({ rows: 0 });
        return json(true);
      }
      if (leaf === "notification_categories") {
        return json({
          key: "rsvp_pass",
          active: true,
          default_channels: ["inapp", "push", "email", "sms"],
        });
      }
      if (leaf === "events") {
        return json({
          status: "scheduled",
          visibility: "public",
          deleted_at: null,
          event_type: "rsvp",
          brands: { deleted_at: null, contact_email: null },
        });
      }
      if (leaf === "event_rsvps") {
        if (req.method === "PATCH") return json(null);
        return json({
          event_id: EVENT_ID,
          rsvp_status: "going",
          approval_status: "approved",
          pass_recovery_token_hash: null,
          pass_recovery_token_created_at: "2026-11-11T21:00:00.000Z",
        });
      }
    }
    if (url.href === `${TERMII}/api/sms/send`) {
      const body = await req.json() as { sms: string };
      seen.sms.push(body.sms);
      return json({ message_id: "3017857812138224517130997", code: "ok" });
    }
    if (url.href === "https://api.resend.com/emails") {
      seen.emails.push(await req.json());
      return json({ id: "fixture-email" });
    }
    seen.rejected.push(`${req.method} ${url.origin}${url.pathname}`);
    throw new Error("Unexpected external request blocked");
  };
  return () => {
    globalThis.fetch = previousFetch;
    Deno.env.get = previousGet;
  };
}

async function tick(seen: Seen, body = "{}"): Promise<void> {
  seen.rpc.length = 0;
  seen.sms.length = 0;
  seen.emails.length = 0;
  const response = await invokeStdServe(
    new Request("http://localhost/rsvp-notify", {
      method: "POST",
      headers: {
        Authorization: "Bearer fixture-service-only",
        "Content-Type": "application/json",
      },
      body,
    }),
  );
  assert(response.status === 200, `worker answered ${response.status}`);
  await response.body?.cancel();
  same(seen.rejected, [], "no unrecognised outbound request");
}

let loaded = false;
async function loadWorker(): Promise<void> {
  if (loaded) return;
  loaded = true;
  await importWithStdServe(new URL("../index.ts", import.meta.url).href);
}

const scenarioRef: { current: Scenario } = {
  current: { claims: [], unreached: [] },
};
const seen: Seen = { rpc: [], sms: [], emails: [], rejected: [] };

/** The clock only: timers keep running, so the worker behaves as it does at that hour. */
function clockAt(iso: string): () => void {
  const RealDate = globalThis.Date;
  const at = RealDate.parse(iso);
  globalThis.Date = class extends RealDate {
    constructor(...args: unknown[]) {
      // deno-lint-ignore no-explicit-any
      super(...((args.length > 0 ? args : [at]) as [any]));
    }
    static override now(): number {
      return at;
    }
  } as DateConstructor;
  return () => {
    globalThis.Date = RealDate;
  };
}

Deno.test({
  name: "T-1 a Nigerian text claimed at 23:00 in Lagos is sent at once (#4931)",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const restore = install(() => scenarioRef.current, seen);
    const restoreClock = clockAt("2026-11-11T22:00:00.000Z");
    try {
      await loadWorker();
      scenarioRef.current = { claims: [smsClaim()], unreached: [] };
      await tick(seen, JSON.stringify({ notificationId: "fixture-notification" }));
      const called = (name: string) => seen.rpc.filter((r) => r.name === name);
      same(called("defer_rsvp_notification_delivery").length, 0, "nothing waits for the morning");
      const finish = called("finish_rsvp_notification_delivery");
      same(finish.map((r) => r.body.p_status), ["sent"], "finished once, as sent");
      same(seen.sms.length, 1, "one provider send");
      same(
        called("issue_4422_claim_unreached_guest_alerts").length,
        0,
        "a single-notification call never runs the alert",
      );
    } finally {
      restoreClock();
      restore();
    }
  },
});

Deno.test({
  name:
    "T-3 an unreached guest raises one alert with ids and codes only; the next tick sends nothing",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const restore = install(() => scenarioRef.current, seen);
    try {
      await loadWorker();
      scenarioRef.current = {
        claims: [],
        unreached: [{
          subject_id: "830dcd72-0000-4000-8000-000000000001",
          event_id: EVENT_ID,
          codes: "email_bounced_permanent,ng_operator_embargo",
        }],
      };
      await tick(seen);
      const claim = seen.rpc.filter((r) =>
        r.name === "issue_4422_claim_unreached_guest_alerts"
      );
      same(claim.length, 1, "the tick claims once");
      same(
        claim[0].body,
        { p_source: "rsvp", p_limit: 50 },
        "claims the rsvp source",
      );
      same(seen.emails.length, 2, "one alert email per configured recipient");
      const recipients = seen.emails.map((e) => (e.to as string[])[0]).sort();
      same(
        recipients,
        ["ops-a@example.invalid", "ops-b@example.invalid"],
        "sent to the existing API_HEALTH_ALERT_EMAILS recipients",
      );
      const email = seen.emails[0];
      same(
        email.subject,
        "RSVP guests not reached (1)",
        "subject names the count",
      );
      const content = `${email.text}\n${email.html}`;
      assert(content.includes("830dcd72"), "the id prefix is in the alert");
      assert(content.includes(EVENT_ID), "the event id is in the alert");
      assert(
        content.includes("email_bounced_permanent,ng_operator_embargo"),
        "the codes are in the alert",
      );
      assert(
        !content.includes(GUEST_PHONE) && !content.includes(GUEST_EMAIL) &&
          !content.includes("8030000001"),
        "the alert never carries a contact",
      );

      scenarioRef.current = { claims: [], unreached: [] };
      await tick(seen);
      same(
        seen.emails.length,
        0,
        "a second tick (ledger already holds the guest) sends nothing",
      );
    } finally {
      restore();
    }
  },
});
