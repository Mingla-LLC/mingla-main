// MINGLA-INVARIANT: I-4677-POLISH-ADMIN | issue #4677 | Admin's request panel opens a long thread at the newest message and follows new ones only near the end, a request's label never repeats its title, a team line names its sender ("You" only for the viewer's own), a title ending in terminal punctuation gets no extra stop, the Title field has one accessible name, and the list order ties break on the conversation id (P-1 to P-8 here).
//
// Issue #4677, Seth's 8 walkthrough polish items, Admin side.
// FAILS-ON-REVERT: each describe goes red when its item is undone.
// Run: node --test src/__tests__/issue4677_walkthrough_polish.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isNearBottom, lastLine, requestWho, teamSenderLabel, threadScrollAction, titleLead, titleLeadsLine } from "../lib/supportRequests.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
const panel = read("components/ops/SupportPanel.jsx");
const sql = fs.readFileSync(path.resolve(SRC, "../../supabase/migrations/20281223014677_issue_4677_support_requests_in_work.sql"), "utf8");

describe("P-1 a long thread opens at the newest message", () => {
  it("opens with a jump, follows only near the end or for my own message", () => {
    assert.equal(threadScrollAction({ previousCount: null, count: 30, nearBottom: true, newestIsMine: false }), "jump");
    assert.equal(threadScrollAction({ previousCount: null, count: 0, nearBottom: true, newestIsMine: false }), "none");
    assert.equal(threadScrollAction({ previousCount: 30, count: 31, nearBottom: true, newestIsMine: false }), "scroll");
    assert.equal(threadScrollAction({ previousCount: 30, count: 31, nearBottom: false, newestIsMine: false }), "stay");
    assert.equal(threadScrollAction({ previousCount: 30, count: 31, nearBottom: false, newestIsMine: true }), "scroll");
    assert.equal(threadScrollAction({ previousCount: 30, count: 30, nearBottom: true, newestIsMine: false }), "none");
  });
  it("near the bottom is within 80px", () => {
    assert.equal(isNearBottom({ scrollTop: 920, clientHeight: 400, scrollHeight: 1400 }), true);
    assert.equal(isNearBottom({ scrollTop: 0, clientHeight: 400, scrollHeight: 1400 }), false);
  });
  it("the thread scrolls the panel's own scroll box, not a bare scrollIntoView", () => {
    assert.match(panel, /closest\?\.\("\[data-request-scroll\]"\)/);
    assert.match(panel, /box\.scrollTop = box\.scrollHeight/);
    assert.equal(/bottomRef\.current\?\.scrollIntoView/.test(panel), false);
  });
});

describe("P-2 the panel does not shift while the Owners picker is open", () => {
  it("the scroll box reserves its scrollbar and never scrolls sideways", () => {
    assert.match(panel, /data-request-scroll="" className="[^"]*overflow-x-hidden \[scrollbar-gutter:stable\]"/);
  });
});

describe("P-3 an app error with no brand has a sensible label", () => {
  it("reads Host app, and the title leads the line instead of repeating", () => {
    const row = { source: "app", title: "From the app: Event dates couldn't load" };
    assert.equal(requestWho(row), "Host app");
    assert.equal(titleLeadsLine(row), true);
    assert.equal(requestWho({ ...row, brand_name: "Harmattan Club" }), "Harmattan Club");
    assert.equal(requestWho({ source: "host", host_name: "Bisi", brand_name: "Lantern Room" }), "Bisi · Lantern Room");
  });
});

describe("P-4 the Title field is named once", () => {
  it("one label tied by htmlFor, no aria-label or aria-labelledby twin", () => {
    const form = read("components/ops/TicketForm.jsx");
    assert.match(form, /<label id="new-ticket-title-label" htmlFor="new-ticket-title"/);
    const textarea = form.slice(form.indexOf('id="new-ticket-title"'), form.indexOf("/>", form.indexOf('id="new-ticket-title"')));
    assert.equal(/aria-label/.test(textarea), false);
  });
});

describe("P-5 a team line names its sender", () => {
  it("You only for the viewer's own message", () => {
    assert.equal(lastLine({ last_message: { kind: "team", mine: true, text: "On it." } }), "You: On it.");
    assert.equal(lastLine({ last_message: { kind: "team", mine: false, sender_name: "Taofeek Bello", text: "On it." } }), "Taofeek: On it.");
    assert.equal(lastLine({ last_message: { kind: "team", text: "On it." } }), "A teammate: On it.");
    assert.equal(teamSenderLabel({ sender_name: "a@b.co" }), "A teammate");
    assert.equal(lastLine({ last_message: { kind: "host", text: "Hello" } }), "Hello");
  });
  it("the server says who sent it and whether it is the reader's", () => {
    assert.match(sql, /'sender_name', CASE WHEN q\.last_kind = 'team' THEN public\.issue_4677_staff_name\(q\.last_sender\) END/);
    assert.match(sql, /'mine', COALESCE\(q\.last_kind = 'team' AND q\.last_sender = auth\.uid\(\), false\)/);
  });
});

describe("P-7 a title ending in terminal punctuation gets no extra stop", () => {
  it("joins with one space", () => {
    assert.equal(titleLead("Refund is late:"), "Refund is late: ");
    assert.equal(titleLead("Refund is late."), "Refund is late. ");
    assert.equal(titleLead("Why?"), "Why? ");
    assert.equal(titleLead("Dates;"), "Dates; ");
    assert.equal(titleLead("My export is empty"), "My export is empty. ");
    assert.equal(titleLead(""), "");
  });
});

describe("P-8 same-instant requests sort the same in Admin and the Host inbox", () => {
  it("the server list ties break on the conversation id, then the number, in both ORDER BYs", () => {
    assert.equal((sql.match(/sort_at DESC NULLS LAST, (?:q|x)\.support_ticket_id DESC NULLS LAST, (?:q|x)\.number DESC/g) || []).length, 2);
  });
});
