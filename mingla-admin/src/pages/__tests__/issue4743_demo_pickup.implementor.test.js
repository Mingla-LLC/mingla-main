// Issue #4743 — who takes a booked Host demo, on the admin Calendar.
//
//   DP-1  The call panel's view: a Host demo no one has needs someone; a
//         taken one names the person (never an address) and whether it is the
//         viewer; a cancelled or declined demo and a Creator or Local call
//         offer neither Pick up nor Hand to. assigned_at passes through as
//         the exact string the server sent (microseconds kept).
//   DP-2  Refusals: the server's own words for taken / changed_since / ...
//         are shown; anything else falls back to the screen's words.
//   DP-3  The service: pickUpDemo calls admin_demo_pick_up; handDemoTo sends
//         the teammate (null lets it go) and the assigned_at it read, untouched.
//         Every refusal text the migration raises is parsed the way the
//         service parses it and reaches the screen as written.
//   DP-4  The page: the panel shows Taking this call, Pick up only when no one
//         has it, Hand to (one person) for every live demo, says No change
//         when the call already sits with that person, and reloads the calls
//         after every attempt with a refetch the poll gate cannot skip (so a
//         refused one shows who has it now).
//
// FAILS-ON-REVERT: dropping demoTaker from callView fails DP-1; parsing
// assigned_at through new Date() fails DP-1 and DP-3; not reloading after a
// refusal fails DP-4.
//
// Run: node --test src/pages/__tests__/issue4743_demo_pickup.implementor.test.js
// (from mingla-admin). Hermetic: pure modules and source text only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callView, demoRefusalWords } from "../../lib/calendarCalls.js";
import { parseServerError } from "../../lib/crmModel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, rel), "utf8");
const STAMP = "2031-06-03T14:05:06.123456+00:00";
const base = { id: "11111111-1111-4111-8111-111111111111", audience: "host", name: "Tinoe's Yard", call_at: "2031-06-03T15:00:00Z", status: "booked" };

describe("#4743 DP-1 who takes the demo, in the panel's view", () => {
  it("a Host demo no one has needs someone", () => {
    const v = callView({ ...base }, "UTC");
    assert.equal(v.isDemo, true);
    assert.equal(v.needsSomeone, true);
    assert.equal(v.assignedName, null);
    assert.equal(v.assignedToMe, false);
    assert.equal(v.assignedAt, null);
  });
  it("a taken demo names the person, says if it is the viewer, and keeps the exact stamp", () => {
    const v = callView({ ...base, assigned_name: "  Kunle  ", assigned_to_me: true, assigned_at: STAMP }, "UTC");
    assert.equal(v.needsSomeone, false);
    assert.equal(v.assignedName, "Kunle");
    assert.equal(v.assignedToMe, true);
    assert.equal(v.assignedAt, STAMP);
    const other = callView({ ...base, assigned_name: "Ade", assigned_to_me: false, assigned_at: STAMP }, "UTC");
    assert.equal(other.assignedToMe, false);
  });
  it("assigned_to_me without a name is not the viewer's", () => {
    const v = callView({ ...base, assigned_to_me: true }, "UTC");
    assert.equal(v.assignedToMe, false);
    assert.equal(v.needsSomeone, true);
  });
  it("a moved demo still needs someone; a cancelled or declined one does not", () => {
    assert.equal(callView({ ...base, status: "moved" }, "UTC").needsSomeone, true);
    for (const status of ["cancelled", "declined"]) {
      const v = callView({ ...base, status }, "UTC");
      assert.equal(v.isDemo, false, status);
      assert.equal(v.needsSomeone, false, status);
    }
  });
  it("a Creator or Local call is not a demo, whatever the row carries", () => {
    for (const audience of ["creator", "local"]) {
      const v = callView({ ...base, audience, assigned_name: "Kunle", assigned_to_me: true }, "UTC");
      assert.equal(v.isDemo, false, audience);
      assert.equal(v.needsSomeone, false, audience);
      assert.equal(v.assignedName, null, audience);
      assert.equal(v.assignedToMe, false, audience);
    }
  });
});

describe("#4743 DP-2 refusals", () => {
  it("shows the server's words for a demo refusal", () => {
    assert.equal(demoRefusalWords({ token: "taken", message: "Ade is taking this call." }), "Ade is taking this call.");
    assert.equal(demoRefusalWords({ token: "changed_since", message: "Someone changed who takes this call. Reload and try again." }), "Someone changed who takes this call. Reload and try again.");
    assert.equal(demoRefusalWords({ token: "cannot_see_calls", message: "Ade cannot see booked calls in Admin. Ask the owner to give them access first." }), "Ade cannot see booked calls in Admin. Ask the owner to give them access first.");
  });
  it("anything else is worded by the screen", () => {
    assert.equal(demoRefusalWords({ token: "forbidden", message: "" }), null);
    assert.equal(demoRefusalWords({ token: "unknown", message: "Something odd" }), null);
    assert.equal(demoRefusalWords({ token: "taken", message: "taken" }), null);
    assert.equal(demoRefusalWords(null), null);
  });
});

describe("#4743 DP-3 the service", () => {
  const src = read("../../services/opsService.js");
  it("pickUpDemo calls admin_demo_pick_up with the call id", () => {
    assert.match(src, /export const pickUpDemo = \(callId\) => call\(\(\) => supabase\.rpc\("admin_demo_pick_up", \{ p_call_id: callId \}\)\)/);
  });
  it("handDemoTo sends the teammate (or null) and the stamp it read, untouched", () => {
    const line = src.slice(src.indexOf("export const handDemoTo"), src.indexOf("\n", src.indexOf("supabase.rpc(\"admin_demo_hand_to\"")));
    assert.match(line, /admin_demo_hand_to/);
    assert.match(line, /p_teammate: teammate \|\| null/);
    assert.match(line, /p_expected_assigned_at: expectedAssignedAt \|\| null/);
    assert.doesNotMatch(line, /new Date\(|toISOString/);
  });
});

describe("#4743 DP-4 the page", () => {
  const src = read("../ContentCalendarPage.jsx");
  const taker = src.slice(src.indexOf("function DemoTaker("), src.indexOf("function CallPanel("));
  it("the call panel shows who takes a live demo", () => {
    assert.match(src, /\{v\.isDemo && <DemoTaker key=\{v\.id\} v=\{v\} online=\{online\} people=\{people\} onChanged=\{onChanged\} \/>\}/);
    assert.match(taker, /Taking this call/);
    assert.match(taker, /Needs someone/);
    assert.match(taker, /\(you\)/);
  });
  it("Pick up shows only when no one has it; Hand to for every live demo; No one only when someone has it", () => {
    assert.match(taker, /\{v\.needsSomeone && <Button[^>]*data-demo-pick-up=""/);
    assert.match(taker, /\{!handing && <Button[^>]*data-demo-hand-open=""/);
    assert.match(taker, /\{!v\.needsSomeone && <Button[^>]*data-demo-let-go=""[^>]*onClick=\{\(\) => handTo\(null\)\}/);
    assert.match(taker, /ops\.handDemoTo\(v\.id, email, v\.assignedAt\)/);
    assert.match(taker, /ops\.pickUpDemo\(v\.id\)/);
  });
  it("every attempt reloads the calls, and a refusal shows the server's words", () => {
    assert.match(taker, /finally \{[\s\S]*?await onChanged\?\.\(\);[\s\S]*?\}/);
    assert.match(taker, /demoRefusalWords\(error\) \|\| opsErrorWords\(error\)/);
    // A plain refetch always runs (a quiet one can be skipped by the poll
    // gate) and keeps the month on screen while it loads.
    assert.match(src, /<CallPanel call=\{openCallRow\} zone=\{zone\}[^\n]*onChanged=\{\(\) => callsRead\.refetch\?\.\(\)\}/);
  });
  it("Hand to picks one person: a second pick replaces the first", () => {
    const field = taker.match(/<PeopleField id=\{`demo-hand-\$\{v\.id\}`\}[^\n]*\/>/)?.[0] || "";
    assert.match(field, /\bsingle\b/);
    assert.match(field, /onChange=\{setPick\}/);
    assert.doesNotMatch(field, /max=\{1\}/);
  });
  it("handing a call to the person who already has it says nothing changed", () => {
    assert.match(taker, /r\?\.unchanged \? "No change: that is who takes it already"/);
    assert.match(taker, /title: typeof title === "function" \? title\(result\) : title/);
  });
  it("offline or busy, the buttons are off", () => {
    for (const attr of ["data-demo-pick-up", "data-demo-hand-open", "data-demo-hand-save", "data-demo-let-go"]) {
      const tag = taker.slice(taker.indexOf(attr) - 400, taker.indexOf(attr) + 200);
      assert.match(tag, /disabled=\{!online \|\| !!busy/, attr);
    }
  });
});

describe("#4743 DP-2 the server's real refusal texts", () => {
  // Every refusal the pick-up and hand-to functions raise, read from the
  // migration itself, goes through the same parse the service uses and comes
  // back as the person-facing sentence (a % becomes a teammate's name).
  const sql = read("../../../../supabase/migrations/20290101134743_issue_4743_demo_cap_and_pickup.sql");
  const body = sql.slice(sql.indexOf("CREATE FUNCTION public.issue_4743_demo_people("), sql.indexOf("REVOKE ALL ON FUNCTION public.admin_demo_hand_to("));
  const raised = [...body.matchAll(/RAISE EXCEPTION '([a-z_]+): ([^']+)'/g)].map((m) => ({ token: m[1], text: m[2].replace(/%/g, "Kemi") }));
  it("finds the demo refusals in the migration", () => {
    assert.deepEqual([...new Set(raised.map((r) => r.token))].sort(), ["cannot_see_calls", "changed_since", "needs_a_person", "not_a_demo", "not_a_teammate", "not_active", "not_found", "taken", "too_many_people"]);
  });
  for (const r of raised) {
    it(`${r.token}: "${r.text}" reaches the screen as written`, () => {
      const parsed = parseServerError({ message: `${r.token}: ${r.text}`, code: "PT409" });
      assert.equal(parsed.token, r.token);
      assert.equal(demoRefusalWords(parsed), r.text);
    });
  }
});
