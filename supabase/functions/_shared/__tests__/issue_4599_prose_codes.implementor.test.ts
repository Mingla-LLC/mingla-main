// MINGLA-INVARIANT: I-ARI-NO-CODES-IN-PROSE | issue #4599 | Every reply passes stripCodesFromProse inside the owner gate: minor-unit figures, IANA zones, role keys, engine enums and visibility enum lists never reach the host; links, handles and quoted titles are untouched; the grader catches what is left (tester P3-2) without flagging the host's own names (tester P3-1).

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariRawCodeKinds,
  gateOwnerProse,
  stripCodesFromProse,
} from "../ariOwnerCopy.ts";
import { detectAriQualitySignals, isAriFormReply } from "../agentQuality.ts";
import { buildSystemPrompt } from "../agentSystemPrompt.ts";

const gate = (text: string) =>
  gateOwnerProse(text, { fallback: "FALLBACK", surface: "test" });

Deno.test("#4599 W4: minor units, zones, role keys and enum lists leave the reply", () => {
  const money = gate("It has made ₦110,200 (NGN 11,020,000 in minor units).");
  assert(
    !money.includes("minor units") && !money.includes("11,020,000"),
    money,
  );
  assert(money.includes("₦110,200"), money);
  const zone = gate("Time Zone (`Africa/Lagos`) is set.");
  assert(zone.includes("Lagos time") && !zone.includes("Africa/Lagos"), zone);
  const role = gate("You are a brand_admin on this brand.");
  assert(role.includes("Admin") && !role.includes("brand_admin"), role);
  const list = gate("Choose a visibility (*public*, *unlisted*, *private*).");
  assert(!/unlisted/.test(list), list);
  const kobo = gate("The ticket is 500000 kobo.");
  assert(!kobo.includes("kobo"), kobo);
});

Deno.test("#4599 W4: links, handles, quoted titles and plain words are untouched", () => {
  for (
    const text of [
      "Share https://host.usemingla.com/e/harmattan_club/afro_night_id with guests.",
      "Tag @harmattan_club on Instagram.",
      'I named it "summer_party" as you asked.',
      "Make it public so anyone can find it.",
      "Doors open at 8 pm Lagos time.",
      "The Asia/Pacific Founders Mixer is on Friday.",
    ]
  ) {
    assertEquals(stripCodesFromProse(text), text, text);
  }
});

Deno.test("#4599 W4: the grader spares the host's names (tester P3-1)", () => {
  for (
    const text of [
      "The Asia/Pacific Founders Mixer is on Friday.",
      "See https://host.usemingla.com/x/Africa/Lagos/123 for details.",
      "Your vibes_only night is set.",
      "Tag harmattan_club in the post.",
      "Throwback night is called throwback-party-2026.",
    ]
  ) {
    assertEquals(ariRawCodeKinds(text), [], text);
  }
  const offers = [
    "1. Want me to draft a post for it?",
    "2. Should I add a VIP tier?",
    "3. Shall I send a reminder to guests?",
  ].join("\n");
  assertEquals(isAriFormReply(offers), false);
  const signals = detectAriQualitySignals({
    userId: "u",
    conversationId: "c",
    userText: "plan sponsorship",
    assistantText:
      "Which brands do you want to approach for sponsorship? What brand experience should guests have?",
    activeBrandSet: true,
  });
  assertEquals(signals.includes("brand_question_in_scope"), false);
});

Deno.test("#4599 W4: the grader catches what slipped (tester P3-2)", () => {
  assert(isAriFormReply("- Event name\n- Date\n- Venue"));
  assert(isAriFormReply("1. Event name:\n2. Start date:\n3. Venue:"));
  for (
    const text of [
      "The read failed with EVENT_NOT_FOUND.",
      "Status: PUBLISHED",
      "It made NGN 11020000 so far.",
      "Default Currency: null",
    ]
  ) {
    assert(ariRawCodeKinds(text).length > 0, text);
  }
});

Deno.test("#4599 W4: the model is never told about minor units", () => {
  const prompt = buildSystemPrompt(null, [], {
    injectStrictReminder: false,
    answerShapes: true,
  });
  assertEquals(prompt.includes("minor units"), false);
});
