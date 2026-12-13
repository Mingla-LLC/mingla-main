// Issue #4847 M43 — the call schedule's follow-up emails in Admin: Settings › Call schedule says "waiting for
// approval" with a link to review and publish, the daily cap per sender, and the Automations builder keeps the six
// round emails fixed (only the words change) with "Approve and publish". Node test; no network.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEDULE_LIMITS, followUpLine, stepSetting } from "../lib/nextAction.js";
import { isRoundEmails, roundEmailsState, startsCounts, startsGroup, startsWords } from "../lib/automationModel.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(SRC, p), "utf8");
const SCHED = read("components/work/CallScheduleSection.jsx");
const PAGE = read("pages/AutomationsPage.jsx");

const ROUNDS = { id: "a1", name: "Call schedule: follow-up emails", origin: "pipeline", trigger: { kind: "call_round", pipeline: "hosts", outcome: "no_answer" } };

describe("#4847 M43 the follow-up emails line in Settings › Call schedule", () => {
  it("ships waiting for approval, with one button to review and publish", () => {
    const l = followUpLine({ id: "a1", waiting_approval: true, on: false, live_version: null });
    assert.equal(l.state, "waiting");
    assert.equal(l.chip, "Waiting for approval");
    assert.equal(l.button, "Review and publish");
    assert.equal(l.href, "#/automations?id=a1");
    assert.match(l.words, /Nothing goes to a host until they are published/);
  });
  it("once published and on: what it does and today's numbers", () => {
    const l = followUpLine({ id: "a1", waiting_approval: false, on: true, live_version: 2, sent_today: 7, waiting: 3, held: 1 });
    assert.equal(l.chip, "On · v2");
    assert.equal(l.tone, "live");
    assert.match(l.words, /7 sent today · 3 waiting · 1 held for a blank\.$/);
  });
  it("switched off says so; missing says not set up", () => {
    assert.equal(followUpLine({ id: "a1", waiting_approval: false, on: false, live_version: 1 }).chip, "Off · v1");
    assert.equal(followUpLine(null).state, "missing");
    assert.equal(followUpLine(null).href, null);
  });
  it("the daily cap steps by 5 within 5 to 200 (the server refuses outside too)", () => {
    assert.deepEqual(SCHEDULE_LIMITS.email_cap, [5, 200]);
    assert.equal(stepSetting("email_cap", 40, 1), 45);
    assert.equal(stepSetting("email_cap", 5, -1), 5);
    assert.equal(stepSetting("email_cap", 200, 1), 200);
  });
  it("the section shows the line and the cap, and the old round_emails list is gone", () => {
    assert.match(SCHED, /<FollowUpEmails fu=\{d\?\.follow_up\} \/>/);
    assert.match(SCHED, /data-follow-up-emails=\{line\.state\}/);
    assert.match(SCHED, /k="email_cap" label="Round emails a day"/);
    assert.doesNotMatch(SCHED, /round_emails/);
  });
});

describe("#4847 M43 the follow-up emails in Automations", () => {
  it("are known by their trigger and grouped under Call outcome", () => {
    assert.equal(isRoundEmails(ROUNDS), true);
    assert.equal(isRoundEmails({ trigger: { kind: "call_outcome", outcome: "no_answer" } }), false);
    assert.equal(startsGroup(ROUNDS), "call_outcome");
    assert.equal(startsWords(ROUNDS), "A call round with no answer (Call schedule)");
    assert.equal(startsCounts([ROUNDS]).call_outcome, 1);
  });
  it("say waiting for approval until published, then on or off with the version", () => {
    assert.equal(roundEmailsState({ ...ROUNDS, status: "draft", live_version: null, on: false }).words, "Waiting for approval");
    assert.equal(roundEmailsState({ ...ROUNDS, status: "on", live_version: 1, on: true }).words, "On · v1");
    assert.equal(roundEmailsState({ ...ROUNDS, status: "off", live_version: 1, on: false }).words, "Off · v1");
  });
  it("the builder keeps the six emails fixed: no add, move or remove, no From picker", () => {
    assert.match(PAGE, /fixed=\{rounds\}/);
    assert.match(PAGE, /const addable = fixed \? \[\] :/);
    assert.match(PAGE, /\{!fixed && <>/);
    // [TEST-MOD #4847 M44] the title reads the short codes as words ("Mingla Host for [Business name]").
    assert.match(PAGE, /Round \$\{i \+ 1\}: \$\{tokenWords\(s\.subject, CARD_TOKENS\) \|\| s\.name\}/);
    assert.match(PAGE, /From the card&rsquo;s owner, from their own Mingla Gmail with their signature/);
  });
  it("waiting for approval: a banner and Approve and publish (publishing switches them on)", () => {
    assert.match(PAGE, /data-round-emails-waiting=""/);
    assert.match(PAGE, /"Approve and publish"/);
    assert.match(PAGE, /Publishing is the approval/);
    assert.match(PAGE, /<RoundEmailsAbout \/>/);
  });
});
