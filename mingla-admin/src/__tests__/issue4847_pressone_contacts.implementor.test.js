// Issue #4847 M50 — PressOne's saved contact names on Work › Calls › Needs linking. The pure helpers run
// here; the screen is pinned in source (CI has no browser); the database side is proven in SQL
// (issue_4847_pressone_contacts.implementor.pg17.test.sql) and the sync in Deno.
//
//   A  a new card from a call takes PressOne's saved name, else "Call <number>"
//   B  one new card takes every unlinked call with that number, and none on other numbers or cards
//   C  the row shows the saved name beside the number, and New card next to Link to a card
//
// Run: node --test src/__tests__/issue4847_pressone_contacts.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newCardNameForCall, sameNumberCalls } from "../lib/channelsModel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const view = fs.readFileSync(path.join(here, "../components/work/CallsView.jsx"), "utf8");

describe("#4847 M50 PressOne names on Needs linking", () => {
  it("A: the saved name, else the number", () => {
    assert.equal(newCardNameForCall({ saved_name: " Harmattan Club ", number: "+2348000000501" }), "Harmattan Club");
    assert.equal(newCardNameForCall({ saved_name: "", number: "+2348000000502" }), "Call +2348000000502");
    assert.equal(newCardNameForCall({}), "Call from an unknown number");
  });
  it("B: every unlinked call on that number, nothing else", () => {
    const calls = [
      { id: "1", number: "+2348000000501" },
      { id: "2", number: "+2348000000501", record_id: "r9" },
      { id: "3", number: "+2348000000599" },
      { id: "4", number: "+2348000000501" },
    ];
    assert.deepEqual(sameNumberCalls(calls, "+2348000000501").map((c) => c.id), ["1", "4"]);
    assert.deepEqual(sameNumberCalls(calls, ""), []);
    assert.deepEqual(sameNumberCalls(null, "+2348000000501"), []);
  });
  it("C: the row shows the saved name and offers New card", () => {
    assert.match(view, /c\.saved_name && <b data-saved-name="">\{c\.saved_name\} · <\/b>/);
    assert.match(view, /data-call-new-card=""/);
    assert.match(view, /crm\.createRecord\("hosts", \{ name: newCardNameForCall\(c\), identifiers: \[\{ kind: "phone", value: c\.number \}\] \}/);
    assert.match(view, /sameNumberCalls\(all\?\.items, c\.number\)/);
    assert.match(view, /crm\.linkCall\(x\.id, rec\.id\)/);
  });
});
