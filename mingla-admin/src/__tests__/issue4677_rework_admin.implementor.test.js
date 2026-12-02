// MINGLA-INVARIANT: I-4677-UNOWNED-REQUEST-VISIBLE | issue #4677 | an open conversation or app error the server could not give an owner is listed in the Support panel as an unowned row (never dropped, never a dead tap), and a request Mingla started is never tagged "Host wrote in".
// MINGLA-INVARIANT: I-4677-ONE-STATUS-VOCABULARY | issue #4677 | the request panel speaks Waiting on us / Waiting on host / Closed only (never a board column name such as To do): Waiting on us moves the card to its To do column, Waiting on host to In progress, Closed opens the close flow; Send keeps Waiting on us and "Send and wait for {first name}…" waits on the host (W-1..W-5 here; the server keeps column and conversation in step, T-SYNC in the #4677 SQL suite).
//
// Issue #4677 rework (tester verdict 7297558789, P2-2 and P3), Admin side:
//   U-1  unowned rows: isUnowned / requestRowKey, the panel draws them as a
//        plain list item with "No owner yet", never a button with no card
//   U-2  source "staff" (Message a host): "We wrote to the host", Close may
//        still tell the host
//   U-3  Send and close reloads the thread, so the closing message shows
//        without a reload
//   U-4  an unknown request id shows the error and no composer or Add note
//   U-5  the reply hint starts with a capital when there is no name
//   U-6  the app error box shows the server's plain labels, code as metadata
// Retest verdict 7299023605:
//   R-1  (P2-1) owners and watchers are the card's people fields: add and
//        remove, never one select that drops a co-owner; toast grammar
//   R-2  (P2-2) Default owners: admins only, through
//        issue_4677_default_owners_set; a warning when fewer than two resolve
//   R-3  (P3) the list re-reads when the panel opens; the X says Close
//        panel; the Title fields are labelled; links in a card's
//        conversation are links; New request is said once
// Seth's walkthrough corrections:
//   W-1  one status vocabulary: the Status picker offers Waiting on us /
//        Waiting on host / Closed, mapped to the board's To do / In progress
//        column; Closed opens the close flow; no "To do" in the panel
//   W-2  "Send and wait for {first name}…" opens the check-back dialog
//   W-3  (server, SQL suite T-TITLE-MSG) request titles from the host's
//        first message
//   W-4  no "Host wrote in" tag; origin cues only for app, staff, internal
//   W-5  "Other open requests from {brand}", open requests only
//
// Run: node --test src/__tests__/issue4677_rework_admin.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { UNOWNED_WORDS, closeReplyDraft, columnForStatus, defaultOwnersSavedWords, defaultOwnersWarning, isUnowned, otherRequestsLabel, ownersSavedWords, reachesHost, requestLinks, requestRowKey, requestStatusOptions, requestStatusValue, sourceTag, waitingLabel, watchersSavedWords } from "../lib/supportRequests.js";
import { replyPlaceholder, sendAndWaitLabel } from "../components/support/supportComposerModel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, "..", rel), "utf8");
const panel = read("components/ops/SupportPanel.jsx");

describe("#4677 rework U-1: unowned rows are listed, never dropped", () => {
  it("a row with no card is unowned and keyed by its conversation", () => {
    const row = { card_id: null, unowned: true, support_ticket_id: "11111111-1111-4111-8111-111111111111", source: "host" };
    assert.equal(isUnowned(row), true);
    assert.equal(requestRowKey(row), "conversation:11111111-1111-4111-8111-111111111111");
    assert.equal(isUnowned({ card_id: "22222222-2222-4222-8222-222222222222", unowned: false }), false);
    assert.equal(requestRowKey({ card_id: "22222222-2222-4222-8222-222222222222" }), "22222222-2222-4222-8222-222222222222");
    assert.match(requestRowKey({ card_id: null, unowned: true, source: "app", title: "A Host app screen showed an error", created_at: "2026-12-01T00:00:00Z" }), /^app:/);
  });
  it("the panel draws an unowned row as a list item with No owner yet, not a button", () => {
    assert.match(panel, /isUnowned\(r\) \? \(\s*<li key=\{requestRowKey\(r\)\} data-request-unowned=""/);
    assert.match(panel, /No owner yet<\/span>/);
    assert.match(panel, /\{UNOWNED_WORDS\}/);
    assert.match(UNOWNED_WORDS, /^No owner yet\. /);
  });
});

describe("#4677 rework U-2: a request Mingla started is not 'Host wrote in'", () => {
  it("source staff reads We wrote to the host, and Close may still tell the host", () => {
    assert.deepEqual(sourceTag({ source: "staff" }), { kind: "staff", text: "We wrote to the host" });
    assert.equal(sourceTag({ source: "host" }), null);
    assert.equal(reachesHost({ source: "staff", support_ticket_id: "x" }), true);
    assert.equal(reachesHost({ source: "internal", support_ticket_id: "x" }), false);
    assert.match(closeReplyDraft({ host_name: "Bisi Martins" }), /^Hi Bisi,/);
    assert.match(panel, /staff: "bg-\[var\(--color-brand-50\)\]/);
  });
});

describe("#4677 rework U-3/U-4: the thread after Send and close; an unknown request", () => {
  it("Send and close bumps the thread's reload signal after the send succeeds", () => {
    const close = panel.slice(panel.indexOf("const finishClose"), panel.indexOf("const reopen"));
    assert.ok(close.indexOf("if (!sent.ok)") < close.indexOf("setThreadVersion((n) => n + 1)"), "bump only after a successful send");
    assert.match(panel, /reloadSignal=\{threadVersion\}/);
    assert.match(panel, /useEffect\(\(\) => \{ void load\(\); \}, \[load, reloadSignal\]\);/);
  });
  it("an unknown request shows only its error: no thread, composer or Add note", () => {
    assert.match(panel, /\{cardError \? null : row\.support_ticket_id && support \? \(/);
  });
});

describe("#4677 rework U-5/U-6: words", () => {
  it("the reply hint is a sentence with a capital, named or not", () => {
    assert.equal(replyPlaceholder("customer"), "Write a reply. Customer gets a push…");
    assert.equal(replyPlaceholder(""), "Write a reply. Customer gets a push…");
    assert.equal(replyPlaceholder("Bisi"), "Write a reply. Bisi gets a push…");
    assert.equal(replyPlaceholder("brand team"), "Write a reply. Brand team gets a push…");
    assert.match(read("components/support/SupportComposer.jsx"), /replyPlaceholder\(customerName\)/);
  });
  it("the app error box uses the server's plain labels and keeps the code as metadata", () => {
    assert.match(panel, /appError\.screen_label \|\| "a screen the app does not name yet"/);
    // [TEST-MOD #4677 app error requests] one request per screen: each code's plain label comes from the server's code list.
    assert.match(panel, /appErrorCodeLines\(appError\)/);
    assert.match(read("lib/supportRequests.js"), /String\(c\.code_label \|\| ""\)\.trim\(\) \|\| "An error with no plain name yet"/);
    assert.doesNotMatch(panel, /String\(appError\.screen \|\| ""\)\.replace/);
  });
});

describe("#4677 retest R-1: request owners and watchers keep everyone", () => {
  it("toast grammar", () => {
    assert.equal(ownersSavedWords(["Taofeek"]), "Taofeek owns this now");
    assert.equal(ownersSavedWords(["Seth", "Taofeek"]), "Seth and Taofeek own this");
    assert.equal(ownersSavedWords(["Seth", "Taofeek", "Kunle"]), "Seth, Taofeek and Kunle own this");
    assert.equal(watchersSavedWords(["Kunle"]), "Kunle watches this now");
    assert.equal(watchersSavedWords(["Kunle", "Ray"]), "Kunle and Ray watch this");
    assert.equal(defaultOwnersSavedWords(["Seth"]), "Seth owns new requests now");
    assert.equal(defaultOwnersSavedWords(["Seth", "Taofeek"]), "Seth and Taofeek own new requests now");
  });
  it("the panel uses the Work card's people fields and saves the whole list with the revision", () => {
    assert.ok(!/<select aria-label="Owner"/.test(panel), "no single-owner select");
    assert.ok(!/owners: \[email\]/.test(panel), "never replaces every owner with one");
    assert.match(panel, /<PeopleField id=\{`request-\$\{cardId\}-owners`\} label="Owners" value=\{ownerEmails\}[^>]*exclude=\{watcherEmails\} min=\{1\} max=\{10\}/);
    assert.match(panel, /<PeopleField id=\{`request-\$\{cardId\}-watchers`\} label="Watching" value=\{watcherEmails\}[^>]*exclude=\{ownerEmails\}/);
    assert.match(panel, /ops\.updateWork\(card\.id, \{ \[role\]: next \}, card\.revision, requestKey\(`web_req_\$\{role\}`\)\)/);
  });
});

describe("#4677 retest R-2: who owns new requests", () => {
  it("warns when fewer than two would own a new request", () => {
    assert.equal(defaultOwnersWarning({ default_owners: [{ email: "s@x", name: "Seth Ogieva" }, { email: "t@x", name: "Taofeek" }] }), null);
    assert.equal(defaultOwnersWarning({ default_owners: [{ email: "s@x", name: "Seth Ogieva" }], can_set_default_owners: true }), "Only Seth is set to own new requests. Add someone in Default owners.");
    assert.match(defaultOwnersWarning({ default_owners: [{ email: "s@x", name: "Seth" }] }), /^Only Seth is set to own new requests\. Ask an admin/);
    assert.match(defaultOwnersWarning({ default_owners: [] }), /^Nobody is set to own new requests/);
    assert.equal(defaultOwnersWarning({}), null, "an older server that does not say shows nothing");
  });
  it("the control shows for admins only and writes through the admin RPC", () => {
    assert.match(panel, /actions=\{read\?\.data\?\.can_set_default_owners \? <DefaultOwners read=\{read\} \/> : null\}/);
    assert.match(panel, /data-default-owners-warning=""/);
    assert.match(panel, /ops\.setDefaultRequestOwners\(next\)/);
    assert.match(read("services/opsService.js"), /supabase\.rpc\("issue_4677_default_owners_set", \{ p_emails: emails \}\)/);
    assert.ok(!/ops_setting_set/.test(panel));
  });
});

describe("#4677 retest R-3: list refresh and labels", () => {
  it("the list re-reads when the panel opens", () => {
    assert.match(read("pages/WorkBoardPage.jsx"), /if \(supportPanel\.open\) refetchRequests\?\.\(\{ quiet: true \}\);/);
  });
  it("the panel X says Close panel, never close a request", () => {
    assert.ok(!/Close this request/.test(panel));
    assert.equal((panel.match(/closeLabel="Close panel"/g) || []).length, 2);
  });
  it("the Title fields have a name, New request is said once, card conversations link", () => {
    assert.match(read("components/ops/TicketForm.jsx"), /<label id="new-ticket-title-label" htmlFor="new-ticket-title"[^>]*>Title<\/label>/); // [TEST-MOD #4677 polish] one label tied by htmlFor, no aria-label twin
    assert.match(read("components/ops/RequestForm.jsx"), /<input aria-label="Title" value=\{title\}/);
    assert.ok(!/New request<\/h2>/.test(read("components/ops/RequestForm.jsx")));
    assert.match(read("components/ops/TicketConversations.jsx"), /<LinkedText text=\{message\.content\} \/>/);
  });
});

describe("#4677 walkthrough W-1: one status vocabulary", () => {
  const columns = [
    { id: "c-done", name: "Done", grp: "done", position: 9 },
    { id: "c-doing-2", name: "Blocked", grp: "doing", position: 5 },
    { id: "c-todo", name: "To do", grp: "todo", position: 0 },
    { id: "c-doing", name: "In progress", grp: "doing", position: 1 },
    { id: "c-old", name: "Old", grp: "todo", position: 0, archived_at: "2026-01-01T00:00:00Z" },
  ];
  it("a host request offers Waiting on us, Waiting on host and Closed, never a column name", () => {
    const host = { source: "host", support_ticket_id: "x" };
    assert.deepEqual(requestStatusOptions(host).map((o) => [o.value, o.label]), [["todo", "Waiting on us"], ["doing", "Waiting on host"], ["done", "Closed"]]);
    assert.deepEqual(requestStatusOptions({ source: "staff", support_ticket_id: "x" }).map((o) => o.label), ["Waiting on us", "Waiting on host", "Closed"]);
    // A request with no host can't wait on one.
    assert.deepEqual(requestStatusOptions({ source: "internal" }).map((o) => o.label), ["Waiting on us", "In progress", "Closed"]);
    assert.deepEqual(requestStatusOptions({ source: "app" }).map((o) => o.label), ["Waiting on us", "In progress", "Closed"]);
  });
  it("the picker's value is the card's group; the retired person status reads as Waiting on us", () => {
    assert.equal(requestStatusValue({ status: "todo" }), "todo");
    assert.equal(requestStatusValue({ status: "doing" }), "doing");
    assert.equal(requestStatusValue({ status: "done" }), "done");
    assert.equal(requestStatusValue({ status: "person" }), "todo");
    assert.equal(requestStatusValue(null), "todo");
  });
  it("Waiting on us moves to the first live To do column, Waiting on host to the first In progress column", () => {
    assert.equal(columnForStatus(columns, "todo").id, "c-todo");
    assert.equal(columnForStatus(columns, "doing").id, "c-doing");
    assert.equal(columnForStatus([], "doing"), null);
    assert.equal(columnForStatus(undefined, "todo"), null);
  });
  it("the tag reads the same words as the picker", () => {
    assert.equal(waitingLabel({ waiting: "us", status: "todo" }), "Waiting on us");
    assert.equal(waitingLabel({ waiting: "host", status: "doing" }), "Waiting on host");
    assert.equal(waitingLabel({ waiting: "us", status: "doing", source: "internal" }), "In progress");
    assert.equal(waitingLabel({ waiting: "closed", status: "done" }), "Closed");
  });
  it("the panel's picker uses these words, opens the close flow for Closed and never lists board columns", () => {
    const moveTo = panel.slice(panel.indexOf("const moveTo"), panel.indexOf("// #4677 retest P2-1"));
    assert.match(moveTo, /if \(value === "done"\) \{ setTell\(closeReplyDraft\(row\)\); setClosing\(true\); return; \}/);
    assert.match(moveTo, /const to = columnForStatus\(columns, value\);/);
    assert.match(moveTo, /ops\.moveWork\(card\.id, to\.id, card\.revision\)/);
    assert.match(panel, /value=\{requestStatusValue\(card\)\}/);
    assert.match(panel, /statusOptions\.map\(\(o\) => <option key=\{o\.value\} value=\{o\.value\}>\{o\.label\}<\/option>\)/);
    assert.doesNotMatch(panel, /openColumns/);
    assert.doesNotMatch(panel, /"To do"|>To do</);
    assert.doesNotMatch(panel, /row\.column \|\| "Open"/);
  });
  it("the request's tag follows the card's column as soon as the card loads", () => {
    assert.match(panel, /if \(card\) merged\.waiting = card\.status === "done" \? "closed" : card\.status === "doing" && reachesHost\(merged\) \? "host" : "us";/);
  });
});

describe("#4677 walkthrough W-2: Send and wait for the host", () => {
  const composer = read("components/support/SupportComposer.jsx");
  it("names the host's first name and keeps the ellipsis (it opens a dialog)", () => {
    assert.equal(sendAndWaitLabel("Bisi"), "Send and wait for Bisi…");
    assert.equal(sendAndWaitLabel("  Bisi Martins "), "Send and wait for Bisi…");
    assert.equal(sendAndWaitLabel(""), "Send and wait…");
    assert.equal(sendAndWaitLabel(null), "Send and wait…");
  });
  it("the button opens the check-back dialog; plain Send sends with no wait", () => {
    assert.match(composer, /onClick=\{\(\) => setWaitOpen\(true\)\}>\s*\{sendAndWaitLabel\(waitName\)\}/);
    assert.match(composer, /onClick=\{\(\) => void send\(\)\}>\s*\{note \? "Add note" : "Send"\}/);
    assert.match(composer, /onConfirm=\{\(waiting\) => void send\(waiting\)\}/);
    assert.match(composer, /it goes back to Waiting on us/);
    assert.doesNotMatch(composer, /Needs reply/);
  });
  it("the request panel passes the host's first name", () => {
    assert.match(panel, /waitName=\{firstName\(requester\?\.display_name \|\| requester\?\.username \|\| ""\)\}/);
  });
});

describe("#4677 walkthrough W-4/W-5: tags and other requests", () => {
  it("no Host wrote in anywhere in the panel; app, staff and internal keep their cue", () => {
    assert.doesNotMatch(panel, /Host wrote in/);
    assert.match(panel, /if \(!tag\) return null;/);
    assert.equal(sourceTag({ source: "app" }).text, "From the app");
    assert.equal(sourceTag({ source: "internal" }).text, "Internal only");
  });
  it("Other open requests from the brand, open ones only", () => {
    assert.equal(otherRequestsLabel("Harmattan Club"), "Other open requests from Harmattan Club");
    assert.equal(otherRequestsLabel(""), "Other open requests from this brand");
    assert.match(panel, /\{otherRequestsLabel\(row\.brand_name\)\}/);
    assert.doesNotMatch(panel, /Also from/);
    const rows = [
      { card_id: "a", brand_id: "b1", status: "todo" },
      { card_id: "b", brand_id: "b1", status: "done" },
      { card_id: "c", brand_id: "b1", status: "doing" },
      { card_id: "d", brand_id: "b2", status: "todo" },
    ];
    const { others } = requestLinks({ cardId: "a", card: null, row: { brand_id: "b1" }, rows, canBoard: false });
    assert.deepEqual(others.map((r) => r.card_id), ["c"]);
  });
});
