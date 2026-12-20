// Issue #4847 M46 — one conversation is one email thread in Messages › Email, shown with the card's own thread view
// and Reply (Seth, 14 Dec 2026). Pinned in source (CI has no browser); the grouping itself is proven in SQL
// (issue_4847_one_email_thread.implementor.pg17.test.sql).
//
//   O-1  an inbox row on a card opens EmailThreadPanel inline with the row's newest email (open_id)
//   O-2  the inline thread view is the same component as the card's side panel (messages oldest first, Reply)
//   O-3  inline, the pane opens at the bottom (the newest message) and has a Back button on a phone
//   O-4  an email not on a card still opens the read-only thread
//
// Run: node --test src/__tests__/issue4847_one_email_thread.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const inbox = read("components/messages/EmailInbox.jsx");
const panel = read("components/work/EmailThreadPanel.jsx");

describe("#4847 M46 one email thread in Messages", () => {
  it("O-1 a row on a card opens the card's thread view inline with its newest email", () => {
    assert.match(inbox, /import \{ EmailThreadPanel \} from "\.\.\/work\/EmailThreadPanel";/);
    // M47: the open row follows the list (current), so its newest email stays fresh.
    // [TEST-MOD #4847] M60 (spec 6.4): the open thread sits under the list's Previous / Next strip.
    assert.match(inbox, /\{strip\}\s*\{current\.open_id\s*\n\s*\? <EmailThreadPanel inline key=\{current\.thread\} emailId=\{current\.open_id\}/);
  });
  it("O-2 the inline view is the card's panel: Reply opens the card email composer as a reply in the thread", () => {
    assert.match(panel, /export function EmailThreadPanel\(\{ emailId, onClose, onOpenSide, inline = false \}\)/);
    assert.match(panel, /const Shell = inline \? InlineShell : Drawer;/);
    assert.match(panel, /<CardEmailSheet open=\{replying\}[\s\S]*replyTo=\{\{ id: last\.id/);
    assert.match(panel, /data-email-thread-reply=""/);
  });
  it("O-3 inline, the pane opens at the newest message and has Back on a phone", () => {
    assert.match(panel, /body\.current\.scrollTop = body\.current\.scrollHeight/);
    assert.match(panel, /scrollKey=\{`\$\{emailId\}\|\$\{messages\.length\}`\}/);
    assert.match(panel, /aria-label="Back to email"[^>]*min-\[900px\]:hidden/);
  });
  it("O-4 an email not on a card keeps the read-only thread", () => {
    assert.match(inbox, /: <EmailThread key=\{current\.thread\} row=\{current\}/); // [TEST-MOD #4847] M60: inside the open pane
  });
});
