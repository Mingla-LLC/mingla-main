// MINGLA-INVARIANT: I-4677-WORK-UNCHANGED-WITH-SUPPORT-CLOSED | issue #4677 | with the Support panel closed the Work header, its filters (Type, Linked to, Show, search) and every card create path are exactly what they were; the Support toggle and the Request menu item are the only additions.
// MINGLA-INVARIANT: I-4677-CLOSE-NEVER-TELLS-BY-ITSELF | issue #4677 | closing a request from the Support panel sends the host nothing unless the person presses Send and close with the reply they edited.
//
// Issue #4677 (part E, Admin) — Support lives in Work, roles live in Company.
//
//   R-1  the pure request model (lib/supportRequests.js): the address, the
//        filters, the row words, the close draft and proof, Message a host
//   R-2  the support role picker (lib/supportRoles.js): None, Support agent,
//        Support lead over the existing issue_3988 values
//   R-3  REGRESSION GUARD: the Work header keeps its four tabs, filters,
//        Show subtasks / Copy standup and "+ New"; Card is unchanged; the
//        filters give the same cards whether or not the panel is open
//   R-4  the panel's writes go through the existing rails; Close never sends
//        by itself
//   R-5  the retired Support page, desk, modal and People and roles are gone,
//        their addresses land in Work or Team and roles, and Team and roles
//        sets support roles
//
// Run: node --test src/__tests__/issue4677_support_in_work.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  REQUEST_FILTERS,
  REQUEST_KINDS,
  ageWords,
  closeAnswerWords,
  closeProof,
  closeReplyDraft,
  filterChipLabel,
  firstName,
  hostRequestPayload,
  hostRequestProblems,
  lastLine,
  openCount,
  reachesHost,
  requestWho,
  sourceTag,
  supportPanelFromParams,
  waitingLabel,
} from "../lib/supportRequests.js";
import { SUPPORT_CHOICES, supportChoiceOf, supportColumnLabel, supportEditable, supportRowsByEmail, supportSaveError, supportSavedWords } from "../lib/supportRoles.js";
import { WORK_LINKED, WORK_SHOW, WORK_TYPE, parseWorkView, workFilter } from "../lib/workViews.js";
import { NAV_ITEMS } from "../lib/constants.js";
import { redirectHash } from "../lib/adminRoutes.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(SRC, rel));
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("R-1 the request model", () => {
  it("reads the panel from the address; anything odd keeps it closed or on Open", () => {
    const p = (q) => supportPanelFromParams(new URLSearchParams(q));
    assert.deepEqual(p(""), { open: false, filter: "open", requestId: null });
    assert.deepEqual(p("support=open"), { open: true, filter: "open", requestId: null });
    assert.deepEqual(p("support=app"), { open: true, filter: "app", requestId: null });
    assert.deepEqual(p("support=1"), { open: true, filter: "open", requestId: null });
    assert.deepEqual(p("support=__proto__"), { open: true, filter: "open", requestId: null });
    assert.deepEqual(p(`support=us&req=${ID.toUpperCase()}`), { open: true, filter: "us", requestId: ID });
    assert.deepEqual(p("support=open&req=not-a-uuid"), { open: true, filter: "open", requestId: null });
    assert.deepEqual(supportPanelFromParams(null), { open: false, filter: "open", requestId: null });
  });
  it("has the five filters in the approved order", () => {
    assert.deepEqual(REQUEST_FILTERS.map((f) => f.label), ["Open", "Waiting on us", "Mine", "From the app", "Closed"]);
    assert.equal(filterChipLabel("open", { open: 3 }), "Open 3");
    assert.equal(filterChipLabel("app", { app: 2 }), "From the app");
    assert.equal(filterChipLabel("open", null), "Open");
  });
  it("says who is waiting, where a request came from and who it is about", () => {
    assert.equal(waitingLabel({ waiting: "us" }), "Waiting on us");
    assert.equal(waitingLabel({ waiting: "host" }), "Waiting on host");
    assert.equal(waitingLabel({ status: "done", waiting: "us" }), "Closed");
    assert.deepEqual(sourceTag({ source: "app", seen_count: 14 }), { kind: "app", text: "From the app · seen 14 times" });
    assert.deepEqual(sourceTag({ source: "app", seen_count: 1 }), { kind: "app", text: "From the app · seen 1 time" });
    // #4677 walkthrough: a host's own request has no origin tag ("Waiting on us" already says it).
    assert.equal(sourceTag({ source: "host" }), null);
    assert.deepEqual(sourceTag({ source: "internal" }), { kind: "internal", text: "Internal only" });
    assert.equal(requestWho({ host_name: "Bisi Martins", brand_name: "Harmattan Club" }), "Bisi Martins · Harmattan Club");
    assert.equal(requestWho({ source: "internal", title: "x" }), "Internal");
    assert.equal(requestWho({ source: "app", title: "From the app: x" }), "Host app"); // [TEST-MOD #4677 polish] no brand: Host app
  });
  it("words the last message and the age", () => {
    assert.equal(lastLine({ last_message: { kind: "note", text: "Bank  confirmed\nthe check" } }), "Note: Bank confirmed the check");
    assert.equal(lastLine({ last_message: { kind: "team", mine: true, text: "We asked the bank." } }), "You: We asked the bank."); // [TEST-MOD #4677 polish] "You" only for the viewer's own
    assert.equal(lastLine({ last_message: { kind: "host", text: "Still pending." } }), "Still pending.");
    assert.equal(lastLine({}), "");
    const now = Date.parse("2026-11-30T12:00:00Z");
    assert.equal(ageWords("2026-11-30T11:59:40Z", now), "now");
    assert.equal(ageWords("2026-11-30T11:48:00Z", now), "12m");
    assert.equal(ageWords("2026-11-30T06:00:00Z", now), "6h");
    assert.equal(ageWords("2026-11-28T12:00:00Z", now), "2d");
    assert.equal(ageWords("garbage", now), "");
  });
  it("Close drafts a reply for a host request only, and its proof and answer are plain", () => {
    assert.equal(reachesHost({ source: "host", support_ticket_id: ID }), true);
    assert.equal(reachesHost({ source: "internal", support_ticket_id: ID }), false);
    assert.equal(reachesHost({ source: "app" }), false);
    assert.equal(firstName("Bisi Martins"), "Bisi");
    assert.equal(closeReplyDraft({ host_name: "Bisi Martins" }), "Hi Bisi, this is sorted now. Thanks for telling us.");
    assert.equal(closeReplyDraft({}), "Hi, this is sorted now. Thanks for telling us.");
    assert.equal(closeProof(true)[0].kind, "text");
    assert.match(closeProof(false)[0].text, /nobody outside the team was told/);
    assert.equal(closeAnswerWords({ card: { status: "done" } }, true), "Closed and sent.");
    assert.equal(closeAnswerWords({ card: { status: "done" } }, false), "Closed.");
    assert.match(closeAnswerWords({ card: { status: "doing" } }, false), /watcher to confirm/);
    assert.equal(openCount({ counts: { open: 4 } }), 4);
    assert.equal(openCount({ counts: { open: "NaN" } }), 0);
    assert.equal(openCount(null), 0);
  });
  it("New request: two kinds of one object, and Message a host checks what the server will", () => {
    assert.deepEqual(REQUEST_KINDS.map((k) => k.title), ["Message a host", "Internal only"]);
    const form = { host: { id: ID }, brand: null, title: "  Payout account missing ", message: " Hi Tolu ", owners: ["k@x.test"], watchers: ["t@x.test"], productArea: "Payouts" };
    assert.deepEqual(hostRequestProblems(form), {});
    assert.deepEqual(hostRequestPayload(form), { title: "Payout account missing", message: "Hi Tolu", user_id: ID, owners: ["k@x.test"], watchers: ["t@x.test"], product_area: "Payouts" });
    const bad = hostRequestProblems({ title: "x", message: "", owners: [], watchers: [] });
    assert.deepEqual(Object.keys(bad).sort(), ["host", "message", "owners", "title", "watchers"]);
    assert.equal(hostRequestProblems({ ...form, message: "a".repeat(8001) }).message, "Keep the message to 8,000 characters.");
    assert.deepEqual(Object.keys(hostRequestPayload({ ...form, host: null, brand: { id: ID }, productArea: " " })).sort(), ["brand_id", "message", "owners", "title", "watchers"]);
  });
});

describe("R-2 support roles in Team and roles", () => {
  it("offers None, Support agent and Support lead over the issue_3988 values", () => {
    assert.deepEqual(SUPPORT_CHOICES.map((c) => [c.value, c.label]), [["off", "None"], ["teammate", "Support agent"], ["lead", "Support lead"]]);
    assert.equal(supportChoiceOf({ role: "lead" }), "lead");
    assert.equal(supportChoiceOf({ role: "teammate" }), "teammate");
    assert.equal(supportChoiceOf({ role: "included_rota" }), "teammate");
    assert.equal(supportChoiceOf({ role: "included" }), "off");
    assert.equal(supportChoiceOf(null), "off");
    assert.equal(supportColumnLabel({ role: "teammate" }), "Support agent");
    assert.equal(supportColumnLabel({ role: "off" }), "No support role");
    assert.equal(supportColumnLabel(null), null);
  });
  it("keys rows by email, edits only signed-in active teammates, and words refusals", () => {
    assert.deepEqual(Object.keys(supportRowsByEmail([{ email: " A@X.test " }, { email: "" }, null])), ["a@x.test"]);
    assert.equal(supportEditable({ user_id: ID, team_status: "active", has_signed_in: true }), true);
    assert.equal(supportEditable({ user_id: ID, team_status: "invited" }), false);
    assert.equal(supportEditable({ user_id: null, team_status: "active" }), false);
    assert.match(supportSaveError({ message: "not_on_team" }), /once they accept/);
    assert.match(supportSaveError({ message: "not_authorized" }), /owners and admins/);
    assert.equal(supportSavedWords("a@x.test", "lead"), "a@x.test is a Support lead now.");
    assert.equal(supportSavedWords("a@x.test", "off"), "a@x.test has no support role now.");
  });
});

describe("R-3 REGRESSION GUARD: Work is unchanged with the Support panel closed", () => {
  const header = read("components/ops/WorkHeader.jsx");
  const page = read("pages/WorkBoardPage.jsx");
  it("the header keeps the four tabs, every filter, Show subtasks, Copy standup and + New", () => {
    for (const name of ["owner", "show", "linked", "type"]) assert.match(header, new RegExp(`<FilterChip name="${name}"`), name);
    assert.match(header, /data-show-subtasks=""/);
    assert.match(header, /aria-label="Copy standup"/);
    assert.match(header, /data-new-card=""/);
    assert.deepEqual(WORK_TYPE.map((t) => t.value), ["", "tickets", "cards", "engineering", "all"]); // #4847 S5.2: Ops by default
    assert.deepEqual(WORK_LINKED.map((t) => t.value), ["", "host", "creator", "calendar", "support"]);
    // #4847 S15: Show gains Up for grabs (the eighth option).
    assert.equal(WORK_SHOW.length, 8);
  });
  it("+ New offers Card (unchanged) and Request (it was Ticket); the toggle is the only other addition", () => {
    const items = [...header.matchAll(/<MenuItem onClick=\{\(\) => \{ (on\w+)\(\); close\(\); \}\}>(\w+)<\/MenuItem>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(items, [["onNewCard", "Card"], ["onNewTicket", "Request"]]);
    assert.match(header, /\{onSupport && \(/);
    assert.match(page, /onNewCard=\{\(\) => go\(\{ add: true \}\)\}/);
    // Card still opens today's form and still lands in the column it was added from.
    assert.match(page, /<WorkAddForm\s+key="add"/);
    assert.match(page, /if \(to && card && card\.status_id !== to\.id\) onMoveCard\(card, to\);/);
  });
  it("the filters never read the panel's address", () => {
    assert.match(page, /const filters = \{ owner: ownerFilter, show: view\.show, linked: view\.linked, type: view\.type, q: view\.q, me: people\.me, today, reasonsOf: cardReasons, isAdmin \};/);
    const base = parseWorkView("view=board&type=tickets&linked=support&show=watch&q=payout");
    const withPanel = parseWorkView(`view=board&type=tickets&linked=support&show=watch&q=payout&support=app&req=${ID}`);
    assert.deepEqual(withPanel, base);
  });
  it("Type, Linked to, Show and search give the same cards, app requests included", () => {
    const ME = "me@x.test";
    const cards = [
      { id: "1", number: 1, title: "Post the launch video", kind: "task", owners: [{ email: ME }], watchers: [], links: [] },
      { id: "2", number: 2, title: "Host request from Harmattan Club (Conversation 9)", kind: "ticket", ticket: { type: "question", created_from: "conversation" }, owners: [], watchers: [{ email: ME }], links: [{ kind: "support_conversation", id: "s1" }] },
      { id: "3", number: 3, title: "From the app: tos not accepted on Edit Event", kind: "ticket", ticket: { type: "bug", created_from: "app_error", app_error: { seen_count: 14 } }, owners: [], watchers: [], links: [{ kind: "brand", id: "b1" }] },
      { id: "4", number: 4, title: "Confirm new demo", kind: "task", auto_kind: "demo_booked", owners: [], watchers: [], links: [] },
    ];
    const ids = (f) => workFilter(cards, { me: ME, today: "2026-11-30", ...f }).map((c) => c.id);
    assert.deepEqual(ids({ type: "tickets" }), ["2", "3"]);
    assert.deepEqual(ids({ type: "cards" }), ["1", "4"]);
    assert.deepEqual(ids({ linked: "support" }), ["2"]);
    assert.deepEqual(ids({ show: "watch" }), ["2"]);
    assert.deepEqual(ids({ show: "demo_calls" }), ["4"]);
    assert.deepEqual(ids({ q: "edit event" }), ["3"]);
    assert.deepEqual(ids({}), ["1", "2", "3", "4"]);
  });
});

describe("R-4 the panel's writes, and Close", () => {
  const panel = read("components/ops/SupportPanel.jsx");
  it("replies and notes go through support-send; card changes through the ops_work_* functions", () => {
    assert.match(panel, /<SupportComposer key=\{ticket\.id\}/);
    assert.match(panel, /ops\.moveWork\(card\.id, to\.id, card\.revision\)/);
    assert.match(panel, /ops\.updateWork\(card\.id, \{ \[role\]: next \}, card\.revision, requestKey\(`web_req_\$\{role\}`\)\)/);
    assert.match(panel, /ops\.closeWork\(card\.id, closeProof\(told\),/);
    assert.match(panel, /ops\.reopenWork\(card\.id, null, card\.revision\)/);
    assert.doesNotMatch(panel, /\.from\("[a-z_]+"\)\s*\.(insert|update|upsert|delete)/);
  });
  it("Close sends the host nothing unless Send and close is pressed with the edited reply", () => {
    const sends = panel.match(/sendSupportMessage\(/g) || [];
    assert.equal(sends.length, 1, "one send, in finishClose");
    const finish = panel.slice(panel.indexOf("const finishClose = async (told) =>"), panel.indexOf("const reopen ="));
    assert.ok(finish.indexOf("if (told) {") < finish.indexOf("sendSupportMessage("), "the send sits behind told");
    assert.match(finish, /content: tell \}/);
    assert.match(panel, /onClick=\{\(\) => finishClose\(true\)\}>Send and close</);
    assert.match(panel, /onClick=\{\(\) => finishClose\(false\)\}>Close without telling</);
    assert.match(panel, /Nothing is sent unless you press Send and close\./);
  });
  it("New request makes the conversation and the card in one server call", () => {
    const form = read("components/ops/RequestForm.jsx");
    assert.match(form, /ops\.createRequest\(payload, keyRef\.current\.key\)/);
    assert.match(read("services/opsService.js"), /supabase\.rpc\("issue_4677_request_create", \{ p_request: request, p_request_key: requestKey \}\)/);
    assert.match(form, /<TicketForm key="internal"[^>]*heading=\{null\} submitLabel="Create request"/);
  });
});

describe("R-5 retired, redirected, and roles in one place", () => {
  it("the Support page, desk, New ticket modal and People and roles are gone", () => {
    for (const rel of ["pages/SupportPage.jsx", "pages/SupportDeskPage.jsx", "components/support/NewTicketModal.jsx", "components/community/TeamRolesPanel.jsx"]) {
      assert.equal(exists(rel), false, rel);
    }
    assert.equal(NAV_ITEMS.some((i) => i.id === "support"), false);
  });
  it("old addresses open the Support panel, a named conversation, or Team and roles", () => {
    assert.equal(redirectHash("#/support"), "#/work-board?support=open");
    assert.equal(redirectHash(`#/support?conversation=${ID}`), `#/work-board?support=open&conversation=${ID}`);
    assert.equal(redirectHash("#/support?tab=team"), "#/admin");
    assert.equal(redirectHash("#/support?tab=blog&post=x"), "#/blog?post=x");
    assert.equal(redirectHash("#/community-support?tab=support"), "#/work-board?support=open");
  });
  it("Team and roles shows a Support column and sets the role through issue_3988_set_permissions", () => {
    const admin = read("pages/AdminPage.jsx");
    assert.match(admin, /<th scope="col" className="px-3 py-2\.5">Support<\/th>/);
    assert.match(admin, /data-support-cell=""/);
    assert.match(admin, /<SupportPicker email=\{managed\.email\}/);
    assert.match(admin, /setPeoplePermissions\(\{ userId: row\.user_id, role: value \}\)/);
  });
});
