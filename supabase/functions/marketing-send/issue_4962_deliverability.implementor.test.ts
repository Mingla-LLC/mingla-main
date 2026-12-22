// #4962 — host campaign email deliverability, the send path (spec §4.3, §6.4, §17.5; Deno plan
// §11 items 1-9 and §17.9). Driven through the exported processClaimedCampaigns with the default
// dispatcher, so the real sendEmail runs against a recording fake client and a stubbed fetch.
// Demo brand: Lantern Room.
//
// Send-path proof of I-DELIVERABILITY-OFF-IS-TODAY (declared in supabase/migrations/__tests__/issue_4962_email_deliverability.implementor.pg17.test.sql): with every deliverability mode off, sendEmail asks no new rule (only the one config read), writes nothing new and sends the same request bodies as main (D-OFF).
// Send-path proof of I-PACING-QUEUES-NEVER-REFUSES (declared in the same pg17 suite): pacing only defers (deferred/paced, or failed/paced_past_event at the event deadline); an ungranted recipient is never sent (D-PACE, D-GRANT-FAIL).
//
// MINGLA-INVARIANT: I-DELIVERABILITY-SHADOW-NEVER-CHANGES | issue #4962 | in shadow (or off) a guard or grant read failure sends exactly as main (same recipients, nothing deferred or failed) and logs a named error; only an enforcing mode defers on it, never failing the whole campaign (SH-*).
//
// FAILS-ON-REVERT: dropping the pacer from the loop fails D-PACE; sending on a grant error fails
// D-GRANT-FAIL; removing "complained" from RESUME_TERMINAL_STATUSES fails D-COMPLAINED; dropping
// the guard fails D-GUARD-ON; adding Feedback-ID unconditionally fails D-OFF; deferring in shadow
// fails SH-GUARD / SH-GRANT; failing the campaign on a guard error fails D-GUARD-FAIL.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { processClaimedCampaigns } from "./index.ts";
import {
  ChunkPacer,
  feedbackHeaders,
  isCampaignStoppedError,
  orderByEngagement,
  parseDeliverabilityConfig,
  wantsFor,
} from "./deliverability.ts";

const CAMPAIGN_ID = "49620000-0000-4000-8000-0000000000c1";
const BRAND_ID = "49620000-0000-4000-8000-0000000000b1";
const AUDIENCE_ID = "49620000-0000-4000-8000-0000000000a1";

const OFF = {
  pacing_mode: "off",
  engagement_order_mode: "off",
  reputation_mode: "off",
  suppression_mode: "off",
  sending_tiers_mode: "off",
  news_domain_mode: "off",
  feedback_id_header: false,
  link_host: "https://usemingla.com/m",
  manual_hold_active: false,
  manual_hold_brand_ids: [],
};

interface Op {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  values: unknown;
  filters: Array<[string, string, unknown]>;
}

type Rpc = (args: Record<string, unknown>) => { data: unknown; error: unknown };

function contact(email: string) {
  return {
    contact_key: email,
    display_name: email.split("@")[0],
    first_name: email.split("@")[0],
    raw_email: email,
    raw_phone: null,
    order_count: 0,
    total_spend_minor: 0,
    total_spend_currency: "USD",
    last_event_id: null,
    last_event_name: null,
    last_purchase_at: null,
    email_marketing_ok: true,
    sms_marketing_ok: false,
    receive_reason: "follows",
  };
}

function fake(input: {
  config?: Record<string, unknown>;
  emails: string[];
  rpcs?: Record<string, Rpc>;
  priorRows?: Array<{ id: string; recipient_email: string; status: string; attempt_count: number }>;
  pinnedDomain?: string | null;
  /** The n-th (1-based) marketing_messages insert answers this error (e.g. campaign_stopped). */
  messageInsertError?: (n: number) => { message: string; code?: string } | null;
}) {
  const ops: Op[] = [];
  let messageInsertCount = 0;
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const rpcs: Record<string, Rpc> = {
    mkt_deliverability_config_v1: () => ({ data: { ...OFF, ...(input.config ?? {}) }, error: null }),
    biz_marketing_circle_send_audience_v1: () => ({
      data: { brand_id: BRAND_ID, rows: input.emails.map(contact) },
      error: null,
    }),
    ...(input.rpcs ?? {}),
  };
  const from = (table: string) => {
    const op: Op = { table, op: "select", values: null, filters: [] };
    let recorded = false;
    const record = () => {
      if (!recorded) {
        ops.push(op);
        recorded = true;
      }
    };
    let answer: { data: unknown; error: unknown } | null = null;
    const result = (): { data: unknown; error: unknown } => {
      if (answer !== null) return answer;
      if (op.op === "select" && table === "marketing_messages") {
        answer = { data: input.priorRows ?? [], error: null };
      } else if (op.op === "insert" && table === "marketing_messages" && input.messageInsertError !== undefined) {
        messageInsertCount += 1;
        answer = { data: null, error: input.messageInsertError(messageInsertCount) };
      } else {
        answer = { data: null, error: null };
      }
      return answer;
    };
    // deno-lint-ignore no-explicit-any
    const chain: any = {
      select() {
        return chain;
      },
      eq(c: string, v: unknown) {
        op.filters.push(["eq", c, v]);
        return chain;
      },
      in(c: string, v: unknown) {
        op.filters.push(["in", c, v]);
        return chain;
      },
      is(c: string, v: unknown) {
        op.filters.push(["is", c, v]);
        return chain;
      },
      limit() {
        return chain;
      },
      order() {
        return chain;
      },
      insert(values: unknown) {
        op.op = "insert";
        op.values = values;
        record();
        return chain;
      },
      update(values: unknown) {
        op.op = "update";
        op.values = values;
        record();
        return chain;
      },
      delete() {
        op.op = "delete";
        record();
        return chain;
      },
      maybeSingle() {
        record();
        if (table === "marketing_audiences") {
          return Promise.resolve({
            data: { id: AUDIENCE_ID, brand_id: BRAND_ID, query_definition: { kind: "brand_followers", brand_id: BRAND_ID } },
            error: null,
          });
        }
        if (table === "brands") {
          return Promise.resolve({
            data: { id: BRAND_ID, name: "Lantern Room", slug: "lanternroom", contact_email: null, cover_media_url: null, cover_media_type: null },
            error: null,
          });
        }
        if (table === "marketing_campaigns" && op.op === "select") {
          return Promise.resolve({ data: { sending_domain: input.pinnedDomain ?? null }, error: null });
        }
        if (table === "marketing_messages" && op.op === "update") {
          const id = op.filters.find(([, c]) => c === "id")?.[2];
          return Promise.resolve({ data: { id, ...(op.values as Record<string, unknown>) }, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        record();
        return Promise.resolve(result()).then(resolve, reject);
      },
    };
    return chain;
  };
  return {
    ops,
    rpcCalls,
    from,
    rpc(name: string, args: Record<string, unknown> = {}) {
      rpcCalls.push({ name, args });
      const handler = rpcs[name];
      return Promise.resolve(handler ? handler(args) : { data: null, error: null });
    },
  };
}

interface Sent {
  body: Record<string, unknown>;
}

async function run(client: ReturnType<typeof fake>) {
  const sent: Sent[] = [];
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      sent.push({ body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    }
    n += 1;
    return Promise.resolve(new Response(JSON.stringify({ id: `re_${n}` }), { status: 200 }));
    // deno-lint-ignore no-explicit-any
  }) as any;
  Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", "issue-4962-test-secret-not-a-real-key-0123456789");
  try {
    const summary = await processClaimedCampaigns(
      client,
      [{
        id: CAMPAIGN_ID,
        account_id: BRAND_ID,
        brand_id: BRAND_ID,
        audience_id: AUDIENCE_ID,
        channel: "email",
        channel_payload: { kind: "email", subject: "Friday", body_html: '<p>Doors at 9. <a href="https://example.test/e">See</a></p>', body_text: "Doors at 9." },
        name: "Lantern Room Friday",
        scheduled_for: null,
      }] as never,
      { live: true, resendApiKey: "re_test" },
    );
    return { sent, summary };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const messageInserts = (c: ReturnType<typeof fake>) =>
  c.ops.filter((o) => o.table === "marketing_messages" && o.op === "insert")
    .flatMap((o) => Array.isArray(o.values) ? o.values : [o.values]) as Array<Record<string, unknown>>;
const clickInserts = (c: ReturnType<typeof fake>) =>
  c.ops.filter((o) => o.table === "marketing_clicks" && o.op === "insert");
const rpcNames = (c: ReturnType<typeof fake>) => c.rpcCalls.map((r) => r.name);

const EMAILS = ["ada@gmail.com", "bo@icloud.com", "cy@yahoo.com"];

Deno.test("D-OFF every mode off: same request bodies, no new rule asked, nothing new written", async () => {
  const c = fake({ emails: EMAILS });
  const { sent } = await run(c);
  assertEquals(sent.length, 3);
  for (const s of sent) {
    assertEquals(Object.keys(s.body).sort(), ["from", "headers", "html", "reply_to", "subject", "text", "to"]);
    assertEquals(Object.keys(s.body.headers as Record<string, unknown>).sort(), ["List-Unsubscribe", "List-Unsubscribe-Post"]);
    assertEquals(s.body.from, "Lantern Room <lanternroom@campaigns.usemingla.com>");
    assertStringIncludes(String(s.body.html), "https://usemingla.com/m/");
  }
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), EMAILS, "resolved order kept");
  const names = rpcNames(c);
  for (const forbidden of [
    "mkt_email_deliverable_v1", "mkt_email_engagement_v1", "mkt_pacing_grant_v1",
    "mkt_brand_sending_identity_v1", "mkt_campaign_deliverability_note_v1", "mkt_deliverability_alert_enqueue_v1",
  ]) assert(!names.includes(forbidden), forbidden);
  assertEquals(names.filter((n) => n === "mkt_deliverability_config_v1").length, 1);
  const updates = c.ops.filter((o) => o.table === "marketing_messages" && o.op === "update")
    .map((o) => o.values as Record<string, unknown>);
  assert(updates.every((u) => !("failure_reason" in u) || u.failure_reason !== "paced"));
  assert(updates.some((u) => u.tracking_sender_domain === "campaigns.usemingla.com"));
});

Deno.test("D-CONFIG an unreadable config reads all-off (today) and still sends", async () => {
  const c = fake({
    emails: EMAILS,
    rpcs: { mkt_deliverability_config_v1: () => ({ data: null, error: { message: "missing" } }) },
  });
  const { sent } = await run(c);
  assertEquals(sent.length, 3);
  assertEquals(parseDeliverabilityConfig({ pacing_mode: "ON", reputation_mode: "warn_only", link_host: "https://evil.test/m" }), {
    ...OFF,
    reputation_mode: "warn_only",
  } as never);
});

Deno.test("D-ORDER engaged first: hot, then warm, then cold (soft-bounced last), stable", async () => {
  const c = fake({
    emails: ["c1@gmail.com", "w1@gmail.com", "h1@gmail.com", "s1@gmail.com", "c2@gmail.com"],
    config: { engagement_order_mode: "on" },
    rpcs: {
      mkt_email_engagement_v1: () => ({
        data: [
          { email: "c1@gmail.com", provider: "gmail", tier: "cold", last_signal_at: null, soft_bounced: false },
          { email: "w1@gmail.com", provider: "gmail", tier: "warm", last_signal_at: "2026-12-01T00:00:00Z", soft_bounced: false },
          { email: "h1@gmail.com", provider: "gmail", tier: "hot", last_signal_at: "2026-12-10T00:00:00Z", soft_bounced: false },
          { email: "s1@gmail.com", provider: "gmail", tier: "cold", last_signal_at: null, soft_bounced: true },
          { email: "c2@gmail.com", provider: "gmail", tier: "cold", last_signal_at: null, soft_bounced: false },
        ],
        error: null,
      }),
    },
  });
  const { sent } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), ["h1@gmail.com", "w1@gmail.com", "c1@gmail.com", "c2@gmail.com", "s1@gmail.com"]);
  // Pure helper: newest signal first inside a tier, then the original order.
  const tiers = new Map([
    ["a@x.test", { provider: "other" as const, tier: "hot" as const, lastSignalAt: "2026-01-01T00:00:00Z", softBounced: false }],
    ["b@x.test", { provider: "other" as const, tier: "hot" as const, lastSignalAt: "2026-06-01T00:00:00Z", softBounced: false }],
  ]);
  assertEquals(orderByEngagement(["a@x.test", "b@x.test", "z@x.test"], (e) => e, tiers), ["b@x.test", "a@x.test", "z@x.test"]);
});

Deno.test("D-PACE paced recipients wait: deferred/paced with a slot, attempt_count untouched, no click rows, no send, paced_at once", async () => {
  const c = fake({
    emails: EMAILS,
    config: { pacing_mode: "on" },
    rpcs: {
      mkt_email_engagement_v1: () => ({
        data: [
          { email: "ada@gmail.com", provider: "gmail", tier: "hot" },
          { email: "bo@icloud.com", provider: "apple", tier: "cold" },
          { email: "cy@yahoo.com", provider: "yahoo", tier: "cold" },
        ],
        error: null,
      }),
      mkt_pacing_grant_v1: (args) => {
        const wants = args.p_wants as Array<{ provider: string; tier: string | null; n: number }>;
        return {
          data: {
            mode: "on",
            held: false,
            past_event: false,
            granted: wants.map((w) => ({
              ...w,
              n: w.provider === "gmail" ? w.n : 0,
              wanted: w.n,
              next_at: w.provider === "gmail" ? null : "2026-12-20T00:00:00.000Z",
            })),
          },
          error: null,
        };
      },
    },
  });
  const { sent, summary } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), ["ada@gmail.com"]);
  const grant = c.rpcCalls.find((r) => r.name === "mkt_pacing_grant_v1");
  assertEquals(grant?.args.p_source, "host_blast");
  assertEquals(grant?.args.p_sending_domain, "campaigns.usemingla.com");
  // engagement off → tiers are not passed to the grant while pacing is on.
  assertEquals((grant?.args.p_wants as Array<{ tier: unknown }>).every((w) => w.tier === null), true);
  const parked = messageInserts(c).filter((r) => r.failure_reason === "paced");
  assertEquals(parked.map((r) => r.recipient_email).sort(), ["bo@icloud.com", "cy@yahoo.com"]);
  for (const r of parked) {
    assertEquals(r.status, "deferred");
    assertEquals(r.next_attempt_at, "2026-12-20T00:00:00.000Z");
    assert(!("attempt_count" in r), "no send was attempted");
  }
  assertEquals(clickInserts(c).length, 1, "click rows only for the email actually sent");
  assertEquals(c.rpcCalls.filter((r) => r.name === "mkt_campaign_deliverability_note_v1" && r.args.p_paced === true).length, 1);
  assertEquals(summary.deferred, 2);
});

Deno.test("D-GRANT-FAIL a grant read failure sends nothing, defers 5 minutes and alerts once", async () => {
  const before = Date.now();
  const c = fake({
    emails: EMAILS,
    config: { pacing_mode: "on" },
    rpcs: { mkt_pacing_grant_v1: () => ({ data: null, error: { message: "boom" } }) },
  });
  const { sent } = await run(c);
  assertEquals(sent.length, 0);
  const parked = messageInserts(c);
  assertEquals(parked.length, 3);
  for (const r of parked) {
    assertEquals([r.status, r.failure_reason], ["deferred", "paced"]);
    const at = Date.parse(String(r.next_attempt_at));
    assert(at >= before + 4 * 60_000 && at <= Date.now() + 6 * 60_000, String(r.next_attempt_at));
  }
  const alerts = c.rpcCalls.filter((r) => r.name === "mkt_deliverability_alert_enqueue_v1");
  assertEquals(alerts.length, 1);
  assertEquals(alerts[0].args.p_kind, "pacing_grant_failed");
  assertEquals(clickInserts(c).length, 0);
});

Deno.test("D-HELD a hold mid-run defers the remainder as held (rechecked in an hour) and ends the loop", async () => {
  let calls = 0;
  const c = fake({
    emails: Array.from({ length: 30 }, (_, i) => `p${i}@gmail.com`),
    config: { reputation_mode: "on" },
    rpcs: {
      mkt_pacing_grant_v1: (args) => {
        calls += 1;
        const wants = args.p_wants as Array<{ provider: string; tier: null; n: number }>;
        return calls === 1
          ? { data: { mode: "off", held: false, past_event: false, granted: wants.map((w) => ({ ...w, wanted: w.n })) }, error: null }
          : { data: { mode: "off", held: true, past_event: false, granted: [] }, error: null };
      },
    },
  });
  const { sent } = await run(c);
  assertEquals(sent.length, 25, "the first chunk was granted, the second found the brand held");
  const held = messageInserts(c).filter((r) => r.failure_reason === "held");
  assertEquals(held.length, 5);
  for (const r of held) {
    assertEquals(r.status, "deferred");
    const wait = Date.parse(String(r.next_attempt_at)) - Date.now();
    assert(wait > 55 * 60_000 && wait <= 60 * 60_000, String(wait));
  }
  assertEquals(calls, 2);
});

Deno.test("D-PAST-EVENT at the event deadline the rest is not sent: failed/paced_past_event", async () => {
  const c = fake({
    emails: EMAILS,
    config: { pacing_mode: "on" },
    rpcs: { mkt_pacing_grant_v1: () => ({ data: { mode: "on", held: false, past_event: true, granted: [] }, error: null }) },
  });
  const { sent } = await run(c);
  assertEquals(sent.length, 0);
  const rows = messageInserts(c);
  assertEquals(rows.length, 3);
  for (const r of rows) assertEquals([r.status, r.failure_reason, r.next_attempt_at], ["failed", "paced_past_event", null]);
});

Deno.test("D-RESUME a paced pass reuses rows (no second insert) and never re-sends; complained is final", async () => {
  const c = fake({
    emails: EMAILS,
    config: { pacing_mode: "on" },
    priorRows: [
      { id: "m-ada", recipient_email: "ada@gmail.com", status: "sent", attempt_count: 0 },
      { id: "m-bo", recipient_email: "bo@icloud.com", status: "deferred", attempt_count: 0 },
      { id: "m-cy", recipient_email: "cy@yahoo.com", status: "complained", attempt_count: 0 },
    ],
    rpcs: {
      mkt_pacing_grant_v1: (args) => ({
        data: {
          mode: "on", held: false, past_event: false,
          granted: (args.p_wants as Array<{ provider: string; n: number }>).map((w) => ({ ...w, tier: null, wanted: w.n })),
        },
        error: null,
      }),
    },
  });
  const { sent } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), ["bo@icloud.com"], "only the waiting one goes");
  assertEquals(messageInserts(c).length, 0, "the waiting row is reused, never inserted twice");
  const grant = c.rpcCalls.find((r) => r.name === "mkt_pacing_grant_v1");
  assertEquals((grant?.args.p_wants as Array<{ n: number }>).reduce((a, w) => a + w.n, 0), 1);
});

Deno.test("D-COMPLAINED even with every mode off a complained recipient is never re-picked", async () => {
  const c = fake({
    emails: EMAILS,
    priorRows: [{ id: "m-cy", recipient_email: "cy@yahoo.com", status: "complained", attempt_count: 0 }],
  });
  const { sent } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), ["ada@gmail.com", "bo@icloud.com"]);
});

Deno.test("D-GUARD-ON suppression on: blocked addresses are not sent and are counted", async () => {
  const c = fake({
    emails: EMAILS,
    config: { suppression_mode: "on" },
    rpcs: {
      mkt_email_deliverable_v1: () => ({ data: [{ email: "bo@icloud.com", blocked_reason: "undeliverable" }], error: null }),
    },
  });
  const { sent } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), ["ada@gmail.com", "cy@yahoo.com"]);
  const note = c.rpcCalls.find((r) => r.name === "mkt_campaign_deliverability_note_v1");
  assertEquals(note?.args.p_skipped, 1);
  assertEquals(messageInserts(c).some((r) => r.recipient_email === "bo@icloud.com"), false);
});

Deno.test("D-GUARD-SHADOW suppression shadow: counts only, everyone is sent, nothing noted", async () => {
  const c = fake({
    emails: EMAILS,
    config: { suppression_mode: "shadow" },
    rpcs: {
      mkt_email_deliverable_v1: () => ({ data: [{ email: "bo@icloud.com", blocked_reason: "undeliverable" }], error: null }),
    },
  });
  const { sent } = await run(c);
  assertEquals(sent.length, 3);
  assert(!rpcNames(c).includes("mkt_campaign_deliverability_note_v1"));
});

Deno.test("D-GUARD-FAIL suppression on: a guard read failure defers everyone 5 minutes by name and alerts; the campaign is not failed", async () => {
  const before = Date.now();
  const c = fake({
    emails: EMAILS,
    config: { suppression_mode: "on" },
    rpcs: { mkt_email_deliverable_v1: () => ({ data: null, error: { message: "down" } }) },
  });
  const { sent } = await run(c);
  assertEquals(sent.length, 0, "never sent unchecked");
  const parked = messageInserts(c);
  assertEquals(parked.map((r) => r.recipient_email).sort(), [...EMAILS].sort());
  for (const r of parked) {
    assertEquals(r.status, "deferred");
    assertEquals(r.failure_reason, "suppression_check_failed");
    assert(Date.parse(String(r.next_attempt_at)) >= before + 4 * 60 * 1000);
  }
  const failed = c.ops.find((o) => o.table === "marketing_campaigns" && o.op === "update" &&
    (o.values as Record<string, unknown>).status === "failed");
  assertEquals(failed, undefined, "the whole campaign is never failed for a read error");
  const alert = c.rpcCalls.filter((r) => r.name === "mkt_deliverability_alert_enqueue_v1");
  assertEquals(alert.length, 1);
  assertEquals(alert[0].args.p_kind, "suppression_check_failed");
});

/** Today's sends for the same audience with every mode off (the main baseline for SH-*). */
async function mainBaseline() {
  const c = fake({ emails: EMAILS });
  const { sent } = await run(c);
  return { sent: sent.map((s) => (s.body.to as string[])[0]), inserts: messageInserts(c).map((r) => r.status) };
}

Deno.test("SH-GUARD suppression shadow + a guard read error: sends exactly as main, nothing deferred or failed", async () => {
  const main = await mainBaseline();
  const c = fake({
    emails: EMAILS,
    config: { suppression_mode: "shadow" },
    rpcs: { mkt_email_deliverable_v1: () => ({ data: null, error: { message: "down" } }) },
  });
  const { sent } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), main.sent);
  assertEquals(messageInserts(c).map((r) => r.status), main.inserts);
  assert(!c.ops.some((o) => o.table === "marketing_campaigns" && o.op === "update" &&
    (o.values as Record<string, unknown>).status === "failed"));
  assert(!rpcNames(c).includes("mkt_deliverability_alert_enqueue_v1"));
});

Deno.test("SH-GRANT pacing shadow + a grant read error: sends exactly as main, nothing paced", async () => {
  const main = await mainBaseline();
  const c = fake({
    emails: EMAILS,
    config: { pacing_mode: "shadow" },
    rpcs: { mkt_pacing_grant_v1: () => ({ data: null, error: { message: "boom" } }) },
  });
  const { sent } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), main.sent);
  assert(messageInserts(c).every((r) => r.status !== "deferred"));
  assert(!rpcNames(c).includes("mkt_campaign_deliverability_note_v1"), "paced_at never stamped");
  assert(!rpcNames(c).includes("mkt_deliverability_alert_enqueue_v1"));
});

Deno.test("SH-ALL every mode shadow + every read erroring: still exactly main", async () => {
  const main = await mainBaseline();
  const err = () => ({ data: null, error: { message: "down" } });
  const c = fake({
    emails: EMAILS,
    config: { pacing_mode: "shadow", engagement_order_mode: "shadow", suppression_mode: "shadow", reputation_mode: "shadow" },
    rpcs: { mkt_email_deliverable_v1: err, mkt_pacing_grant_v1: err, mkt_email_engagement_v1: err },
  });
  const { sent } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), main.sent);
  assertEquals(messageInserts(c).map((r) => r.status), main.inserts);
});

Deno.test("HM-EDGE a staff hold is honoured with every mode off: the grant is asked and held recipients wait", async () => {
  const c = fake({
    emails: EMAILS,
    config: { manual_hold_active: true, manual_hold_brand_ids: [BRAND_ID] },
    rpcs: {
      mkt_pacing_grant_v1: () => ({
        data: { mode: "off", held: true, past_event: false, granted: [] },
        error: null,
      }),
    },
  });
  const { sent } = await run(c);
  assertEquals(sent.length, 0);
  assert(messageInserts(c).every((r) => r.status === "deferred" && r.failure_reason === "held"));
  // With no staff hold anywhere the same all-off config asks nothing (D-OFF covers the rest).
  const off = fake({ emails: EMAILS });
  await run(off);
  assert(!rpcNames(off).includes("mkt_pacing_grant_v1"));  // #4962 retest P3: a staff hold on ANOTHER brand leaves this brand's all-off send exactly main.
  const other = fake({
    emails: EMAILS,
    config: { manual_hold_active: true, manual_hold_brand_ids: ["49620000-0000-4000-8000-0000000000b9"] },
  });
  assertEquals((await run(other)).sent.length, 3);
  assert(!rpcNames(other).includes("mkt_pacing_grant_v1"));
});

Deno.test("D-FEEDBACK Feedback-ID and tags only when the switch is on; idempotency key unchanged", async () => {
  const c = fake({ emails: ["ada@gmail.com"], config: { feedback_id_header: true } });
  const realFetch = globalThis.fetch;
  const keys: string[] = [];
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = ((_u: string | URL | Request, init?: RequestInit) => {
    keys.push(String((init?.headers as Record<string, string>)["Idempotency-Key"]));
    bodies.push(JSON.parse(String(init?.body ?? "{}")));
    return Promise.resolve(new Response(JSON.stringify({ id: "re_1" }), { status: 200 }));
    // deno-lint-ignore no-explicit-any
  }) as any;
  try {
    await processClaimedCampaigns(c, [{ id: CAMPAIGN_ID, account_id: BRAND_ID, brand_id: BRAND_ID, audience_id: AUDIENCE_ID, channel: "email", channel_payload: { kind: "email", subject: "Friday", body_html: "<p>Hi</p>" }, name: "x", scheduled_for: null }] as never, { live: true, resendApiKey: "re_test" });
  } finally {
    globalThis.fetch = realFetch;
  }
  assertEquals(keys, [`campaign:${CAMPAIGN_ID}:ada@gmail.com`]);
  const headers = bodies[0].headers as Record<string, string>;
  assertEquals(headers["Feedback-ID"], "49620000:49620000:blast:mingla");
  assertEquals(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assertEquals(bodies[0].tags, [
    { name: "brand_id", value: BRAND_ID },
    { name: "stream", value: "host_blast" },
    { name: "sending_domain", value: "campaigns" },
  ]);
  // Tag values are Resend-safe (letters, numbers, _ and -).
  for (const tag of feedbackHeaders({ campaignId: CAMPAIGN_ID, brandId: BRAND_ID, stream: "host_blast", sendingDomain: "updates.usemingla.com" }).tags) {
    assert(/^[A-Za-z0-9_-]+$/.test(tag.value), tag.value);
  }
});

Deno.test("D-TIER sending tiers on: From and tracking domain follow the tier; the pin wins over a later graduation", async () => {
  const fresh = fake({
    emails: ["ada@gmail.com"],
    config: { sending_tiers_mode: "on" },
    rpcs: {
      mkt_brand_sending_identity_v1: () => ({ data: { domain: "updates.usemingla.com", tier: "updates", reason: "new_brand", mode: "on" }, error: null }),
      mkt_campaign_deliverability_note_v1: (args) => ({ data: args.p_sending_domain ?? null, error: null }),
    },
  });
  const first = await run(fresh);
  assertEquals(first.sent[0].body.from, "Lantern Room <lanternroom@updates.usemingla.com>");
  const terminal = fresh.ops.find((o) => o.table === "marketing_messages" && o.op === "update" &&
    (o.values as Record<string, unknown>).status === "sent");
  assertEquals((terminal?.values as Record<string, unknown>).tracking_sender_domain, "updates.usemingla.com");
  assertEquals(fresh.rpcCalls.find((r) => r.name === "mkt_campaign_deliverability_note_v1")?.args.p_sending_domain, "updates.usemingla.com");

  // A resumed pass: the campaign is pinned to updates. although the brand has graduated since.
  const resumed = fake({
    emails: ["ada@gmail.com"],
    config: { sending_tiers_mode: "on" },
    pinnedDomain: "updates.usemingla.com",
    rpcs: {
      mkt_brand_sending_identity_v1: () => ({ data: { domain: "campaigns.usemingla.com", tier: "campaigns", reason: "established", mode: "on" }, error: null }),
    },
  });
  const second = await run(resumed);
  assertEquals(second.sent[0].body.from, "Lantern Room <lanternroom@updates.usemingla.com>");
  assert(!rpcNames(resumed).includes("mkt_brand_sending_identity_v1"), "the pin is read first");
});

Deno.test("D-TIER-SHADOW shadow sends from campaigns. and records the would-be domain on the ledger only", async () => {
  const c = fake({
    emails: ["ada@gmail.com"],
    config: { sending_tiers_mode: "shadow", pacing_mode: "shadow" },
    rpcs: {
      mkt_brand_sending_identity_v1: () => ({ data: { domain: "campaigns.usemingla.com", mode: "shadow", shadow_domain: "updates.usemingla.com" }, error: null }),
      mkt_pacing_grant_v1: (args) => ({
        data: { mode: "shadow", held: false, past_event: false, granted: (args.p_wants as Array<{ provider: string; n: number }>).map((w) => ({ ...w, tier: null, wanted: w.n })) },
        error: null,
      }),
    },
  });
  const { sent } = await run(c);
  assertEquals(sent[0].body.from, "Lantern Room <lanternroom@campaigns.usemingla.com>");
  const grant = c.rpcCalls.find((r) => r.name === "mkt_pacing_grant_v1");
  assertEquals([grant?.args.p_sending_domain, grant?.args.p_shadow_domain], ["campaigns.usemingla.com", "updates.usemingla.com"]);
  assert(!rpcNames(c).includes("mkt_campaign_deliverability_note_v1"), "nothing pinned in shadow");
});

Deno.test("D-IDENTITY-FAIL an identity read failure sends from campaigns. and alerts once", async () => {
  const c = fake({
    emails: ["ada@gmail.com"],
    config: { sending_tiers_mode: "on" },
    rpcs: { mkt_brand_sending_identity_v1: () => ({ data: null, error: { message: "down" } }) },
  });
  const { sent } = await run(c);
  assertEquals(sent[0].body.from, "Lantern Room <lanternroom@campaigns.usemingla.com>");
  const alerts = c.rpcCalls.filter((r) => r.name === "mkt_deliverability_alert_enqueue_v1");
  assertEquals(alerts.map((a) => a.args.p_kind), ["identity_read_failed"]);
});

Deno.test("D-LINK the link host setting moves promo links to r.campaigns.; anything else keeps today's host", async () => {
  const promo = await run(fake({ emails: ["ada@gmail.com"], config: { link_host: "https://r.campaigns.usemingla.com/m" } }));
  assertStringIncludes(String(promo.sent[0].body.html), "https://r.campaigns.usemingla.com/m/");
  const odd = await run(fake({ emails: ["ada@gmail.com"], config: { link_host: "https://evil.test/m" } }));
  assertStringIncludes(String(odd.sent[0].body.html), "https://usemingla.com/m/");
});

Deno.test("D-PACER chunks of 25, wants grouped in first-seen order", async () => {
  const plan = Array.from({ length: 60 }, (_, i) => ({ provider: (i % 2 ? "gmail" : "apple") as "gmail" | "apple", tier: "hot" as const }));
  assertEquals(wantsFor(plan.slice(0, 4)), [{ provider: "apple", tier: "hot", n: 2 }, { provider: "gmail", tier: "hot", n: 2 }]);
  const calls: number[] = [];
  const pacer = new ChunkPacer({
    supabase: {
      rpc: (_n: string, a: Record<string, unknown>) => {
        const wants = a.p_wants as Array<{ provider: string; tier: string; n: number }>;
        calls.push(wants.reduce((s, w) => s + w.n, 0));
        return Promise.resolve({ data: { mode: "on", held: false, past_event: false, granted: wants.map((w) => ({ ...w, wanted: w.n })) }, error: null });
      },
    },
    campaignId: CAMPAIGN_ID,
    brandId: BRAND_ID,
    source: "host_blast",
    sendingDomain: "campaigns.usemingla.com",
    shadowDomain: null,
  });
  for (let i = 0; i < plan.length; i += 1) assertEquals((await pacer.admit(plan, i)).kind, "send");
  assertEquals(calls, [25, 25, 10]);
});

Deno.test("D-STOP the host stopped it mid-pass: the loop ends on campaign_stopped, nothing more is sent, no re-park", async () => {
  const c = fake({
    emails: EMAILS,
    messageInsertError: (n) => n >= 2 ? { message: "campaign_stopped", code: "55000" } : null,
  });
  const { sent, summary } = await run(c);
  assertEquals(sent.map((s) => (s.body.to as string[])[0]), ["ada@gmail.com"], "only the one queued before the stop");
  assertEquals(summary.failed, 0, "a stop is not a failed campaign");
  const campaignWrites = c.ops.filter((o) => o.table === "marketing_campaigns" && o.op === "update")
    .map((o) => o.values as Record<string, unknown>);
  assert(!campaignWrites.some((v) => v.status === "scheduled" || v.status === "failed"), "never re-parked or failed");
  assert(rpcNames(c).includes("mkt_finalize_campaign"), "the count is still finalized (the trigger keeps it stopped)");
  assert(isCampaignStoppedError({ message: "campaign_stopped" }) && !isCampaignStoppedError({ message: "duplicate key" }));
});
