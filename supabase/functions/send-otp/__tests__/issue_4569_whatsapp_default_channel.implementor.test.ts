// MINGLA-INVARIANT: I-4569-OTP-DEFAULT-CHANNEL | issue #4569 | send-otp sends a 'default' request on the destination country's public.sms_country_switches.otp_default_channel ('sms' or 'whatsapp'), falling back to 'sms' on a missing row, unreadable value or read error; explicit 'sms', 'whatsapp' and 'call' requests never read it and are sent unchanged.
/**
 * issue #4569 — Nigerian sign-in codes by WhatsApp (Twilio Verify).
 *
 * FAILS-ON-REVERT: dropping 'default' from send-otp's accepted channels,
 * resolving it without the country switch, letting a lookup failure fail the
 * send, or reverting alternativesAfter to call-only for +234 fails named rows.
 * Fixtures are fictional numbers only; nothing here reaches the network.
 */
import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { alternativesAfter } from "../classifySendFailure.ts";
import {
  type OtpChannelReader,
  otpCountryIso,
  resolveDefaultOtpChannel,
} from "../otpDefaultChannel.ts";

const read = (path: string): string =>
  Deno.readTextFileSync(new URL(`../../../../${path}`, import.meta.url));

const NG = "+2348030000000";
const US = "+14155550123";
const GB = "+447700900000";

function switches(rows: Record<string, string>): {
  reader: OtpChannelReader;
  asked: string[];
} {
  const asked: string[] = [];
  const reader: OtpChannelReader = (country) => {
    asked.push(country);
    return Promise.resolve({
      data: country in rows ? { otp_default_channel: rows[country] } : null,
      error: null,
    });
  };
  return { reader, asked };
}

Deno.test("#4569 numbers map to their country for the switch lookup", () => {
  assertEquals(otpCountryIso(NG), "NG");
  assertEquals(otpCountryIso(GB), "GB");
  assert(["US", "CA"].includes(otpCountryIso(US) ?? ""));
});

Deno.test("#4569 default resolves to whatsapp for +234 when NG's switch is whatsapp", async () => {
  const { reader, asked } = switches({ NG: "whatsapp", US: "sms" });
  assertEquals(await resolveDefaultOtpChannel(reader, NG), "whatsapp");
  assertEquals(asked, ["NG"]);
});

Deno.test("#4569 default resolves to sms for +234 when NG's switch is sms (today)", async () => {
  const { reader } = switches({ NG: "sms" });
  assertEquals(await resolveDefaultOtpChannel(reader, NG), "sms");
});

Deno.test("#4569 default resolves to sms for other countries", async () => {
  const { reader } = switches({ NG: "whatsapp", US: "sms", GB: "sms" });
  assertEquals(await resolveDefaultOtpChannel(reader, US), "sms");
  assertEquals(await resolveDefaultOtpChannel(reader, GB), "sms");
});

Deno.test("#4569 a missing row, odd value, read error or throw falls back to sms", async () => {
  assertEquals(await resolveDefaultOtpChannel(switches({}).reader, NG), "sms");
  assertEquals(
    await resolveDefaultOtpChannel(switches({ NG: "carrier-pigeon" }).reader, NG),
    "sms",
  );
  assertEquals(
    await resolveDefaultOtpChannel(
      () => Promise.resolve({ data: { otp_default_channel: "whatsapp" }, error: { message: "boom" } }),
      NG,
    ),
    "sms",
  );
  assertEquals(
    await resolveDefaultOtpChannel(() => Promise.reject(new Error("network")), NG),
    "sms",
  );
});

Deno.test("#4569 a lookup log line never carries the phone number", async () => {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  try {
    await resolveDefaultOtpChannel(() => Promise.reject(new Error(NG)), NG);
    await resolveDefaultOtpChannel(
      () => Promise.resolve({ data: null, error: { message: NG } }),
      NG,
    );
  } finally {
    console.warn = original;
  }
  assertEquals(lines.length, 2);
  for (const line of lines) {
    assertFalse(line.includes("8030000000"), line);
    assertStringIncludes(line, "country=NG");
  }
});

Deno.test("#4569 alternatives for +234 offer WhatsApp, text and call, never the refused one", () => {
  assertEquals(alternativesAfter("whatsapp", NG), ["sms", "call"]);
  assertEquals(alternativesAfter("sms", NG), ["whatsapp", "call"]);
  assertEquals(alternativesAfter("call", NG), ["whatsapp", "sms"]);
});

Deno.test("#4569 alternatives for every other number are unchanged (#4561)", () => {
  for (const phone of [US, GB, undefined]) {
    assertEquals(alternativesAfter("sms", phone), ["call"]);
    assertEquals(alternativesAfter("whatsapp", phone), ["call"]);
    assertEquals(alternativesAfter("call", phone), []);
  }
});

// #4569 send caps: the provider call and its responses moved to deliverOtp.ts.
const FN = read("supabase/functions/send-otp/index.ts") +
  read("supabase/functions/send-otp/deliverOtp.ts");

Deno.test("#4569 send-otp accepts 'default' and keeps explicit channels as sent", () => {
  assertStringIncludes(
    FN,
    "const REQUESTABLE_CHANNELS = [...ALLOWED_CHANNELS, 'default'] as const",
  );
  assertStringIncludes(FN, "const requested: RequestedChannel = rawChannel ?? 'sms'");
  assertStringIncludes(FN, "if (!REQUESTABLE_CHANNELS.includes(requested)) {");
  // Only 'default' reads the switch; anything else is the requested channel.
  assertStringIncludes(FN, "const channel: AllowedChannel = requested === 'default'");
  assertStringIncludes(FN, ".from('sms_country_switches')");
  assertStringIncludes(FN, ".select('otp_default_channel')");
  assertStringIncludes(FN, "      : requested\n");
  // The channel Twilio is asked for is the resolved one, and it is returned.
  assertStringIncludes(FN, "new URLSearchParams({ To: phone, Channel: channel })");
  assertStringIncludes(
    FN,
    "body: { success: true, status: sentStatus, channel }",
  );
  assertStringIncludes(FN, "alternatives: alternativesAfter(channel, phone)");
});

Deno.test("#4569 the switch is read only once a code is really going out", () => {
  const resolveAt = FN.indexOf("resolveDefaultOtpChannel(\n");
  assert(resolveAt > 0);
  assert(resolveAt > FN.indexOf("hasCurrentVerifiedPhoneOwnership(ownership.owners, user.id)"));
  assert(resolveAt < FN.indexOf("https://verify.twilio.com/v2/Services/"));
});

Deno.test("#4569 migration adds the column, default sms, and does not flip NG", () => {
  const sql = read(
    "supabase/migrations/20290120004569_issue_4569_otp_default_channel.sql",
  );
  assertStringIncludes(
    sql,
    "ADD COLUMN IF NOT EXISTS otp_default_channel text NOT NULL DEFAULT 'sms'",
  );
  assertStringIncludes(sql, "CHECK (otp_default_channel IN ('sms', 'whatsapp'))");
  const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  assertFalse(/\bUPDATE\b/i.test(statements), "the migration must not flip any country");
  assertFalse(/\bEXECUTE\b/i.test(statements));
});
