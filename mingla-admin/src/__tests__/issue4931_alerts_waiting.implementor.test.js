// MINGLA-INVARIANT: I-4931-WAITING-IS-NOT-FAILED | issue #4931 | Alerts waiting for their settings are said to wait and go out by themselves, never that they did not go out, and offer nothing to press.
//
// Issue #4931 — the "alerts are waiting" item (settings_unread) in Needs
// attention on the Push page and on the Dashboard.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attentionItems } from "../lib/pushPage.js";
import { needsYouToday } from "../lib/dashboardToday.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const NOW = "2026-12-25T15:00:00Z";
const waiting = (count, at = "2026-12-25T14:12:00Z") => ({
  kind: "waiting", id: "alert_settings", problem: "settings_unread", count, detail: null, at, campaign_id: null,
  title: `${count === 1 ? "1 alert is" : `${count} alerts are`} waiting because alert settings cannot be read`,
});
const failed = { kind: "push", id: "p1", title: "Payouts", problem: "failed", detail: "x", at: NOW, campaign_id: null };
const ready = (attention) => needsYouToday({ pushes: { status: "ready", data: { attention } } }).filter((i) => i.area === "community");

describe("alerts that wait for their settings", () => {
  it("one alert, word for word", () => {
    const [item] = attentionItems({ attention: [waiting(1)] }, null, NOW);
    assert.equal(item.words, "1 alert is waiting because alert settings cannot be read");
    assert.equal(item.note, "Since 3:12 PM. It goes out by itself once the settings can be read. Emails and texts are not held. If its moment passes first, as with “Starts in 2 hours”, it is dropped.");
  });
  it("thirty alerts, word for word, first in the list, with the day once it isn't today", () => {
    const items = attentionItems({ attention: [waiting(30), failed] }, null, NOW);
    assert.equal(items[0].words, "30 alerts are waiting because alert settings cannot be read");
    assert.equal(items[0].note, "Since 3:12 PM. They go out by themselves once the settings can be read. Emails and texts are not held. Any whose moment passes first, as with “Starts in 2 hours”, are dropped.");
    assert.equal(items[1].note, undefined);
    assert.match(attentionItems({ attention: [waiting(30, "2026-12-24T14:12:00Z")] }, null, NOW)[0].note, /^Since 24 Dec, 3:12 PM\. /);
  });
  it("while emails and texts wait too, it says the same without the line that they are not held", () => {
    const words = (count, emails_held) => attentionItems({ attention: [{ ...waiting(count), emails_held }] }, null, NOW)[0];
    for (const n of [1, 30]) {
      assert.equal(words(n, true).words, words(n, false).words);
      assert.equal(words(n, true).note, words(n, false).note.replace("Emails and texts are not held. ", ""));
      assert.doesNotMatch(words(n, true).note, /Emails and texts/);
    }
  });
  it("never says it did not go out, and never shows a code", () => {
    for (const n of [1, 30]) {
      const [item] = attentionItems({ attention: [waiting(n)] }, null, NOW);
      const [today] = ready([waiting(n)]);
      for (const text of [item.words, item.note, today.title, today.detail]) assert.doesNotMatch(text, /did not go out|settings_unread|alert_settings|waiting_for_settings|send it again/i);
    }
  });
  it("on the Dashboard it is its own first line with nothing to open, and hides no failed push", () => {
    const items = ready([waiting(30), failed]);
    assert.deepEqual(items.map((i) => [i.id, i.title, i.href]), [
      ["alerts-waiting", "30 alerts are waiting because alert settings cannot be read", undefined],
      ["push-attention", "“Payouts” did not go out", "#/push"],
    ]);
    assert.doesNotMatch(items[1].detail, /more push/);
  });
  it("gone: no line anywhere, an open list closes, and the page reads again while any wait", () => {
    assert.equal(ready([waiting(1)]).length, 1);
    assert.deepEqual(ready([]), []);
    assert.deepEqual(attentionItems({ attention: [] }, null, NOW), []);
    const page = read("pages/communications/PushPage.jsx");
    assert.match(page, /<Modal open=\{listing && items\.length > 0\}/);
    assert.match(page, /if \(!sending && !waiting\) return undefined;/);
  });
  it("the Push page gives it no button: alone it opens the list, and in the list it has no Look", () => {
    const page = read("pages/communications/PushPage.jsx");
    assert.match(page, /items\.length === 1 && !items\[0\]\.note \? look\(items\[0\]\) : setListing\(true\)/);
    assert.match(page, /\{item\.note \? null : <Button[^\n]*Look at/);
  });
});
