// #4959 Admin texts — tester retest suite: the REAL SMS adapter + the fetch observer + the drain, with only the network
// stubbed (no injected `send`), so the observer's classification is proven on what the adapter really does.
//
//   RT-1  Termii 200 with no message_id (accepted, id lost) → final outcome_unknown; a second drain never resends.
//   RT-2  a connection that breaks after the request left ("connection reset") → final outcome_unknown, never resent.
//   RT-3  Termii 400 "Route not configured" → final route_not_set_up after one call.
//   RT-4  a refused connection, then Twilio 503 → retried (each a clear non-acceptance), then accepted once.
//   RT-5  Twilio 201 whose body can't be parsed (accepted, adapter can't read the SID) → outcome_unknown, not retried.
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { parseSmsCountrySwitches } from "../_shared/smsCountrySwitches.ts";
import { processClaimedTextCampaign, type TextDeps } from "./text.ts";

type Row = Record<string, unknown>;
type Net = (url: string, init?: RequestInit) => Promise<Response>;

// One stub for the whole file: the observer wraps globalThis.fetch once, so the stub dispatches to `net`.
let net: Net = () => Promise.reject(new Error("no network in tests"));
const calls: string[] = [];
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  calls.push(url);
  return net(url, init);
}) as typeof fetch;

for (const [k, v] of Object.entries({
  TERMII_API_KEY: "t", TERMII_BASE_URL: "https://termii.test", TERMII_SENDER_ID: "Mingla",
  TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32), TWILIO_AUTH_TOKEN: "x", TWILIO_MESSAGING_SERVICE_SID: "MG" + "d".repeat(32),
  SMS_LIVE_ENABLED_NG: "true", SMS_LIVE_ENABLED_US: "true",
})) Deno.env.set(k, v);

const SWITCHES = parseSmsCountrySwitches({
  marketingServiceSid: "MG" + "c".repeat(32),
  countries: [
    { country: "NG", marketingEnabled: true, sender: "termii", registrationRequired: false, registrationDone: false },
    { country: "US", marketingEnabled: true, sender: "toll_free", registrationRequired: false, registrationDone: false },
  ],
}, { US: true, NG: true });

function db(rows: Row[]) {
  const tables: Record<string, Row[]> = {
    admin_email_log: [{ id: "c-1", channel: "text", status: "sending", text_body: "Mingla: hi", audience: { mode: "people" } }],
    admin_text_recipient_deliveries: rows.map((r, i) => ({
      id: `d-${i}`, campaign_id: "c-1", person_key: `p-${i}`, status: "pending", attempts: 0,
      next_attempt_at: "2026-01-01T00:00:00Z", provider_attempted_at: null, personalization: {}, segments: 1,
      optout_code: r.route === "toll_free" ? null : `code000${i}`, ...r,
    })),
    channel_suppressions: [],
    marketing_unsubscribes: [],
  };
  function chain(source: () => Row[]) {
    const filters: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null;
    let head = false;
    let single = false;
    let limit: number | null = null;
    const run = () => {
      let hit = source().filter((r) => filters.every((f) => f(r)));
      if (patch) for (const r of hit) Object.assign(r, patch);
      const count = hit.length;
      if (limit !== null) hit = hit.slice(0, limit);
      if (single) return { data: hit[0] ?? null, error: null, count };
      return { data: head ? null : hit.map((r) => ({ ...r })), error: null, count };
    };
    const api: Record<string, unknown> = {
      select: (_c?: string, o?: { head?: boolean }) => ((head = !!o?.head), api),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), api),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), api),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), api),
      not: () => api, order: () => api, range: () => api,
      limit: (n: number) => ((limit = n), api),
      update: (p: Row) => ((patch = p), api),
      insert: (r: Row) => (source().push({ id: crypto.randomUUID(), ...r }), api),
      maybeSingle: () => ((single = true), api), single: () => ((single = true), api),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return api;
  }
  return {
    tables,
    from: (t: string) => chain(() => (tables[t] ??= [])),
    rpc: (fn: string) => {
      if (fn !== "claim_admin_text_delivery_batch") throw new Error(`unexpected rpc ${fn}`);
      const due = tables.admin_text_recipient_deliveries.filter((r) =>
        Date.parse(String(r.next_attempt_at)) <= Date.now() &&
        (r.status === "held" || (["pending", "retrying"].includes(String(r.status)) && Number(r.attempts) < 3))
      );
      for (const r of due) r.status = "sending";
      return Promise.resolve({ data: due.map((r) => ({ ...r })), error: null });
    },
  };
}

// 12:00 UTC = 13:00 Lagos and 07:00 New York (closed) → use 17:00 UTC: 18:00 Lagos, 12:00 New York, both open.
const NOON = new Date("2026-12-19T17:00:00Z");
function deps(): TextDeps {
  return {
    expandAudience: () => Promise.reject(new Error("unused")),
    assertCountConfirmed: () => {},
    isAdminCaller: () => Promise.resolve(true),
    createEmailCampaign: () => Promise.reject(new Error("unused")),
    goalReachedAmong: () => Promise.resolve(new Set()),
    campaignGoal: () => null,
    scheduleBackground: () => {},
    now: () => NOON,
    loadSwitches: () => Promise.resolve(SWITCHES),
    loadRates: () => Promise.resolve([]),
    readConsent: (_db, keys) => Promise.resolve(new Map(keys.map((k) => [k, "yes"]))),
    newCode: () => "zzzz0000",
  };
}

async function drainTwice(d: ReturnType<typeof db>) {
  const campaign = d.tables.admin_email_log[0] as Row & { id: string };
  await processClaimedTextCampaign(d as never, campaign, deps());
  for (const r of d.tables.admin_text_recipient_deliveries) r.next_attempt_at = "2026-01-01T00:00:00Z";
  await processClaimedTextCampaign(d as never, campaign, deps());
}
const smsCalls = () => calls.filter((u) => /termii\.test|api\.twilio\.com/.test(u)).length;

Deno.test("#4959 RT-1 Termii 200 without a message id is final outcome_unknown, never resent", async () => {
  calls.length = 0;
  net = () => Promise.resolve(new Response(JSON.stringify({ code: "ok", message: "Successfully Sent" }), { status: 200 }));
  const d = db([{ recipient_phone: "+2348030000001", country: "NG", route: "termii" }]);
  await drainTwice(d);
  const [row] = d.tables.admin_text_recipient_deliveries;
  assertEquals([row.status, row.failed_reason], ["failed", "outcome_unknown"]);
  assertEquals(smsCalls(), 1);
});

Deno.test("#4959 RT-2 a connection reset after the request left is final, never resent", async () => {
  calls.length = 0;
  net = () => Promise.reject(new TypeError("error sending request: connection reset by peer"));
  const d = db([{ recipient_phone: "+2348030000002", country: "NG", route: "termii" }]);
  await drainTwice(d);
  const [row] = d.tables.admin_text_recipient_deliveries;
  assertEquals([row.status, row.failed_reason], ["failed", "outcome_unknown"]);
  assertEquals(smsCalls(), 1);
});

Deno.test("#4959 RT-3 Termii 'Route not configured' is final route_not_set_up after one call", async () => {
  calls.length = 0;
  net = () => Promise.resolve(new Response(JSON.stringify({ message: "Route not configured for this network" }), { status: 400 }));
  const d = db([{ recipient_phone: "+2348030000003", country: "NG", route: "termii" }]);
  await drainTwice(d);
  const [row] = d.tables.admin_text_recipient_deliveries;
  assertEquals([row.status, row.failed_reason], ["failed", "route_not_set_up"]);
  assertEquals(smsCalls(), 1);
});

Deno.test("#4959 RT-4 a refused connection and a Twilio 503 are retried; the third try is accepted once", async () => {
  calls.length = 0;
  const answers: Array<() => Promise<Response>> = [
    () => Promise.reject(new TypeError("tcp connect error: Connection refused (os error 61)")),
    () => Promise.resolve(new Response("busy", { status: 503 })),
    () => Promise.resolve(new Response(JSON.stringify({ sid: "SM1" }), { status: 201 })),
  ];
  net = () => (answers.shift() ?? (() => Promise.reject(new Error("a 4th call was made"))))();
  const d = db([{ recipient_phone: "+12125550123", country: "US", route: "toll_free" }]);
  const campaign = d.tables.admin_email_log[0] as Row & { id: string };
  for (let i = 0; i < 5; i += 1) {
    await processClaimedTextCampaign(d as never, campaign, deps());
    for (const r of d.tables.admin_text_recipient_deliveries) r.next_attempt_at = "2026-01-01T00:00:00Z";
  }
  const [row] = d.tables.admin_text_recipient_deliveries;
  assertEquals([row.status, row.provider_message_id, row.attempts], ["accepted", "SM1", 3]);
  assertEquals(smsCalls(), 3);
});

Deno.test("#4959 RT-5 Twilio 201 with an unreadable body is outcome_unknown, never retried", async () => {
  calls.length = 0;
  net = () => Promise.resolve(new Response("<html>gateway</html>", { status: 201 }));
  const d = db([{ recipient_phone: "+12125550124", country: "US", route: "toll_free" }]);
  await drainTwice(d);
  const [row] = d.tables.admin_text_recipient_deliveries;
  assertEquals([row.status, row.failed_reason], ["failed", "outcome_unknown"]);
  assertEquals(smsCalls(), 1);
});
