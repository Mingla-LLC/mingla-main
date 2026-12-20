// MINGLA-INVARIANT: I-4569-OTP-SEND-CAPS | issue #4569 | send-otp reserves every sign-in code via reserve_otp_send before any provider call and settles it sent or failed after; a reserve error sends nothing (500); a country not enabled (from the number, NANP split by area code) never reaches a provider (400 invalid_number); account caps and a paused country are 429 rate_limited, the pause alerting once; the review number skips all of it; a Termii fall-through is one count.
/**
 * issue #4569 — sign-in code send caps (SMS-pumping protection).
 *
 * The edge path runs against an in-memory twin of reserve_otp_send /
 * settle_otp_send (same rules as the migration; the SQL itself is proven by
 * issue_4569_otp_send_caps.implementor.pg17.test.sql), so these rows prove
 * what send-otp DOES with each answer: what it sends, what it settles, what it
 * returns.
 *
 * FAILS-ON-REVERT: calling a provider before reserving, ignoring the
 * reservation answer, never settling a failed send (so it keeps counting),
 * settling a Termii fall-through twice, resolving a Caribbean +1 number as
 * US, alerting on every paused request, or sending when the RPC errors fails
 * named rows. Fictional numbers only; nothing here reaches the network.
 */
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  deliverOtpCode,
  type DeliverOtpDeps,
  REVIEWER_TEST_PHONE,
} from "../deliverOtp.ts";
import {
  COUNTRY_BLOCKED_TEXT,
  DAILY_LIMIT_TEXT,
  type OtpChannel,
  RATE_LIMITED_TEXT,
} from "../classifySendFailure.ts";
import type { NgSmsOwnCodeOutcome } from "../ngSmsOwnCode.ts";
import {
  isNonGeographicNanpAreaCode,
  otpDestinationCountry,
} from "../../_shared/otpCountry.ts";

const ENABLED = new Set([
  "CA", "US", "CY", "AX", "AT", "BE", "HR", "CZ", "DK", "EE", "FO", "FI", "FR", "DE",
  "GI", "GR", "GG", "VA", "HU", "IS", "IE", "IM", "IT", "JE", "LV", "LI", "LT", "LU",
  "MT", "NL", "NO", "PL", "PT", "RO", "SM", "SK", "ES", "SJ", "SE", "CH", "GB", "NG",
]);

type Row = {
  id: string;
  user: string;
  phone: string;
  country: string;
  channel: string;
  outcome: "pending" | "sent" | "failed";
  provider: string | null;
  at: number;
};

/** In-memory twin of the migration's two functions (same order of checks). */
class FakeDb {
  rows: Row[] = [];
  calls: string[] = [];
  paused = new Map<string, number>();
  now = 1_000_000_000;
  settings = { codes: 6, numbers: 3, windowMs: 24 * 3600_000, spike: 40, spikeMs: 15 * 60_000, pauseMs: 3600_000 };
  failNext: "error" | "throw" | "garbage" | null = null;
  seq = 0;

  rpc = (fn: string, args: Record<string, unknown>) => {
    this.calls.push(fn);
    if (this.failNext !== null) {
      const mode = this.failNext;
      this.failNext = null;
      if (mode === "throw") return Promise.reject(new Error("network"));
      if (mode === "garbage") return Promise.resolve({ data: { result: "maybe" }, error: null });
      return Promise.resolve({ data: null, error: { message: "boom" } });
    }
    if (fn === "reserve_otp_send") return Promise.resolve({ data: this.reserve(args), error: null });
    if (fn === "settle_otp_send") {
      const row = this.rows.find((r) => r.id === args.p_id && r.outcome === "pending");
      if (row) {
        row.outcome = args.p_outcome as Row["outcome"];
        row.provider = args.p_provider as string;
      }
      return Promise.resolve({ data: row !== undefined, error: null });
    }
    throw new Error(`unexpected rpc ${fn}`);
  };

  reserve(a: Record<string, unknown>): Record<string, unknown> {
    const user = a.p_user_id as string, phone = a.p_phone as string, country = a.p_country as string;
    if (!ENABLED.has(country)) return { result: "country_blocked" };
    if ((this.paused.get(country) ?? 0) > this.now) return { result: "country_paused", newly_paused: false };
    const mine = this.rows.filter((r) => r.user === user && r.outcome !== "failed" && r.at > this.now - this.settings.windowMs);
    const numbers = new Set(mine.map((r) => r.phone));
    if (mine.length >= this.settings.codes || (!numbers.has(phone) && numbers.size >= this.settings.numbers)) {
      return { result: "rate_limited_account" };
    }
    const spike = this.rows.filter((r) => r.country === country && r.outcome !== "failed" && r.at > this.now - this.settings.spikeMs);
    if (spike.length >= this.settings.spike) {
      this.paused.set(country, this.now + this.settings.pauseMs);
      return { result: "country_paused", newly_paused: true };
    }
    const id = `45690000-0000-4000-a000-${String(++this.seq).padStart(12, "0")}`;
    this.rows.push({ id, user, phone, country, channel: a.p_channel as string, outcome: "pending", provider: null, at: this.now });
    return { result: "allowed", id };
  }

  counted(user: string): number {
    return this.rows.filter((r) => r.user === user && r.outcome !== "failed").length;
  }
}

type Probe = { termii: number; twilio: number; alerts: string[]; failures: number };

function setup(opts: {
  termii?: NgSmsOwnCodeOutcome;
  twilio?: () => Promise<Response>;
} = {}): { db: FakeDb; probe: Probe; deps: DeliverOtpDeps } {
  const db = new FakeDb();
  const probe: Probe = { termii: 0, twilio: 0, alerts: [], failures: 0 };
  const deps: DeliverOtpDeps = {
    client: { rpc: db.rpc },
    tryNgOwnCode: () => {
      probe.termii++;
      return Promise.resolve(opts.termii ?? "fall_through");
    },
    sendTwilioVerify: () => {
      probe.twilio++;
      return (opts.twilio ?? okTwilio)();
    },
    reportSendFailure: () => {
      probe.failures++;
    },
    reportCountryPaused: (country) => {
      probe.alerts.push(country);
    },
  };
  return { db, probe, deps };
}

const okTwilio = () => Promise.resolve(new Response(JSON.stringify({ status: "pending" }), { status: 200 }));
const refusedTwilio = () =>
  Promise.resolve(new Response(JSON.stringify({ code: 60410, message: "blocked" }), { status: 403 }));

const USER = "45690000-0000-4000-b000-000000000001";
const OTHER = "45690000-0000-4000-b000-000000000002";
const US = "+14155550101";
const GB = "+447700900101";
const NG = "+2348030000101";

const send = (deps: DeliverOtpDeps, phone: string, channel: OtpChannel = "sms", userId = USER) =>
  deliverOtpCode({ userId, phone, channel }, deps);

// ── Country resolution ─────────────────────────────────────────────────────

Deno.test("C-01 every enabled country resolves from its own number", () => {
  const cases: [string, string][] = [
    ["+14165550123", "CA"], ["+14155550123", "US"], ["+35722123456", "CY"],
    ["+358181234567", "AX"], ["+358401234567", "FI"], ["+436641234567", "AT"],
    ["+32470123456", "BE"], ["+385912345678", "HR"], ["+420601123456", "CZ"],
    ["+4520123456", "DK"], ["+3725123456", "EE"], ["+298211234", "FO"],
    ["+33612345678", "FR"], ["+4915112345678", "DE"], ["+35057123456", "GI"],
    ["+306912345678", "GR"], ["+447781123456", "GG"], ["+441481123456", "GG"],
    ["+390669812345", "VA"], ["+37912345678", "VA"], ["+36201234567", "HU"],
    ["+3546111234", "IS"], ["+353851234567", "IE"], ["+447624123456", "IM"],
    ["+393123456789", "IT"], ["+447797123456", "JE"], ["+441534123456", "JE"],
    ["+37121234567", "LV"], ["+4236601234", "LI"], ["+37061234567", "LT"],
    ["+352621123456", "LU"], ["+35679123456", "MT"], ["+31612345678", "NL"],
    ["+4741234567", "NO"], ["+4779123456", "SJ"], ["+48512345678", "PL"],
    ["+351912345678", "PT"], ["+40712345678", "RO"], ["+378661234567", "SM"],
    ["+421912345678", "SK"], ["+34612345678", "ES"], ["+46701234567", "SE"],
    ["+41781234567", "CH"], ["+447700900123", "GB"], ["+2348031234567", "NG"],
  ];
  const seen = new Set<string>();
  for (const [phone, iso] of cases) {
    assertEquals(otpDestinationCountry(phone), iso, phone);
    seen.add(iso);
  }
  assertEquals([...seen].sort(), [...ENABLED].sort(), "every enabled country is exercised");
});

Deno.test("C-02 the 19 Dec destinations and other calling codes resolve outside the list", () => {
  for (const [phone, iso] of [["+221771234567", "SN"], ["+22890123456", "TG"]] as const) {
    const got = otpDestinationCountry(phone);
    assert(got === null || got === iso, `${phone} -> ${got}`);
    assertFalse(got !== null && ENABLED.has(got), phone);
  }
  for (const phone of ["+79161234567", "+27821234567", "+919812345678", "+359881234567", "+2347"]) {
    const got = otpDestinationCountry(phone);
    assertFalse(got !== null && ENABLED.has(got), `${phone} -> ${got}`);
  }
});

Deno.test("C-03 a NANP number outside US/CA never passes as US", () => {
  for (const [phone, iso] of [
    ["+18765551234", "JM"], ["+16585551234", "JM"], ["+12425551234", "BS"],
    ["+18095551234", "DO"], ["+17875551234", "PR"], ["+18685551234", "TT"],
    ["+14415551234", "BM"], ["+16715551234", "GU"],
  ] as const) {
    assertEquals(otpDestinationCountry(phone), iso, phone);
  }
  // Toll-free, premium, personal and service codes are no place at all.
  for (const phone of ["+18005551234", "+18885551234", "+19005551234", "+15005551234", "+14115551234", "+16005551234"]) {
    assertEquals(otpDestinationCountry(phone), null, phone);
  }
  // Malformed NANP (area or exchange starting 0/1, wrong length) is refused.
  for (const phone of ["+10155551234", "+14150551234", "+1415555123", "+141555512345"]) {
    assertEquals(otpDestinationCountry(phone), null, phone);
  }
  assert(isNonGeographicNanpAreaCode("877"));
  assertFalse(isNonGeographicNanpAreaCode("415"));
});

// ── The edge path ──────────────────────────────────────────────────────────

Deno.test("E-01 the 7th code in 24 h is refused 429 'Too many attempts today'", async () => {
  const { db, probe, deps } = setup();
  for (let i = 0; i < 6; i++) assertEquals((await send(deps, US)).status, 200, `code ${i + 1}`);
  const seventh = await send(deps, US);
  assertEquals(seventh.status, 429);
  assertEquals(seventh.body, { error: DAILY_LIMIT_TEXT, code: "rate_limited" });
  assertEquals(DAILY_LIMIT_TEXT, "Too many attempts today. Try again tomorrow.");
  assertEquals(probe.twilio, 6, "the 7th never reached a provider");
  assertEquals(db.rows.filter((r) => r.outcome === "sent").length, 6);
});

Deno.test("E-02 every channel counts toward one cap: 3 texts + 2 calls + 1 WhatsApp, then any 7th refused", async () => {
  for (const seventh of ["sms", "call", "whatsapp"] as const) {
    const { probe, deps } = setup();
    for (const channel of ["sms", "sms", "sms", "call", "call", "whatsapp"] as const) {
      assertEquals((await send(deps, US, channel)).status, 200, channel);
    }
    const r = await send(deps, US, seventh);
    assertEquals([r.status, r.body.code], [429, "rate_limited"], seventh);
    assertEquals(probe.twilio, 6);
  }
});

Deno.test("E-03 a 4th distinct number in 24 h is refused; a known number still works", async () => {
  const { probe, deps } = setup();
  for (const phone of ["+14155550101", "+14155550102", "+14155550103"]) {
    assertEquals((await send(deps, phone)).status, 200);
  }
  const fourth = await send(deps, "+14155550104");
  assertEquals([fourth.status, fourth.body.code, fourth.body.error], [429, "rate_limited", DAILY_LIMIT_TEXT]);
  assertEquals((await send(deps, "+14155550102")).status, 200, "a number already used is not a new number");
  assertEquals(probe.twilio, 4);
});

Deno.test("E-04 failed provider sends are settled failed and do not count", async () => {
  const { db, probe, deps } = setup({ twilio: refusedTwilio });
  for (let i = 0; i < 10; i++) {
    const r = await send(deps, US);
    assertEquals(r.body.code, "channel_unavailable");
  }
  assertEquals(probe.twilio, 10, "ten refusals all reached Twilio: none counted");
  assertEquals(db.counted(USER), 0);
  assert(db.rows.every((r) => r.outcome === "failed" && r.provider === "twilio_verify"));
  // A thrown request (network) is failed too.
  const thrown = setup({ twilio: () => Promise.reject(new Error("offline")) });
  const r = await send(thrown.deps, US);
  assertEquals([r.status, r.body.code], [500, "send_failed"]);
  assertEquals(thrown.db.rows.map((x) => x.outcome), ["failed"]);
});

Deno.test("E-05 a blocked country never reaches the database or a provider", async () => {
  for (const phone of ["+221771234567", "+22890123456", "+18765551234", "+18005551234", "+79161234567"]) {
    const { db, probe, deps } = setup();
    const r = await send(deps, phone);
    assertEquals(r.status, 400, phone);
    assertEquals(r.body, { error: COUNTRY_BLOCKED_TEXT, code: "invalid_number" }, phone);
    assertEquals([probe.termii, probe.twilio], [0, 0], phone);
    assertEquals(db.rows.length, 0, phone);
  }
});

Deno.test("E-06 a country disabled in the table is refused by the reservation, before any provider", async () => {
  const { db, probe, deps } = setup();
  ENABLED.delete("GB");
  try {
    const r = await send(deps, GB);
    assertEquals([r.status, r.body.code], [400, "invalid_number"]);
    assertEquals(db.calls, ["reserve_otp_send"]);
    assertEquals([probe.termii, probe.twilio], [0, 0]);
  } finally {
    ENABLED.add("GB");
  }
});

Deno.test("E-07 a NANP non-US area code (Jamaica +1 876) is blocked like any other country", async () => {
  const { probe, deps } = setup();
  const r = await send(deps, "+18765551234");
  assertEquals(r.body.code, "invalid_number");
  assertEquals(probe.twilio, 0);
});

Deno.test("E-08 spike: the 41st code to one country in 15 min pauses it; alert once; refused 429", async () => {
  const { db, probe, deps } = setup();
  for (let i = 0; i < 40; i++) {
    const user = `45690000-0000-4000-c000-${String(i).padStart(12, "0")}`;
    assertEquals((await send(deps, GB, "sms", user)).status, 200, `code ${i + 1}`);
  }
  const trip = await send(deps, GB, "sms", OTHER);
  assertEquals(trip.status, 429);
  assertEquals(trip.body, { error: RATE_LIMITED_TEXT, code: "rate_limited" });
  assertEquals(probe.alerts, ["GB"]);
  for (let i = 0; i < 3; i++) {
    const again = await send(deps, GB, "call", OTHER);
    assertEquals([again.status, again.body.code], [429, "rate_limited"]);
  }
  assertEquals(probe.alerts, ["GB"], "the alert fired once for the pause");
  assertEquals(probe.twilio, 40);
  // Other countries are untouched by GB's pause.
  assertEquals((await send(deps, US, "sms", OTHER)).status, 200);
  // After the hour the country sends again.
  db.now += 3600_000 + 1;
  assertEquals((await send(deps, GB, "sms", OTHER)).status, 200);
});

for (const mode of ["error", "throw", "garbage"] as const) {
  Deno.test(`E-09 reservation ${mode} → nothing sent, 500 send_failed`, async () => {
    const { db, probe, deps } = setup({ termii: "sent" });
    db.failNext = mode;
    const r = await send(deps, NG);
    assertEquals(r.status, 500);
    assertEquals(r.body.code, "send_failed");
    assertEquals([probe.termii, probe.twilio], [0, 0]);
  });
}

Deno.test("E-10 the store-review number never reaches the database or a provider", async () => {
  const { db, probe, deps } = setup();
  for (let i = 0; i < 10; i++) {
    const r = await send(deps, REVIEWER_TEST_PHONE);
    assertEquals(r, { status: 200, body: { success: true, status: "pending", channel: "sms" } });
  }
  assertEquals(db.calls, []);
  assertEquals([probe.termii, probe.twilio], [0, 0]);
  // And send-otp answers it before ownership, the channel and delivery.
  const src = Deno.readTextFileSync(new URL("../index.ts", import.meta.url));
  const bypass = src.indexOf("if (phone === REVIEWER_TEST_PHONE)");
  assert(bypass > 0);
  assert(bypass < src.indexOf("getPhoneIdentityOwners(serviceClient, phone)"));
  assert(bypass < src.indexOf("await deliverOtpCode("));
});

Deno.test("E-11 Termii falls through to Twilio: one reservation, one count, provider twilio_verify", async () => {
  const { db, probe, deps } = setup({ termii: "fall_through" });
  const r = await send(deps, NG);
  assertEquals(r.status, 200);
  assertEquals([probe.termii, probe.twilio], [1, 1]);
  assertEquals(db.calls, ["reserve_otp_send", "settle_otp_send"]);
  assertEquals(db.rows.map((x) => [x.outcome, x.provider]), [["sent", "twilio_verify"]]);
});

Deno.test("E-12 Termii sends: settled sent as termii_own; Termii's own hourly limit is failed (not counted)", async () => {
  const sent = setup({ termii: "sent" });
  assertEquals((await send(sent.deps, NG)).status, 200);
  assertEquals(sent.probe.twilio, 0);
  assertEquals(sent.db.rows.map((x) => [x.outcome, x.provider]), [["sent", "termii_own"]]);
  const limited = setup({ termii: "rate_limited" });
  const r = await send(limited.deps, NG);
  assertEquals([r.status, r.body.code], [429, "rate_limited"]);
  assertEquals(limited.db.rows.map((x) => [x.outcome, x.provider]), [["failed", "termii_own"]]);
});

Deno.test("E-13 the window rolls: codes older than 24 h no longer count", async () => {
  const { db, deps } = setup();
  for (let i = 0; i < 6; i++) await send(deps, US);
  assertEquals((await send(deps, US)).status, 429);
  db.now += 24 * 3600_000 + 1;
  assertEquals((await send(deps, US)).status, 200);
});

Deno.test("E-14 send-otp: already_verified answers before delivery; the provider call lives only in deliverOtpCode", () => {
  const src = Deno.readTextFileSync(new URL("../index.ts", import.meta.url));
  const verified = src.indexOf("status: 'already_verified'");
  const deliver = src.indexOf("await deliverOtpCode(");
  assert(verified > 0 && deliver > verified);
  // Exactly one call into each provider binding, both inside the deliverOtpCode deps.
  assertEquals(src.split("verify.twilio.com").length - 1, 1);
  assert(src.indexOf("verify.twilio.com") > deliver);
  assertEquals(src.split("trySendNgSmsOwnCode(").length - 1, 1);
  assert(src.indexOf("trySendNgSmsOwnCode(") > deliver);
  const lib = Deno.readTextFileSync(new URL("../deliverOtp.ts", import.meta.url));
  const reserve = lib.indexOf(": await reserveOtpSend(");
  assert(reserve > 0);
  assert(reserve < lib.indexOf("await deps.tryNgOwnCode()"));
  assert(reserve < lib.indexOf("await deps.sendTwilioVerify()"));
});

Deno.test("E-15 the daily-cap text keeps the substring OnboardingFlow matches to hide the channel options", () => {
  assert(DAILY_LIMIT_TEXT.includes("Too many attempts"));
  assert(RATE_LIMITED_TEXT.includes("Too many attempts"));
  const app = Deno.readTextFileSync(new URL("../../../../app-mobile/src/components/OnboardingFlow.tsx", import.meta.url));
  assert(app.includes("result.error?.includes('Too many attempts')"));
});
