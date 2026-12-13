// Issue #4847 — the card email: rich composer, preview, From picker and the Email senders setting, pinned in
// source and in the pure model (CI has no browser).
//
//   C-1  the sheet uses the shared rich editor (EmailBodyEditor, extract not fork) with the four card tokens
//   C-2  From lists only the person's own allowed address and shared addresses switched on
//   C-3  Preview asks the server (card_preview) and shows it in a sandboxed frame with Desktop and Mobile
//   C-4  the preview says when the signature can't be read, and names blanks; the mail app stays a choice
//   C-5  Send carries the document, the From and one send key per email written
//   C-6  Work › Settings › Email senders: owners and admins add, switch and remove; others read only
//   C-7  hover help on the From select, Preview and the settings controls
//
// Run: node --test src/__tests__/issue4847_card_email_composer.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CARD_EMAIL_TOKENS, fromOptions, hasWords } from "../lib/cardEmailModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const SHEET = read("components/work/CardEmailSheet.jsx");
// #4847 M40: the preview pane is shared with Send setup request.
const PANE = read("components/work/EmailPreviewPane.jsx");
const SETTINGS = read("components/work/EmailSendersSection.jsx");

describe("#4847 card email composer", () => {
  it("C-1 the shared rich editor with the four card tokens", () => {
    assert.match(SHEET, /import \{ EmailBodyEditor \} from "\.\.\/email\/EmailBodyEditor"/);
    // [TEST-MOD #4847 M44] the shared token list (lib/mergeTokens.js), shown with what each reads on this card.
    assert.match(SHEET, /<EmailBodyEditor ref=\{editorRef\} value=\{doc\}[\s\S]*tokens=\{menu\} fallbacks/);
    assert.deepEqual(CARD_EMAIL_TOKENS.map((t) => t.value), ["{first_name}", "{name}", "{business_name}", "{brand_name}", "{city}", "{sender_first_name}", "{sender_name}"]);
    assert.match(SHEET, /size="xl"/);
    assert.ok(!/<textarea/.test(SHEET), "no plain textarea");
  });

  it("C-2 From: own address when allowed, then shared addresses switched on, never anyone else", () => {
    const senders = {
      own: { address: "kemi@usemingla.com", name: "Kemi", allowed: true },
      shared: [
        { address: "info@usemingla.com", label: "Mingla", enabled: true },
        { address: "hello@usemingla.com", label: "Hello", enabled: false },
        { address: "kemi@usemingla.com", label: "dup", enabled: true },
      ],
    };
    assert.deepEqual(fromOptions(senders).map((o) => o.address), ["kemi@usemingla.com", "info@usemingla.com"]);
    assert.equal(fromOptions(senders)[0].label, "Kemi <kemi@usemingla.com> · you");
    assert.deepEqual(fromOptions({ ...senders, own: { address: "kemi@example.test", allowed: false } }).map((o) => o.address), ["info@usemingla.com", "kemi@usemingla.com"]);
    assert.deepEqual(fromOptions(null), []);
    assert.match(SHEET, /fetchEmailSenders\(\)/);
    // #4847 M38: a reply starts From the mailbox our side of the thread used, when allowed.
    assert.match(SHEET, /setFrom\(same \? same\.address : options\[0\]\?\.address \|\| ""\)/, "the first option (own address when allowed) is the default");
    assert.match(SHEET, /There is no address you can send from\. Ask an admin to add one in Work › Settings › Email senders\./);
    assert.match(read("services/crmService.js"), /supabase\.rpc\("outreach_email_senders"\)/);
  });

  it("C-3 Preview is rendered by the server and shown sandboxed, Desktop and Mobile", () => {
    assert.match(read("services/adminSendEmailService.js"), /action: "card_preview", record_id: recordId/);
    // #4847 M38: the preview also carries the signature picked (null: follows From) and the email a reply answers.
    assert.match(SHEET, /previewCardEmail\(\{ recordId, pipeline, subject: subject\.trim\(\), document, from: address, signature: signatureParam\(sig\), replyTo: replyTo\?\.id \|\| null, brandId \}\)/);
    assert.match(PANE, /<iframe title="Email preview" sandbox="allow-popups" srcDoc=\{html\}/);
    assert.match(PANE, /"desktop", "Desktop preview"/);
    assert.match(PANE, /"mobile", "Mobile preview"/);
    assert.match(PANE, /aria-label=\{label\} aria-pressed=\{view === k\}/);
    assert.match(SHEET, /<EmailPreviewPane p=\{p\} from=\{from\} to=\{to\}/);
    // Seth 13 Dec: the preview sits on the right, follows the words live, and is scaled to fit (nothing cut off).
    assert.match(PANE, /width=\{view === "mobile" \? 390 : 680\}/);
    assert.match(SHEET, /setTimeout\(\(\) => loadPreview\(words\(\), from, sigPicked\), 600\)/);
    assert.match(SHEET, /\}, \[doc, typed, subject, headline, from, sigPicked, tpl, brandId\]\);/);
    assert.match(SHEET, /lg:grid-cols-\[minmax\(0,1fr\)_minmax\(0,1\.05fr\)\]/);
    assert.match(PANE, /transform: `scale\(\$\{scale\}\)`/);
    assert.match(PANE, /From <\/span><b className="font-semibold text-\[var\(--a-ink\)\]">\{p\?\.from \|\| from\}<\/b>/);
  });

  it("C-4 the signature line, blanks and the mail app", () => {
    // #4847 M38: the signature line comes from the model (shown, none, unavailable, off).
    assert.match(PANE, /signaturePreviewWords\(p\.signature, p\.signature_address \|\| sigAddress\)/);
    assert.match(SHEET, /sigAddress=\{effectiveSignature\(sigPicked, from\)\}/);
    assert.match(PANE, /an email with a blank is not sent/);
    assert.match(SHEET, />Use my mail app<\/a>/);
    assert.match(SHEET, /href=\{`mailto:\$\{email\}`\}/);
  });

  it("C-5 Send carries the document, the From and one send key", () => {
    assert.match(SHEET, /sendCardEmail\(\{ recordId, pipeline, subject: subject\.trim\(\), document, from, sendKey, signature: signatureParam\(sigPicked\), replyTo: replyTo\?\.id \|\| null, brandId \}\)/);
    assert.match(SHEET, /const \[sendKey\] = useState\(\(\) => blockId\(\)\);/);
    assert.match(SHEET, /return props\.open \? <CardEmailForm \{\.\.\.props\} \/> : null;/, "a fresh form, and a fresh key, each time it opens");
    assert.match(SHEET, /e\?\.words \|\|/);
    assert.match(read("services/adminSendEmailService.js"), /action: "card_send", record_id: recordId, pipeline, subject, document, from, send_key: sendKey, signature, reply_to: replyTo, brand_id: brandId/);
    assert.equal(hasWords([{ type: "rich_text", html: "<p><br></p>" }]), false);
    assert.equal(hasWords([{ type: "rich_text", html: "<p>&nbsp;</p>" }, { type: "rich_text", html: "<p>Hi</p>" }]), true);
    assert.equal(hasWords([]), false);
  });

  it("C-6 Work › Settings › Email senders", () => {
    const page = read("pages/WorkSettingsPage.jsx");
    assert.match(page, /\["senders", "Email senders"\]/);
    assert.match(page, /<EmailSendersSection \/>/);
    assert.match(SETTINGS, /Everyone can send from these\. People can also send from their own address, never someone else's\./);
    assert.match(SETTINGS, /const can = !!data\?\.can_manage;/);
    assert.match(SETTINGS, /\{can \? \(/, "the add form only for owners and admins");
    assert.match(SETTINGS, /Only owners and admins change this list\./);
    assert.match(SETTINGS, /crm\.setEmailSender\(s\.address, \{ remove: true \}\)/);
    assert.match(SETTINGS, /crm\.setEmailSender\(s\.address, \{ enabled: !s\.enabled \}\)/);
    assert.match(read("services/crmService.js"), /supabase\.rpc\("outreach_email_sender_set", \{ p_address: address, p_label: label, p_enabled: enabled, p_remove: remove \}\)/);
  });

  it("C-7 hover help on the From, Preview and the settings controls", () => {
    assert.match(SHEET, /data-card-email-from=""[\s\S]{0,300}data-help="Who the email comes from/);
    assert.match(PANE, /data-card-email-preview=""[\s\S]{0,300}data-help="See exactly what they will get/);
    assert.ok((SETTINGS.match(/data-help=/g) || []).length >= 5, "switch, remove, address, name and add explain themselves");
  });
});
