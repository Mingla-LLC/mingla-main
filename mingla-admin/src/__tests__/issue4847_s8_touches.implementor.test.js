// Issue #4847 S8 (M55) — Admin side of demo outcomes and every-channel touches.
//
//   D-1  the three outcome choices (Held and yes, Held and not now, No-show), each saying what it does; the note is optional
//   D-2  the card's demo row shows the outcome or "Needs an outcome" and Set outcome once the demo started (never before)
//   D-3  the Next line and Next up open the same outcome sheet (no more required "Why?"), and Next up has Needs an outcome
//   T-1  the touch line words: "Touches: 4, last email Tue 16 Dec, no reply since Mon 8 Dec", after a reply, none yet
//   L-1  "mark Lost?": the verb, the sheet confirms or dismisses through touches_lost_decide with the reason prefilled;
//        nothing in Admin moves a card to Lost on its own
//   S-1  Work › Settings: the touch rules form (2 to 30, 1 to 20, patterns), saved with a reason
//   A-1  Automations: Demo outcome is a start a person can pick (Held and yes, Held and not now, No-show)
//
// Run: node --test src/__tests__/issue4847_s8_touches.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEMO_OUTCOME_CHOICES, canSetOutcome, channelWords, lostReason, outcomeTone, outcomeWords, touchLineWords, touchRulesPatch, untilSuggestWords,
} from "../lib/touchesModel.js";
import { DEMO_OUTCOMES, EDITABLE_STARTS, blankAutomation, startsGroup, startsWords } from "../lib/automationModel.js";
import { verbWords } from "../lib/nextAction.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 S8 demo outcomes", () => {
  it("D-1 three choices, in order, each saying what it does", () => {
    assert.deepEqual(DEMO_OUTCOME_CHOICES.map((c) => [c.id, c.label]), [["yes", "Held and yes"], ["not_now", "Held and not now"], ["no_show", "No-show"]]);
    assert.match(DEMO_OUTCOME_CHOICES[0].help, /Demo held/);
    assert.match(DEMO_OUTCOME_CHOICES[2].help, /Reaching out.*Rebook/);
    const sheet = read("components/work/DemoOutcomeSheet.jsx");
    assert.match(sheet, /crm\.setDemoOutcome\(bookingId, outcome, note\.trim\(\) \|\| null\)/, "the note is optional (null when blank)");
    assert.match(sheet, /disabled=\{!outcome \|\| busy\}/, "Save waits for a choice, not for a note");
    assert.match(sheet, /role="alert"/, "a refusal is said in words");
  });
  it("D-2 the demo row: outcome words, No-show and Needs an outcome in due orange, Set outcome only once started", () => {
    assert.equal(outcomeWords({ outcome: "yes" }), "Held · yes");
    assert.equal(outcomeWords({ outcome: "no_show" }), "No-show");
    assert.equal(outcomeWords({ outcome: null, needs_outcome: true }), "Needs an outcome");
    assert.equal(outcomeWords({ outcome: null, needs_outcome: false }), "");
    assert.equal(outcomeTone({ outcome: "no_show" }), "due");
    assert.equal(outcomeTone({ needs_outcome: true }), "due");
    assert.equal(outcomeTone({ outcome: "yes" }), "plain");
    const now = Date.parse("2026-12-16T12:00:00Z");
    assert.equal(canSetOutcome({ booking_id: "b", call_at: "2026-12-16T11:00:00Z", status: "booked" }, now), true);
    assert.equal(canSetOutcome({ booking_id: "b", call_at: "2026-12-16T13:00:00Z", status: "booked" }, now), false, "not before it starts");
    assert.equal(canSetOutcome({ booking_id: "b", call_at: "2026-12-16T11:00:00Z", status: "cancelled" }, now), false);
    const panel = read("components/crm/RecordPanel.jsx");
    assert.match(panel, /<DemoOutcomeControl demo=\{d\} name=\{record\.name\} disabled=\{disabled\} onChanged=\{onChanged\} \/>/);
  });
  it("D-3 the Next line and Next up use the outcome sheet; Next up has Needs an outcome", () => {
    for (const f of ["components/work/NextLine.jsx", "components/work/NextUp.jsx"]) {
      const s = read(f);
      assert.match(s, /<DemoOutcomeSheet /, f);
      assert.doesNotMatch(s, /"Moved to another time"/, `${f}: three choices only`);
      assert.match(s, /verb === "suggest_lost"|v === "suggest_lost"/, `${f}: the suggestion opens its sheet`);
      assert.match(s, /<LostSuggestionSheet /, f);
    }
    const up = read("components/work/NextUp.jsx");
    assert.match(up, /data-needs-outcome-toggle=""/);
    assert.match(up, /<NeedsOutcomeList scope=\{owner \|\| scope === "team" \? "team" : "mine"\}/);
    const list = read("components/work/NeedsOutcomeList.jsx");
    assert.match(list, /crm\.fetchDemosNeedingOutcome\(scope\)/);
    assert.match(list, /Every past demo has an outcome/, "an empty state");
    assert.match(list, /Try again/, "an error state with retry");
    const svc = read("services/crmService.js");
    assert.match(svc, /supabase\.rpc\("demo_outcome_needing", \{ p_scope: scope \}\)/);
  });
});

describe("#4847 S8 touches", () => {
  it("T-1 the touch line", () => {
    const s = { touches: 4, total: 4, last_channel: "email", last_at: "2026-12-16T10:00:00Z", no_reply_since: "2026-12-08T10:00:00Z", threshold: 6 };
    assert.equal(touchLineWords(s, "UTC"), "Touches: 4, last email Wed 16 Dec, no reply since Tue 8 Dec");
    assert.equal(touchLineWords({ ...s, last_channel: "whatsapp" }, "UTC"), "Touches: 4, last WhatsApp Wed 16 Dec, no reply since Tue 8 Dec");
    assert.equal(touchLineWords({ touches: 0, total: 3, last_reply_at: "2026-12-15T10:00:00Z" }, "UTC"), "Touches: 0 since their reply on Tue 15 Dec");
    assert.equal(touchLineWords({ touches: 0, total: 0 }, "UTC"), "No touches yet");
    assert.equal(touchLineWords(null), "");
    assert.equal(channelWords("call"), "call");
    assert.equal(untilSuggestWords(s), "2 more touches with no reply and Mark Lost is suggested");
    assert.equal(untilSuggestWords({ touches: 5, threshold: 6 }), "1 more touch with no reply and Mark Lost is suggested");
    assert.equal(untilSuggestWords({ touches: 1, threshold: 6 }), "");
    assert.equal(untilSuggestWords({ touches: 6, threshold: 6 }), "", "the suggestion itself says it");
    const line = read("components/work/TouchesLine.jsx");
    assert.match(line, /crm\.fetchTouches\(recordId\)/);
    assert.match(read("components/work/NextLine.jsx"), /<TouchesLine recordId=\{record\.id\}/);
  });
  it("L-1 mark Lost? is a person's choice: confirm or dismiss, the reason prefilled", () => {
    assert.equal(verbWords("suggest_lost"), "Mark Lost?");
    assert.equal(lostReason({ touches: 6 }), "No reply after 6 touches (calls, emails, WhatsApp)");
    assert.equal(lostReason({ reason: "No reply after 7 touches (calls, emails, WhatsApp)" }), "No reply after 7 touches (calls, emails, WhatsApp)");
    const sheet = read("components/work/LostSuggestionSheet.jsx");
    assert.match(sheet, /crm\.decideLostSuggestion\(recordId, decision, reason\.trim\(\) \|\| null\)/);
    assert.match(sheet, /decide\("dismiss"\)/);
    assert.match(sheet, /decide\("confirm"\)/);
    const svc = read("services/crmService.js");
    assert.match(svc, /supabase\.rpc\("touches_lost_decide", \{ p_record: recordId, p_decision: decision, p_reason: reason \}\)/);
    // Nothing in Admin decides Lost by itself: the only caller is the sheet's buttons.
    const callers = ["components/work/NextLine.jsx", "components/work/NextUp.jsx", "components/work/TouchesLine.jsx", "components/work/NeedsOutcomeList.jsx"]
      .filter((f) => /decideLostSuggestion/.test(read(f)));
    assert.deepEqual(callers, []);
  });
  it("S-1 the touch rules form", () => {
    const before = { lost_after: 6, snooze_touches: 3, auto_reply: { senders: ["^no-?reply@"] } };
    assert.deepEqual(touchRulesPatch({ lost_after: "5", snooze_touches: "3", senders: "^no-?reply@" }, before), { patch: { lost_after: 5 }, problem: "" });
    assert.deepEqual(touchRulesPatch({ lost_after: 6, snooze_touches: 3, senders: "^no-?reply@\n@zendesk\\." }, before).patch, { auto_reply_senders: ["^no-?reply@", "@zendesk\\."] });
    assert.equal(touchRulesPatch({ lost_after: 1, snooze_touches: 3, senders: "" }, before).problem, "Suggest Lost after 2 to 30 touches.");
    assert.equal(touchRulesPatch({ lost_after: 6, snooze_touches: 0, senders: "" }, before).problem, "A dismissal snoozes for 1 to 20 more touches.");
    assert.equal(touchRulesPatch({ lost_after: 6, snooze_touches: 3, senders: "^no-?reply@" }, before).problem, "Nothing changed.");
    const sec = read("components/work/TouchRulesSection.jsx");
    assert.match(sec, /crm\.setTouchRules\(ask, reason\)/);
    assert.match(sec, /<ReasonSheet /, "a reason every time");
    assert.match(read("components/work/CallScheduleSection.jsx"), /<TouchRulesSection \/>/);
  });
});

describe("#4847 S8 automations", () => {
  it("A-1 Demo outcome is a start a person can pick", () => {
    assert.ok(EDITABLE_STARTS.includes("demo_outcome"));
    assert.deepEqual(DEMO_OUTCOMES.map(([id]) => id), ["yes", "not_now", "no_show"]);
    assert.deepEqual(blankAutomation("demo_outcome").trigger, { kind: "demo_outcome", pipeline: "hosts", outcome: "no_show" });
    const rebook = { name: "No-show: send a rebook link", trigger: { kind: "demo_outcome", pipeline: "hosts", outcome: "no_show" } };
    assert.equal(startsWords(rebook), "Demo outcome: No-show");
    assert.equal(startsGroup(rebook), "demo_outcome");
    const page = read("pages/AutomationsPage.jsx");
    assert.match(page, /data-trigger-demo-outcome=""/);
  });
});
