// Issue #4847 M41/M42 — the next-action engine in Admin: the pure model (lib/nextAction.js) and the screens'
// wiring (Next up's four boxes and stand-up, the host card's Next line, the Pipeline marks, the Tasks' Auto
// mark, Work › Settings › Call schedule, Conversion). Node test; no network.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  VERB_WORDS, byDay, closedRows, conversionRows, dueWords, lastRunWords, leadToldWords, scheduleTimeline, standupGroups, stepSetting, verbWords,
} from "../lib/nextAction.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(SRC, p), "utf8");
const NEXT = read("components/work/NextUp.jsx");
const LINE = read("components/work/NextLine.jsx");
const OVERVIEW = read("components/work/HostOverview.jsx");
const PIPE = read("components/work/PipelineView.jsx");
const TODO = read("components/crm/HostToDoSection.jsx");
const SETTINGS = read("pages/WorkSettingsPage.jsx");
const SCHED = read("components/work/CallScheduleSection.jsx");
const CONV = read("components/work/ConversionView.jsx");
const SVC = read("services/crmService.js");
const BOARD = read("components/ops/WorkBoard.jsx");

// Sunday 13 Dec 2026, 14:00 in Lagos (13:00 UTC).
const NOW = Date.parse("2026-12-13T13:00:00Z");

describe("#4847 M41 due words (never colour alone)", () => {
  it("counts overdue days, or hours on the same day", () => {
    assert.deepEqual(dueWords("2026-12-11T16:00:00Z", NOW, "Africa/Lagos").words, "Overdue 2 days");
    assert.equal(dueWords("2026-12-12T16:00:00Z", NOW, "Africa/Lagos").words, "Overdue 1 day");
    const h = dueWords("2026-12-13T10:00:00Z", NOW, "Africa/Lagos");
    assert.equal(h.words, "Overdue 3 h");
    assert.equal(h.overdue, true);
    assert.equal(h.tone, "due");
  });
  it("says Due today with the time, Tomorrow, then the day", () => {
    assert.equal(dueWords("2026-12-13T17:00:00Z", NOW, "Africa/Lagos").words, "Due today 18:00");
    assert.equal(dueWords("2026-12-14T08:00:00Z", NOW, "Africa/Lagos").words, "Tomorrow 09:00");
    assert.equal(dueWords("2026-12-15T11:00:00Z", NOW, "Africa/Lagos").words, "Tue 15 Dec, 12:00");
    assert.equal(dueWords(null, NOW).words, "No date");
  });
  it("reads the time in the card's zone (New York)", () => {
    assert.equal(dueWords("2026-12-13T23:00:00Z", NOW, "America/New_York").words, "Due today 18:00");
  });
  it("Lead told shows the time today, the day otherwise", () => {
    assert.equal(leadToldWords({ at: "2026-12-13T08:00:00Z" }, NOW, "Africa/Lagos"), "Lead told 09:00");
    assert.equal(leadToldWords({ at: "2026-12-11T08:00:00Z" }, NOW, "Africa/Lagos"), "Lead told Fri 11 Dec");
    assert.equal(leadToldWords(null, NOW), "");
  });
});

describe("#4847 M41 the one button is the action's own verb", () => {
  it("maps every engine verb", () => {
    assert.equal(verbWords("send_setup"), "Send setup");
    assert.equal(verbWords("set_outcome"), "Log the demo");
    assert.equal(verbWords("call"), "Call");
    assert.equal(verbWords("reply"), "Reply");
    assert.equal(verbWords("pick_up"), "Pick up");
    assert.equal(verbWords("something_new"), "Open");
    assert.ok(Object.isFrozen(VERB_WORDS));
  });
});

describe("#4847 M41 Next up and the stand-up", () => {
  it("Coming up folds by day, in day order", () => {
    const days = byDay([{ due: "2026-12-15T11:00:00Z" }, { due: "2026-12-14T11:00:00Z" }, { due: "2026-12-15T15:00:00Z" }], "Africa/Lagos");
    assert.deepEqual(days.map((d) => [d.day, d.items.length]), [["2026-12-14", 1], ["2026-12-15", 2]]);
  });
  it("groups the overdue by person, most overdue first, nobody's last on a tie, oldest row first", () => {
    const g = standupGroups([
      { owner: { email: "b@x", name: "B" }, due: "2026-12-11T10:00:00Z" },
      { owner: null, due: "2026-12-12T10:00:00Z" },
      { owner: { email: "a@x", name: "A" }, due: "2026-12-12T10:00:00Z" },
      { owner: { email: "a@x", name: "A" }, due: "2026-12-10T10:00:00Z" },
    ]);
    assert.deepEqual(g.map((x) => [x.name, x.rows.length]), [["A", 2], ["B", 1], ["No owner", 1]]);
    assert.equal(g[0].rows[0].due, "2026-12-10T10:00:00Z");
  });
  it("a closed row shows for 4 seconds with its reason", () => {
    const seen = { c1: NOW - 1_000, c2: NOW - 5_000 };
    const rows = closedRows([{ card_id: "c1", reason: "Closed by: call logged (no answer)" }, { card_id: "c2", reason: "x" }], NOW, 4_000, seen);
    assert.deepEqual(rows.map((r) => r.words), ["Closed: call logged (no answer)"]);
  });
  it("Next up is four boxes in one order, with the stand-up's three answers", () => {
    for (const w of ["Nothing late. Nice.", "Nothing waiting. Nice.", "Nothing booked yet.", "Every card has an owner and a date."]) assert.ok(NEXT.includes(w), w);
    assert.match(NEXT, /Coming up · next 5 working days/);
    assert.match(NEXT, /data-talk-through=""/);
    for (const a of ["Do it", "Push to…", "Hand to…"]) assert.ok(NEXT.includes(`>${a}</button>`), a);
    assert.match(NEXT, /asked\.get\("box"\) === "overdue"/, "the lead's message opens Team › Overdue");
    assert.match(NEXT, /data-closed-row=""/);
    assert.match(NEXT, /data-lead-told=""/);
    // Decision B: one click opens the setup request filled in; the owner sends.
    assert.match(NEXT, /if \(verb === "send_setup"\) \{ askSetupSend\(item\.record_id\)/);
  });
  it("action buttons are ink, never orange (no orange-on-black in dark mode)", () => {
    for (const [src, where] of [[NEXT, "Next up"], [LINE, "the Next line"]]) {
      assert.doesNotMatch(src, /bg-\[var\(--a-acc\)\]/, where);
      assert.match(src, /bg-\[var\(--a-ink\)\] text-\[var\(--a-panel\)\]/, where);
    }
  });
});

describe("#4847 M41 the host card's Next line, Tasks and the Pipeline", () => {
  it("the host card reads the engine (one line: action, due, owner, its verb; what closes it under)", () => {
    assert.match(OVERVIEW, /pipeline === "hosts" \? \(\s*<NextLine record=\{record\}/);
    assert.match(LINE, /crm\.fetchNextAction\(recordId\)/);
    assert.match(LINE, /data-next-sub=""/);
    assert.match(LINE, /\{n\.closes\}/);
    assert.match(LINE, /then one more round/);
    assert.match(LINE, /data-next-push=""/);
    assert.match(LINE, /border-l-\[var\(--a-due\)\]/, "overdue gets the due-orange edge");
  });
  it("the Tasks list marks engine tasks Auto, says why they closed, and never unlinks them", () => {
    assert.match(TODO, /\{card\.auto && <span data-auto=""/);
    assert.match(TODO, /data-closed-by=""/);
    assert.match(TODO, /\{onUnlink && !card\.auto && \(/);
  });
  it("the Pipeline cards carry their next action, the columns count overdue and today", () => {
    assert.match(PIPE, /crm\.fetchNextActionsBoard\(\)/);
    assert.match(PIPE, /data-card-next=""/);
    assert.match(PIPE, /\{late\} overdue · \{due\} today/);
    assert.match(PIPE, /<ConversionView onOpenStage=/);
  });
  it("the Work board marks engine tasks Auto and says what closed them", () => {
    assert.match(BOARD, /card\.auto_kind === "engine" \? "Auto" : "Made by Mingla"/);
    assert.match(BOARD, /card\.auto_kind === "engine" && card\.status === "done" && card\.close_reason && <span data-closed-by=""/);
  });
  it("the server calls are the engine's", () => {
    for (const fn of ["crm_next_action_get", "crm_next_action_push", "crm_next_action_hand", "crm_next_actions_board", "crm_call_schedule_get", "crm_call_schedule_set", "crm_conversion"]) {
      assert.match(SVC, new RegExp(`supabase\\.rpc\\("${fn}"`), fn);
    }
  });
});

describe("#4847 M42 Work › Settings › Call schedule and Conversion", () => {
  it("one card through the schedule: rounds, park, one more round, Lost by hand only", () => {
    const t = scheduleTimeline({ rounds: 6, gap: 2, park: 60 });
    assert.equal(t.length, 9);
    assert.deepEqual(t[5], { day: "Day 10", pips: ["Call 6", "Email 6"] });
    assert.deepEqual(t[6], { day: "Day 12", pips: ["Park 60 days"], kind: "park" });
    assert.deepEqual(t[7], { day: "Day 72", pips: ["One more round"] });
    assert.equal(t[8].pips[0], "Lost by hand only");
  });
  it("the steppers keep to the server's bounds", () => {
    assert.equal(stepSetting("rounds", 10, 1), 10);
    assert.equal(stepSetting("rounds", 1, -1), 1);
    assert.equal(stepSetting("park_days", 60, 1), 65);
    assert.equal(stepSetting("park_days", 15, -1), 15);
    assert.equal(stepSetting("gap_days", 5, 1), 5);
  });
  it("Last run is never silent", () => {
    assert.match(lastRunWords({}), /Nightly: not run yet\. Runner: off\./);
    assert.match(lastRunWords({ runner_on: true, runner: { at: new Date(NOW - 60 * 60_000).toISOString(), counts: { cards: 849, made: { call_round: 2 }, closed: 1 } } }, NOW), /849 cards checked, 2 tasks made, 1 closed · late: nothing for 60 min/);
  });
  it("conversion marks the stuck stage and scales the bars", () => {
    const rows = conversionRows({ stuck: "replied", stages: [{ stage: "prospect", cards: 200, median_days: 2.1, moves_on: 81 }, { stage: "replied", cards: 50, median_days: 9.5, moves_on: null }] });
    assert.deepEqual(rows.map((r) => [r.stage, r.bar, r.days, r.moves, r.stuck]), [["prospect", 100, "2.1 d", "81%", false], ["replied", 25, "9.5 d", "—", true]]);
  });
  it("the settings tab exists; turning it off asks why; the team has one lead", () => {
    assert.match(SETTINGS, /\["calls", "Call schedule"\]/);
    assert.match(SETTINGS, /tab === "calls" \? <CallScheduleSection \/>/);
    assert.match(SCHED, /onClick=\{\(\) => \(cfg\.on \? setOff\("on"\)/);
    assert.match(SCHED, /Lost only by hand, with a reason\./);
    assert.match(SCHED, /Team lead/);
    assert.match(CONV, /Stuck here/);
    assert.match(CONV, /\[\[30, "30 days"\], \[90, "90 days"\], \[0, "All"\]\]/);
  });
});
