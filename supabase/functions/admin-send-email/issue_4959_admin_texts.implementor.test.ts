/**
 * #4959 Admin texts — the Text channel of Admin's Email screen (spec §6, §7 SC-2..SC-13, §8).
 *
 *   T-R1  numbers: E.164 and the country's length (a +234 number must be 14 characters), NANP area codes.
 *   T-R2  reach: every left-out reason counted once, in Admin's order; consent 'yes' for every app status;
 *         opt-outs by number and by account; US by toll-free; Canada off; staff, goal, same number twice.
 *   T-R3  hold: a Nigerian at 21:00 Lagos is held until 08:00 the next day; 09:00 sends now.
 *   T-R4  the cost tick and its server check; adapter outcomes (branch on status, retry cap 3).
 *   T-R5  create: full admins only; count tick; cost tick; a forged route is ignored; "Both" pairs two rows and a
 *         failed email leaves no text behind.
 *   T-R6  drain: held is held (never failed or skipped) and sent once the window opens without anyone acting;
 *         re-running the drain never texts a number twice; an MTN deferral is held; retries stop at 3; a STOP
 *         failure suppresses the number; an opt-out made after review is honoured.
 */
// MINGLA-INVARIANT: I-ADMIN-TEXT-ROUTE-FROM-SWITCHES | issue #4959 | an Admin text's route comes only from public.sms_country_switches (smsMarketingRouteFromSwitches); a route or sender in the request is ignored. (T-R5 forged route)
// MINGLA-INVARIANT: I-ADMIN-TEXT-CONSENT-YES | issue #4959 | an Admin text reaches only people whose marketing_consent is 'yes', whatever their app status. (T-R2)
// MINGLA-INVARIANT: I-ADMIN-TEXT-ADMIN-ONLY-SEND | issue #4959 | create_campaign with channel text or both is refused (403 text_admin_only) for anyone but a full admin; every teammate can still count and write one. (T-R5)
// MINGLA-INVARIANT: I-ADMIN-TEXT-HOLD-NOT-SKIP | issue #4959 | a person in Nigeria between 8 PM and 8 AM is held with held_until set and sent at 8 AM, never failed or skipped for the hour; nobody else is held (#4931). (T-R3, T-R6)
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  classifyProviderFailure,
  costConfirmationError,
  costTickNeeded,
  finalTextFor,
  heldUntilFor,
  newOptOutCode,
  personalizeTextBody,
  TEXT_REASONS,
  textOutcome,
  textReachFor,
  validateTextBody,
  validTextNumber,
} from "./textRules.ts";
import {
  handleTextAction,
  maskPhone,
  processClaimedTextCampaign,
  type TextDeps,
} from "./text.ts";
import { parseSmsCountrySwitches } from "../_shared/smsCountrySwitches.ts";
import { observeCall, observeSmsFetch, type ProviderObservation, recordObservation } from "./providerObserver.ts";
import type { SmsSendInput } from "../_shared/adapters/smsAdapter.ts";

type Row = Record<string, unknown>;

const MARKETING_SID = "MG" + "a".repeat(32);
function switches(on: Record<string, string>) {
  const countries = Object.entries(on).map(([country, sender]) => ({
    country,
    marketingEnabled: true,
    sender,
    registrationRequired: false,
    registrationDone: false,
  }));
  countries.push({ country: "CA", marketingEnabled: false, sender: "toll_free", registrationRequired: false, registrationDone: false });
  return parseSmsCountrySwitches({ marketingServiceSid: MARKETING_SID, countries }, { US: true, NG: true });
}
const SWITCHES = switches({ NG: "termii", US: "toll_free", GB: "marketing_service" });
const RATES = [
  { rateId: "termii-ng", provider: "termii" as const, country: "NG", currency: "NGN", unit: "sms_segment" as const, minorNumerator: 500, minorDenominator: 1, effectiveAt: "2026-01-01T00:00:00Z", expiresAt: "9999-12-31T23:59:59Z", sourceReference: "t" },
  { rateId: "twilio-us", provider: "twilio" as const, country: "US", currency: "USD", unit: "sms_segment" as const, minorNumerator: 83, minorDenominator: 100, effectiveAt: "2026-01-01T00:00:00Z", expiresAt: "9999-12-31T23:59:59Z", sourceReference: "t" },
  { rateId: "twilio-gb", provider: "twilio" as const, country: "GB", currency: "USD", unit: "sms_segment" as const, minorNumerator: 560, minorDenominator: 100, effectiveAt: "2026-01-01T00:00:00Z", expiresAt: "9999-12-31T23:59:59Z", sourceReference: "t" },
];
/** 1 NGN minor = 0.00069 USD; the converter only needs to be deterministic. */
const FX = () => ({
  convert: ({ subtotals }: { subtotals: Array<{ currency: string; estimatedCostMinor: number }> }) =>
    Promise.resolve({
      snapshotId: "fx",
      provider: "exchange_rate_api_open_v6" as const,
      converted: subtotals.map((s) => ({
        currency: s.currency,
        providerCostMinor: s.estimatedCostMinor,
        convertedCostMinor: s.currency === "USD" ? s.estimatedCostMinor : Math.ceil(s.estimatedCostMinor / 1450),
      })),
    }),
});

// 2026-12-19 10:00 Lagos = 09:00 UTC (inside every window used here); 21:00 Lagos = 20:00 UTC.
const LAGOS_10 = new Date("2026-12-19T09:00:00Z");
const LAGOS_21 = new Date("2026-12-19T20:00:00Z");
const US_NY_NOON = new Date("2026-12-19T17:00:00Z");

/** A small fake of the service client: tables with filters, RPC handlers, and a log of what was written. */
function fakeDb(init: { tables?: Record<string, Row[]>; rpc?: Record<string, (params: Row) => unknown> } = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(init.tables ?? {})) tables[name] = rows.map((r) => ({ ...r }));
  const writes: Array<{ table: string; op: string; row: Row }> = [];
  function chain(source: () => Row[], table: string | null) {
    const filters: Array<(row: Row) => boolean> = [];
    let op: "select" | "update" | "insert" | "delete" = "select";
    let patch: Row | null = null;
    let insertRows: Row[] = [];
    let head = false;
    let single: "none" | "maybe" | "one" = "none";
    let range: [number, number] | null = null;
    let limit: number | null = null;
    const run = () => {
      const rows = source();
      if (op === "insert" && table) {
        for (const row of insertRows) {
          const stored = { id: row.id ?? crypto.randomUUID(), ...row };
          rows.push(stored);
          writes.push({ table, op, row: stored });
        }
        return { data: insertRows, error: null };
      }
      let hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update" && patch) {
        for (const r of hit) {
          Object.assign(r, patch);
          if (table) writes.push({ table, op, row: { ...r } });
        }
      }
      if (op === "delete" && table) {
        tables[table] = rows.filter((r) => !hit.includes(r));
        for (const r of hit) writes.push({ table, op, row: r });
      }
      const count = hit.length;
      if (range) hit = hit.slice(range[0], range[1] + 1);
      if (limit !== null) hit = hit.slice(0, limit);
      if (single !== "none") return { data: hit[0] ? { ...hit[0] } : null, error: null, count };
      return { data: head ? null : hit.map((r) => ({ ...r })), error: null, count };
    };
    const api: Record<string, unknown> = {
      select: (_c?: string, opts?: { head?: boolean }) => {
        if (opts?.head) head = true;
        return api;
      },
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), api),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), api),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), api),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), api),
      not: (k: string, _op: string, v: unknown) => (filters.push((r) => (r[k] ?? null) !== v), api),
      ilike: () => api,
      or: () => api,
      order: () => api,
      range: (a: number, b: number) => ((range = [a, b]), api),
      limit: (n: number) => ((limit = n), api),
      update: (p: Row) => ((op = "update"), (patch = p), api),
      delete: () => ((op = "delete"), api),
      insert: (r: Row | Row[]) => ((op = "insert"), (insertRows = Array.isArray(r) ? r : [r]), api),
      maybeSingle: () => ((single = "maybe"), api),
      single: () => ((single = "one"), api),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return api;
  }
  const rpcCalls: Array<{ fn: string; params: Row }> = [];
  const db = {
    from: (table: string) => chain(() => (tables[table] ??= []), table),
    rpc: (fn: string, params: Row = {}) => {
      rpcCalls.push({ fn, params });
      const handler = init.rpc?.[fn];
      const value = handler ? handler(params) : null;
      if (Array.isArray(value)) return chain(() => value as Row[], null);
      const result = { data: value, error: null };
      return { ...chain(() => [], null), then: (res: (v: unknown) => unknown) => Promise.resolve(result).then(res) };
    },
    tables,
    writes,
    rpcCalls,
  };
  return db;
}

function person(over: Row): Row {
  return {
    person_key: `u:${over.user_id ?? crypto.randomUUID()}`,
    user_id: crypto.randomUUID(),
    email: null,
    first_name: "Ada",
    phone_e164: "+2348030000001",
    marketing_consent: "yes",
    is_internal: false,
    ...over,
  };
}

const NO_SUPPRESSIONS = { phones: new Set<string>(), userIds: new Set<string>() };
const BODY = "Mingla: hi {first_name}, what's on this weekend";

// ─── T-R1 ────────────────────────────────────────────────────────────────────
Deno.test("#4959 T-R1 a +234 number must be +234 and 10 digits (SC-6)", () => {
  assertEquals(validTextNumber("+2348030000001"), { ok: true, phone: "+2348030000001", country: "NG" });
  assertEquals(validTextNumber("+234803000000").ok, false);
  assertEquals((validTextNumber("+234803000000") as { reason: string }).reason, "number_wrong");
  assertEquals((validTextNumber("+23480300000011") as { reason: string }).reason, "number_wrong");
  assertEquals((validTextNumber("+23408030000001") as { reason: string }).reason, "number_wrong");
  assertEquals((validTextNumber("") as { reason: string }).reason, "no_phone");
  assertEquals((validTextNumber(null) as { reason: string }).reason, "no_phone");
  assertEquals((validTextNumber("hello") as { reason: string }).reason, "number_wrong");
});

Deno.test("#4959 T-R1 NANP: a real area code and exchange; another country is not switched on", () => {
  assertEquals(validTextNumber("+12125550123").ok, true);
  assertEquals((validTextNumber("+10125550123") as { reason: string }).reason, "number_wrong");
  assertEquals((validTextNumber("+12120550123") as { reason: string }).reason, "number_wrong");
  assertEquals(validTextNumber("+447700900123"), { ok: true, phone: "+447700900123", country: "GB" });
  assertEquals((validTextNumber("+27821234567") as { reason: string }).reason, "country_off");
});

// ─── T-R2 ────────────────────────────────────────────────────────────────────
Deno.test("#4959 T-R2 every left-out reason is counted once, in Admin's order (SC-2)", () => {
  assertEquals([...TEXT_REASONS], ["no_phone", "number_wrong", "no_consent", "opted_out", "internal", "country_off", "goal_reached", "duplicate", "has_email"]);
  const optedUser = crypto.randomUUID();
  const rows = [
    person({ phone_e164: null }),
    person({ phone_e164: "+234803000000" }),
    // No phone AND no consent: one reason only, the first (no phone).
    person({ phone_e164: null, marketing_consent: "no" }),
    person({ marketing_consent: "no", phone_e164: "+2348030000002" }),
    person({ marketing_consent: null, phone_e164: "+2348030000003" }),
    person({ marketing_consent: "unsubscribed", phone_e164: "+2348030000004" }),
    person({ phone_e164: "+2348030000005" }),
    person({ user_id: optedUser, phone_e164: "+2348030000006" }),
    person({ is_internal: true, phone_e164: "+2348030000007" }),
    person({ phone_e164: "+14165550123" }),
    person({ phone_e164: "+27821234567" }),
    person({ goal_reached: true, phone_e164: "+2348030000008" }),
    person({ phone_e164: "+2348030000009" }),
    person({ phone_e164: "+2348030000009" }),
    person({ phone_e164: "+12125550123" }),
  ];
  const reach = textReachFor(rows, {
    body: BODY,
    switches: SWITCHES,
    suppressions: { phones: new Set(["+2348030000005"]), userIds: new Set([optedUser]) },
    now: LAGOS_10,
  });
  assertEquals(reach.matched, 15);
  assertEquals(reach.reasons, {
    no_phone: 2,
    number_wrong: 1,
    no_consent: 3,
    opted_out: 2,
    internal: 1,
    country_off: 2,
    goal_reached: 1,
    duplicate: 1,
    has_email: 0,
  });
  assertEquals(reach.countryOff, { CA: 1, other: 1 });
  assertEquals(reach.recipients.map((r) => `${r.country}:${r.route}`), ["NG:termii", "US:toll_free"]);
  const leftOut = Object.values(reach.reasons).reduce((a, b) => a + b, 0);
  assertEquals(leftOut + reach.recipients.length, reach.matched, "everyone is counted exactly once");
});

Deno.test("#4959 T-R2 consent 'yes' is needed for every app status (SC-4, D4)", () => {
  for (const status of ["explorer", "host", "both", "incomplete", "ticket_buyer_no_app", "host_contact_no_app"]) {
    const reach = textReachFor([person({ app_status: status, marketing_consent: "no" })], {
      body: BODY, switches: SWITCHES, suppressions: NO_SUPPRESSIONS, now: LAGOS_10,
    });
    assertEquals(reach.reasons.no_consent, 1, status);
    assertEquals(reach.recipients.length, 0, status);
  }
});

Deno.test("#4959 T-R2 US numbers go by the toll-free number on marketing 'yes'; Canada follows its switch (SC-5, D5)", () => {
  const reach = textReachFor([person({ phone_e164: "+12125550123" }), person({ phone_e164: "+14165550123" })], {
    body: BODY, switches: SWITCHES, suppressions: NO_SUPPRESSIONS, now: US_NY_NOON,
  });
  assertEquals(reach.recipients.map((r) => r.route), ["toll_free"]);
  assertEquals(reach.countryOff, { CA: 1 });
  const caOn = switches({ US: "toll_free" });
  // Turning Canada's switch on is the only way to reach it.
  const caSnap = parseSmsCountrySwitches({
    marketingServiceSid: MARKETING_SID,
    countries: [{ country: "CA", marketingEnabled: true, sender: "toll_free", registrationRequired: false, registrationDone: false }],
  }, { US: true, NG: true });
  assertEquals(textReachFor([person({ phone_e164: "+14165550123" })], { body: BODY, switches: caOn, suppressions: NO_SUPPRESSIONS, now: US_NY_NOON }).recipients.length, 0);
  assertEquals(textReachFor([person({ phone_e164: "+14165550123" })], { body: BODY, switches: caSnap, suppressions: NO_SUPPRESSIONS, now: US_NY_NOON }).recipients.length, 1);
});

Deno.test("#4959 T-R2 'Text only people without email' leaves out who the email reaches (D11)", () => {
  const reach = textReachFor([person({ email: "a@x.org" }), person({ phone_e164: "+2348030000011" })], {
    body: BODY, switches: SWITCHES, suppressions: NO_SUPPRESSIONS, now: LAGOS_10,
    onlyWithoutEmail: true, hasEmail: (row) => typeof row.email === "string",
  });
  assertEquals(reach.reasons.has_email, 1);
  assertEquals(reach.recipients.length, 1);
});

// ─── T-R3 ────────────────────────────────────────────────────────────────────
Deno.test("#4959 T-R3 a Nigerian at 21:00 Lagos is held until 08:00 the next day (SC-8)", () => {
  assertEquals(heldUntilFor("NG", LAGOS_21), "2026-12-20T07:00:00.000Z");
  assertEquals(heldUntilFor("NG", LAGOS_10), null);
  // 3 AM in New York: nobody else is ever held (#4931).
  for (const country of ["US", "GB", "FR"]) assertEquals(heldUntilFor(country, new Date("2026-12-20T08:00:00Z")), null, country);
  const reach = textReachFor([person({})], { body: BODY, switches: SWITCHES, suppressions: NO_SUPPRESSIONS, now: LAGOS_21 });
  assertEquals(reach.held, 1);
  assertEquals(reach.recipients[0].held_until, "2026-12-20T07:00:00.000Z");
  assertEquals(reach.byCountry[0].held, 1);
});

Deno.test("#4959 T-R3 the text and its footer: link where STOP can't reach us, STOP for the toll-free number", () => {
  assertEquals(personalizeTextBody(BODY, "  Maya Okafor "), "Mingla: hi Maya, what's on this weekend");
  assertEquals(personalizeTextBody(BODY, null), "Mingla: hi there, what's on this weekend");
  assert(finalTextFor(BODY, "Maya", "termii", "usemingla.com/u/AbCd1234").endsWith("\n\nStop: usemingla.com/u/AbCd1234"));
  assert(finalTextFor(BODY, "Maya", "toll_free").endsWith("\n\nReply STOP to opt out."));
  assertEquals(validateTextBody("  Mingla: ok "), "Mingla: ok");
  for (const [body, code] of [["", "text_body_required"], ["Hi there", "text_brand_prefix_required"], ["Mingla: {display_name}", "text_token_unsupported"], ["Mingla: " + "x".repeat(1000), "text_body_too_long"]]) {
    try {
      validateTextBody(body);
      throw new Error("accepted");
    } catch (error) {
      assertEquals((error as Error).message, code);
    }
  }
  const codes = new Set(Array.from({ length: 200 }, () => newOptOutCode()));
  assertEquals(codes.size, 200);
  for (const code of codes) assert(/^[0-9A-Za-z]{8}$/.test(code));
  assertEquals(maskPhone("+2348034124412"), "+234 803 ••• 4412");
});

// ─── T-R4 ────────────────────────────────────────────────────────────────────
Deno.test("#4959 T-R4 the cost tick: $25 or more, or 2+ texts each; the server checks it (SC-10)", () => {
  assertEquals(costTickNeeded(2499, 1), false);
  assertEquals(costTickNeeded(2500, 1), true);
  assertEquals(costTickNeeded(10, 2), true);
  const server = { usdMinor: 3000, currencies: ["NGN", "USD"] };
  assertEquals(costConfirmationError(false, server, { usdMinor: undefined, currencies: [] }), null);
  assertEquals(costConfirmationError(true, server, { usdMinor: undefined, currencies: [] }), "cost_confirmation_required");
  assertEquals(costConfirmationError(true, server, { usdMinor: 3000, currencies: ["NGN", "USD"] }), null);
  assertEquals(costConfirmationError(true, server, { usdMinor: 2900, currencies: ["NGN", "USD"] }), null);
  assertEquals(costConfirmationError(true, server, { usdMinor: 2500, currencies: ["NGN", "USD"] }), "cost_changed");
  assertEquals(costConfirmationError(true, server, { usdMinor: 3000, currencies: ["NGN"] }), "cost_changed");
});

Deno.test("#4959 T-R4 adapter outcomes branch on status, never on ok; retries stop at 3", () => {
  assertEquals(textOutcome({ status: "sent", providerMessageId: "m1", segments: 1, provider: "termii" }, 1).kind, "accepted");
  assertEquals(textOutcome({ status: "deferred", retryAfter: "2026-12-20T07:00:00.000Z", error: "ng_operator_embargo" }, 1), { kind: "held", until: "2026-12-20T07:00:00.000Z", reason: "ng_operator_embargo" });
  assertEquals(textOutcome({ status: "skipped", error: "provider_kill_switch_off" }, 1).kind, "skipped_switch_off");
  const refused503: ProviderObservation = { kind: "http", status: 503, body: "busy" };
  assertEquals(textOutcome({ status: "failed", error: "provider_unavailable" }, 1, refused503).kind, "retry");
  assertEquals(textOutcome({ status: "failed", error: "provider_unavailable" }, 3, refused503), { kind: "failed", reason: "provider_http_503", suppress: false });
  assertEquals(textOutcome({ status: "failed", error: "invalid_recipient" }, 1), { kind: "failed", reason: "invalid_recipient", suppress: false });
  assertEquals(textOutcome({ status: "failed", error: "recipient_opted_out" }, 1), { kind: "failed", reason: "recipient_opted_out", suppress: true });
});

// ─── T-R5 ────────────────────────────────────────────────────────────────────
// The fake claim below reads the clock the test gave its deps, never the wall clock: a test that
// read Date.now() passed by day and failed once real time passed the held rows' next_attempt_at.
const testClocks = new WeakMap<object, () => Date>();

function ctxFor(db: ReturnType<typeof fakeDb>, over: Partial<TextDeps> = {}, admin = true) {
  const backgrounds: Promise<unknown>[] = [];
  const deps: TextDeps = {
    expandAudience: () => Promise.reject(new Error("not used")),
    assertCountConfirmed: (audience, willReceive, confirmed) => {
      if (audience.mode !== "everyone" && willReceive <= 1000) return;
      if (confirmed === undefined) throw Object.assign(new Error("count_confirmation_required"), { details: { will_receive: willReceive } });
      if (confirmed !== willReceive) throw Object.assign(new Error("count_changed"), { details: { will_receive: willReceive } });
    },
    isAdminCaller: () => Promise.resolve(admin),
    createEmailCampaign: () => Promise.resolve({ id: "email-1", will_receive: 2, status: "queued" }),
    goalReachedAmong: () => Promise.resolve(new Set()),
    campaignGoal: () => null,
    scheduleBackground: (p) => { backgrounds.push(p); },
    now: () => LAGOS_10,
    loadSwitches: () => Promise.resolve(SWITCHES),
    loadRates: () => Promise.resolve(RATES),
    fx: FX,
    ...over,
  };
  testClocks.set(db, deps.now ?? (() => LAGOS_10));
  return { ctx: { supabase: db, userClient: {}, user: { id: "49590000-0000-4000-a000-0000000000c1", email: "ada@x.org" }, deps }, backgrounds };
}

function peopleDb(rows: Row[], extra: Record<string, Row[]> = {}) {
  const created: Array<{ campaign: Row; recipients: Row[] }> = [];
  const db = fakeDb({
    tables: { channel_suppressions: [], marketing_unsubscribes: [], admin_email_log: [], ...extra },
    rpc: {
      admin_people_directory: () => rows,
      admin_people_filter: () => rows,
      admin_text_campaign_create: (params) => {
        const campaign = params.p_campaign as Row;
        const recipients = params.p_recipients as Row[];
        const prior = db.tables.admin_email_log.find((r) => r.client_key && r.client_key === campaign.client_key);
        if (prior) return { id: prior.id, status: prior.status, recipient_count: 0, held: 0, pair_id: prior.pair_id ?? null, replayed: true };
        const id = crypto.randomUUID();
        db.tables.admin_email_log.push({ id, channel: "text", ...campaign });
        created.push({ campaign, recipients });
        return { id, status: campaign.status, recipient_count: recipients.length, held: recipients.filter((r) => r.held_until).length };
      },
    },
  });
  return { db, created };
}

Deno.test("#4959 T-R5 a non-admin teammate can estimate but never send or schedule a text (SC-11, D3)", async () => {
  const { db, created } = peopleDb([person({})]);
  const { ctx } = ctxFor(db, {}, false);
  const estimate = await handleTextAction("text_estimate", { audience: { mode: "everyone" }, textBody: BODY }, ctx);
  assertEquals(estimate?.status, 200);
  for (const channel of ["text", "both"]) {
    const result = await handleTextAction("create_campaign", { clientKey: "key-0001-4959-abcd", channel, audience: { mode: "everyone" }, textBody: BODY, confirmedCount: 1 }, ctx);
    assertEquals(result?.status, 403, channel);
    assertEquals((result?.json as Row).error, "text_admin_only");
  }
  assertEquals(created.length, 0);
  assertEquals(await handleTextAction("create_campaign", { clientKey: "key-0002-4959-abcd", audience: { mode: "everyone" } }, ctx), null, "an email create is not a text action");
});

Deno.test("#4959 T-R5 the estimate equals what create stores; the count tick is checked (SC-2, I-4959-COUNT-TICK)", async () => {
  const rows = [person({}), person({ phone_e164: "+12125550123" }), person({ marketing_consent: "no", phone_e164: "+2348030000002" })];
  const { db, created } = peopleDb(rows);
  const { ctx, backgrounds } = ctxFor(db);
  const estimate = (await handleTextAction("text_estimate", { audience: { mode: "everyone" }, textBody: BODY }, ctx))?.json as Row;
  assertEquals(estimate.can_text, 2);
  assertEquals((estimate.reasons as Row).no_consent, 1);
  assertEquals(estimate.count_tick, true);
  assertEquals(estimate.cost_tick, false);
  assertEquals((estimate.cost as Row).subtotals, [{ currency: "NGN", minor: 500 }, { currency: "USD", minor: 1 }]);
  assertEquals((estimate.sends_as as Row[]).map((r) => `${r.country}:${r.via}:${r.opt_out}`), ["NG:Termii:link", "US:Toll-free number:stop"]);
  const noTick = await handleTextAction("create_campaign", { clientKey: "key-0003-4959-abcd", channel: "text", audience: { mode: "everyone" }, textBody: BODY }, ctx);
  assertEquals((noTick?.json as Row).error, "count_confirmation_required");
  const stale = await handleTextAction("create_campaign", { clientKey: "key-0004-4959-abcd", channel: "text", audience: { mode: "everyone" }, textBody: BODY, confirmedCount: 3 }, ctx);
  assertEquals(stale?.status, 409);
  const ok = await handleTextAction("create_campaign", { clientKey: "key-0005-4959-abcd", channel: "text", audience: { mode: "everyone" }, textBody: BODY, confirmedCount: 2 }, ctx);
  assertEquals(ok?.status, 201);
  assertEquals(created.length, 1);
  assertEquals(created[0].recipients.length, estimate.can_text);
  assertEquals(created[0].campaign.status, "queued");
  assertEquals(created[0].recipients.find((r) => r.country === "NG")?.optout_code !== null, true, "a link route gets an opt-out code");
  assertEquals(created[0].recipients.find((r) => r.country === "US")?.optout_code, null, "the toll-free route takes STOP");
  assertEquals(backgrounds.length, 1, "a text sent now starts at once");
});

Deno.test("#4959 T-R5 a forged route or sender in the request is ignored (I-ADMIN-TEXT-ROUTE-FROM-SWITCHES)", async () => {
  const { db, created } = peopleDb([person({ phone_e164: "+12125550123" })]);
  const { ctx } = ctxFor(db);
  await handleTextAction("create_campaign", { clientKey: "key-0006-4959-abcd",
    channel: "text", audience: { mode: "everyone" }, textBody: BODY, confirmedCount: 1,
    route: "marketing", marketingRoute: "marketing", messagingServiceSid: "MG" + "b".repeat(32), sender: "Someone",
  }, ctx);
  assertEquals(created[0].recipients[0].route, "toll_free");
  assertEquals(JSON.stringify(created[0]).includes("b".repeat(32)), false);
});

Deno.test("#4959 T-R5 the cost tick is needed at $25 or more and the server refuses without it (SC-10)", async () => {
  // 60 Nigerians × ₦5 = ₦300... too small; 4 GB numbers × 2 texts each needs the tick on segments alone.
  const long = "Mingla: " + "a".repeat(150);
  const rows = Array.from({ length: 4 }, (_, i) => person({ phone_e164: `+4477009001${String(i).padStart(2, "0")}` }));
  const { db, created } = peopleDb(rows);
  const { ctx } = ctxFor(db, { now: () => new Date("2026-12-19T12:00:00Z") });
  const estimate = (await handleTextAction("text_estimate", { audience: { mode: "people", people: {} }, textBody: long }, ctx))?.json as Row;
  assertEquals(estimate.max_segments, 2);
  assertEquals(estimate.cost_tick, true);
  const without = await handleTextAction("create_campaign", { clientKey: "key-0007-4959-abcd", channel: "text", audience: { mode: "people", people: {} }, textBody: long }, ctx);
  assertEquals((without?.json as Row).error, "cost_confirmation_required");
  assertEquals(without?.status, 400);
  const usd = (estimate.cost as Row).usd_minor as number;
  const withTick = await handleTextAction("create_campaign", { clientKey: "key-0008-4959-abcd",
    channel: "text", audience: { mode: "people", people: {} }, textBody: long, confirmedCostUsdMinor: usd, confirmedCurrencies: ["USD"],
  }, ctx);
  assertEquals(withTick?.status, 201);
  assertEquals(created.length, 1);
  const tooLong = await handleTextAction("text_estimate", { audience: { mode: "people", people: {} }, textBody: "Mingla: " + "a".repeat(470) }, ctx);
  assertEquals((tooLong?.json as Row).too_long, true);
  const refused = await handleTextAction("create_campaign", { clientKey: "key-0009-4959-abcd", channel: "text", audience: { mode: "people", people: {} }, textBody: "Mingla: " + "a".repeat(470), confirmedCostUsdMinor: 0, confirmedCurrencies: ["USD"] }, ctx);
  assertEquals((refused?.json as Row).error, "text_too_long");
});

Deno.test("#4959 T-R5 Both: two rows share one pair id; a failed email leaves no text behind", async () => {
  const { db, created } = peopleDb([person({})]);
  const { ctx } = ctxFor(db, {
    createEmailCampaign: () => {
      db.tables.admin_email_log.push({ id: "email-1", channel: "email", status: "queued" });
      return Promise.resolve({ id: "email-1", status: "queued" });
    },
  });
  const both = await handleTextAction("create_campaign", { clientKey: "key-0010-4959-abcd", channel: "both", audience: { mode: "people", people: {} }, textBody: BODY, subject: "s" }, ctx);
  assertEquals(both?.status, 201);
  const pair = created[0].campaign.pair_id;
  assert(typeof pair === "string" && pair.length === 36);
  const rows = db.tables.admin_email_log;
  assertEquals(rows.find((r) => r.id === "email-1")?.pair_id, pair);
  assert(rows.find((r) => r.channel === "text")?.status !== "draft", "the text is released once the email exists");

  const failing = peopleDb([person({})]);
  const { ctx: ctx2 } = ctxFor(failing.db, { createEmailCampaign: () => Promise.reject(new Error("email_subject_invalid")) });
  const failed = await handleTextAction("create_campaign", { clientKey: "key-0011-4959-abcd", channel: "both", audience: { mode: "people", people: {} }, textBody: BODY }, ctx2);
  assertEquals(failed?.status, 400);
  assertEquals(failing.db.tables.admin_email_log.filter((r) => r.channel === "text").length, 0, "the draft text was removed");
});

Deno.test("#4959 T-R5 a scheduled text's words cannot be edited in place; an email's still can", async () => {
  const id = "49590000-0000-4000-a000-0000000000f1";
  const db = fakeDb({ tables: { admin_email_log: [{ id, channel: "text" }, { id: "49590000-0000-4000-a000-0000000000f2", channel: "email" }] } });
  const { ctx } = ctxFor(db);
  const text = await handleTextAction("update_scheduled_campaign", { campaignId: id }, ctx);
  assertEquals((text?.json as Row).error, "text_edit_cancel_instead");
  assertEquals(await handleTextAction("update_scheduled_campaign", { campaignId: "49590000-0000-4000-a000-0000000000f2" }, ctx), null);
});

// ─── T-R6 drain ──────────────────────────────────────────────────────────────
function drainDb(deliveries: Row[], campaign: Row = {}) {
  const db = fakeDb({
    tables: {
      admin_email_log: [{ id: "c1", channel: "text", status: "sending", text_body: BODY, started_at: "2026-12-19T00:00:00Z", ...campaign }],
      admin_text_recipient_deliveries: deliveries.map((d, i) => ({
        id: `d${i + 1}`, person_key: `u:${i + 1}`, campaign_id: "c1", status: "pending", attempts: 0, next_attempt_at: "2026-12-19T00:00:00Z",
        personalization: { first_name: "Ada" }, country: "NG", route: "termii", optout_code: `code000${i + 1}`, segments: 1, ...d,
      })),
      channel_suppressions: [],
      marketing_unsubscribes: [],
    },
    rpc: {
      // People's consent now (D6): 'yes' unless the test says otherwise.
      admin_people_directory: () => db.tables.admin_text_recipient_deliveries.map((r) => ({ person_key: r.person_key, marketing_consent: (r as Row).consent_now ?? "yes" })),
      // The real claim's rules (migration 20290307004959): due rows that are pending/retrying under 3 tries, or held.
      claim_admin_text_delivery_batch: () => {
        const clock = testClocks.get(db);
        if (!clock) throw new Error("drainDb claim ran without a test clock: build the deps with ctxFor(db, ...)");
        const now = clock().getTime();
        const rows = db.tables.admin_text_recipient_deliveries.filter((r) =>
          Date.parse(String(r.next_attempt_at)) <= now &&
          (r.status === "held" || (["pending", "retrying"].includes(String(r.status)) && Number(r.attempts) < 3))
        );
        for (const r of rows) r.status = "sending";
        return rows.map((r) => ({ ...r }));
      },
    },
  });
  return db;
}

function sender(results: Array<Partial<{ status: string; error: string; retryAfter: string; observed: ProviderObservation }>> = []) {
  const calls: SmsSendInput[] = [];
  const send = async (input: SmsSendInput) => {
    calls.push(input);
    await input.beforeProviderIo?.();
    const next = results.shift() ?? { status: "sent" };
    if (next.observed) recordObservation(next.observed);
    return {
      ok: next.status === "sent",
      status: (next.status ?? "sent") as "sent",
      providerMessageId: next.status === "sent" || !next.status ? `pm-${calls.length}` : null,
      segments: 1,
      provider: "termii" as const,
      error: next.error,
      retryAfter: next.retryAfter,
    };
  };
  return { calls, send };
}

Deno.test("#4959 T-R6 held is held, then sent when the window opens without anyone acting (SC-8, I-ADMIN-TEXT-HOLD-NOT-SKIP)", async () => {
  const db = drainDb([{ recipient_phone: "+2348030000001" }]);
  const out = sender();
  const night = ctxFor(db, { now: () => LAGOS_21, send: out.send }).ctx.deps;
  await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, night);
  const row = db.tables.admin_text_recipient_deliveries[0];
  assertEquals(row.status, "held");
  assertEquals(row.held_until, "2026-12-20T07:00:00.000Z");
  assertEquals(out.calls.length, 0, "nothing is sent at night");
  assertEquals(db.tables.admin_email_log[0].status, "sending", "the campaign stays sending while people are held");
  assertEquals(db.tables.admin_email_log[0].held_count, 1);
  // The next morning the drain picks it up by itself.
  row.next_attempt_at = "2026-12-19T00:00:00Z";
  const morning = ctxFor(db, { now: () => new Date("2026-12-20T07:30:00Z"), send: out.send }).ctx.deps;
  await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, morning);
  assertEquals(out.calls.length, 1);
  assertEquals(row.status, "accepted");
  assertEquals(row.cost_minor, 500);
  assertEquals(row.currency, "NGN");
  assertEquals(out.calls[0].marketingRoute, "termii");
  assertEquals(out.calls[0].optOutLink, "usemingla.com/u/code0001");
  assertEquals(out.calls[0].messageType, "marketing");
  assertEquals(out.calls[0].message, "Mingla: hi Ada, what's on this weekend");
  assertEquals(db.tables.admin_email_log[0].status, "completed");
});

Deno.test("#4959 T-R6 re-running the drain never texts a number twice (SC-7)", async () => {
  const db = drainDb([{ recipient_phone: "+2348030000001" }, { recipient_phone: "+12125550123", country: "US", route: "toll_free", optout_code: null }]);
  const out = sender();
  const deps = ctxFor(db, { now: () => new Date("2026-12-19T17:00:00Z"), send: out.send }).ctx.deps;
  for (let run = 0; run < 3; run += 1) await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, deps);
  assertEquals(out.calls.map((c) => c.to), ["+2348030000001", "+12125550123"]);
  assertEquals(out.calls[1].optOutLink, undefined, "the toll-free number keeps Reply STOP");
  assertEquals(out.calls[1].messagingServiceSid, null, "toll-free sends on the transactional service, never the marketing SID");
  // A row cut off after reaching the provider is marked as attempted before the call, so the claim never resends it.
  const attempted = db.writes.filter((w) => w.table === "admin_text_recipient_deliveries" && w.row.provider_attempted_at);
  assert(attempted.length >= 2);
});

Deno.test("#4959 T-R6 an MTN night deferral is held; retries stop at 3; a STOP failure suppresses the number", async () => {
  const db = drainDb([{ recipient_phone: "+2348030000001" }, { recipient_phone: "+2348030000002" }, { recipient_phone: "+2348030000003" }]);
  const out = sender([
    { status: "deferred", error: "ng_operator_embargo", retryAfter: "2026-12-20T07:00:00.000Z" },
    { status: "failed", error: "provider_unavailable", observed: { kind: "http", status: 503, body: "Service Unavailable" } },
    { status: "failed", error: "recipient_opted_out" },
  ]);
  const deps = ctxFor(db, { send: out.send }).ctx.deps;
  await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, deps);
  const [a, b, c] = db.tables.admin_text_recipient_deliveries;
  assertEquals([a.status, a.held_until], ["held", "2026-12-20T07:00:00.000Z"]);
  assertEquals([b.status, b.attempts, b.provider_attempted_at], ["retrying", 1, null]);
  assertEquals([c.status, c.failed_reason], ["failed", "recipient_opted_out"]);
  assertEquals(db.tables.channel_suppressions.map((s) => `${s.contact}:${s.scope}`), ["+2348030000003:marketing"]);
  // Two more provider failures: the third try is the last.
  b.attempts = 2;
  b.next_attempt_at = "2026-12-19T00:00:00Z";
  b.status = "retrying";
  const out2 = sender([{ status: "failed", error: "provider_unavailable", observed: { kind: "http", status: 503, body: "Service Unavailable" } }]);
  await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, ctxFor(db, { send: out2.send }).ctx.deps);
  assertEquals([b.status, b.failed_reason], ["failed", "provider_http_503"]);
});

Deno.test("#4959 T-R6 an opt-out or a switched-off country after review is honoured at send (SC-3, SC-13)", async () => {
  const db = drainDb([{ recipient_phone: "+2348030000001" }, { recipient_phone: "+447700900123", country: "GB", route: "marketing" }]);
  db.tables.channel_suppressions.push({ contact: "+2348030000001", channel: "sms", scope: "marketing", reason: "admin_text_link" });
  const out = sender();
  const offGb = switches({ NG: "termii", US: "toll_free" });
  await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, ctxFor(db, { send: out.send, loadSwitches: () => Promise.resolve(offGb) }).ctx.deps);
  assertEquals(out.calls.length, 0);
  assertEquals(db.tables.admin_text_recipient_deliveries.map((r) => r.status), ["skipped_opt_out", "skipped_switch_off"]);
  assertEquals(db.tables.admin_email_log[0].status, "completed");
});

Deno.test("#4959 T-R6 unreadable switches send nothing", async () => {
  const db = drainDb([{ recipient_phone: "+2348030000001" }]);
  const out = sender();
  const result = await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, ctxFor(db, { send: out.send, loadSwitches: () => Promise.resolve(null) }).ctx.deps);
  assertEquals((result as Row).error, "sms_switches_unavailable");
  assertEquals(out.calls.length, 0);
});

// ─── D3 / D4: a retry can never send a second text ─────────────────────────
Deno.test("#4959 T-R7 only a clear refusal is retried; anything the provider may have taken is final outcome_unknown (D3)", () => {
  const u = "provider_unavailable";
  // Clear refusals before acceptance: retried.
  assertEquals(classifyProviderFailure(u, { kind: "threw", message: "error sending request: Connection refused (os error 61)" }).retry, true);
  assertEquals(classifyProviderFailure(u, { kind: "http", status: 503, body: "busy" }).retry, true);
  assertEquals(classifyProviderFailure(u, { kind: "http", status: 429, body: "slow down" }).retry, true);
  // The provider may have accepted: final, never retried.
  assertEquals(classifyProviderFailure(u, { kind: "threw", message: "connection reset by peer" }), { retry: false, reason: "outcome_unknown" });
  assertEquals(classifyProviderFailure(u, { kind: "threw", message: "The signal has been aborted" }), { retry: false, reason: "outcome_unknown" });
  assertEquals(classifyProviderFailure(u, { kind: "http", status: 200, body: '{"code":"ok","balance":10}' }), { retry: false, reason: "outcome_unknown" }, "a Termii 200 with no message_id");
  assertEquals(classifyProviderFailure(u, null), { retry: false, reason: "outcome_unknown" }, "an answer never seen");
  assertEquals(classifyProviderFailure("provider_protocol_error", null), { retry: false, reason: "outcome_unknown" }, "a 2xx with no id");
  // A refusal that would repeat: final.
  assertEquals(classifyProviderFailure(u, { kind: "http", status: 400, body: '{"message":"Insufficient balance"}' }), { retry: false, reason: "provider_refused" });
});

Deno.test("#4959 T-R8 a Termii route refusal is final route_not_set_up, never tried 3 times (D4)", async () => {
  assertEquals(classifyProviderFailure("provider_unavailable", { kind: "http", status: 400, body: '{"code":400,"message":"Route not configured for this network"}' }), { retry: false, reason: "route_not_set_up" });
  const db = drainDb([{ recipient_phone: "+2348030000001" }]);
  const out = sender([{ status: "failed", error: "provider_unavailable", observed: { kind: "http", status: 400, body: '{"message":"Route not configured"}' } }]);
  const deps = ctxFor(db, { send: out.send }).ctx.deps;
  for (let run = 0; run < 3; run += 1) await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, deps);
  assertEquals(out.calls.length, 1);
  assertEquals(db.tables.admin_text_recipient_deliveries[0].failed_reason, "route_not_set_up");
});

Deno.test("#4959 T-R9 a send that broke after the request left is never sent again (D3, SC-7)", async () => {
  const db = drainDb([{ recipient_phone: "+2348030000001" }, { recipient_phone: "+2348030000002" }]);
  const out = sender([
    { status: "failed", error: "provider_unavailable", observed: { kind: "threw", message: "connection reset by peer" } },
    { status: "failed", error: "provider_unavailable", observed: { kind: "http", status: 200, body: '{"code":"ok"}' } },
  ]);
  const deps = ctxFor(db, { send: out.send }).ctx.deps;
  for (let run = 0; run < 4; run += 1) {
    for (const r of db.tables.admin_text_recipient_deliveries) r.next_attempt_at = "2026-12-19T00:00:00Z";
    await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, deps);
  }
  assertEquals(out.calls.map((c) => c.to), ["+2348030000001", "+2348030000002"], "each number handed over once");
  assertEquals(db.tables.admin_text_recipient_deliveries.map((r) => `${r.status}:${r.failed_reason}`), ["failed:outcome_unknown", "failed:outcome_unknown"]);
});

Deno.test("#4959 T-R10 the fetch observer passes SMS calls through untouched and writes the answer into that send's own slot", async () => {
  const stub = ((_input: RequestInfo | URL, _init?: RequestInit) => Promise.resolve(new Response('{"message":"Route not configured"}', { status: 400 }))) as typeof fetch;
  const observed = observeSmsFetch(stub);
  const { result: res, observation } = await observeCall(() => observed("https://api.ng.termii.com/sms-provider-call", { method: "POST", body: JSON.stringify({ to: "+2348030000009", sms: "x" }) }));
  assertEquals(res.status, 400);
  assertEquals(await res.text(), '{"message":"Route not configured"}', "the adapter still reads the body");
  assertEquals(observation, { kind: "http", status: 400, body: '{"message":"Route not configured"}' });
  const twilio = observeSmsFetch(() => Promise.reject(new TypeError("connection reset by peer")));
  const broke = await observeCall(() => twilio("https://api.twilio.com/sms-provider-call", { method: "POST", body: new URLSearchParams({ To: "+12125550123" }) }).catch(() => null));
  assertEquals(broke.observation, { kind: "threw", message: "connection reset by peer" });
  const other = await observeCall(() => observed("https://example.org/other", { method: "POST" }));
  assertEquals(other.observation, null, "other calls are not observed");
});

Deno.test("#4959 T-R15 two sends to the same number at the same moment each read their own answer", async () => {
  // The first call is answered late with a 503, the second at once with a 200: by phone they would swap.
  const inner = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const late = String(init?.body).includes("first");
    return new Promise<Response>((resolve) => setTimeout(() => resolve(late ? new Response("busy", { status: 503 }) : new Response('{"code":"ok"}', { status: 200 })), late ? 30 : 0));
  }) as typeof fetch;
  const observed = observeSmsFetch(inner);
  const call = (tag: string) => observeCall(() => observed("https://api.ng.termii.com/sms-provider-call", { method: "POST", body: JSON.stringify({ to: "+2348030000001", sms: tag }) }));
  const [first, second] = await Promise.all([call("first"), call("second")]);
  assertEquals(first.observation, { kind: "http", status: 503, body: "busy" });
  assertEquals(second.observation, { kind: "http", status: 200, body: '{"code":"ok"}' });
  assertEquals(classifyProviderFailure("provider_unavailable", first.observation).retry, true);
  assertEquals(classifyProviderFailure("provider_unavailable", second.observation), { retry: false, reason: "outcome_unknown" });
});


// ─── D5: one client key, one campaign ──────────────────────────────────────
Deno.test("#4959 T-R11 a repeated create with the same key returns the first campaign; no key, no create (D5)", async () => {
  const { db, created } = peopleDb([person({})]);
  let emails = 0;
  const { ctx } = ctxFor(db, {
    createEmailCampaign: () => {
      emails += 1;
      db.tables.admin_email_log.push({ id: `email-${emails}`, channel: "email", status: "queued" });
      return Promise.resolve({ id: `email-${emails}`, status: "queued" });
    },
  });
  const body = { channel: "both", clientKey: "c0ffee00-4959-4959-4959-000000000001", audience: { mode: "people", people: {} }, textBody: BODY, subject: "s" };
  const first = await handleTextAction("create_campaign", body, ctx);
  const again = await handleTextAction("create_campaign", body, ctx);
  const third = await handleTextAction("create_campaign", body, ctx);
  assertEquals(first?.status, 201);
  const a = (first?.json as Row).campaign as Row;
  const b = (again?.json as Row).campaign as Row;
  assertEquals(b.id, a.id, "the same campaign comes back");
  assertEquals(b.replayed, true);
  assertEquals(((third?.json as Row).campaign as Row).id, a.id);
  assertEquals(created.length, 1, "one text campaign");
  assertEquals(emails, 1, "one email campaign");
  assertEquals((b.email as Row).id, "email-1");
  const keyless = await handleTextAction("create_campaign", { ...body, clientKey: undefined }, ctx);
  assertEquals((keyless?.json as Row).error, "text_client_key_required");
  assertEquals(created.length, 1);
});

// ─── D6: consent and opt-outs read again at send ───────────────────────────
Deno.test("#4959 T-R12 a held or scheduled person who withdrew consent, opted out or whose country was switched off is not texted (D6)", async () => {
  const db = drainDb([
    { recipient_phone: "+2348030000001", status: "held", held_until: "2026-12-19T07:00:00.000Z", consent_now: "no" },
    { recipient_phone: "+2348030000002", consent_now: "unsubscribed" },
    { recipient_phone: "+2348030000003" },
    { recipient_phone: "+2348030000004" },
    { recipient_phone: "+447700900123", country: "GB", route: "marketing" },
  ]);
  db.tables.channel_suppressions.push({ contact: "+2348030000004", channel: "sms", scope: "all", reason: "stop_keyword" });
  const out = sender();
  const noGb = switches({ NG: "termii", US: "toll_free" });
  await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, ctxFor(db, { send: out.send, loadSwitches: () => Promise.resolve(noGb) }).ctx.deps);
  assertEquals(out.calls.map((c) => c.to), ["+2348030000003"]);
  assertEquals(db.tables.admin_text_recipient_deliveries.map((r) => `${r.status}:${r.failed_reason ?? ""}`), [
    "skipped_opt_out:consent_withdrawn", "skipped_opt_out:consent_withdrawn", "accepted:", "skipped_opt_out:", "skipped_switch_off:country_switched_off",
  ]);
});

Deno.test("#4959 T-R13 if consent can't be read, nothing in the batch is texted", async () => {
  const db = drainDb([{ recipient_phone: "+2348030000001" }]);
  const out = sender();
  const result = await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, ctxFor(db, { send: out.send, readConsent: () => Promise.reject(new Error("consent_read_failed:timeout")) }).ctx.deps);
  assertEquals((result as Row).error, "consent_check_failed");
  assertEquals(out.calls.length, 0);
  assertEquals(db.tables.admin_text_recipient_deliveries[0].status, "pending", "released for the next run");
});

// ─── Send test to me (spec §5.5) ────────────────────────────────────────────
Deno.test("#4959 T-R14 a text test goes only to the sending admin's own verified phone, marked [Test], within the hourly limit", async () => {
  const id = "49590000-0000-4000-a000-0000000000f7";
  let reserved = 0;
  const db = fakeDb({
    tables: { admin_email_log: [{ id, channel: "text", text_body: BODY }] },
    rpc: { issue_4419_admin_email_test_send_reserve: () => (++reserved <= 1 ? "reservation-1" : null) },
  });
  const out = sender();
  const base = { send: out.send, authPhone: () => Promise.resolve({ phone: "+2348034124412", verified: true }) };
  const ok = await handleTextAction("text_send_test", { campaignId: id, to: "+12125550123" }, ctxFor(db, base).ctx);
  assertEquals(ok?.status, 200);
  assertEquals(out.calls.map((c) => c.to), ["+2348034124412"], "never a number from the request");
  assert(out.calls[0].message.startsWith("[Test] Mingla: hi there"));
  assertEquals(out.calls[0].optOutLink, "usemingla.com/u/00000000 (sample link in this test)", "the test's link is labelled a sample");
  const limited = await handleTextAction("text_send_test", { campaignId: id }, ctxFor(db, base).ctx);
  assertEquals((limited?.json as Row).error, "test_send_limit");
  const unverified = await handleTextAction("text_send_test", { campaignId: id }, ctxFor(db, { ...base, authPhone: () => Promise.resolve({ phone: "+2348034124412", verified: false }) }).ctx);
  assertEquals((unverified?.json as Row).error, "text_test_phone_missing");
  const notAdmin = await handleTextAction("text_send_test", { campaignId: id }, ctxFor(db, base, false).ctx);
  assertEquals(notAdmin?.status, 403);
  assertEquals(out.calls.length, 1);
});

Deno.test("#4959 T-R16 consent is read once per drain, only for the people about to be texted; a run that only holds reads nothing", async () => {
  const db = drainDb([
    { recipient_phone: "+2348030000001" },
    { recipient_phone: "+12125550123", country: "US", route: "toll_free", optout_code: null },
    { recipient_phone: "+2348030000003" },
  ]);
  db.tables.channel_suppressions.push({ contact: "+2348030000003", channel: "sms", scope: "marketing", reason: "admin_text_link" });
  const reads: string[][] = [];
  const readConsent = (_db: unknown, keys: string[]) => { reads.push(keys); return Promise.resolve(new Map(keys.map((k) => [k, "yes"]))); };
  const out = sender();
  // 20:00 UTC: 21:00 Lagos (held), 15:00 New York (open).
  await processClaimedTextCampaign(db, db.tables.admin_email_log[0] as Row & { id: string }, ctxFor(db, { now: () => LAGOS_21, send: out.send, readConsent }).ctx.deps);
  assertEquals(reads, [["u:2"]], "one read, for the one person texted");
  assertEquals(out.calls.map((c) => c.to), ["+12125550123"]);
  const night = drainDb([{ recipient_phone: "+2348030000001" }]);
  const reads2: string[][] = [];
  await processClaimedTextCampaign(night, night.tables.admin_email_log[0] as Row & { id: string }, ctxFor(night, { now: () => LAGOS_21, send: out.send, readConsent: (_d: unknown, k: string[]) => { reads2.push(k); return Promise.resolve(new Map()); } }).ctx.deps);
  assertEquals(reads2, [], "nobody to text, nothing read");
});
