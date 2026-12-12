// MINGLA-INVARIANT: I-4856-CAPACITY-OPTIONAL-APP-LANE-ONLY | issue #4856 | an app-lane run may omit capacity; the web lane still requires it
// MINGLA-INVARIANT: I-4856-CAPACITY-RUN-HASH-STABLE | issue #4856 | a capacity run hashes exactly as before #4856
// MINGLA-INVARIANT: I-4856-SERVER-OWNS-CONFIDENCE | issue #4856 | basis, clamp and confidence are set by the server; the model can never raise confidence
// MINGLA-INVARIANT: I-4856-INSUFFICIENT-SHOWS-NO-NUMBER | issue #4856 | basis insufficient returns forecast null
// MINGLA-INVARIANT: I-4856-HISTORY-BRAND-SCOPED | issue #4856 | brand history reads only the authenticated brand
// MINGLA-INVARIANT: I-4856-READ-CONTRACT-OPT-IN | issue #4856 | only an app-lane request with read_contract 2 gets the Ari-derived read; every other request keeps the pre-#4856 contract
// #4856 Spec Amendment 2 — Ari-derived turnout (no host estimate).
//
// Invariants declared here (machine-readable; enforced by the tests below):
//   I-4856-CAPACITY-OPTIONAL-APP-LANE-ONLY — an app-lane run may omit capacity
//     (with offering_type); the web lane still requires it.
//   I-4856-CAPACITY-RUN-HASH-STABLE — a capacity run hashes exactly as before #4856.
//   I-4856-SERVER-OWNS-CONFIDENCE — basis, clamp and confidence are set by the
//     server; the model can lower confidence, never raise it.
//   I-4856-INSUFFICIENT-SHOWS-NO-NUMBER — basis "insufficient" returns forecast:null.
//   I-4856-HISTORY-BRAND-SCOPED — brand history reads only the authenticated brand.
//
// Run: deno test --allow-read --allow-env --allow-net \
//   supabase/functions/growth-tools-events/__tests__/issue_4856_ari_turnout.test.ts

import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  BRAND_A,
  BRAND_B,
  EVENTS_SYNTH_PAYLOAD,
  eventsInput,
  installStub,
  post,
  type Row,
  STUB_URL,
  TOKEN_A,
  twoBrandWorld,
} from "../../growth-tools-run/__tests__/harness_1734.ts";
import { computeInputHash } from "../../_shared/growthToolsAuth.ts";
import type { BrandHistory } from "../../_shared/turnoutBrandHistory.ts";
import {
  applyTurnoutGuardrails,
  buildSynthesisPrompt,
  capacityOutlook,
  comparableSize,
  handler,
  normalizedEventInput,
  type TurnoutSignals,
  validateEventInput,
  whyIsGrounded,
} from "../index.ts";

// ── fixtures ─────────────────────────────────────────────────────────────────
const DAY = 86400000;
const pastIso = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();

function openRsvpInput(): Row {
  const { capacity: _c, ...rest } = eventsInput();
  return { ...rest, ticket_price: 0, budget: 0, offering_type: "rsvp" };
}

function appRun(input: Row, contract: number | null = 2): Row {
  return {
    action: "run", lane: "app", brand_id: BRAND_A, input,
    ...(contract !== null ? { read_contract: contract } : {}),
  };
}

const GROUNDED = {
  competitors: [{ name: "Lagos Lights Fest", platform: "Eventbrite", date_note: "same night", scale_note: "big" }],
  comparables: [{ name: "Harmattan Sundown", city: "Test City", turnout_note: "about 120 people came", source_note: "press" }],
  demand_read: "Strong demand for evening socials in Test City.",
  weather: null,
  cpc: null,
  cpc_note: "",
};

function synth(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...EVENTS_SYNTH_PAYLOAD,
    expected_low: 500,
    expected_high: 900,
    why: "Based on 4 of your past RSVPs.",
    ...overrides,
  };
}

/** 4 past RSVPs for brand A (30/40/50/60 going, 2 in Test City), scans on two;
 *  plus one huge past RSVP for brand B that must never be counted. */
function historyTables(): Record<string, Row[]> {
  const events: Row[] = [];
  const dates: Row[] = [];
  const rsvps: Row[] = [];
  const mk = (id: string, brand: string, city: string, going: number, scanned: number, daysAgo: number, plus = 0) => {
    events.push({
      id, brand_id: brand, city, event_type: "rsvp", status: "live",
      deleted_at: null, published_at: pastIso(daysAgo + 30),
    });
    dates.push({ id: `${id}-d`, event_id: id, end_at: pastIso(daysAgo), status: "active" });
    for (let i = 0; i < going; i++) {
      rsvps.push({
        event_id: id, rsvp_status: "going", plus_count: i === 0 ? plus : 0,
        checked_in_at: i < scanned ? pastIso(daysAgo) : null,
      });
    }
  };
  mk("a1", BRAND_A, "Test City", 30, 21, 10);
  mk("a2", BRAND_A, "Test City", 40, 28, 20);
  mk("a3", BRAND_A, "Elsewhere", 50, 0, 30);
  mk("a4", BRAND_A, "Elsewhere", 60, 0, 40);
  mk("b1", BRAND_B, "Test City", 1, 0, 5, 499); // 500 going for ANOTHER brand
  // A brand-A draft and a brand-A ticketed event: wrong status / wrong type.
  events.push({ id: "a5", brand_id: BRAND_A, city: "Test City", event_type: "event", status: "live", deleted_at: null, published_at: pastIso(60) });
  return { events, event_dates: dates, event_rsvps: rsvps, tickets: [], orders: [] };
}

/** Serve extra PostgREST tables (eq / in / is / not.is filters) on top of the harness stub. */
function withTables(tables: Record<string, Row[]>): { restore: () => void; seen: string[] } {
  const inner = globalThis.fetch;
  const seen: string[] = [];
  const matches = (row: Row, params: URLSearchParams): boolean => {
    for (const [key, value] of params.entries()) {
      if (["select", "order", "limit", "offset"].includes(key)) continue;
      if (value.startsWith("eq.")) {
        if (String(row[key]) !== value.slice(3)) return false;
      } else if (value.startsWith("in.(")) {
        const list = value.slice(4, -1).split(",").map((v) => v.replace(/^"|"$/g, ""));
        if (!list.includes(String(row[key]))) return false;
      } else if (value === "is.null") {
        if (row[key] !== null && row[key] !== undefined) return false;
      } else if (value === "not.is.null") {
        if (row[key] === null || row[key] === undefined) return false;
      }
    }
    return true;
  };
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(STUB_URL)) {
      const u = new URL(url);
      const table = u.pathname.replace("/rest/v1/", "");
      if (table in tables && (init?.method ?? "GET").toUpperCase() === "GET") {
        seen.push(`${table}?${u.searchParams.toString()}`);
        const rows = tables[table].filter((r) => matches(r, u.searchParams));
        return Promise.resolve(new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } }));
      }
    }
    return inner(input, init);
  }) as typeof fetch;
  return { restore: () => { globalThis.fetch = inner; }, seen };
}

async function runWith(
  input: Row,
  opts: { structured: unknown; grounded?: unknown; tables?: Record<string, Row[]>; contract?: number | null },
) {
  const stub = installStub({
    ...twoBrandWorld(),
    gemini: {
      structuredPayload: opts.structured,
      groundedPayload: opts.grounded ?? {},
      groundedStatus: 200,
    },
  });
  const extra = withTables(opts.tables ?? {});
  try {
    const r = await post(handler, appRun(input, opts.contract === undefined ? 2 : opts.contract), TOKEN_A);
    return { r, stub, seen: extra.seen };
  } finally {
    extra.restore();
    stub.restore();
  }
}

// ── validation ───────────────────────────────────────────────────────────────
Deno.test("capacity is optional on the app lane only; offering_type is required without it", () => {
  const open = openRsvpInput();
  const app = validateEventInput(open, { lane: "app" });
  assert(app.ok, "app lane: an open-ended RSVP validates");
  assertEquals(app.input.capacity, null);
  assertEquals(app.input.offering_type, "rsvp");

  const web = validateEventInput(open);
  assert(!web.ok && web.fields.includes("capacity"), "web lane still requires capacity");

  const { offering_type: _o, ...noType } = open;
  const missingType = validateEventInput(noType, { lane: "app" });
  assert(!missingType.ok && missingType.fields.includes("offering_type"));

  const zero = validateEventInput({ ...open, capacity: 0 }, { lane: "app" });
  assert(!zero.ok && zero.fields.includes("capacity"), "a capacity that is sent must still be ≥ 1");
});

Deno.test("a capacity run hashes exactly as before #4856 (pinned)", async () => {
  // Pinned from origin/main before this change (same fields, same literal shape).
  const PINNED = "f315f4b26efa13f521005f3fbdd8b348bfdbf90f49a0e6a14d60281f4230ab1a";
  const input = {
    title: "Pinned Night", category: "music", city: "Lagos", venue_name: "Harmattan Club",
    date: "2027-03-20", start_time: "20:00", indoor_outdoor: "indoor" as const, ticket_price: 20,
    capacity: 200, offering_type: "event" as const, budget: 0, audience_size: null, lineup: null,
    currency: "NGN", followup: null,
  };
  assertEquals(await computeInputHash("events", normalizedEventInput(input)), PINNED);
  const open = { ...input, capacity: null, offering_type: "rsvp" as const };
  const openNorm = normalizedEventInput(open);
  assert(!("capacity" in openNorm) && openNorm.offering_type === "rsvp");
  assert((await computeInputHash("events", openNorm)) !== PINNED);
  const contract2 = normalizedEventInput(input, 2);
  assert((await computeInputHash("events", contract2)) !== PINNED, "an Ari-contract run never shares a cache entry with an old client");
});

// ── guardrails (pure) ────────────────────────────────────────────────────────
const H = (over: Partial<BrandHistory>): BrandHistory => ({
  n: 4, median: 45, p25: 37.5, p75: 52.5, min: 30, max: 60, same_city_n: 2, last_at: pastIso(1),
  checkins: { offerings_with_scans: 0, scanned: 0, demand: 0 }, checkin_rate_pct: null, ...over,
});

Deno.test("history clamp holds even when the model returns a far-off range", () => {
  const g = applyTurnoutGuardrails({
    modelLow: 500, modelHigh: 900, modelConfidence: "high", history: H({}),
    comparableSizes: [], researchSource: "grounded", demandRead: "x",
  });
  assertEquals(g.basis, "brand_history");
  assert(g.low !== null && g.high !== null && g.low >= 19 && g.high <= 79, `clamped: ${g.low}–${g.high}`);
  const small = applyTurnoutGuardrails({
    modelLow: 1, modelHigh: 2000, modelConfidence: "high", history: H({ n: 2, min: 30, max: 40, same_city_n: 0 }),
    comparableSizes: [], researchSource: "grounded", demandRead: "x",
  });
  assertEquals([small.low, small.high], [15, 60], "n < 4 clamps to [0.5×min, 1.5×max]");
  const comps = applyTurnoutGuardrails({
    modelLow: 1, modelHigh: 5000, modelConfidence: "high", history: null,
    comparableSizes: [80, 120], researchSource: "grounded", demandRead: "x",
  });
  assertEquals(comps.basis, "comparables");
  assertEquals([comps.low, comps.high], [20, 120], "comparables clamp to [0.25×min, 1.0×max]");
});

Deno.test("basis order and confidence: server sets it, the model can only lower it", () => {
  const base = { modelLow: 30, modelHigh: 50, comparableSizes: [] as number[], researchSource: "grounded" as const, demandRead: "busy" };
  assertEquals(applyTurnoutGuardrails({ ...base, modelConfidence: "high", history: H({}) }).confidence, "high");
  assertEquals(applyTurnoutGuardrails({ ...base, modelConfidence: "low", history: H({}) }).confidence, "low", "model lowers");
  assertEquals(applyTurnoutGuardrails({ ...base, modelConfidence: "high", history: H({ same_city_n: 1 }) }).confidence, "medium");
  assertEquals(applyTurnoutGuardrails({ ...base, modelConfidence: "high", history: H({ n: 3 }) }).confidence, "medium");
  const one = applyTurnoutGuardrails({ ...base, modelConfidence: "high", history: H({ n: 1, min: 40, max: 40 }) });
  assertEquals(one.confidence, "low", "the model cannot raise n=1 above low");
  const bench = applyTurnoutGuardrails({ ...base, modelConfidence: "high", history: null });
  assertEquals([bench.basis, bench.confidence], ["benchmark", "low"]);
  const none = applyTurnoutGuardrails({ ...base, modelConfidence: "high", history: null, researchSource: "fallback" });
  assertEquals([none.basis, none.low, none.high], ["insufficient", null, null]);
  const emptyRead = applyTurnoutGuardrails({ ...base, modelConfidence: "high", history: null, demandRead: "  " });
  assertEquals(emptyRead.basis, "insufficient");
});

Deno.test("capacity_outlook thresholds at 0.9 (low end) and 0.6 (high end)", () => {
  assertEquals(capacityOutlook(90, 100, 100), "likely_full");
  assertEquals(capacityOutlook(89, 100, 100), "could_get_close");
  assertEquals(capacityOutlook(10, 59, 100), "room_to_spare");
  assertEquals(capacityOutlook(10, 60, 100), "could_get_close");
});

Deno.test("comparable size counts only an explicit number", () => {
  assertEquals(comparableSize("about 120 people came"), 120);
  assertEquals(comparableSize("drew 1,500 attendees"), 1500);
  assertEquals(comparableSize("attendance of around 300"), 300);
  assertEquals(comparableSize("a packed room, sold out"), null);
  assertEquals(comparableSize("held in 2024"), null);
});

Deno.test("whyIsGrounded rejects an unknown number or an unknown event name", () => {
  const signals: TurnoutSignals = {
    offering_type: "rsvp", unit: "signups",
    history: { n: 4, median: 45, p25: 37.5, p75: 52.5, min: 30, max: 60, same_city_n: 2 },
    comparables_with_numbers: [{ name: "Harmattan Sundown", city: "Test City", size: 120 }],
    ticket_price: 0, currency: "USD", weekday: "Saturday", lead_days: 30, start_time: "20:00",
    weather: null, competitor_count: 1, capacity: null,
  };
  const ctx = { signals, extraNumbers: [30, 60], names: ["Lagos Lights Fest", "Harmattan Sundown"], vocabulary: ["Test City"] };
  assert(whyIsGrounded("Based on 4 of your past RSVPs, which drew 30 to 60 on a Saturday.", ctx));
  assert(whyIsGrounded("Harmattan Sundown in Test City drew 120.", ctx));
  assert(!whyIsGrounded("Your last RSVP drew 250 people.", ctx), "250 is not in the signals");
  assert(!whyIsGrounded("Similar to Afro Nation Portugal last year.", ctx), "an event not in the research");
  assert(!whyIsGrounded("Like \"Detty December\" nights.", ctx), "a quoted name not in the research");
  assert(!whyIsGrounded("", ctx));
});

Deno.test("the synthesis prompt carries the Signals block and no Capacity line when open-ended", () => {
  const v = validateEventInput(openRsvpInput(), { lane: "app" });
  assert(v.ok);
  const sg: TurnoutSignals = {
    offering_type: "rsvp", unit: "signups", history: null, comparables_with_numbers: [],
    ticket_price: 0, currency: "USD", weekday: "Saturday", lead_days: 30, start_time: "20:00",
    weather: null, competitor_count: 0, capacity: null,
  };
  const p = buildSynthesisPrompt(v.input, { competitors: [], comparables: [], demand_read: "", weather: null, cpc: null, cpc_note: "" }, sg);
  assert(p.includes("Signals (the ONLY facts"));
  assert(!/^Capacity: /m.test(p), "no Capacity line");
  assert(p.includes("expected_low/high"));
});

// ── handler ──────────────────────────────────────────────────────────────────
Deno.test("insufficient: no number at all, but competitors and fixes still come back", async () => {
  const { r, stub } = await runWith(openRsvpInput(), { structured: synth() });
  assertEquals(r.status, 200);
  assertEquals(r.body.report.forecast, null);
  assertEquals(r.body.report.forecast_status, "insufficient_data");
  assert(Array.isArray(r.body.report.fixes) && r.body.report.fixes.length > 0);
  assert(Array.isArray(r.body.report.competitors));
  assert(!("plan" in r.body.report), "no plan without a number");
  const row = stub.state.toolLeads[0];
  assert(!("capacity" in row.input) && row.input.offering_type === "rsvp", "normalized input drops capacity");
});

Deno.test("open-ended RSVP with brand history: clamped band, no plan, scan-gated check-in rate, brand-scoped", async () => {
  const { r, seen } = await runWith(openRsvpInput(), {
    structured: synth({ confidence: "high" }),
    grounded: GROUNDED,
    tables: historyTables(),
  });
  assertEquals(r.status, 200);
  const f = r.body.report.forecast;
  assertEquals(f.basis, "brand_history");
  assertEquals(f.unit, "signups");
  assertEquals(f.capacity, null);
  assertEquals(f.capacity_outlook, null);
  assertEquals(f.history.n, 4, "brand B's 500-going RSVP and brand A's ticketed event are never counted");
  assert(f.expected_high <= 79 && f.expected_low >= 19, `clamped ${f.expected_low}–${f.expected_high}`);
  assertEquals(f.confidence, "high");
  assertEquals(f.past_checkin_pct, 70, "(21+28)/(30+40) past the scan gate");
  assert(!("total_low" in f) && !("pct_capacity_low" in f), "no capacity fields without capacity");
  assert(!("plan" in r.body.report), "no plan for an RSVP / without capacity");
  assertEquals(f.why, "Based on 4 of your past RSVPs.");
  assert(seen.some((q) => q.startsWith("events?") && q.includes(`brand_id=eq.${BRAND_A}`)), "history query is brand-keyed");
  assert(!seen.some((q) => q.includes(BRAND_B)), "never reads another brand");
});

Deno.test("no check-in line below the scan gate; an ungrounded why falls back to the template", async () => {
  const tables = historyTables();
  tables.event_rsvps = tables.event_rsvps.map((row) => row.event_id === "a2" ? { ...row, checked_in_at: null } : row);
  const { r } = await runWith(openRsvpInput(), {
    structured: synth({ why: "Your RSVPs usually pull 400 people like Afro Nation Portugal." }),
    grounded: GROUNDED,
    tables,
  });
  const f = r.body.report.forecast;
  assert(!("past_checkin_pct" in f), "only one RSVP scanned → no no-show line");
  assertEquals(f.why, "Based on 4 of your past RSVPs");
});

Deno.test("with a capacity: band capped at capacity plus the outlook; ticketed keeps its plan", async () => {
  const input = { ...eventsInput(), capacity: 60, budget: 0, offering_type: "event" };
  const { r } = await runWith(input, {
    structured: synth({ expected_low: 100, expected_high: 150, why: "" }),
    grounded: GROUNDED,
  });
  const f = r.body.report.forecast;
  assertEquals(f.basis, "comparables");
  assertEquals(f.capacity, 60);
  assert(f.total_high <= 60 && f.total_low <= 60, "capped at capacity");
  assertEquals(f.capacity_outlook, "likely_full");
  assertEquals(f.unit, "tickets");
  assertEquals(f.confidence, "low");
  assertEquals(f.why, "Based on similar events in Test City");
  assert("plan" in r.body.report, "a ticketed event with a capacity keeps its plan");
});

Deno.test("an RSVP with a capacity has no money plan", async () => {
  const input = { ...eventsInput(), ticket_price: 0, capacity: 100, budget: 0, offering_type: "rsvp" };
  const { r } = await runWith(input, { structured: synth(), grounded: GROUNDED, tables: historyTables() });
  assertEquals(r.status, 200);
  assert(!("plan" in r.body.report));
  assertEquals(r.body.report.forecast.capacity, 100);
});

// ── old-client safety (I-4856-READ-CONTRACT-OPT-IN) ──────────────────────────
// Today's Host builds send no `read_contract`. Against the new server they must
// get exactly today's contract: capacity required, today's response keys, no
// brand-history reads. Removing the opt-in gate turns these red.
const PRE_4856_FORECAST_KEYS = [
  "baseline_high", "baseline_low", "capacity", "confidence", "headline_read",
  "pct_capacity_high", "pct_capacity_low", "total_high", "total_low",
];
const PRE_4856_REPORT_KEYS = [
  "comparables", "competitors", "demand_read", "event", "factors", "fixes",
  "forecast", "listing_preview", "meta", "narrative", "offer", "plan",
];
const PRE_4856_EVENT_KEYS = [
  "audience_size", "capacity", "category", "city", "currency", "date",
  "indoor_outdoor", "lineup", "start_time", "ticket_price", "title", "venue_name",
];

Deno.test("old client (no read_contract): an open-ended RSVP is still a 400 capacity, no row, no Gemini", async () => {
  const { offering_type: _o, ...oldOpen } = openRsvpInput();
  const { r, stub, seen } = await runWith(oldOpen, { structured: synth(), contract: null, tables: historyTables() });
  assertEquals(r.status, 400);
  assertEquals(r.body, { error: "validation", fields: ["capacity"] });
  assertEquals(stub.state.toolLeads.length, 0);
  assertEquals(stub.state.geminiCalls.structured + stub.state.geminiCalls.grounded, 0);
  assertEquals(seen.length, 0);
  // Even if a stray offering_type is sent without the contract, nothing changes.
  const stray = await runWith(openRsvpInput(), { structured: synth(), contract: null });
  assertEquals(stray.r.status, 400);
  assertEquals(stray.r.body.fields, ["capacity"]);
});

Deno.test("old client (no read_contract): an RSVP with capacity gets today's exact shape, no history, no guardrails", async () => {
  const oldRsvp = { ...eventsInput(), ticket_price: 0, budget: 0, capacity: 100 };
  // fallback research + brand history present: the new server would return
  // forecast:null / a clamped band — an old client must still get today's band.
  const { r, stub, seen } = await runWith(oldRsvp, {
    structured: synth({ baseline_low: 40, baseline_high: 80 }),
    contract: null,
    tables: historyTables(),
  });
  assertEquals(r.status, 200);
  const report = r.body.report;
  assertEquals(Object.keys(report).sort(), PRE_4856_REPORT_KEYS);
  assertEquals(Object.keys(report.forecast).sort(), PRE_4856_FORECAST_KEYS);
  assertEquals(Object.keys(report.event).sort(), PRE_4856_EVENT_KEYS);
  assertEquals([report.forecast.baseline_low, report.forecast.baseline_high], [40, 80], "the model's baseline, unclamped, as today");
  assertEquals(report.forecast.capacity, 100);
  assertEquals(report.plan.kind, "free_budget");
  assertEquals(seen.length, 0, "no brand-history reads for an old client");
  const row = stub.state.toolLeads[0];
  assert(!("read_contract" in row.input) && row.input.capacity === 100);
});
