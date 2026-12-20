// MINGLA-INVARIANT: I-OTP-PHONE-CANONICAL | issue #4569 | send-otp and verify-otp normalize the incoming phone through the shared entry rules (packages/phone-input/phoneNumber.ts) via _shared/otpPhone.ts before any other use, so a trunk-zero number ("+2340803…") is texted, verified and stored as "+234803…"; non-E.164 input is still refused.
/**
 * issue #4569 — a Nigerian typing "0803 …" was stuck on Explorer's phone step:
 * the app sent "+2340803…", it passed the E.164 regex, and Twilio refused it.
 *
 * FAILS-ON-REVERT: removing normalizeOtpPhone from either function (or
 * reverting it to the bare regex) fails the source rows and the +2340 row.
 * Fixtures are fictional numbers only; nothing here reaches the network.
 */
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { normalizeOtpPhone } from "../../_shared/otpPhone.ts";

const read = (path: string): string =>
  Deno.readTextFileSync(new URL(`../../../../${path}`, import.meta.url));

Deno.test("#4569 a Nigerian trunk-zero number loses the zero", () => {
  assertEquals(normalizeOtpPhone("+23408030000000"), "+2348030000000");
  assertEquals(normalizeOtpPhone("+23407010000000"), "+2347010000000");
});

Deno.test("#4569 other characterised trunk-zero countries are normalized too", () => {
  assertEquals(normalizeOtpPhone("+4407700900000"), "+447700900000");
});

Deno.test("#4569 an already-correct number is unchanged", () => {
  assertEquals(normalizeOtpPhone("+2348030000000"), "+2348030000000");
  assertEquals(normalizeOtpPhone("+447700900000"), "+447700900000");
});

Deno.test("#4569 Italy, San Marino and Vatican keep their leading zero", () => {
  assertEquals(normalizeOtpPhone("+390612345678"), "+390612345678");
  assertEquals(normalizeOtpPhone("+3780549000000"), "+3780549000000");
});

Deno.test("#4569 the store reviewer number is untouched", () => {
  assertEquals(normalizeOtpPhone("+12015550199"), "+12015550199");
});

Deno.test("#4569 an E.164 number the shared rules refuse is kept as before", () => {
  // Too short for Nigeria, but E.164-shaped: today's behaviour is to pass it on.
  assertEquals(normalizeOtpPhone("+23480300"), "+23480300");
});

Deno.test("#4569 input that is not E.164 is still refused", () => {
  for (const bad of [
    undefined, null, "", 2348030000000, "08030000000", "2348030000000",
    "+234 803 000 0000", "+0123456789", "+1234567890123456", "abc",
  ]) {
    assertEquals(normalizeOtpPhone(bad), null, String(bad));
  }
});

for (const fn of ["send-otp", "verify-otp"]) {
  Deno.test(`#4569 ${fn} normalizes before any other use and keeps the 400`, () => {
    const src = read(`supabase/functions/${fn}/index.ts`);
    assert(src.includes("import { normalizeOtpPhone } from '../_shared/otpPhone.ts'"));
    const destructure = src.indexOf("phone: rawPhone");
    const normalize = src.indexOf("const phone = normalizeOtpPhone(rawPhone)");
    assert(destructure > 0 && normalize > destructure);
    // rawPhone is read nowhere else: every later step uses the normalized value.
    assertEquals(src.split("rawPhone").length - 1, 2);
    assertFalse(src.includes("E164_REGEX"));
    assert(src.indexOf("'Invalid phone number format'") > normalize);
    // #4569 send caps: send-otp imports the constant from deliverOtp.ts.
    const reviewer = fn === "send-otp"
      ? "if (phone === REVIEWER_TEST_PHONE)"
      : "REVIEWER_TEST_PHONE = '+12015550199'";
    assert(src.indexOf(reviewer) > normalize);
  });
}
