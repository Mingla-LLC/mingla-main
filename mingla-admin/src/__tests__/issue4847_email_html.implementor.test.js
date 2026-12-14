// Issue #4847 M39 — the email thread panel looks like the person's mailbox: each message is the real email (its HTML,
// pictures and signature) in a sandboxed iframe, Gmail-style conversation layout. Pinned in the pure model and in
// source (CI has no browser).
//
//   H-1  the sender as a mail app shows it (name and address; ours: the From name or the teammate), the round initial,
//        "to …", Gmail-style dates
//   H-2  folded messages: a line of their own words from the plain text (the quoted email left out); the newest is
//        open; a long thread folds its middle into "N older messages"
//   H-3  quoted text: "On … wrote:", "> …" and Original Message split off the words; "•••" toggles it
//   H-4  attachments as chips with name and size; old rows: names alone
//   H-5  safety: our open pixel and tracked links are neutralised; the iframe is sandboxed allow-popups only (no
//        scripts, no same-origin) with a no-script CSP; the DOM clean drops scripts, frames, handlers and bad URLs;
//        the height comes from a hidden shadow-DOM layout
//   H-6  the panel: no "Signature:" line, the We wrote / They replied tag, Reply stays, an older email's HTML is fetched
//        on demand (card_email_html) and the reason is said when an email shows as text
//
// FAILS-ON-REVERT: putting back the grey text body (no EmailMessageFrame) fails H-6; dropping the sandbox or the CSP
// fails H-5.
//
// Run: node --test src/__tests__/issue4847_email_html.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  attachmentChips, EMAIL_FRAME_CSP, emailDate, formatBytes, frameDocument, htmlStateWords, initialOf, senderOf, snippetOf,
  splitQuotedText, threadLayout, toWords, withoutOurTracking,
} from "../lib/emailThreadModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 M39 the thread looks like the mailbox", () => {
  it("H-1 sender, initial, to, dates", () => {
    assert.deepEqual(senderOf({ direction: "inbound", from: "tola@example.test", from_name: "Tola Testcard" }), { name: "Tola Testcard", address: "tola@example.test" });
    assert.deepEqual(senderOf({ direction: "inbound", from: "tola@example.test" }), { name: "tola@example.test", address: "" });
    assert.deepEqual(senderOf({ direction: "outbound", from: "info@usemingla.com", from_name: "Kemi Growth", sent_by: "Info" }), { name: "Kemi Growth", address: "info@usemingla.com" });
    assert.deepEqual(senderOf({ direction: "outbound", mailbox: "info@usemingla.com", sent_by: "Kemi" }), { name: "Kemi", address: "info@usemingla.com" });
    assert.equal(initialOf("tola testcard"), "T");
    assert.equal(initialOf('"Kemi"'), "K");
    assert.equal(initialOf(""), "?");
    assert.equal(toWords({ to: ["a@example.test"], cc: ["b@example.test"] }), "to a@example.test, cc b@example.test");
    const now = new Date("2026-12-13T18:00:00");
    assert.match(emailDate("2026-12-13T10:15:00", now).short, /^10:15$/);
    assert.match(emailDate("2026-12-10T10:15:00", now).short, /^10 Dec, 10:15$/);
    assert.equal(emailDate("2025-03-02T10:15:00", now).short, "2 Mar 2025");
    assert.match(emailDate("2026-12-10T10:15:00", now).full, /Thu, 10 Dec 2026/);
  });

  it("H-2 folded lines and the long-thread fold", () => {
    assert.equal(snippetOf({ body: "Hi Kemi,\n\nPhotos attached.\n\nOn Thu, 10 Dec 2026 at 15:12, Kemi <info@usemingla.com> wrote:\n> old words" }), "Hi Kemi, Photos attached.");
    assert.equal(snippetOf({ body: "x".repeat(300) }).length, 140);
    const ids = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));
    assert.deepEqual(threadLayout(ids(3)).map((r) => r.kind), ["line", "line", "open"]);
    assert.deepEqual(threadLayout(ids(7)).map((r) => r.kind), ["line", "fold", "line", "line", "open"]);
    assert.equal(threadLayout(ids(7))[1].count, 3);
    assert.deepEqual(threadLayout(ids(7), new Set(), true).map((r) => r.kind).length, 7);
    assert.deepEqual(threadLayout(ids(3), new Set(["m0"])).map((r) => r.kind), ["open", "line", "open"]);
    assert.equal(threadLayout(ids(7), new Set(["m2"])).length, 7, "an opened middle message unfolds the middle");
  });

  it("H-3 quoted text split off", () => {
    assert.deepEqual(splitQuotedText("Thanks!\n\nOn 13 Dec 2026, at 11:12, Kemi Growth <info@usemingla.com>\nwrote:\n\n> Hi"), {
      main: "Thanks!", quoted: "On 13 Dec 2026, at 11:12, Kemi Growth <info@usemingla.com>\nwrote:\n\n> Hi" });
    assert.equal(splitQuotedText("Yes\n> earlier\n> more").quoted, "> earlier\n> more");
    assert.equal(splitQuotedText("Yes\n-----Original Message-----\nFrom: x").main, "Yes");
    assert.deepEqual(splitQuotedText("Just words\n> not a quote\nmore words"), { main: "Just words\n> not a quote\nmore words", quoted: "" });
  });

  it("H-4 attachments with sizes", () => {
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(245760), "240 KB");
    assert.equal(formatBytes(1048576), "1.0 MB");
    assert.equal(formatBytes(undefined), "");
    assert.deepEqual(attachmentChips({ files: [{ name: "menu.pdf", size: 1048576 }] }), [{ name: "menu.pdf", size: "1.0 MB" }]);
    assert.deepEqual(attachmentChips({ attachments: ["old.pdf"] }), [{ name: "old.pdf", size: "" }]);
    assert.equal(htmlStateWords("too_large"), "Shown as text: this email is very large.");
    assert.equal(htmlStateWords("gone"), "Shown as text: Gmail no longer has this email.");
    assert.equal(htmlStateWords("text_only"), "");
    assert.equal(htmlStateWords(null, "Gmail didn't answer."), "Shown as text: Gmail didn't answer.");
  });

  it("H-5 tracking neutralised, sandbox and CSP, DOM clean, shadow-DOM height", () => {
    const sent = '<p>Hi</p><a href="https://p.example.test/functions/v1/forms-track?s=1&amp;u=https%3A%2F%2Fusemingla.com%2Fx%3Fa%3D1%26b%3D2&amp;h=s">Open</a><img src="https://p.example.test/functions/v1/forms-track?o=1.sig" width="1" height="1" alt="" />';
    assert.equal(withoutOurTracking(sent), '<p>Hi</p><a href="https://usemingla.com/x?a=1&amp;b=2">Open</a>');
    assert.match(EMAIL_FRAME_CSP, /default-src 'none'/);
    assert.doesNotMatch(EMAIL_FRAME_CSP, /script-src|unsafe-eval/);
    const doc = frameDocument({ styles: "<style>p{}</style>", body: "<p>x</p>", bodyAttrs: 'bgcolor="white"' });
    assert.match(doc, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
    assert.match(doc, /<base target="_blank">/);
    assert.match(doc, /<body bgcolor="white"><p>x<\/p><\/body>/);
    const frame = read("components/work/EmailMessageFrame.jsx");
    assert.match(frame, /sandbox="allow-popups allow-popups-to-escape-sandbox"/);
    assert.doesNotMatch(frame, /allow-scripts|allow-same-origin/);
    assert.match(frame, /srcDoc=\{frameDocument\(parts\)\}/);
    assert.match(frame, /measureEmailHeight\(parts, width\)/);
    const clean = read("lib/emailHtmlRender.js");
    assert.match(clean, /new DOMParser\(\)\.parseFromString\(withoutOurTracking\(html\), "text\/html"\)/);
    assert.match(clean, /name\.startsWith\("on"\)/);
    assert.match(clean, /script,iframe,frame,frameset,object,embed/);
    assert.match(clean, /attachShadow\(\{ mode: "open" \}\)/);
    assert.match(clean, /\.gmail_quote/);
    assert.match(clean, /blockquote\[type=cite\]/);
    assert.match(clean, /#divRplyFwdMsg/);
  });

  it("H-6 the panel", () => {
    const panel = read("components/work/EmailThreadPanel.jsx");
    assert.match(panel, /<EmailMessageFrame html=\{m\.html\}/);
    assert.match(panel, /fetchCardEmailHtml\(id\)/);
    assert.doesNotMatch(panel, /messageSignatureWords|Signature: /);
    assert.match(panel, /"They replied" : "We wrote"/);
    assert.match(panel, /data-email-snippet=""[\s\S]{0,120}snippetOf\(m\)/);
    assert.match(panel, /data-email-fold=""/);
    assert.match(panel, /htmlStateWords\(/);
    assert.match(panel, /data-email-thread-reply=""[\s\S]{0,200}Reply<\/Button>/);
    assert.match(read("services/adminSendEmailService.js"), /action: "card_email_html", email_id: emailId/);
  });
});
