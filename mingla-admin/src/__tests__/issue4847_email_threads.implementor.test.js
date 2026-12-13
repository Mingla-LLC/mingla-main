// Issue #4847 M38 — email threads on the host card and the signature picker, pinned in the pure model and in source
// (CI has no browser).
//
//   T-1  a History email row names its email ("Email · we wrote: …"), opens its thread; a Gmail reply's touch twin
//        is dropped; no raw ids
//   T-2  the Emails chip: how many threads and how many new; each thread's state in words
//   T-3  the `email-thread` panel kind: in the workspace and side kinds, words, address, SidePanel draws it
//   T-4  the thread panel: every message (from, to, date, words, attachments, signature), marks read, Reply opens the
//        card Email sheet as a reply (the thread's subject, the email it answers)
//   T-5  the Signature picker beside From in both sheets: the allowed addresses (unavailable said plainly) and No
//        signature; it follows From until picked; only the address or "none" goes to the server, never HTML
//   T-6  the services: card_signatures, the signature and reply_to on preview and send, the thread RPCs
//
// Run: node --test src/__tests__/issue4847_email_threads.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bodyWithoutRawIds, effectiveSignature, emailRowWhat, emailsChipWords, historyEmailId, messageFromWords, messageSignatureWords,
  recipientsWords, replySubject, SIGNATURE_AUTO, SIGNATURE_NONE, signatureOptions, signatureParam,
  signaturePreviewWords, threadStateWords, withoutEmailTouchTwins,
} from "../lib/emailThreadModel.js";
import { WORKSPACE_KINDS, WORKSPACE_KIND_WORDS, parsePanelValue } from "../lib/workspacePanels.js";
import { SIDE_KINDS, SIDE_KIND_WORDS, sideHref } from "../lib/panelStack.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const ID = "4847b2a0-0000-4000-a000-0000000000e1";

describe("#4847 M38 email threads and signatures", () => {
  it("T-1 History email rows open their thread; the touch twin is dropped; no raw ids", () => {
    const out = { id: `email:${ID}`, kind: "email", direction: "outbound", what: "Outbound email: Your page on Mingla", at: "2026-12-13T10:00:00Z" };
    const inb = { id: "email:4847b2a0-0000-4000-a000-0000000000e2", kind: "email", direction: "inbound", what: "Inbound email: Re: Your page", at: "2026-12-13T11:00:00Z" };
    const twin = { id: "activity:x", kind: "touch", channel: "email", direction: "inbound", via: "system", at: "2026-12-13T11:00:00Z" };
    const note = { id: "activity:y", kind: "touch", channel: "email", direction: "inbound", via: "manual", at: "2026-12-13T09:00:00Z" };
    assert.equal(historyEmailId(out), ID);
    assert.equal(historyEmailId({ id: "activity:1", kind: "touch" }), "");
    assert.equal(historyEmailId({ id: "email:not-a-uuid", kind: "email" }), "");
    assert.equal(emailRowWhat(out), "Email · we wrote: Your page on Mingla");
    assert.equal(emailRowWhat(inb), "Email · they replied: Re: Your page");
    assert.equal(emailRowWhat({ ...out, what: `Outbound email: Ref wamid.ABCDEFGH1234 ${ID}` }), "Email · we wrote: Ref");
    assert.deepEqual(withoutEmailTouchTwins([inb, twin, out, note]).map((h) => h.id), [inb.id, out.id, note.id]);
    const hist = read("components/work/HostOverview.jsx");
    assert.match(hist, /withoutEmailTouchTwins\(pages\.items\)\.map/);
    assert.match(hist, /data-history-email="" onClick=\{\(\) => openThread\(historyEmailId\(h\)\)\}/);
    assert.match(hist, /data-history-open-thread=""[\s\S]{0,200}>Open thread<\/button>/);
    assert.match(hist, /onOpenSide\("email-thread", emailId\)/);
    assert.match(read("components/crm/RecordPanel.jsx"), /<HistorySection recordId=\{record\.id\} tick=\{reloadTick \* 1000 \+ historyTick\} embedded onOpenSide=\{onOpenSide\} \/>/);
  });

  it("T-2 the Emails chip and thread states", () => {
    const threads = [{ state: "new_reply" }, { state: "replied" }, { state: "sent" }];
    assert.deepEqual(emailsChipWords(threads), { count: 3, label: "Emails · 3", fresh: "1 new" });
    assert.deepEqual(emailsChipWords(null), { count: 0, label: "Emails · 0", fresh: "" });
    assert.deepEqual(threadStateWords("new_reply"), { label: "New reply", strong: true });
    assert.equal(threadStateWords("needs_reply").label, "Needs a reply");
    assert.equal(threadStateWords("replied").label, "Replied");
    assert.equal(threadStateWords("sent").label, "Sent");
    const hist = read("components/work/HostOverview.jsx");
    assert.match(hist, /crm\.fetchCardEmailThreads\(recordId\)/);
    assert.match(hist, /data-emails-chip=""[\s\S]{0,200}data-help="This card's email threads/);
    assert.match(hist, /data-email-thread-row=\{t\.state\} onClick=\{\(\) => openThread\(t\.open_id\)\}/);
    assert.match(hist, /"mingla:email-threads-changed"/);
  });

  it("T-3 the email-thread panel kind", () => {
    assert.ok(WORKSPACE_KINDS.includes("email-thread") && SIDE_KINDS.includes("email-thread"));
    assert.equal(WORKSPACE_KIND_WORDS["email-thread"], "Email thread");
    assert.equal(SIDE_KIND_WORDS["email-thread"], "email thread");
    assert.deepEqual(parsePanelValue(`email-thread:${ID}`), { kind: "email-thread", id: ID, collapsed: false });
    assert.equal(parsePanelValue("email-thread:18c0ffee381"), null, "a Gmail id is never a panel id");
    assert.equal(sideHref({ kind: "email-thread", id: ID }), `#/work-board?panels=email-thread:${ID}`);
    const side = read("components/panels/SidePanel.jsx");
    assert.match(side, /case "email-thread": \{[\s\S]{0,500}<EmailThreadPanel key=\{side\.id\} emailId=\{side\.id\}/);
  });

  it("T-4 the thread panel: messages in full, read mark, Reply in the same thread", () => {
    const ours = { direction: "outbound", sent_by: "Kemi Growth", mailbox: "info@usemingla.com", signature: "info@usemingla.com", to: ["tunde@lantern.example.test"] };
    assert.equal(messageFromWords(ours), "Kemi Growth · from info@usemingla.com");
    assert.equal(messageFromWords({ direction: "inbound", from: "tunde@lantern.example.test" }), "tunde@lantern.example.test");
    assert.equal(messageSignatureWords(ours), "Signature: info@usemingla.com");
    assert.equal(messageSignatureWords({ ...ours, signature: "none" }), "No signature");
    assert.equal(messageSignatureWords({ ...ours, signature: undefined }), "");
    assert.equal(messageSignatureWords({ direction: "inbound", signature: "x@usemingla.com" }), "");
    assert.equal(recipientsWords({ to: ["a@example.test"], cc: ["b@example.test"] }), "To a@example.test · Cc b@example.test");
    assert.equal(replySubject("Your page"), "Re: Your page");
    assert.equal(replySubject("Re: Your page"), "Re: Your page");
    const panel = read("components/work/EmailThreadPanel.jsx");
    assert.match(panel, /crm\.fetchCardEmailThread\(emailId\)/);
    assert.match(panel, /crm\.markCardEmailThreadRead\(emailId\)/);
    // #4847 M39: the panel draws the real email (issue4847_email_html.implementor.test.js); the words stay for text-only emails.
    assert.match(panel, /attachmentChips\(m\)/);
    assert.match(panel, /toWords\(m\)/);
    assert.match(panel, /bodyWithoutRawIds\(main\)/);
    assert.equal(bodyWithoutRawIds("Hi Tola,\r\n\r\nRef wamid.ABCDEFGH1234 here.\n\n\n\nBest"), "Hi Tola,\n\nRef here.\n\nBest");
    assert.match(panel, /<CardEmailSheet open=\{replying\}[\s\S]{0,300}replyTo=\{\{ id: last\.id, subject: last\.subject \|\| data\.subject, from: ours\?\.mailbox \|\| null \}\}/);
    assert.match(panel, /data-email-thread-reply=""[\s\S]{0,200}Reply<\/Button>/);
    const sheet = read("components/work/CardEmailSheet.jsx");
    assert.match(sheet, /useState\(\(\) => \(replyTo \? replySubject\(replyTo\.subject\) : ""\)\)/);
    // [TEST-MOD #4847 M44] a reply shows the thread's subject read-only; a new email's subject is a chip line.
    assert.match(sheet, /\{replyTo \? \([\s\S]{0,200}data-card-email-subject="" value=\{subject\} maxLength=\{200\} readOnly/);
    assert.match(sheet, /title=\{replyTo \? `Reply to \$\{name\}` : `Email \$\{name\}`\}/);
  });

  it("T-5 the Signature picker: allowed addresses, unavailable said plainly, No signature, follows From", () => {
    const list = [
      { address: "kemi@usemingla.com", name: "Kemi Growth", state: "shown" },
      { address: "info@usemingla.com", name: "Mingla", state: "unavailable" },
      { address: "plain@usemingla.com", name: "", state: "none" },
    ];
    assert.deepEqual(signatureOptions(list).map((o) => o.label), [
      "Kemi Growth <kemi@usemingla.com>",
      "Mingla <info@usemingla.com> · Signature unavailable",
      "plain@usemingla.com · no signature set",
      "No signature",
    ]);
    assert.deepEqual(signatureOptions(null, [{ address: "kemi@usemingla.com" }]).map((o) => o.value), ["kemi@usemingla.com", SIGNATURE_NONE]);
    assert.equal(effectiveSignature(SIGNATURE_AUTO, "info@usemingla.com"), "info@usemingla.com", "follows From");
    assert.equal(effectiveSignature("kemi@usemingla.com", "info@usemingla.com"), "kemi@usemingla.com", "a hand pick stays");
    assert.equal(signatureParam(SIGNATURE_AUTO), null);
    assert.equal(signatureParam(SIGNATURE_NONE), "none");
    assert.match(signaturePreviewWords("unavailable"), /^Signature unavailable/);
    assert.equal(signaturePreviewWords("off"), "No signature: you picked none.");
    assert.equal(signaturePreviewWords("shown", "info@usemingla.com"), "Signature: info@usemingla.com");
    const picker = read("components/work/SignaturePicker.jsx");
    assert.match(picker, /data-help="The Gmail signature added under your words\./);
    assert.match(picker, /Follows From\. Pick one to use another signature, or none\./);
    assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(picker));
    const sheet = read("components/work/CardEmailSheet.jsx");
    assert.match(sheet, /<SignaturePicker idPrefix=\{`card-\$\{recordId\}`\} options=\{sigOptions\} picked=\{sigPicked\} from=\{from\} onPick=\{pickSignature\}/);
    const setup = read("components/setup/SendSetupSheet.jsx");
    assert.match(setup, /<SignaturePicker idPrefix=\{`setup-\$\{recordId\}`\} options=\{signatureOptions\(sigList, d\.senders\)\} picked=\{sigPicked\} from=\{from\} onPick=\{setSigPicked\}/);
    assert.match(setup, /signature: signatureParam\(sigPicked\)/);
    assert.match(setup, /\[recordId, packId, off, on, from, sigPicked, subject, headline, doc, typed\]/, "the preview follows the picker and the words");
    assert.match(setup, /signature: d\.signature, signature_address: d\.signature_address/, "the shared pane draws the signature line");
  });

  it("T-6 the services", () => {
    const send = read("services/adminSendEmailService.js");
    assert.match(send, /action: "card_signatures"/);
    assert.match(send, /action: "card_preview", record_id: recordId, pipeline, subject, document, from, signature, reply_to: replyTo/);
    const setup = read("services/setupService.js");
    assert.match(setup, /fn\(\{ action: "preview", record_id: recordId, pack_id: packId \|\| null, off, on, from, signature, \.\.\.\(words \|\| \{\}\) \}\)/);
    assert.match(setup, /fn\(\{ action: "send", record_id: recordId, pack_id: packId, off, on, channels, from, signature, send_key: sendKey, \.\.\.\(words \|\| \{\}\) \}\)/);
    const crm = read("services/crmService.js");
    assert.match(crm, /supabase\.rpc\("crm_card_email_threads", \{ p_record: recordId \}\)/);
    assert.match(crm, /supabase\.rpc\("crm_card_email_thread", \{ p_email: emailId \}\)/);
    assert.match(crm, /supabase\.rpc\("crm_card_email_thread_read", \{ p_email: emailId \}\)/);
  });
});
