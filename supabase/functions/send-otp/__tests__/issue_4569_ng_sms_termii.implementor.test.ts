// MINGLA-INVARIANT: I-4569-NG-SMS-TWILIO-BACKUP | issue #4569 | send-otp tries Termii only for channel 'sms' to a real Nigerian mobile (+234, shared entry rules), before Twilio Verify; 'sent' returns Verify's 200 shape, 'rate_limited' the existing 429, and every other outcome reaches the unchanged Verify call; verify-otp checks Mingla's own code first, keeps the reviewer bypass, and answers a wrong or locked own code with 'Incorrect code' (400), not expired.
/**
 * issue #4569 — send-otp's Nigerian text decision and the verify-otp order.
 *
 * FAILS-ON-REVERT: sending WhatsApp, calls, non-Nigerian texts or a +234 number
 * that is not a real Nigerian mobile to Termii,
 * letting a Termii failure fail the sign-in instead of falling to Twilio,
 * dropping the failure report, moving the Termii try after the Verify call,
 * or dropping the own-code check from verify-otp fails named rows.
 * Fictional numbers only; nothing here reaches the network.
 */
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { trySendNgSmsOwnCode } from "../ngSmsOwnCode.ts";
import type { TermiiOtpDeps } from "../../_shared/termiiOtpSms.ts";

const USER = "45690000-0000-4000-a000-000000000001";
const NG = "+2348030000000";
const GB = "+447700900000";

type Probe = { rpc: string[]; sends: number; settingsReads: number; reports: [string, number | null][] };

function harness(termii: () => Promise<Response>): { deps: TermiiOtpDeps; probe: Probe; report: (r: string, s: number | null) => void } {
  const probe: Probe = { rpc: [], sends: 0, settingsReads: 0, reports: [] };
  return {
    probe,
    report: (reason, status) => probe.reports.push([reason, status]),
    deps: {
      client: {
        rpc: (fn) => {
          probe.rpc.push(fn);
          return Promise.resolve(
            fn === "issue_own_otp"
              ? { data: { result: "issued", id: "c0de0000-0000-4000-a000-000000000001" }, error: null }
              : { data: null, error: null },
          );
        },
      },
      readSettings: () => {
        probe.settingsReads++;
        return Promise.resolve({ data: { sender_id: "OE Alert", channel: "dnd", enabled: true }, error: null });
      },
      config: { apiKey: "test-termii-key", baseUrl: "https://termii.example.test" },
      generate: () => "123456",
      fetchImpl: () => {
        probe.sends++;
        return termii();
      },
    },
  };
}

const ok = () => Promise.resolve(new Response(JSON.stringify({ code: "ok", message_id: "1" }), { status: 200 }));
const broke = () => Promise.resolve(new Response(JSON.stringify({ message: "Insufficient balance" }), { status: 402 }));

Deno.test("D-01 Nigerian text + enabled row: Termii sends, Twilio is not needed", async () => {
  const h = harness(ok);
  assertEquals(await trySendNgSmsOwnCode("sms", USER, NG, h.deps, h.report), "sent");
  assertEquals(h.probe.sends, 1);
  assertEquals(h.probe.reports, []);
});

for (const [label, channel, phone] of [
  ["Nigerian WhatsApp", "whatsapp", NG],
  ["Nigerian call", "call", NG],
  ["UK text", "sms", GB],
] as const) {
  Deno.test(`D-02 ${label}: untouched — no settings read, no code, no Termii`, async () => {
    const h = harness(ok);
    assertEquals(await trySendNgSmsOwnCode(channel, USER, phone, h.deps, h.report), "fall_through");
    assertEquals([h.probe.settingsReads, h.probe.rpc.length, h.probe.sends], [0, 0, 0]);
  });
}

// #4569 (18 Dec): only a real Nigerian mobile takes Termii. A +234 number with a
// digit too few or too many must reach Twilio, whose 60200 tells the app to ask
// the person to check it; Termii could accept it and deliver nothing.
for (const [label, phone] of [
  ["one digit short", "+234803000000"],
  ["one digit long", "+23480300000000"],
  ["trunk zero kept, one short", "+2340803000000"],
  ["not a mobile prefix", "+2341000000000"],
] as const) {
  Deno.test(`D-02b +234 ${label}: not a Nigerian mobile, so no Termii (Twilio judges it)`, async () => {
    const h = harness(ok);
    assertEquals(await trySendNgSmsOwnCode("sms", USER, phone, h.deps, h.report), "fall_through");
    assertEquals([h.probe.settingsReads, h.probe.rpc.length, h.probe.sends], [0, 0, 0]);
  });
}

for (const phone of ["+2347012345678", "+2347112345678", "+2348031234567", "+2348112345678", "+2349012345678", "+2349112345678"]) {
  Deno.test(`D-02c ${phone.slice(0, 7)}…: a real Nigerian mobile takes Termii`, async () => {
    const h = harness(ok);
    assertEquals(await trySendNgSmsOwnCode("sms", USER, phone, h.deps, h.report), "sent");
    assertEquals(h.probe.sends, 1);
  });
}

Deno.test("D-03 Termii 402 (empty wallet): falls through to Twilio and is reported", async () => {
  const h = harness(broke);
  assertEquals(await trySendNgSmsOwnCode("sms", USER, NG, h.deps, h.report), "fall_through");
  assertEquals(h.probe.reports, [["termii_http", 402]]);
  assertEquals(h.probe.rpc, ["issue_own_otp", "void_own_otp"]);
});

Deno.test("D-04 Termii network error: falls through and is reported", async () => {
  const h = harness(() => Promise.reject(new TypeError("reset")));
  assertEquals(await trySendNgSmsOwnCode("sms", USER, NG, h.deps, h.report), "fall_through");
  assertEquals(h.probe.reports, [["termii_network", null]]);
});

Deno.test("D-05 disabled row: falls through quietly (switched off is not a failure)", async () => {
  const h = harness(ok);
  h.deps.readSettings = () => Promise.resolve({ data: { sender_id: "OE Alert", channel: "dnd", enabled: false }, error: null });
  assertEquals(await trySendNgSmsOwnCode("sms", USER, NG, h.deps, h.report), "fall_through");
  assertEquals([h.probe.sends, h.probe.reports.length], [0, 0]);
});

Deno.test("D-06 hourly limit: rate_limited", async () => {
  const h = harness(ok);
  h.deps.client = { rpc: () => Promise.resolve({ data: { result: "rate_limited" }, error: null }) };
  assertEquals(await trySendNgSmsOwnCode("sms", USER, NG, h.deps, h.report), "rate_limited");
  assertEquals(h.probe.sends, 0);
});

const read = (path: string): string =>
  Deno.readTextFileSync(new URL(`../../${path}`, import.meta.url));

Deno.test("D-07 send-otp: the Termii try sits after the channel is resolved and before the unchanged Verify call", () => {
  const src = read("send-otp/index.ts");
  const resolved = src.indexOf("const channel: AllowedChannel = requested === 'default'");
  // #4569 send caps: index.ts binds both providers into deliverOtpCode, which
  // tries Termii first and calls Verify only on a fall-through.
  const termii = src.indexOf("tryNgOwnCode: () => trySendNgSmsOwnCode(channel, user.id, phone,");
  const verify = src.indexOf("https://verify.twilio.com/v2/Services/${serviceSid}/Verifications");
  assert(resolved > 0 && termii > resolved && verify > termii, `${resolved} ${termii} ${verify}`);
  const deliver = read("send-otp/deliverOtp.ts");
  const tryAt = deliver.indexOf("ngOutcome = await deps.tryNgOwnCode()");
  const verifyAt = deliver.indexOf("twilioResponse = await deps.sendTwilioVerify()");
  assert(tryAt > 0 && verifyAt > tryAt, `${tryAt} ${verifyAt}`);
  const between = deliver.slice(tryAt, verifyAt);
  assert(between.includes("body: { success: true, status: 'pending', channel }"));
  assert(between.includes("body: { error: RATE_LIMITED_TEXT, code: 'rate_limited' }"));
  assert(between.includes("status: 429"));
  const binding = src.slice(termii, verify);
  assert(binding.includes(".from('otp_termii_sms_settings')"));
  assert(binding.includes("reportTermiiOtpFailure"));
  assert(src.includes("new URLSearchParams({ To: phone, Channel: channel })"), "Verify body unchanged");
  // The reviewer bypass still answers before anything is sent.
  const reviewer = src.indexOf("if (phone === REVIEWER_TEST_PHONE)");
  assert(reviewer > 0 && reviewer < termii);
  // The report carries no number, code or user id.
  const reporter = src.slice(src.indexOf("function reportTermiiOtpFailure"), src.indexOf("function reportCountryPaused"));
  assertFalse(/phone|user\.id|code\b/.test(reporter.replace(/termii own code/g, "")), reporter);
});

Deno.test("D-08 verify-otp: own code first, then Verify; wrong/locked own code reads 'Incorrect code'", () => {
  const src = read("verify-otp/index.ts");
  const reviewer = src.indexOf("if (phone === REVIEWER_TEST_PHONE && code === REVIEWER_TEST_CODE)");
  const own = src.indexOf("await checkOwnOtp(serviceClient, user.id, phone, code)");
  const verify = src.indexOf("https://verify.twilio.com/v2/Services/${serviceSid}/VerificationCheck");
  const save = src.indexOf("#4063 defense-in-depth");
  assert(reviewer > 0 && own > reviewer && verify > own && save > verify, `${reviewer} ${own} ${verify} ${save}`);
  assert(src.includes("if (ownCheck === 'wrong' || ownCheck === 'locked') {"));
  assert(src.includes("let approved = ownCheck === 'approved'"));
  assert(src.includes("approved = twilioData?.status === 'approved'"));
  assert(src.includes("JSON.stringify({ error: 'Code expired. Request a new one.', code: 'code_expired' })"));
});
