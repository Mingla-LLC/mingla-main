// MINGLA-INVARIANT: I-ARI-NO-CODES-IN-PROSE | issue #4599 | Every reply passes stripCodesFromProse inside the owner gate: minor-unit figures, IANA zones, role keys, engine enums and visibility enum lists never reach the host; links, handles and quoted titles are untouched; the grader catches what is left (tester P3-2) without flagging the host's own names (tester P3-1).

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariRawCodeKinds,
  gateOwnerProse,
  stripCodesFromProse,
  stripCodesFromProseCounted,
} from "../ariOwnerCopy.ts";
import { detectAriQualitySignals, isAriFormReply } from "../agentQuality.ts";
import { ariCapabilityLine, buildSystemPrompt } from "../agentSystemPrompt.ts";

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
  // An engine figure in brackets beside a formatted amount goes.
  const bracket = gate("It made ₦110,200 (NGN 11020000).");
  assert(!bracket.includes("11020000"), bracket);
  const key = gate("Sales are ₦500, `amount_minor`: 50000.");
  assert(!key.includes("50000") && !key.includes("amount_minor"), key);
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
  // #4599 rework (gate P3): the contribution line's unit agrees with the
  // schema (suggested_cents / minimum_cents) and the host hears currency.
  const line = ariCapabilityLine("update_rsvp_contribution_settings") ?? "";
  assert(line.includes("suggested_cents and minimum_cents are cents"), line);
  assert(line.includes("tell the host the amount in the currency"), line);
});

Deno.test("#4599 rework P2-1: natural money words, quotes and nesting survive; every edit is counted", () => {
  for (
    const text of [
      "Tickets are $20 and 50 cents each.",
      "Stripe charges 2.9% plus 30 cents per ticket.",
      "Entry is 500 kobo for students.",
      'Ask "what\'s the dress_code?" in the FAQ.',
      "- Main\n    - Nested item\n        1. Deeper",
      "Your dress_code is smart casual.",
      'The host wrote "value_minor: 500 (`event_status`)" as the event title.',
    ]
  ) {
    assertEquals(stripCodesFromProseCounted(text), { text, removed: 0 }, text);
  }
  const counted = stripCodesFromProseCounted(
    "- Sold\n    - ₦110,200 (NGN 11,020,000 in minor units) in `Africa/Lagos`",
  );
  assertEquals(counted.text, "- Sold\n    - ₦110,200 in Lagos time");
  assertEquals(counted.removed, 2);
});

Deno.test("#4599 rework P2-1: agent-chat records prose_codes_stripped when the strip edits", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assert(/stripCodesFromProseCounted\(/.test(source));
  assert(
    source.includes('noteAriRuntimeQualitySignal("prose_codes_stripped")'),
  );
});
