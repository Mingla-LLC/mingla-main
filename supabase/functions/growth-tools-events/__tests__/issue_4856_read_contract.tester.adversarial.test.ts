// #4856 tester adversarial — the read_contract opt-in gate under hostile or
// sloppy requests, cache separation between contracts, and Constitution 9 /
// money rows on the new contract. Angles the implementor's suite does not take:
// malformed flags, the flag on the web lane, the flag smuggled inside `input`,
// cross-contract cache reuse, and money keys anywhere in a contract-2 report.
//
// Run: deno test --allow-read --allow-env --allow-net \
//   supabase/functions/growth-tools-events/__tests__/issue_4856_read_contract.tester.adversarial.test.ts

import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  BRAND_A,
  EVENTS_SYNTH_PAYLOAD,
  eventsInput,
  installStub,
  post,
  type Row,
  TOKEN_A,
  twoBrandWorld,
} from "../../growth-tools-run/__tests__/harness_1734.ts";
import { handler } from "../index.ts";

const GROUNDED = {
  competitors: [{ name: "Lagos Lights Fest", platform: "Eventbrite", date_note: "same night", scale_note: "big" }],
  comparables: [{ name: "Harmattan Sundown", city: "Test City", turnout_note: "about 120 people came", source_note: "press" }],
  demand_read: "Strong demand for evening socials in Test City.",
  weather: null,
  cpc: 0.5,
  cpc_note: "",
};
const SYNTH = { ...EVENTS_SYNTH_PAYLOAD, expected_low: 900, expected_high: 1500, why: "x", confidence: "high" };

function openRsvp(): Row {
  const { capacity: _c, ...rest } = eventsInput();
  return { ...rest, ticket_price: 0, budget: 0, offering_type: "rsvp" };
}
const app = (input: Row, extra: Row = {}): Row => ({ action: "run", lane: "app", brand_id: BRAND_A, input, ...extra });

function world(grounded: unknown) {
  return installStub({
    ...twoBrandWorld(),
    gemini: { structuredPayload: SYNTH, groundedPayload: grounded ?? {}, groundedStatus: grounded ? 200 : 500 },
  });
}

/** Every key path in a JSON value. */
function keyPaths(v: unknown, prefix = ""): string[] {
  if (v === null || typeof v !== "object") return [];
  return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [`${prefix}${k}`, ...keyPaths(x, `${prefix}${k}.`)]);
}
const MONEY = /revenue|profit|roas|budget|spend|cpc|ticket_revenue/i;

Deno.test("malformed or misplaced read_contract never opts in: '2', 3, true, and inside input are all the old 400", async () => {
  for (const extra of [{ read_contract: "2" }, { read_contract: 3 }, { read_contract: true }, { read_contract: 2.0001 }, {}]) {
    const stub = world(GROUNDED);
    try {
      const body = Object.keys(extra).length === 0 ? app({ ...openRsvp(), read_contract: 2 }) : app(openRsvp(), extra);
      const r = await post(handler, body, TOKEN_A);
      assertEquals(r.status, 400, `extra=${JSON.stringify(extra)}`);
      assertEquals(r.body, { error: "validation", fields: ["capacity"] });
      assertEquals(stub.state.toolLeads.length, 0, "no row, so no check spent");
      assertEquals(stub.state.geminiCalls.structured + stub.state.geminiCalls.grounded, 0);
    } finally {
      stub.restore();
    }
  }
});

Deno.test("the web lane ignores read_contract: 2 (capacity still required, old forecast shape)", async () => {
  const stub = world(GROUNDED);
  try {
    const open = await post(handler, { action: "run", read_contract: 2, input: openRsvp(), email: "t@example.com" });
    assertEquals(open.status, 400);
    assertEquals(open.body.fields, ["capacity"]);
    const withCap = await post(handler, { action: "run", read_contract: 2, input: { ...eventsInput(), capacity: 80 }, email: "t@example.com" });
    if (withCap.status === 200 && withCap.body.report) {
      const f = withCap.body.report.forecast;
      assert(!("basis" in f) && !("expected_low" in f) && !("forecast_status" in withCap.body.report), "no contract-2 fields on the web lane");
    }
  } finally {
    stub.restore();
  }
});

Deno.test("cache never crosses contracts: an old-client run is not served a contract-2 report, and vice versa", async () => {
  const stub = world(GROUNDED);
  try {
    const input = { ...eventsInput(), ticket_price: 0, budget: 0, capacity: 100 };
    const newRun = await post(handler, app({ ...input, offering_type: "rsvp" }, { read_contract: 2 }), TOKEN_A);
    assertEquals(newRun.status, 200);
    const oldRun = await post(handler, app(input), TOKEN_A);
    assertEquals(oldRun.status, 200);
    assert(oldRun.body.cached !== true, "old client must not get the contract-2 cache entry");
    assert(!("basis" in oldRun.body.report.forecast), "old client sees no contract-2 fields");
    assertEquals(stub.state.toolLeads.length, 2, "two separate rows / hashes");
    assert(stub.state.toolLeads[0].input_hash !== stub.state.toolLeads[1].input_hash);
    const newAgain = await post(handler, app({ ...input, offering_type: "rsvp" }, { read_contract: 2 }), TOKEN_A);
    assertEquals(newAgain.body.cached, true, "an identical contract-2 run is a free cache hit");
    assert("basis" in newAgain.body.report.forecast);
    assertEquals(stub.state.toolLeads.length, 2, "a cache hit spends no check");
  } finally {
    stub.restore();
  }
});

Deno.test("contract 2, capacity present but nothing to go on: no number, no capacity band, no plan", async () => {
  const stub = world(null); // fallback research, no history, no comparables → insufficient
  try {
    const r = await post(handler, app({ ...eventsInput(), capacity: 300, budget: 200, offering_type: "event" }, { read_contract: 2 }), TOKEN_A);
    assertEquals(r.status, 200);
    assertEquals(r.body.report.forecast, null, "Constitution 9: no fabricated band even when capacity is known");
    assertEquals(r.body.report.forecast_status, "insufficient_data");
    assert(!("plan" in r.body.report));
    const numbers = JSON.stringify(r.body.report).match(/"(total_low|total_high|expected_low|expected_high|pct_capacity_low)"/g);
    assertEquals(numbers, null, "no turnout number anywhere in the report");
  } finally {
    stub.restore();
  }
});

Deno.test("contract 2, free RSVP with a capacity and a budget: no money rows anywhere; model confidence 'high' is not shown on thin data", async () => {
  const stub = world(GROUNDED);
  try {
    const r = await post(handler, app({ ...eventsInput(), ticket_price: 0, budget: 500, capacity: 200, offering_type: "rsvp" }, { read_contract: 2 }), TOKEN_A);
    assertEquals(r.status, 200);
    const report = r.body.report;
    assert(!("plan" in report), "no plan for an RSVP");
    const moneyKeys = keyPaths(report).filter((k) => MONEY.test(k.split(".").pop()!));
    assertEquals(moneyKeys, [], `money keys leaked: ${moneyKeys.join(", ")}`);
    const f = report.forecast;
    assertEquals(f.basis, "comparables");
    assertEquals(f.confidence, "low", "no history → server caps at low (EARLY READ) whatever the model says");
    assert(f.expected_high <= 120 && f.expected_low >= 30, `clamped to the comparable (120): ${f.expected_low}–${f.expected_high}`);
    assert(f.total_high <= 200, "band capped at capacity");
  } finally {
    stub.restore();
  }
});
