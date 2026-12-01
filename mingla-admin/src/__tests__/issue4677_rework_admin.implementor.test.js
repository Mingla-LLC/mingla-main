// MINGLA-INVARIANT: I-4677-UNOWNED-REQUEST-VISIBLE | issue #4677 | an open conversation or app error the server could not give an owner is listed in the Support panel as an unowned row (never dropped, never a dead tap), and a request Mingla started is never tagged "Host wrote in".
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
//
// Run: node --test src/__tests__/issue4677_rework_admin.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { UNOWNED_WORDS, closeReplyDraft, defaultOwnersSavedWords, defaultOwnersWarning, isUnowned, ownersSavedWords, reachesHost, requestRowKey, sourceTag, watchersSavedWords } from "../lib/supportRequests.js";
import { replyPlaceholder } from "../components/support/supportComposerModel.js";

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
    assert.equal(sourceTag({ source: "host" }).text, "Host wrote in");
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
    assert.match(panel, /appError\.code_label \|\| "an error with no plain name yet"/);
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
    assert.match(read("components/ops/TicketForm.jsx"), /aria-labelledby="new-ticket-title-label"\s+aria-label="Title"/);
    assert.match(read("components/ops/RequestForm.jsx"), /<input aria-label="Title" value=\{title\}/);
    assert.ok(!/New request<\/h2>/.test(read("components/ops/RequestForm.jsx")));
    assert.match(read("components/ops/TicketConversations.jsx"), /<LinkedText text=\{message\.content\} \/>/);
  });
});
