// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals (precedent: #4114).
/* eslint-disable import/no-unresolved -- Deno-discovered suite; Expo ESLint does not resolve URL imports. */
// MINGLA-INVARIANT: I-4569-EXPLORER-CODE-CHANNEL | issue #4569 | Explorer's phone step and RSVP guest-claim screen ask send-otp for 'default' on the first send, label a +234 first send "Send code on WhatsApp", show the channel the server returned, and after a WhatsApp code offer "Text me instead" and "Call me"; other countries keep "Send code" / "Text me a code".
/**
 * issue #4569 — Nigerian sign-in codes by WhatsApp, the Explorer half.
 *
 * FAILS-ON-REVERT: sending the first code as a bare SMS request, labelling
 * the button from the request instead of the number, hard-coding the code
 * screen's channel, or dropping the WhatsApp fallback picker fails named rows.
 * Fixtures are fictional numbers only; nothing here reaches the network.
 */
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  isWhatsAppFirstNumber,
  otpPickerChannels,
  phoneStepCta,
  phoneStepPresentation,
  phoneStepRequestChannel,
  readSendOtpFailure,
  sentOtpChannel,
  withRefusedChannel,
} from "../edgeFunctionError.ts";

const read = (path: string): string =>
  Deno.readTextFileSync(new URL(`../../../${path}`, import.meta.url));

const NG = "+2348030000000";
const US = "+14155550123";
const GB = "+447700900000";

Deno.test("#4569 a +234 number's first send says WhatsApp; others say text", () => {
  assert(isWhatsAppFirstNumber(NG));
  for (const n of [US, GB, null, undefined, "", "+23"]) assert(!isWhatsAppFirstNumber(n), String(n));
  assertEquals(phoneStepCta(NG, []), "whatsapp");
  assertEquals(phoneStepCta(US, []), "sms");
  assertEquals(phoneStepCta(GB, []), "sms");
});

Deno.test("#4569 the first send asks the server for 'default'", () => {
  assertEquals(phoneStepRequestChannel([]), "default");
});

Deno.test("#4569 after a refused WhatsApp code the button texts, then calls, then stops", () => {
  const afterWa = withRefusedChannel([], "whatsapp");
  assertEquals(phoneStepRequestChannel(afterWa), "sms");
  assertEquals(phoneStepCta(NG, afterWa), "sms");
  const afterSms = withRefusedChannel(afterWa, "sms");
  assertEquals(phoneStepRequestChannel(afterSms), "call");
  assertEquals(phoneStepCta(NG, afterSms), "call");
  assertEquals(phoneStepRequestChannel(withRefusedChannel(afterSms, "call")), null);
  // Other countries keep the #4561 order: text, call, nothing.
  assertEquals(phoneStepCta(US, ["sms"]), "call");
  assertEquals(phoneStepRequestChannel(["sms", "call"]), null);
});

Deno.test("#4569 a refused WhatsApp code is named on the phone step, never silent", () => {
  const msgs = { smsRefused: "SMS", whatsappRefused: "WA", allRefused: "ALL" };
  const p = phoneStepPresentation(["whatsapp"], null, msgs);
  assertEquals(p.error, "WA");
  assertEquals(p.sendChannel, "sms");
  assertEquals(p.showSupport, false);
  // An SMS refusal still wins over a WhatsApp one.
  assertEquals(phoneStepPresentation(["whatsapp", "sms"], null, msgs).error, "SMS");
});

Deno.test("#4569 a 'default' refusal is recorded on the server's channel (sms or whatsapp only)", () => {
  const body = (channel: unknown) => ({ error: "x", code: "channel_unavailable", channel, alternatives: ["sms", "call"] });
  const wa = readSendOtpFailure(body("whatsapp"), "x", "default");
  assertEquals(wa.channel, "whatsapp");
  assertEquals(wa.alternatives, ["sms", "call"]);
  assertEquals(readSendOtpFailure(body("sms"), "x", "default").channel, "sms");
  for (const odd of ["call", "pigeon", undefined, 7]) {
    assertEquals(readSendOtpFailure(body(odd), "x", "default").channel, "sms", String(odd));
  }
  // Explicit requests keep #4561: the refusal is the requested channel.
  assertEquals(readSendOtpFailure(body("whatsapp"), "x", "sms").channel, "sms");
});

Deno.test("#4569 the code screen uses the channel the server returned", () => {
  assertEquals(sentOtpChannel("whatsapp", "default"), "whatsapp");
  assertEquals(sentOtpChannel("sms", "default"), "sms");
  // An older server names no channel: 'default' meant SMS before #4569.
  assertEquals(sentOtpChannel(undefined, "default"), "sms");
  assertEquals(sentOtpChannel("bogus", "call"), "call");
});

Deno.test("#4569 after a WhatsApp code the picker offers text and call", () => {
  assertEquals(otpPickerChannels([]), ["sms", "call"]);
  assertEquals(otpPickerChannels(["sms"]), ["call"]);
});

const EN = JSON.parse(read("src/i18n/locales/en/onboarding.json"));

Deno.test("#4569 approved English copy, each a one-line button label", () => {
  assertEquals(EN.phone.cta_send_code_whatsapp, "Send code on WhatsApp");
  assertEquals(EN.otp.body_whatsapp, "We sent a code to your WhatsApp");
  assertEquals(EN.otp.text_me_instead, "Text me instead");
  assertEquals(EN.otp.call_me_short, "Call me");
  // Other countries' copy is unchanged.
  assertEquals(EN.phone.cta_send_code, "Send code");
  assertEquals(EN.otp.resend_sms, "Resend SMS");
  assertEquals(EN.otp.call_me, "Call me instead");
});

const ONBOARDING = read("src/components/OnboardingFlow.tsx");

Deno.test("#4569 onboarding: first send is 'default', button and code screen follow the server", () => {
  assertStringIncludes(ONBOARDING, "const requestChannel = phoneStepRequestChannel(refusedForNumber(refusedSends, e164))");
  assertStringIncludes(ONBOARDING, "const result = await sendOtp(e164, requestChannel)");
  assertStringIncludes(ONBOARDING, "const sentChannel = sentOtpChannel(result.channel, requestChannel)");
  assertStringIncludes(ONBOARDING, "setActiveChannel(sentChannel)");
  assertStringIncludes(ONBOARDING, "phoneStepCta(buildE164(), refusedChannels)");
  assertStringIncludes(ONBOARDING, "t('onboarding:phone.cta_send_code_whatsapp')");
  assertStringIncludes(ONBOARDING, "t('onboarding:otp.body_whatsapp')");
  assertStringIncludes(ONBOARDING, "activeChannel === 'whatsapp' ? t('onboarding:otp.text_me_instead') : t('onboarding:otp.resend_sms')");
  assertStringIncludes(ONBOARDING, "activeChannel === 'whatsapp' ? t('onboarding:otp.call_me_short') : t('onboarding:otp.call_me')");
  assert(!ONBOARDING.includes("setActiveChannel(sendChannel)"), "code screen still uses the requested channel");
});

const RSVP = read("src/components/rsvpGuest/RsvpGuestClaimScreen.tsx");

Deno.test("#4569 RSVP claim: same rules, plus the WhatsApp fallback after 30 s", () => {
  assertStringIncludes(RSVP, "const result = await sendOtp(typedE164, requestChannel);");
  assertStringIncludes(RSVP, "const sent = sentOtpChannel(result.channel, requestChannel);");
  assertStringIncludes(RSVP, "\"Send code on WhatsApp\"");
  assertStringIncludes(RSVP, "\"Text me a code\"");
  assertStringIncludes(RSVP, "const WHATSAPP_SENT_TEXT = \"We sent a code to your WhatsApp\";");
  assertStringIncludes(RSVP, "const FALLBACK_AFTER_SECONDS = 30;");
  assertStringIncludes(RSVP, "setFallbackIn(sent === \"whatsapp\" ? FALLBACK_AFTER_SECONDS : 0);");
  assertStringIncludes(RSVP, "label=\"Text me instead\"");
  assertStringIncludes(RSVP, "label=\"Call me\"");
  assertStringIncludes(RSVP, "otpPickerChannels(refusedForNumber(refused, codeSentTo))");
});

Deno.test("#4569 RSVP confirm-number card follows the button channel", () => {
  assertStringIncludes(RSVP, "We'll send it a code on WhatsApp. It becomes the phone number on your Mingla account.");
  assertStringIncludes(RSVP, "\"We'll send your number a code on WhatsApp. It becomes the phone number on your Mingla account.\"");
  assertStringIncludes(RSVP, "{sendCta === \"whatsapp\"\n                  ? r.phoneLast4\n                    ? whatsappConfirmCopyWithLast4(r.phoneLast4)\n                    : WHATSAPP_CONFIRM_COPY_NO_LAST4");
  assertStringIncludes(RSVP, "We'll text it a code. It becomes the phone number on your Mingla account.");
  assertStringIncludes(RSVP, "We'll text your number a code. It becomes the phone number on your Mingla account.");
});
