/**
 * issue #4569 — tester adversarial suite for the sign-in code send caps.
 *
 * Attacks the TypeScript half: the destination-country resolver (every
 * calling code 1..999, NANP non-US, toll-free, shared codes, trunk-zero
 * variants) and deliverOtpCode's fail-closed and provider-fallback paths.
 *
 * FAILS-ON-REVERT: resolving any unlisted calling code to an enabled country,
 * treating a Caribbean / territory / toll-free +1 number as US, letting a
 * trunk-zero variant resolve to a different country than the canonical
 * number, calling a provider on an unreadable reservation, settling a Termii
 * throw twice, or answering 200 when Twilio throws fails named rows.
 * Fictional numbers only; nothing reaches the network.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { deliverOtpCode, type DeliverOtpDeps } from "../deliverOtp.ts";
import { otpDestinationCountry } from "../../_shared/otpCountry.ts";
import { normalizeOtpPhone } from "../../_shared/otpPhone.ts";

const ENABLED = new Set([
  "CA", "US", "CY", "AX", "AT", "BE", "HR", "CZ", "DK", "EE", "FO", "FI", "FR", "DE",
  "GI", "GR", "GG", "VA", "HU", "IS", "IE", "IM", "IT", "JE", "LV", "LI", "LT", "LU",
  "MT", "NL", "NO", "PL", "PT", "RO", "SM", "SK", "ES", "SJ", "SE", "CH", "GB", "NG",
]);

// The only calling codes that may resolve to an enabled country.
const ALLOWED_CODES = new Set([
  "1", "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47",
  "48", "49", "234", "298", "350", "351", "352", "353", "354", "356", "357", "358", "370",
  "371", "372", "378", "379", "385", "420", "421", "423",
]);

Deno.test("T-01 one real-shaped number per enabled country resolves to it", () => {
  const samples: Record<string, string> = {
    CA: "+14165550123", US: "+12125550123", CY: "+35796123456", AX: "+358181234567",
    AT: "+436641234567", BE: "+32470123456", HR: "+385911234567", CZ: "+420601123456",
    DK: "+4520123456", EE: "+3725123456", FO: "+298211234", FI: "+358401234567",
    FR: "+33612345678", DE: "+4915112345678", GI: "+35057123456", GR: "+306912345678",
    GG: "+447781123456", VA: "+390669812345", HU: "+36201234567", IS: "+3546111234",
    IE: "+353851234567", IM: "+447624123456", IT: "+393123456789", JE: "+447797123456",
    LV: "+37121234567", LI: "+4237912345", LT: "+37061234567", LU: "+352621123456",
    MT: "+35679123456", NL: "+31612345678", NO: "+4741234567", PL: "+48512345678",
    PT: "+351912345678", RO: "+40712345678", SM: "+378661234", SK: "+421901123456",
    ES: "+34612345678", SJ: "+4779021234", SE: "+46701234567", CH: "+41791234567",
    GB: "+447400123456", NG: "+2348031234567",
  };
  assertEquals(Object.keys(samples).length, 42);
  for (const [iso, phone] of Object.entries(samples)) {
    assertEquals(otpDestinationCountry(phone), iso, `${iso} ${phone}`);
  }
  assertEquals(otpDestinationCountry("+3790123456"), "VA", "+379");
});

Deno.test("T-02 no calling code outside the approved set ever resolves to an enabled country", () => {
  for (let code = 2; code <= 999; code++) {
    const c = String(code);
    if (ALLOWED_CODES.has(c)) continue;
    if ([...ALLOWED_CODES].some((a) => c.startsWith(a) || a.startsWith(c))) continue;
    for (const tail of ["123456789", "712345678", "0123456"]) {
      const phone = `+${c}${tail}`.slice(0, 16);
      const got = otpDestinationCountry(phone);
      assert(got === null || !ENABLED.has(got), `${phone} resolved to ${got}`);
    }
  }
  for (const phone of ["+79161234567", "+77011234567", "+221771234567", "+22890123456"]) {
    assertEquals(otpDestinationCountry(phone), null, phone);
  }
});

Deno.test("T-03 NANP: territories, Caribbean, toll-free and premium never pass as US or CA", () => {
  const notUsOrCa = [
    "+17872345678", "+19392345678", // PR
    "+13402345678", "+16712345678", "+16842345678", "+16702345678", // VI GU AS MP
    "+18762345678", "+16582345678", "+12422345678", "+12462345678", "+18092345678",
    "+18682345678", "+14412345678", "+17212345678", "+16492345678",
    "+18002345678", "+18332345678", "+18442345678", "+18552345678", "+18662345678",
    "+18772345678", "+18882345678", "+19002345678", "+15002345678", "+14562345678",
    "+16002345678", "+12112345678", "+19112345678",
  ];
  for (const phone of notUsOrCa) {
    const got = otpDestinationCountry(phone);
    assert(got !== "US" && got !== "CA", `${phone} resolved to ${got}`);
  }
  // Malformed NANP (area or exchange starting 0/1, wrong length) refuses.
  for (const phone of ["+10125550123", "+12121550123", "+1212555012", "+121255501234"]) {
    assertEquals(otpDestinationCountry(phone), null, phone);
  }
  assertEquals(otpDestinationCountry("+16135550123"), "CA");
  assertEquals(otpDestinationCountry("+13105550123"), "US");
});

Deno.test("T-04 a trunk-zero variant resolves to the same country as the canonical number", () => {
  const pairs = [
    ["+2340803123456", "NG"], ["+23408031234567", "NG"], ["+4407400123456", "GB"],
    ["+330612345678", "FR"], ["+49015112345678", "DE"],
  ] as const;
  for (const [raw, iso] of pairs) {
    const canonical = normalizeOtpPhone(raw);
    assert(canonical !== null, raw);
    assertEquals(otpDestinationCountry(canonical), iso, `${raw} -> ${canonical}`);
  }
  // Spaces and a leading 00 never reach the resolver: send-otp refuses them.
  for (const raw of ["+234 803 123 4567", "002348031234567", "2348031234567"]) {
    assertEquals(normalizeOtpPhone(raw), null, raw);
  }
});

type Calls = { rpc: string[]; termii: number; twilio: number; settles: unknown[] };

function deps(
  reserve: unknown,
  opts: { termii?: () => Promise<"sent" | "rate_limited" | "fall_through">; twilio?: () => Promise<Response>; settleError?: boolean } = {},
): { d: DeliverOtpDeps; calls: Calls } {
  const calls: Calls = { rpc: [], termii: 0, twilio: 0, settles: [] };
  const d: DeliverOtpDeps = {
    client: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        calls.rpc.push(fn);
        if (fn === "reserve_otp_send") return Promise.resolve(reserve as never);
        calls.settles.push(args);
        return Promise.resolve(
          (opts.settleError ? { data: null, error: { message: "down" } } : { data: true, error: null }) as never,
        );
      },
    } as unknown as DeliverOtpDeps["client"],
    tryNgOwnCode: () => {
      calls.termii++;
      return opts.termii ? opts.termii() : Promise.resolve("fall_through");
    },
    sendTwilioVerify: () => {
      calls.twilio++;
      return opts.twilio ? opts.twilio() : Promise.resolve(new Response(JSON.stringify({ status: "pending" }), { status: 201 }));
    },
    reportSendFailure: () => {},
    reportSendSpike: () => {},
  };
  return { d, calls };
}

const ID = "11111111-2222-4333-8444-555555555555";
const input = { userId: "u", phone: "+2348031234567", channel: "sms" as const };

Deno.test("T-05 an unreadable reservation sends nothing", async () => {
  for (const reserve of [
    { data: { result: "allowed" }, error: null },
    { data: { result: "allowed", id: "not-a-uuid" }, error: null },
    { data: { result: "ALLOWED", id: ID }, error: null },
    { data: "allowed", error: null },
    { data: null, error: null },
  ]) {
    const { d, calls } = deps(reserve);
    const res = await deliverOtpCode(input, d);
    assertEquals(res.status, 500, JSON.stringify(reserve));
    assertEquals(calls.termii + calls.twilio, 0);
  }
});

Deno.test("T-06 Termii throws, then Twilio sends: one reservation, settled once as twilio_verify", async () => {
  const { d, calls } = deps({ data: { result: "allowed", id: ID }, error: null }, {
    termii: () => Promise.reject(new Error("boom")),
  });
  const res = await deliverOtpCode(input, d);
  assertEquals(res.status, 200);
  assertEquals(calls.rpc.filter((f) => f === "reserve_otp_send").length, 1);
  assertEquals(calls.settles, [{ p_id: ID, p_outcome: "sent", p_provider: "twilio_verify" }]);
});

Deno.test("T-07 Twilio throws: settled failed, 500, never 200", async () => {
  const { d, calls } = deps({ data: { result: "allowed", id: ID }, error: null }, {
    twilio: () => Promise.reject(new Error("net")),
  });
  const res = await deliverOtpCode(input, d);
  assertEquals(res.status, 500);
  assertEquals(calls.settles, [{ p_id: ID, p_outcome: "failed", p_provider: "twilio_verify" }]);
});

Deno.test("T-08 a settle that errors after a real send still answers 200 (row stays pending and counts)", async () => {
  const { d } = deps({ data: { result: "allowed", id: ID }, error: null }, { settleError: true });
  const res = await deliverOtpCode(input, d);
  assertEquals(res.status, 200);
});

Deno.test("T-09 a number with no resolvable country never reaches the database", async () => {
  const { d, calls } = deps({ data: { result: "allowed", id: ID }, error: null });
  const res = await deliverOtpCode({ ...input, phone: "+18002345678" }, d);
  assertEquals(res.status, 400);
  assertEquals(res.body.code, "invalid_number");
  assertEquals(calls.rpc.length + calls.termii + calls.twilio, 0);
});

Deno.test("T-10 spike alerts never refuse: a throwing reporter or garbage alerts list still sends", async () => {
  for (const alerts of [["country", "global"], ["bookkeeping_failed"], "country", [42, null, "pause"], undefined]) {
    const { d, calls } = deps({ data: { result: "allowed", id: ID, alerts }, error: null });
    let reported = 0;
    d.reportSendSpike = () => {
      reported++;
      throw new Error("sentry down");
    };
    const res = await deliverOtpCode(input, d);
    assertEquals(res.status, 200, JSON.stringify(alerts));
    assertEquals(calls.twilio, 1);
    assertEquals(reported, Array.isArray(alerts) ? alerts.filter((a) => typeof a === "string" && a !== "pause").length : 0);
  }
});

Deno.test("T-11 a retired 'country_paused' answer is not a refusal path: it reads as an error and sends nothing", async () => {
  const { d, calls } = deps({ data: { result: "country_paused", newly_paused: true }, error: null });
  const res = await deliverOtpCode(input, d);
  assertEquals(res.status, 500);
  assertEquals(calls.termii + calls.twilio, 0);
});
