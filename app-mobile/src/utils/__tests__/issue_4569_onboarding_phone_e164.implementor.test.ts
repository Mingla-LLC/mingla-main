// @ts-nocheck -- a Deno suite (deno2-discovered); the app tsc has no Deno globals or URL imports.
/**
 * issue #4569 — Explorer onboarding's phone step builds the number it texts
 * through the shared entry rules, so "0803 …" on +234 is +234803…, not the
 * "+2340803…" Twilio refuses. Fictional numbers only.
 *
 * FAILS-ON-REVERT: restoring the plain `${dialCode}${digits}` concatenation in
 * OnboardingFlow's buildE164 fails the trunk-zero rows and the source row.
 */
import { assert, assertEquals, assertFalse } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildOnboardingPhoneE164 } from "../onboardingPhoneE164.ts";

Deno.test("#4569 drops the Nigerian trunk zero", () => {
  assertEquals(buildOnboardingPhoneE164("NG", "+234", "0803 000 0000"), "+2348030000000");
  assertEquals(buildOnboardingPhoneE164("NG", "+234", "08030000000"), "+2348030000000");
});

Deno.test("#4569 a number typed without the zero is unchanged", () => {
  assertEquals(buildOnboardingPhoneE164("NG", "+234", "803 000 0000"), "+2348030000000");
});

Deno.test("#4569 drops the UK trunk zero", () => {
  assertEquals(buildOnboardingPhoneE164("GB", "+44", "07700 900000"), "+447700900000");
});

Deno.test("#4569 keeps Italy's leading zero", () => {
  assertEquals(buildOnboardingPhoneE164("IT", "+39", "06 1234 5678"), "+390612345678");
});

Deno.test("#4569 keeps the store reviewer number", () => {
  assertEquals(buildOnboardingPhoneE164("US", "+1", "(201) 555-0199"), "+12015550199");
});

Deno.test("#4569 falls back to the old concatenation when the rules cannot read it", () => {
  assertEquals(buildOnboardingPhoneE164("NG", "+234", "0803"), "+2340803");
  assertEquals(buildOnboardingPhoneE164("NG", "+234", ""), "+234");
});

Deno.test("#4569 OnboardingFlow's buildE164 uses the shared builder", () => {
  const src = Deno.readTextFileSync(
    new URL("../../components/OnboardingFlow.tsx", import.meta.url),
  );
  const start = src.indexOf("const buildE164 = useCallback(");
  assert(start > 0);
  const body = src.slice(start, src.indexOf("}, [data.phoneCountryCode, data.phoneNumber])", start));
  assert(body.includes("buildOnboardingPhoneE164("));
  assertFalse(body.includes("return `${dialCode}${digits}`"));
});
