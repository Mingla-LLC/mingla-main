// Issue #4931 — staff notices in Admin: the Texts inbox, alerts on this computer, and the words of
// the new notices. Everything is behind a switch that starts off.
//
// FAILS ON REVERT: without the wording a "Text from Ada" notice reads "A teammate mentioned you";
// without the first-look rule every waiting notice alerts the moment Admin opens.
//
// Run: node --test src/__tests__/issue4931_staff_moments.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MESSAGES_TABS, notificationGroups, rowTarget, visibleTabs } from "../lib/messagesModel.js";
import { alertable, askDesktopAlerts, claimNews, desktopChoice, desktopNews, desktopState, oneAlert, playAlertSound, saveDesktopChoice } from "../lib/desktopAlerts.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const notice = (id, extra = {}) => ({ id, kind: "mention", source_kind: "ops_activity", event_kind: "alert", created_at: "2026-12-23T10:00:00Z", read_at: null,
  body_excerpt: "Text from Ada: Is it on: tonight?", deep_link: "https://admin.usemingla.com/#/messages?tab=texts", ...extra });

describe("#4931 words", () => {
  it("a staff notice shows its own title and opens its own page", () => {
    const row = notificationGroups({ mentions: [notice("n1")] })[0].rows[0];
    assert.deepEqual([row.title, row.detail], ["Text from Ada", "Is it on: tonight?"]);
    assert.deepEqual(rowTarget(row), { hash: "#/messages?tab=texts" });
  });
  it("two notices about different things stay two rows", () => {
    assert.equal(notificationGroups({ mentions: [notice("n1"), notice("n2")] })[0].rows.length, 2);
  });
  it("a card message says who wrote; a real tag still says mentioned", () => {
    const base = { kind: "mention", source_kind: "work_card", action: "note", actor_name: "Tao", card_id: "c1", created_at: "2026-12-23T10:00:00Z", body_excerpt: "Hi" };
    const title = (event_kind) => notificationGroups({ mentions: [{ ...base, id: event_kind, event_kind }] })[0].rows[0].title;
    assert.equal(title("edit"), "Tao wrote on a card");
    assert.equal(title("mention"), "Tao mentioned you");
  });
});

describe("#4931 Texts", () => {
  it("the tab is there only once it is on for this person", () => {
    assert.ok(!visibleTabs([]).some((t) => t.id === "texts") && !visibleTabs(undefined).some((t) => t.id === "texts"));
    assert.equal(visibleTabs([]).length, MESSAGES_TABS.length - 1);
    assert.ok(visibleTabs(["staff_text_replies"]).some((t) => t.id === "texts"));
    assert.match(read("pages/MessagesPage.jsx"), /id !== "texts" \|\| texts\.live/);
  });
  it("nothing is read while it is off, and nothing can be sent from it", () => {
    assert.match(read("hooks/useStaffMoments.js"), /key: "text-replies", intervalMs, enabled: live/);
    assert.doesNotMatch(read("components/messages/TextsInbox.jsx"), /<textarea|<form|send\(/i);
  });
});

describe("#4931 alerts on this computer", () => {
  const api = (permission, answer = permission) => ({ permission, asked: 0, requestPermission() { this.asked += 1; this.permission = answer; return Promise.resolve(answer); } });
  it("asks once, on the click, and remembers per person", async () => {
    const storage = memory(); const a = api("default", "granted");
    assert.equal(desktopState("u1", { api: a, storage }), "off");
    assert.equal(a.asked, 0);
    assert.equal(await askDesktopAlerts("u1", { api: a, storage }), "on");
    assert.equal(desktopState("u2", { api: a, storage }), "off");
    saveDesktopChoice("u1", "off", storage);
    assert.equal(desktopState("u1", { api: a, storage }), "off");
    assert.equal(await askDesktopAlerts("u1", { api: a, storage }), "on");
    assert.equal(a.asked, 1);
  });
  it("a no is respected; an old browser is fine", async () => {
    const storage = memory();
    assert.equal(await askDesktopAlerts("u1", { api: api("default", "denied"), storage }), "blocked");
    assert.equal(desktopChoice("u1", storage), null);
    assert.equal(desktopState("u1", { api: undefined, storage }), "unsupported");
    assert.equal(playAlertSound(class { constructor() { throw new Error("no sound"); } }), false);
  });
  it("only the click handler asks the browser", () => {
    const row = read("components/messages/DesktopAlertsRow.jsx");
    assert.equal(row.split("askDesktopAlerts(").length, 2);
    assert.match(row, /onClick=\{turnOn\}/);
    assert.doesNotMatch(read("hooks/useStaffMoments.js"), /requestPermission|askDesktopAlerts/);
  });
  it("what was waiting when Admin opened never alerts; what comes after does, once", () => {
    const badge = { messages: 2 };
    const a = desktopNews(null, { inbox: { mentions: [notice("n1")] }, badge });
    assert.deepEqual(a.news, []);
    const b = desktopNews(a.next, { inbox: { mentions: [notice("n2"), notice("n1")] }, badge: { messages: 3 } });
    assert.deepEqual(b.news.map((n) => n.title), ["Text from Ada", "New team message"]);
    assert.deepEqual(desktopNews(b.next, { inbox: { mentions: [notice("n2"), notice("n1")] }, badge: { messages: 3 } }).news, []);
  });
  it("numbers that arrive before the list do not make the list look new", () => {
    const a = desktopNews(null, { inbox: null, badge: { messages: 0 } });
    assert.deepEqual(desktopNews(a.next, { inbox: { mentions: [notice("n1")] }, badge: { messages: 0 } }).news, []);
  });
  it("read notices and plain card changes never alert", () => {
    const status = { id: "s", kind: "work_update", source_kind: "work_card", event_kind: "status", card_id: "c1", read_at: null };
    assert.deepEqual(alertable({ inbox: { mentions: [notice("n1", { read_at: "2026-12-23T10:01:00Z" }), status] } }), []);
  });
  it("two tabs: one alerts; many at once: one alert", () => {
    const storage = memory(); const news = [{ key: "m-1", title: "A" }, { key: "m-2", title: "B" }];
    assert.equal(claimNews("u1", news, storage).length, 2);
    assert.equal(claimNews("u1", news, storage).length, 0);
    assert.equal(oneAlert(news).title, "2 new in Mingla Admin");
    assert.equal(oneAlert([]), null);
  });
  it("a hidden tab reads only for someone who turned this on", () => {
    assert.match(read("hooks/useStaffMoments.js"), /const on = live && state === "on";/);
    assert.match(read("hooks/useStaffMoments.js"), /if \(!on\) return undefined;\s+const poller = createPoller/);
  });
});
