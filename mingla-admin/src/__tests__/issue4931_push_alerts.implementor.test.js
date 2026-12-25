// MINGLA-INVARIANT: I-4931-ADMIN-UNKNOWN-DETAIL-CAUGHT | issue #4931 | Words that use a detail an alert doesn't have are refused before they are saved, with the closest real one offered.
// MINGLA-INVARIANT: I-4931-ADMIN-NO-PRETEND-CUSTOM-ALERTS | issue #4931 | Admin offers the custom alert builder only when the server says custom_ready, and never shows an alert the server didn't return.
//
// Issue #4931 — changing one of Mingla's own alerts, and building a new one.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  alertChanges, alertDraft, alertGoes, draftProblem, fillSample, groupAlerts, hasChanges, insertDetail, openedShare,
  opensButton, phoneShare, serverWordsProblem, soundsFor, translatedNote, turnOffAsk, unknownDetail, unknownDetailWords, wordsProblem,
} from "../lib/pushAlerts.js";
import {
  IDEAS, STARTS, alertPayload, blankAlert, builderProblem, copyOf, dropsTheWait, estimateView, formFromAlert, fromIdea,
  opensFor, overlapOf, pausedWords, reachesTooMany, ruleOf, savedEventsOnly, sayAlert, waitsFor, withStart,
} from "../lib/customAlerts.js";
import { CommunicationsError } from "../lib/communicationsErrors.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

const DETAILS = [{ name: "event", sample: "Supper Club" }, { name: "count", sample: "24" }];
const ALERT = {
  id: "business.event_day", name: "Your event is today", group: "Event day", audience: "Hosts", goes: "On the day, where the event is", opens: "The event",
  on: true, always_on: false, sound: "sound", original_sound: "sound", time: { value: "09:00", label: "9:00 AM", zone: "event" }, sent_30d: 40, opened_30d: 10, phone: { accepted: 30, people: 40 },
  words: [
    { variant: "default", title: "Doors today", body: "{event} is today. {count} coming.", original: { title: "It’s today", body: "{event} is today." }, details: DETAILS },
    { variant: "legal", title: "Fixed", body: "Fixed", fixed: true, original: { title: "Fixed", body: "Fixed" }, details: [] },
  ],
};
const draftWith = (words) => ({ ...alertDraft(ALERT), words: { default: { ...alertDraft(ALERT).words.default, ...words } } });

describe("details in the words", () => {
  it("catches a detail the alert doesn't have and offers the closest", () => {
    const bad = unknownDetail({ title: "Doors today", body: "{evnt} is today" }, DETAILS);
    assert.deepEqual(bad, { field: "body", detail: "evnt", closest: "event" });
    assert.equal(unknownDetailWords(bad), "“evnt” isn’t a detail this alert has. Did you mean event?");
    assert.equal(unknownDetail({ title: "{zebra}", body: "x" }, DETAILS).closest, null, "nothing close: no guess");
  });
  it("catches a brace on its own, in either field", () => {
    for (const words of [{ title: "Hi {event", body: "x" }, { title: "Hi", body: "event} x" }, { title: "Hi", body: "{}" }]) assert.equal(unknownDetail(words, DETAILS)?.detail, "", JSON.stringify(words));
  });
  it("the drawer refuses it before the server is asked", () => {
    assert.equal(draftProblem(ALERT, draftWith({ body: "{evnt} is today" })).field, "body");
    assert.match(read("components/push/AlertDrawer.jsx"), /draftProblem\(/);
  });
  it("puts a detail at the cursor and shows its sample in the preview", () => {
    assert.deepEqual(insertDetail("Hi , today", 3, 3, "event"), { text: "Hi {event}, today", cursor: 10 });
    assert.equal(fillSample("{event}: {count}, {evnt}", DETAILS), "Supper Club: 24, {evnt}");
  });
  it("empty and too-long words are said in words", () => {
    assert.equal(wordsProblem({ title: " ", body: "x" }, DETAILS).message, "Add a title");
    assert.equal(wordsProblem({ title: "x", body: "" }, DETAILS).message, "Add a message");
    assert.equal(wordsProblem({ title: "x".repeat(66), body: "x" }, DETAILS).message, "Keep the title to 65 characters");
    assert.equal(wordsProblem({ title: "x", body: "x".repeat(301) }, DETAILS).message, "Keep the message to 300 characters");
  });
});

describe("who keeps their own words", () => {
  it("names Spanish when it is the only translation, and counts when there are more", () => {
    assert.equal(translatedNote(["es"]), "This changes the English words. Spanish keeps its own.");
    const many = ["es", "fr", ...Array.from({ length: 25 }, (_, i) => `x${i}`)];
    assert.equal(translatedNote(many), "This changes the English words. The other 27 languages keep their own.");
    assert.equal(translatedNote(["es", "fr"]), "This changes the English words. The other 2 languages keep their own.");
    for (const none of [[], undefined, null]) assert.equal(translatedNote(none), null);
    assert.match(read("components/push/AlertDrawer.jsx"), /translatedNote\(editable\.translated\)/);
  });
});

describe("saving an alert sends only what changed", () => {
  it("nothing changed is nothing to save; fixed words are never in it", () => {
    assert.equal(hasChanges(alertChanges(ALERT, alertDraft(ALERT))), false);
    assert.deepEqual(Object.keys(alertDraft(ALERT).words), ["default"]);
  });
  it("Original words is null, so the server follows the original again", () => {
    assert.deepEqual(alertChanges(ALERT, draftWith(ALERT.words[0].original)), { words: { default: null } });
  });
  it("sound and time travel on their own", () => {
    assert.deepEqual(alertChanges(ALERT, { ...alertDraft(ALERT), sound: "quiet", send_time: "10:00" }), { sound: "quiet", send_time: "10:00" });
  });
  it("the server's refusal lands on its own field, with the closest detail", () => {
    const error = new CommunicationsError({ code: "22023", message: "unknown_detail", details: JSON.stringify({ variant: "default", field: "title", detail: "evnt", closest: "event" }) });
    const said = serverWordsProblem(error, ALERT);
    assert.deepEqual([said.variant, said.field, said.closest], ["default", "title", "event"]);
    assert.equal(serverWordsProblem(new CommunicationsError({ code: "42501", message: "not_authorized" }), ALERT), null);
  });
});

describe("the list", () => {
  it("groups in the server's order; search reads names, times and words", () => {
    const answer = { groups: ["Money", "Event day"], alerts: [ALERT, { ...ALERT, id: "x", name: "Paid", group: "Money", audience: "Team", words: [] }] };
    assert.deepEqual(groupAlerts(answer).map((g) => g.name), ["Money", "Event day"]);
    assert.deepEqual(groupAlerts(answer, "hosts").map((g) => g.name), ["Event day"]);
    assert.deepEqual(groupAlerts(answer, "everyone", "it's nothing").length, 0);
    assert.equal(groupAlerts(answer, "everyone", "COMING")[0].alerts[0].id, ALERT.id);
    assert.deepEqual(groupAlerts(undefined), []);
  });
  it("a share needs both numbers; without them there is no percentage", () => {
    assert.deepEqual([phoneShare(ALERT), openedShare(ALERT)], ["75%", "25%"]);
    for (const none of [{ ...ALERT, phone: null, opened_30d: null }, { ...ALERT, phone: { accepted: 0, people: 0 }, sent_30d: 0 }]) assert.deepEqual([phoneShare(none), openedShare(none)], [null, null]);
  });
  it("says when it goes and what its button opens", () => {
    assert.equal(alertGoes(ALERT), "9:00 AM on the day, where the event is");
    assert.equal(opensButton("The order"), "Open order");
    assert.equal(opensButton("Your Till"), "Open Till");
  });
  it("offers only the sounds an alert may use", () => {
    assert.deepEqual(soundsFor(ALERT).map((s) => s.id), ["sound", "quiet", "list"]);
    assert.deepEqual(soundsFor({ ...ALERT, always_on: true }).map((s) => s.id), ["sound", "quiet"]);
    assert.deepEqual(soundsFor({ ...ALERT, original_sound: "list" }).map((s) => s.id), ["list"]);
  });
  it("turning off asks first only when many people count on it", () => {
    const sched = (people, at = "2026-12-25T08:00:00Z") => ({ now: "2026-12-24T08:00:00Z", zone: "Africa/Lagos", alerts: [{ alert_id: ALERT.id, at, people }] });
    assert.equal(turnOffAsk(ALERT, sched(14)), "14 people would have got it tomorrow.");
    assert.equal(turnOffAsk(ALERT, sched(2)), null);
    assert.equal(turnOffAsk({ ...ALERT, sent_30d: 900 }, null), "It went out 900 times in the last 30 days.");
    assert.equal(turnOffAsk({ ...ALERT, sent_30d: null }, null), null);
  });
});

describe("building an alert", () => {
  it("is offered only once the server can save one, and no made-up alert ships", () => {
    assert.match(read("services/customAlertsService.js"), /customAlertsReady = \(answer\) => answer\?\.custom_ready === true;/);
    assert.match(read("pages/communications/PushPage.jsx"), /customAlertsReady\(/);
    for (const file of ["pages/communications/PushPage.jsx", "components/push/AutomaticTab.jsx"]) assert.equal(/Lantern Room|Harmattan/.test(read(file)), false, file);
  });
  it("only the one service file names the custom alert functions", () => {
    for (const file of fs.readdirSync(path.join(SRC, "components/push"))) assert.equal(read(`components/push/${file}`).includes("admin_custom_alert_"), false, file);
  });
  it("every idea is one the lists allow and could be saved as it stands", () => {
    for (const idea of IDEAS) {
      const form = fromIdea(idea);
      const start = STARTS[form.app].find((s) => s.id === form.starts);
      assert.ok(start, idea.name);
      assert.ok(waitsFor(form).some((w) => w.id === form.wait), `${idea.name}: wait`);
      assert.ok(opensFor(form).some((o) => o.id === form.opens), `${idea.name}: opens`);
      for (const c of form.conditions) assert.ok(start.conditions.some((x) => x.id === c), `${idea.name}: ${c}`);
      assert.equal(builderProblem(form), null, idea.name);
    }
  });
  it("changing who it is for clears what belonged to the old start", () => {
    const before = { ...fromIdea(IDEAS[0]), wait: "3d" };
    const next = withStart(before, "host", "event_coming_up");
    assert.deepEqual([next.conditions, next.wait], [[], "before_1d"]);
    assert.equal(withStart({ ...before, opens: "event", starts: "event_live" }, "explorer", "joined").opens, "explore");
  });
  it("reads as a sentence, and a copy starts as a new draft", () => {
    assert.equal(sayAlert(fromIdea(IDEAS[0])), "A host creates a brand, 3 days later. Only if: has no event live yet");
    const saved = { ...fromIdea(IDEAS[0]), id: "c1", revision: 3, button: null, state: "on", waiting: 4 };
    assert.deepEqual([copyOf(formFromAlert(saved)).id, copyOf(formFromAlert(saved)).name], [null, "Copy of No event after 3 days"]);
    assert.equal(alertPayload(formFromAlert(saved)).button, null);
  });
  it("needs a name, and only this start's details", () => {
    assert.equal(builderProblem(blankAlert()).message, "Name this alert");
    assert.equal(builderProblem({ ...fromIdea(IDEAS[0]), body: "Hi {event}" }).detail, "event");
  });
  it("the count: couldn't count is not 0, and too many a day asks first", () => {
    const form = fromIdea(IDEAS[0]);
    assert.equal(estimateView(form, null).number, "Couldn’t count this one");
    assert.equal(estimateView(form, { fits: null, happened: 12, reached: null }).note, "It started 12 times. You can still turn it on.");
    assert.deepEqual(estimateView(form, { fits: 0, happened: 12, reached: 9 }), { lead: "Last 30 days, it would have gone to", number: "0 brands", note: "Out of 9 that reached the wait." });
    assert.equal(estimateView(form, { fits: 1, happened: 12, reached: 9 }).number, "About 1 brand");
    assert.deepEqual([reachesTooMany({ people_per_day: 51 }), reachesTooMany({ people_per_day: 50 }), reachesTooMany({ people_per_day: null })], [true, false, false]);
    assert.deepEqual(Object.keys(ruleOf(form)), ["app", "starts", "wait", "conditions", "how_often", "opens"], "where it opens changes the count; words never do"); // [TEST-MOD #4931] opening the event leaves saved places out of the server's count
  });
  it("all stopped is said only when the server says so", () => {
    assert.match(read("services/customAlertsService.js"), /customAlertsStopped = \(answer\) => answer\?\.custom_on === false;/);
    const page = read("pages/communications/PushPage.jsx");
    assert.match(page, /const stopped = customAlertsStopped\(alerts\.data\)/);
    assert.match(page, /stopped \? "on, but all of these are stopped"/);
    assert.match(read("components/push/AutomaticTab.jsx"), /\{stopped \? <p role="status"[^>]*><b[^>]*>All of these are stopped\.<\/b>/);
    assert.match(read("components/push/AlertBuilder.jsx"), /stopped \? "Saved as on, but all of these are stopped"/);
  });
  it("messages rise above the builder's buttons, and a choice that is gone says so", () => {
    const builder = read("components/push/AlertBuilder.jsx");
    assert.match(builder, /setProperty\("--toast-lift"/);
    assert.match(builder, /removeProperty\("--toast-lift"\)/);
    assert.match(builder, /<option value=\{value\} disabled>Pick again<\/option>/);
  });
  it("people in the wait are dropped by a new rule, never by new words", () => {
    const saved = { ...fromIdea(IDEAS[0]), state: "on", waiting: 7 };
    assert.equal(dropsTheWait(saved, { ...saved, title: "New words" }), null);
    assert.equal(dropsTheWait(saved, { ...saved, wait: "7d" }), 7);
    assert.equal(dropsTheWait({ ...saved, state: "paused" }, { ...saved, wait: "7d" }), null);
  });
  it("warns about an alert Mingla already sends, and about saves that aren't events", () => {
    assert.equal(overlapOf({ ...blankAlert("explorer"), starts: "got_ticket", wait: "now" }).alert, "buyer_purchase_confirmation");
    assert.equal(overlapOf({ ...blankAlert("explorer"), starts: "got_ticket", wait: "1h" }), null);
    assert.equal(overlapOf({ ...blankAlert(), starts: "brand_followed", conditions: ["follower_10_50_100"] }), null);
    assert.equal(savedEventsOnly({ ...blankAlert("explorer"), starts: "saved", opens: "event" }), true);
  });
  it("says why one is not sending", () => {
    assert.equal(pausedWords({ state: "needs_fixing", paused_reason: "opens_moved" }), "Paused: the screen it opens has moved");
    assert.equal(pausedWords({ state: "needs_fixing", paused_reason: "new_reason" }), "Paused: it stopped working");
    assert.equal(pausedWords({ state: "on" }), null);
  });
});
