// Issue #4820 — the Calendar call panel's "Invited at booking" (guests
// addendum §6 admin test, SC-13).
//
//   T1  no guests: no section.
//   T2  a Leads viewer: each address, in order (from admin_book_call_guests).
//   T3  no Leads access (42501): the count only, with the design's words.
//   T4  loading and a load error with Try again; the section sits between
//       Reach them and About them; the addresses are read only when there are
//       guests.
//
// FAILS-ON-REVERT: without #4820 callGuestsView does not exist and the panel
// has no "Invited at booking".
//
// Run: node --test src/__tests__/issue4820_call_guests.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callGuestsView, guestCountLine } from "../lib/calendarCalls.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("#4820 call panel guests", () => {
  it("T1 no guests: not shown", () => {
    assert.equal(callGuestsView(0, { status: "ready", data: [] }).show, false);
    assert.equal(callGuestsView(undefined, null).show, false);
  });
  it("T2 a Leads viewer sees each address in order", () => {
    const v = callGuestsView(2, { status: "ready", data: ["tolu@lanternroom.co", "femi@lanternroom.co"] });
    assert.deepEqual([v.show, v.state, v.guests], [true, "ready", ["tolu@lanternroom.co", "femi@lanternroom.co"]]);
  });
  it("T3 no Leads access: the count only", () => {
    const v = callGuestsView(2, { status: "error", error: { code: "42501", message: "not_authorized" } });
    assert.equal(v.state, "count_only");
    assert.equal(v.countLine, "2 guests invited. Their emails are for teammates who can see Leads.");
    assert.equal(guestCountLine(1), "1 guest invited. Their emails are for teammates who can see Leads.");
  });
  it("T4 loading, error with Try again; placement; read only when there are guests", () => {
    assert.equal(callGuestsView(1, { status: "loading" }).state, "loading");
    assert.equal(callGuestsView(1, { status: "error", error: { message: "fetch failed" } }).state, "error");
    const page = read("pages/ContentCalendarPage.jsx");
    const reach = page.indexOf("{/* 3. Reach them */}");
    const guests = page.indexOf("Invited at booking");
    const about = page.indexOf("{/* 4. About them (the booking) */}");
    assert.ok(reach > 0 && reach < guests && guests < about, "between Reach them and About them");
    assert.match(page, /guestCount > 0 && callId \? getCallGuests\(callId\) : Promise\.resolve\(\[\]\)/);
    assert.match(page, /Couldn’t load the guests\./);
    assert.match(page, /aria-label=\{`Copy guest \$\{i \+ 1\}’s email`\}/);
    assert.match(page, /Changes made in Google Calendar after booking don’t show here\./);
    assert.match(page, /<PanelSkeleton label="Loading the guests" \/>/);
    assert.match(read("services/leadsService.js"), /rpc\("admin_book_call_guests", \{ p_booking_id: bookingId \}\)/);
  });
});
