// Issue #4820 — Admin › Outreach › Booking (spec update 3 §C and update 4;
// T-R10, SC-20, SC-36, SC-39; addendum 2's admin checks).
//
//   NAV     [TEST-MOD #4847 S4] Booking is Flows › Calendars (no menu entry);
//           #/booking redirects there.
//   ACCESS  canOpenPage(…, "booking") is true for an active owner or admin
//           and false for a Founding partner (who also holds admin_console),
//           a growth teammate, a website teammate and a signed-out reader;
//           the Flows › Calendars tab shows to owner and admin only.
//   LINKS   ⌘K lists "Booking" for an owner (pages come from the menu); the
//           Calendar Week bar, the Month row (Show: Calls) and the Demos
//           banner link to #/booking only when canOpenPage(…, "booking").
//   MODEL   the card's draft, the design's words (hours summary, cap line,
//           field messages), what Save sends (only changed keys), the server
//           field map, the teammate chips (red for readable=false), calls at
//           the same time locked to 1 without teammates.
//   PANEL   a calendar Google cannot read is never added; a stale save shows
//           "Someone else changed this. Reload to see it."; a 22023 field from
//           the server marks that field; turning off asks first.
//
// FAILS-ON-REVERT: without #4820 there is no booking menu entry, no
// OWNER_ADMIN_PAGES and no lib/schedulerSettings.js, so NAV, ACCESS and MODEL fail.
//
// Run: node --test src/__tests__/issue4820_booking_page.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAV_GROUPS, NAV_ITEMS } from "../lib/constants.js";
import { OWNER_ADMIN_PAGES, canOpenPage, visibleNavGroups } from "../lib/access.js";
import { FLOWS_TABS, flowsTabsFor } from "../lib/flowsModel.js";
import { redirectHash } from "../lib/adminRoutes.js";
import {
  SERVER_FIELD, allTeammatesUnreadable, capLine, changedSettings, draftErrors, draftFrom, hoursSummary, lastChangedLine,
  minuteLabel, schedulerPath, settingsFrom, teammateStatus,
} from "../lib/schedulerSettings.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

const FULL = ["admin_console", "team_manage", "crm", "beta_leads", "email_drafts", "website"];
const who = (role, areas = FULL) => ({ email: `${role}@usemingla.com`, role, status: "active", areas });
const OWNER = who("owner");
const ADMIN = who("admin");
const PARTNER = who("partner");
const GROWTH = who("growth", ["role_home", "crm", "beta_leads", "email_drafts"]);
const WEBSITE = who("website", ["role_home", "website"]);

const HOST = {
  key: "host-demo", name: "Host demo", audience: "host", enabled: true, duration_minutes: 20, time_zone: "America/New_York",
  notify_to: "seth@usemingla.com", notify_extra: [], max_concurrent_calls: 1, weekdays: [1, 2, 3, 4, 5], start_minute: 300,
  end_minute: 1200, booker_window: { start_minute: 660, end_minute: 1200 }, min_notice_minutes: 720, lookahead_days: 180,
  max_open_days: 120, daily_cap_minutes: 240, updated_at: "2026-12-08T23:00:00.123456+00:00", teammates: [], last_change: null,
};

describe("#4820 NAV", () => {
  // [TEST-MOD #4847 S4] Booking left the menu: it is Flows › Calendars, and #/booking redirects there.
  it("Booking is Flows › Calendars: no menu entry of its own, #/booking redirects to the Calendars tab", () => {
    const outreach = NAV_GROUPS.find((g) => g.label === "Outreach").items.map((i) => i.id);
    assert.ok(outreach.includes("flows"), "Flows is in Outreach");
    assert.equal(NAV_ITEMS.some((i) => i.id === "booking"), false, "no Booking menu entry");
    assert.equal(FLOWS_TABS.find((t) => t.id === "calendars")?.id, "calendars");
    assert.equal(redirectHash("#/booking"), "#/flows?tab=calendars");
    assert.match(read("pages/FlowsPage.jsx"), /\{tab === "calendars" && <BookingCards \/>\}/);
    assert.match(read("pages/BookingSettingsPage.jsx"), /export function BookingCards\(\)/);
    assert.ok(!/"booking"|booking:/.test(read("lib/systemPages.js")), "Settings is unchanged: no booking section");
  });
});

describe("#4820 ACCESS (T-R10, SC-20)", () => {
  it("owners and admins open #/booking; partners, area-only teammates and signed-out readers do not", () => {
    assert.deepEqual([...OWNER_ADMIN_PAGES], ["booking"]);
    assert.equal(canOpenPage(OWNER, "booking"), true);
    assert.equal(canOpenPage(ADMIN, "booking"), true);
    for (const a of [PARTNER, GROWTH, WEBSITE, null, { ...OWNER, status: "invited" }, { ...ADMIN, areas: [] }]) {
      assert.equal(canOpenPage(a, "booking"), false, JSON.stringify(a));
    }
    assert.equal(canOpenPage(PARTNER, "content-calendar"), true, "the partner still opens Calendar");
  });
  // [TEST-MOD #4847 S4] the menu entry became the Flows › Calendars tab; who sees it is unchanged.
  it("the Calendars tab (Booking) shows to owners and admins only, and no menu entry is left for anyone", () => {
    const has = (a) => flowsTabsFor(a).some((t) => t.id === "calendars");
    assert.deepEqual([has(OWNER), has(ADMIN), has(PARTNER), has(GROWTH), has(WEBSITE), has(null)], [true, true, false, false, false, false]);
    for (const a of [OWNER, ADMIN, PARTNER, GROWTH, WEBSITE]) {
      assert.equal(visibleNavGroups(NAV_GROUPS, a).some((g) => g.items.some((i) => i.id === "booking")), false, a.role);
    }
  });
});

describe("#4820 LINKS (SC-36)", () => {
  it("⌘K pages come from the menu filtered by canOpenPage, so Booking is there for owners and admins", () => {
    assert.match(read("components/CommandPalette.jsx"), /\[\.\.\.TEAM_NAV_GROUP\.items, \.\.\.NAV_ITEMS, \.\.\.HEADER_PAGE_ITEMS\]\.filter\(\(p\) => canOpenPage\(access, p\.id\)\)/);
  });
  it("the Week bar, the Month row (Show: Calls) and the Demos banner link to #/booking only for owners and admins", () => {
    const week = read("components/contentCalendar/WeekView.jsx");
    assert.match(week, /\{canBooking && \(\s*<a href="#\/booking" data-booking-settings-link=""[^>]*>Booking settings<\/a>/);
    const page = read("pages/ContentCalendarPage.jsx");
    assert.match(page, /const canBooking = canOpenPage\(access, "booking"\);/);
    assert.match(page, /\{!isWeek && route\.show === "calls" && canBooking && \(\s*<a href="#\/booking"[^>]*>Booking settings<\/a>/);
    assert.match(page, /canBooking=\{canBooking\}/);
    const banner = read("components/leads/DemosBanner.jsx");
    assert.match(banner, /const canBooking = canOpenPage\(access, "booking"\);/);
    assert.match(banner, /\{canBooking && <a href="#\/booking"[^>]*>Booking settings<\/a>\}/);
  });
});

describe("#4820 MODEL", () => {
  it("reads today's host demo in the design's words", () => {
    const d = draftFrom(HOST);
    assert.equal(hoursSummary(d), "Mon–Fri, 5:00 AM – 8:00 PM, New York time.");
    assert.equal(capLine(240, 20), "Up to 4 hours of calls a day (12 calls of 20 minutes).");
    assert.equal(capLine(60, 20), "Up to 1 hour of calls a day (3 calls of 20 minutes).");
    assert.equal(minuteLabel(1440), "12:00 AM (midnight)");
    assert.equal(schedulerPath("creator-call"), "/schedule/creators");
    assert.equal(d.noticeHours, "12");
    assert.deepEqual(changedSettings(HOST, d), {}, "nothing changed yet");
    assert.deepEqual(draftErrors(d, 0), {});
  });
  it("Save sends only the changed keys, in the server's shape", () => {
    const d = { ...draftFrom(HOST), days: [1, 2, 3, 4], tz: "Europe/London", from: "540", to: "1020", capOn: false, length: "30", extras: [" Kunle@usemingla.com"] };
    assert.deepEqual(changedSettings(HOST, d), {
      weekdays: [1, 2, 3, 4], start_minute: 540, end_minute: 1020, time_zone: "Europe/London", duration_minutes: 30,
      daily_cap_minutes: null, notify_extra: ["kunle@usemingla.com"],
    });
    assert.equal(settingsFrom({ ...d, bookerOn: false }).booker_window, null);
    assert.equal(settingsFrom(d).min_notice_minutes, 720);
  });
  it("the design's field messages", () => {
    const d = draftFrom(HOST);
    assert.equal(draftErrors({ ...d, days: [] }).days, "Choose at least one day.");
    assert.equal(draftErrors({ ...d, from: "600", to: "600" }).to, "End after the start, with room for one 20-minute call.");
    assert.equal(draftErrors({ ...d, length: "30", from: "600", to: "620" }).to, "End after the start, with room for one 30-minute call.");
    assert.equal(draftErrors({ ...d, lookahead: "181" }).lookahead, "Use 1 to 180 days.");
    assert.equal(draftErrors({ ...d, openDays: "0" }).openDays, "Use 1 to 120 days.");
    assert.equal(draftErrors({ ...d, noticeHours: "169" }).noticeHours, "Use 0 to 168 hours.");
    assert.equal(draftErrors({ ...d, capHours: "0", capMinutes: "0" }).cap, "At least 20 minutes, the length of one call.");
    assert.equal(draftErrors({ ...d, length: "60", capHours: "0", capMinutes: "40" }).length, "This length doesn’t fit the daily cap. Shorten the call or raise the cap.");
    assert.equal(draftErrors({ ...d, bookerFrom: "900", bookerTo: "600" }).bookerTo, "End after the start.");
    const mail = draftErrors({ ...d, extras: ["nope", "ada@harmattan.club", "kunle@usemingla.com", "KUNLE@usemingla.com", "seth@usemingla.com"] });
    assert.deepEqual([mail.extra0, mail.extra1, mail.extra2, mail.extra3, mail.extra4],
      ["Check this email address.", "Use a @usemingla.com address.", undefined, "Already added.", "Already added."]);
  });
  it("calls at the same time: 1 to 5, and locked to 1 without teammates (SC-39)", () => {
    const d = draftFrom(HOST);
    assert.equal(draftErrors({ ...d, concurrent: "2" }, 0).concurrent, "Use a whole number from 1 to 5.");
    assert.equal(draftErrors({ ...d, concurrent: "2" }, 2).concurrent, undefined);
    assert.equal(draftErrors({ ...d, concurrent: "6" }, 2).concurrent, "Use a whole number from 1 to 5.");
    assert.equal(draftErrors({ ...d, concurrent: "1.5" }, 2).concurrent, "Use a whole number from 1 to 5.");
    const panel = read("components/settings/SchedulerSettingsPanel.jsx");
    assert.match(panel, /disabled=\{noTeam\}\s+value=\{noTeam \? "1" : draft\.concurrent\}/);
    assert.match(panel, /Add teammates to allow more than one\./);
  });
  it("every server field maps to a field on the card", () => {
    for (const f of ["weekdays", "start_minute", "end_minute", "time_zone", "booker_window", "duration_minutes", "max_concurrent_calls",
      "min_notice_minutes", "lookahead_days", "max_open_days", "daily_cap_minutes", "notify_to", "notify_extra"]) {
      assert.ok(SERVER_FIELD[f], f);
    }
  });
  it("teammate chips: can read, can't read (red, with the fix), not checked, checking, couldn't check", () => {
    const now = Date.parse("2026-12-08T19:10:00Z");
    assert.deepEqual(
      teammateStatus({ readable: true, last_checked_at: "2026-12-08T19:08:00Z" }, { now }),
      { variant: "success", label: "Can read", time: "Checked 2 min ago", fix: "" },
    );
    const red = teammateStatus({ readable: false, name: "Kemi", last_checked_at: "2026-12-08T19:02:00Z" }, { now });
    assert.equal(red.variant, "error");
    assert.equal(red.label, "Can’t read");
    assert.match(red.time, /^Seen today, /);
    assert.equal(red.fix, "Not counted until fixed: Kemi isn’t offered or given calls. Share Kemi’s calendar with the connected Google account, then check again.");
    assert.equal(teammateStatus({ readable: null }).label, "Not checked");
    assert.equal(teammateStatus({}, { checking: true }).label, "Checking…");
    assert.equal(teammateStatus({}, { probeFailed: true }).fix, "Google didn’t answer. Check again in a minute.");
    assert.equal(allTeammatesUnreadable({ teammates: [{ readable: false }, { readable: false }] }), true);
    assert.equal(allTeammatesUnreadable({ teammates: [{ readable: false }, { readable: null }] }), false);
  });
  it("last changed: by name and time, by you just now, or none yet", () => {
    assert.equal(lastChangedLine({ last_change: null }), "No changes recorded yet.");
    assert.equal(lastChangedLine({}, true), "Last changed by you, just now");
    assert.match(lastChangedLine({ last_change: { name: "Ada", at: "2026-12-08T14:05:00Z", by_me: false } }), /^Last changed by Ada, 8 Dec 2026, /);
  });
});

describe("#4820 PANEL", () => {
  const panel = read("components/settings/SchedulerSettingsPanel.jsx");
  it("a calendar Google cannot read is never added", () => {
    const i = panel.indexOf("async function addTeammate()");
    const body = panel.slice(i, panel.indexOf("async function checkAgain"));
    assert.ok(body.indexOf("if (!readable)") > 0 && body.indexOf("if (!readable)") < body.indexOf("addSchedulerTeammate("), "probe before add");
    assert.match(body, /Nothing was added\./);
  });
  it("a stale save shows the reload line; a server field marks that field; off asks first", () => {
    assert.match(panel, /err\?\.code === "PT409"\) \{\s*setStale\(true\);/);
    assert.match(panel, /Someone else changed this\. Reload to see it\./);
    assert.match(panel, /err\?\.code === "22023" && err\.field\) \{\s*const field = SERVER_FIELD\[err\.field\] \|\| err\.field;\s*setErrors\(\{ \[field\]: serverWords\(err\) \}\);\s*focusField\(field\);/);
    assert.match(panel, /if \(card\.enabled !== false && draft\.enabled === false\) \{ setConfirmOff\(true\); return; \}/);
    assert.match(panel, /Save and turn off/);
    const service = read("services/schedulerSettingsService.js");
    assert.match(service, /error\.code === "22023" && typeof error\.details === "string"/, "the field comes from DETAIL");
    assert.match(service, /action: "probe_calendars"/);
  });
});
