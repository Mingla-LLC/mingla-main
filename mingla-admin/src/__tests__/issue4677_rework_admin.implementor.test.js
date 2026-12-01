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
//
// Run: node --test src/__tests__/issue4677_rework_admin.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { UNOWNED_WORDS, closeReplyDraft, isUnowned, reachesHost, requestRowKey, sourceTag } from "../lib/supportRequests.js";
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
