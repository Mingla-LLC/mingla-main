// MINGLA-INVARIANT: I-4931-ADMIN-NULL-IS-NEVER-ZERO | issue #4931 | A count the server never recorded reads "No count yet"; the Push page never turns it into 0.
// MINGLA-INVARIANT: I-4931-ADMIN-LOCK-SCREEN-CUT | issue #4931 | Admin's lock-screen preview cuts a message exactly where the server's sender cuts it.
//
// Issue #4931 — the Push page's schedule, strip, Sent list and New push form,
// from the server's answers (admin_push_home_v1, _schedule_v1, _sent_v1).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LAGOS, addSentPage, alertClock, alertSub, alertTime, attentionItems, blankPush, dayAgenda, dayCounts, formFromPush,
  lockScreenText, orNoCount, previewApps, pushAgain, pushPayload, pushProblem, pushSub, pushTestPayload, pushTime, reachWords, readPushQuery,
  sendingProgress, sentLine, sentSub, speedWords, stripView, weekDays, withLater, writePushQuery,
} from "../lib/pushPage.js";
import { pushReach } from "../lib/pushDestinations.js";
import { communicationsErrorMessage } from "../lib/communicationsErrors.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

const NOW = "2026-12-24T08:00:00Z"; // Thu 9:00 AM in Lagos
const push = (over = {}) => ({ id: "p1", title: "Lagos tonight", status: "scheduled", audience: "explorers", scheduled_for: "2026-12-24T18:00:00Z", timezone: LAGOS, people: 1479, late: false, waits_for: null, ...over });
const alert = (over = {}) => ({ alert_id: "business.event_day", name: "Your event is today", audience: "Hosts", at: "2026-12-24T08:00:00Z", time: "9:00 AM", zone: null, people: 6, events: [{ event_date_id: "d1" }, { event_date_id: "d2" }], ...over });
const schedule = (over = {}) => ({ now: NOW, zone: LAGOS, pace_per_minute: 30, pushes: [push()], alerts: [alert()], ...over });

describe("the strip", () => {
  const home = { next_push: { scheduled_for: "2026-12-25T08:00:00Z" }, pushes_7d: 3, last_push: { reached: 206, people: 1479 }, attention: [] };
  it("reads the next push in Lagos time unless told another zone", () => {
    assert.deepEqual(stripView(home, NOW), { next: "Fri 9:00 AM", week: "3 pushes", last: "206 of 1,479" });
    assert.equal(stripView(home, NOW, "America/New_York").next, "Fri 3:00 AM");
    // The page crashed when the zone landed where the time goes ("Invalid time value").
    assert.match(read("components/push/PushStrip.jsx"), /stripView\(home\.data, now\)/);
  });
  it("says None yet and No count yet; a missing count is never 0", () => {
    assert.equal(stripView({ ...home, next_push: null, last_push: null }, NOW).next, "None yet");
    assert.equal(stripView({ ...home, last_push: null }, NOW).last, "None yet");
    assert.equal(stripView({ ...home, last_push: { reached: null, people: 1479 } }, NOW).last, "No count yet");
    assert.equal(stripView({ ...home, pushes_7d: 1 }, NOW).week, "1 push");
  });
  it("Needs attention joins the server's list and pushes that will run late", () => {
    const items = attentionItems(
      { attention: [{ kind: "push", id: "a", title: "Payouts", problem: "push_failed", at: NOW }, { kind: "custom", id: "c", title: "First event", problem: "needs_fixing", at: NOW }] },
      schedule({ pushes: [push({ late: true, scheduled_for: "2026-12-25T13:15:00Z" }), push({ id: "p2" })] }),
    );
    assert.deepEqual(items.map((i) => i.words), ["“Payouts” missed some phones", "“First event” paused itself", "The 2:15 PM push on Friday runs late"]);
    assert.deepEqual(attentionItems(null, null), []);
  });
});

describe("the schedule", () => {
  it("shows seven Lagos days, today first, even when it is still yesterday in UTC", () => {
    const days = weekDays("2026-12-24T23:30:00Z", LAGOS);
    assert.equal(days.length, 7);
    assert.deepEqual([days[0].key, days[0].name], ["2026-12-25", "Fri 25 December"]);
  });
  it("orders a day by the time on the row: going out first, then the clock, a push before an alert at the same minute", () => {
    const s = schedule({
      pushes: [push({ id: "nine", scheduled_for: "2026-12-24T08:00:00Z" }), push(), push({ id: "now", status: "sending", scheduled_for: "2026-12-23T18:00:00Z" })],
      alerts: [alert(), alert({ alert_id: "doors", time: "2 hours before doors", at: "2026-12-24T17:00:00Z" })],
    });
    assert.deepEqual(dayAgenda(s, "2026-12-24").map((r) => r.key), ["push:now", "push:nine", "alert:business.event_day:2026-12-24", "alert:doors:2026-12-24", "push:p1"]);
    assert.deepEqual(dayCounts(s), { "2026-12-24": { pushes: 3, alerts: 2 } });
  });
  it("the audience filter keeps a push for both under Hosts and under Explorers", () => {
    const s = schedule({ pushes: [push({ audience: "both" })] });
    assert.deepEqual(["hosts", "explorers", "team"].map((who) => dayAgenda(s, "2026-12-24", who).length), [2, 1, 0]);
  });
  it("says who a push goes to, and which push it waits for", () => {
    const first = push({ id: "first", scheduled_for: "2026-12-24T13:00:00Z" });
    const s = schedule({ pushes: [first, push({ waits_for: { id: "first" } })] });
    assert.equal(pushSub(s.pushes[1], s), "Explorers · 1,479 people · waits for the 2:00 PM push");
    assert.equal(pushSub(push({ people: null }), s), "Explorers");
  });
  it("an alert says how many events, up to how many people, and whose clock its time is on", () => {
    assert.equal(alertSub(alert()), "2 events · up to 6 people");
    assert.equal(alertClock(alert()), "event time");
    assert.equal(alertClock(alert({ zone: LAGOS })), "Lagos");
    assert.equal(alertTime(alert({ time: "2 hours before doors" })), "Before doors");
    assert.equal(alertSub(alert({ alert_id: "re_engagement", events: null, people: null })), "Explorers who have been away");
  });
  it("pushes after the seven days stay in reach, and are not shown twice", () => {
    const s = withLater(schedule(), [push(), push({ id: "jan", scheduled_for: "2027-01-08T08:00:00Z" }), push({ id: "bad", status: "failed" })]);
    assert.deepEqual([s.later.map((p) => p.id), s.failed.map((p) => p.id)], [["jan"], ["bad"]]);
  });
  it("counts a push that is going out only when both numbers are there", () => {
    assert.deepEqual(sendingProgress({ audience_count: 1479, waiting: 887 }), { done: 592, total: 1479, percent: 40 });
    for (const row of [{ audience_count: 1479, waiting: null }, { audience_count: null, waiting: 3 }, { audience_count: 0, waiting: 0 }]) assert.equal(sendingProgress(row), null);
  });
});

describe("Sent", () => {
  it("says what was an announcement, what was emailed and what was stopped", () => {
    assert.equal(sentSub({ sent_at: "2026-12-24T18:00:00Z", audience: "hosts", was_announcement: true, emailed: 12, stopped_at: null }, NOW), "24 Dec, 7:00 PM · Hosts · was an announcement, emailed too");
    assert.equal(sentSub({ sent_at: "2025-12-24T18:00:00Z", audience: "both", emailed: 0, stopped_at: NOW }, NOW), "24 Dec 2025, 7:00 PM · Hosts and explorers · stopped before everyone had it");
  });
  it("a number nobody recorded is No count yet; a recorded 0 is 0", () => {
    assert.deepEqual([orNoCount(null), orNoCount(undefined), orNoCount(0), orNoCount(1479)], ["No count yet", "No count yet", "0", "1,479"]);
    assert.equal(sentLine({ in_list: 40, on_phone: null, opened: 0 }), "40 in their list, 0 opened");
    assert.equal(sentLine({ in_list: null, on_phone: null, opened: null }), "No count yet");
  });
  it("the next 50 join without repeating a row", () => {
    assert.deepEqual(addSentPage([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }]).map((r) => r.id), [1, 2, 3]);
  });
  it("Opened says beside the number that Mark all as read counts", () => {
    assert.match(read("components/push/SentTab.jsx"), /Opened includes rows cleared with “Mark all as read”\./);
    assert.match(read("components/push/AutomaticTab.jsx"), /Opened includes rows cleared with “Mark all as read”\./);
  });
  it("Retry sends only through the retry call, for the ones it missed", () => {
    assert.match(read("services/communicationsService.js"), /export async function retryPushDelivery\(campaignId\) \{\n\s+return Number\(unwrap\(await supabase\.rpc\("issue_3720_admin_retry_announcement"/);
  });
});

describe("New push", () => {
  const typed = (over = {}) => ({ ...blankPush(), title: " New door screen ", body: "It is faster.", ...over });
  it("starts in Lagos time, on Schedule, for hosts", () => {
    const form = blankPush();
    assert.deepEqual([form.audience, form.when, form.later.zone, form.importance], ["hosts", "schedule", LAGOS, "news"]);
  });
  it("what stops a save is said in words", () => {
    assert.equal(pushProblem(blankPush()), "Add a title and a message first");
    assert.match(pushProblem(typed({ title: "x".repeat(500) })), /^Keep the title to \d+ characters$/);
    assert.equal(pushProblem(typed()), null);
    assert.match(pushTime(typed(), Date.parse(NOW)).problem, /\w/);
    assert.deepEqual(pushTime(typed({ later: { date: "2026-12-25", time: "09:00", zone: LAGOS } }), Date.parse(NOW)), { at: "2026-12-25T08:00:00.000Z" });
  });
  it("email goes only when hosts get it; empty extras are null", () => {
    assert.equal(pushPayload(typed(), null).also_email, true);
    const p = pushPayload(typed({ audience: "explorers" }), null);
    assert.deepEqual([p.also_email, p.title, p.todo, p.button, p.scheduled_for], [false, "New door screen", null, null, null]);
  });
  it("a test of unsaved words says nothing about when or email, and saves nothing", () => {
    assert.deepEqual(pushTestPayload(typed({ later: { date: "2026-12-25", time: "09:00", zone: LAGOS } })), {
      title: "New door screen", body: "It is faster.", audience: "hosts", importance: "news", todo: null, button: null, explorer_target: "explore", host_target: "home",
    });
    const drawer = read("components/push/PushDrawer.jsx");
    const test = drawer.slice(drawer.indexOf("const test = () =>"), drawer.indexOf("const seeTheirs"));
    assert.ok(test.length > 200, "found the test button's code");
    assert.equal(/keep\(|onSave\(/.test(test), false, "a test never saves a draft");
    assert.match(test, /if \(unsaved && !canTestWords\) return stop\(/);
  });
  it("deleting a draft and testing words wait for the server to say it can", () => {
    assert.match(read("services/communicationsService.js"), /pushExtrasReady = \(schedule\) => schedule\?\.push_ready === true;/);
    const page = read("pages/communications/PushPage.jsx");
    assert.match(page, /onDelete=\{pushExtrasReady\(schedule\.data\) \? deleteDraft : null\}/);
    assert.match(page, /canTestWords=\{!schedule\.data \|\| pushExtrasReady\(schedule\.data\)\}/); // [TEST-MOD #4931] a schedule that never loaded is not an older server
    assert.match(page, /deletePushDraft\(push\.id, false\)/, "Undo puts it back");
    assert.match(read("components/push/ScheduleTab.jsx"), /\{onDelete \? <Button/);
  });
  it("a cancelled push goes back exactly as it was", () => {
    const was = push({ body: "Come out", importance: "news", todo: null, button: "See it", explorer_target: "explore", host_target: "home", also_email: false, revision: 4 });
    const again = pushAgain(was);
    assert.deepEqual([again.title, again.body, again.button, again.scheduled_for, again.timezone, again.also_email], ["Lagos tonight", "Come out", "See it", was.scheduled_for, LAGOS, false]);
    assert.deepEqual(formFromPush(was).later, { date: "2026-12-24", time: "19:00", zone: LAGOS });
  });
  it("reach and speed come from the server's counts and pace, and are left out without them", () => {
    const counts = { hosts: 142, explorers: 1479, both: 1500 };
    assert.equal(reachWords("hosts", counts), "142 people in the Host app");
    assert.equal(reachWords("hosts", null), "Everyone in the Host app");
    assert.equal(speedWords("hosts", counts, 30), "Everyone has it in about five minutes.");
    assert.equal(speedWords("hosts", counts, null), "");
    assert.deepEqual(pushReach("both", counts, 30), { people: 1500, rows: 1621, minutes: 55 });
    assert.deepEqual(previewApps("both"), ["host", "explorer"]);
  });
  it("the lock-screen preview is cut where the server cuts it", () => {
    const server = fs.readFileSync(path.join(SRC, "../../supabase/functions/_shared/adminPushDestinations.ts"), "utf8");
    const body = /export function lockScreenText\(body: string, max = (\d+)\): string \{\n([\s\S]*?)\n\}/.exec(server);
    assert.ok(body, "the server's lockScreenText moved");
    const theirs = new Function("body", `const max = ${body[1]};\n${body[2]}`);
    for (const text of ["", "Short.", "word ".repeat(60), "x".repeat(400), `${"a".repeat(177)}\u{1F389}\u{1F389}`, "  two   spaces\n\nand lines ".repeat(12), `${"a".repeat(178)} b`]) {
      assert.equal(lockScreenText(text), theirs(text), JSON.stringify(text.slice(0, 30)));
    }
  });
});

describe("the address", () => {
  it("keeps the tab, the filter and the day, and ignores what it does not know", () => {
    assert.deepEqual(readPushQuery("tab=sent&who=hosts&day=2026-12-25"), { tab: "sent", who: "hosts", day: "2026-12-25" });
    assert.deepEqual(readPushQuery("tab=__proto__&who=x&day=tomorrow"), { tab: "schedule", who: "everyone", day: "" });
    assert.equal(writePushQuery({ tab: "sent", who: "everyone", day: "2026-12-25" }), "tab=sent");
    assert.equal(writePushQuery({ tab: "schedule", who: "hosts", day: "" }), "who=hosts");
  });
});

describe("the page keeps what was typed and says what went wrong", () => {
  const files = fs.readdirSync(path.join(SRC, "components/push")).map((f) => `components/push/${f}`).concat("pages/communications/PushPage.jsx", "hooks/useSentPushes.js");
  it("no catch is silent, and nothing asks for a delay until morning", () => {
    for (const file of files) {
      const src = read(file);
      assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false, `${file}: empty catch`);
      assert.equal(/quiet hours|8:00 AM/i.test(src), false, `${file}: quiet hours`);
    }
  });
  it("no answer and too slow are said in plain words, whatever the browser calls them", () => {
    for (const message of ["TypeError: Failed to fetch", "NetworkError when attempting to fetch resource.", "TypeError: Load failed"]) assert.equal(communicationsErrorMessage({ message, code: "" }), "The server didn't answer. Check your connection and try again.");
    assert.match(communicationsErrorMessage({ code: "42501", message: "not_authorized_or_not_found" }), /^Couldn't retry this one\./);
    assert.equal(communicationsErrorMessage({ code: "57014", message: "canceling statement due to statement timeout" }), "The server took too long. Try again in a moment. (57014)");
  });
  it("sending asks first, and Escape with unsaved words asks first", () => {
    const drawer = read("components/push/PushDrawer.jsx");
    assert.match(drawer, /Send this now\?/);
    for (const file of ["PushDrawer", "AlertDrawer", "AlertBuilder"]) assert.match(read(`components/push/${file}.jsx`), /Leave without saving\?/, file);
  });
});

describe("on a phone nothing is cut and nothing jumps", () => {
  it("all seven days share the width, with no sideways scroll", () => {
    const tab = read("components/push/ScheduleTab.jsx");
    const strip = tab.slice(tab.indexOf("function DayStrip"), tab.indexOf("export function Progress"));
    assert.match(strip, /aria-label="Day" className="grid grid-cols-7 /);
    assert.equal(/overflow-x|scrollLeft/.test(strip), false);
  });
  it("every drop-down is the one whose arrow lines up, and the calendar is made bigger here only", () => {
    for (const f of ["PushDrawer", "AlertDrawer", "AlertBuilder"]) assert.equal(/<select/.test(read(`components/push/${f}.jsx`)), false, f);
    const rules = read("globals.css").match(/^.*\.mc-cal.*$/gm);
    assert.ok(rules.length > 0 && rules.every((r) => r.startsWith(".push-when ")));
  });
  it("search comes after the tabs at every width, so the tabs stay put", () => {
    const page = read("pages/communications/PushPage.jsx");
    assert.equal(/order-first/.test(page), false);
    assert.ok(page.indexOf("<Tabs ") < page.indexOf("<SearchInput "));
  });
  it("the header's trail is never cut: without room for all of it, only the page's name shows", () => {
    const crumbs = read("components/ui/Breadcrumbs.jsx");
    assert.equal(/className=[^\n]*truncate/.test(crumbs), false);
    assert.match(crumbs, /const shown = oneLine && !fits \? items\.slice\(-1\) : items;/);
  });
});
