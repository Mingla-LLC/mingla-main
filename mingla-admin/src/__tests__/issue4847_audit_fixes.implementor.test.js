// Issue #4847 M47 — fixes from the outreach CRM audit, as the screens use them. The pure helpers run here; the
// screens are pinned in source (CI has no browser); the database side is proven in SQL
// (issue_4847_audit_fixes.implementor.pg17.test.sql).
//
//   A  the WhatsApp tab badge counts unread chats (whatsapp_unread_count), not a hard-coded 0
//   B  Twilio: templates sent by Content SID, no Meta words, the person's own country (no Nigeria fall back), Retry
//      keeps the template's language
//   C  "Photo or file" has View (a signed link in a new tab, a toast on failure)
//   D  Link to a card also searches phone numbers; New card from this chat; both in the always-visible header
//   E  the disconnected banner on Twilio says sending is paused; PressOne only for +234
//   F  a banner when the inbox is off; owners and admins switch it in Automations › Health
//   I  a reply goes to whoever last wrote to us, shown before writing
//   J  Email: Everyone first, Needs linking, Link to a card
//   K  the inline thread refreshes every 10 s, Retry on error, stays at the newest as frames load
//   N  Review: one button confirms the cards whose stage would not change
//   O  Library: the business is the title, the person under it only when known; Last activity first
//   P  the demo banner names bookings (not cards) and Review opens Demos to link
//   Q  Overdue: newest first, more than 14 days folds into Older (N)
//   R  Messages › Email empty list in plain words
//
// Run: node --test src/__tests__/issue4847_audit_fixes.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { overdueSplit } from "../lib/nextAction.js";
import { LIBRARY_SORTS, folderTitle } from "../lib/hostLibraryModel.js";
import { DEMOS_TO_LINK_HREF, bannerWords, wantsDemosToLink } from "../components/leads/demoLinkModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const wa = read("components/messages/WhatsAppInbox.jsx");
const body = read("components/messages/MessagesBody.jsx");
const picker = read("components/messages/CardPicker.jsx");
const email = read("components/messages/EmailInbox.jsx");
const panel = read("components/work/EmailThreadPanel.jsx");
const health = read("components/work/ChannelsHealth.jsx");
const review = read("pages/WorkReviewPage.jsx");
const library = read("components/library/LibraryPage.jsx");
const banner = read("components/leads/DemosBanner.jsx");
const nextUp = read("components/work/NextUp.jsx");
const svc = read("services/crmService.js");

describe("#4847 M47 WhatsApp", () => {
  it("A the tab badge is the unread chat count", () => {
    assert.doesNotMatch(body, /whatsapp: 0,/);
    assert.match(body, /whatsapp: Number\(waUnread\.data\?\.threads \|\| 0\)/);
    assert.match(svc, /supabase\.rpc\("whatsapp_unread_count"\)/);
  });
  it("B Twilio templates go by Content SID, without Meta's words, priced for the person's own country", () => {
    assert.match(wa, /name: twilio \? pick\.content_sid : pick\.name/);
    assert.match(wa, /No approved Twilio template yet/);
    assert.match(wa, /data-wa-template="" disabled=\{noTemplate\}/);
    assert.doesNotMatch(wa, /: "Nigeria";/);
    assert.match(wa, /const priceCountryWords = \(country\) => \(country === "US" \? "the United States" : country === "NG" \? "Nigeria" : null\)/);
    assert.match(wa, /\{tpl\.price_usd != null && <Chip/);
    assert.doesNotMatch(wa, /Outside the 24-hour window only a Meta-approved template can go/);
  });
  it("B Retry re-sends a template with its stored language", () => {
    assert.match(wa, /language: m\.template_language \|\| "en"/);
    assert.match(wa, /send\(retryPayload\(m\)\)/);
    assert.doesNotMatch(wa, /template: \{ name: m\.template, language: "en" \}/);
  });
  it("C a photo or file opens with View (signed link, new tab, toast on failure)", () => {
    assert.match(wa, /data-wa-view=\{m\.id\} onClick=\{\(\) => onView\(m\)\}/);
    assert.match(wa, /await crm\.whatsAppMediaUrl\(m\.id\)/);
    // The package's one external-open owner (ORCH-1381): no inline window.open with noopener.
    assert.match(wa, /openExternal\(r\.url\)/);
    assert.match(wa, /title: "Couldn’t open the file"/);
  });
  it("D Link to a card searches phone numbers; New card from this chat is in the header and the side panel", () => {
    assert.match(picker, /function phoneDigits\(q\)/);
    assert.match(picker, /crm\.searchCardsByPhone\(phone\)/);
    assert.match(svc, /supabase\.rpc\("crm_card_phone_search", \{ p_query: query \}\)/);
    assert.match(wa, /data-wa-new-card="" disabled=\{making\} onClick=\{makeCard\}/);
    assert.match(wa, /crm\.createRecord\("hosts", \{ name, identifiers: \[\{ kind: "phone", value: t\.number \}\] \}/);
    assert.match(wa, /await crm\.linkWhatsApp\(threadId, rec\.id\)/);
    // the words in the side panel match real buttons
    assert.match(wa, /Link it to one, or make a card\.<\/p>\s*<button type="button" onClick=\{\(\) => setLinkOpen\(true\)\}[^>]*>Link to a card<\/button>\s*<button[^>]*onClick=\{makeCard\}/);
  });
  it("E Twilio's banner says sending is paused; PressOne only for +234", () => {
    assert.match(wa, /WhatsApp sending is paused: \$\{data\?\.disconnected_reason \|\| "Twilio refused the send\."\}/);
    assert.match(wa, /\{pressOneCanCall\(t\.number\) && <button type="button" data-wa-pressone=""/);
    assert.match(wa, /const pressOneCanCall = \(number\) => \/\^\\\+234\/\.test/);
  });
  it("F a banner when the inbox is off; owners and admins switch it in Health", () => {
    assert.match(wa, /\{list\.data && !live && \(\s*<p role="status" data-wa-not-live=""/);
    assert.match(health, /\{admin && \(\s*<button type="button" data-wa-inbox-live=/);
    // [TEST-MOD #4847 M48] the switch is per line (default Mingla US).
    assert.match(svc, /supabase\.rpc\("whatsapp_inbox_live_set", \{ p_on: on, p_reason: reason, p_line_key: lineKey \}\)/);
  });
});

describe("#4847 M47 Email", () => {
  it("I a reply goes to whoever last wrote to us, shown before writing", () => {
    assert.match(panel, /const replyAddr = data\?\.reply_to \|\| record\?\.email \|\| null;/);
    assert.match(panel, /data-email-reply-to="" [^>]*>To \{replyAddr\}/);
    assert.match(panel, /<CardEmailSheet open=\{replying\}[^>]*email=\{replyAddr\}/);
  });
  it("J Everyone first, Needs linking, Link to a card", () => {
    assert.match(email, /const \[scope, setScope\] = useState\("everyone"\);/);
    assert.match(email, /\[\["everyone", "Everyone"\], \["mine", "Mine"\]\]/);
    // #4847 W-8: the chip reads "Unlinked" so the row fits one line; "needs linking" stays in its aria-label.
    assert.match(email, /\["unlinked", "Unlinked", "Unlinked: needs linking to a card"\]/);
    assert.match(email, /data-email-link="" onClick=\{\(\) => setLinkOpen\(true\)\}/);
    assert.match(email, /await crm\.linkEmail\(row\.email_id, rec\.id\)/);
    assert.match(svc, /supabase\.rpc\("crm_email_link", \{ p_email: emailId, p_record: recordId \}\)/);
  });
  it("K the inline thread refreshes every 10 s, has Retry, and stays at the newest as frames load", () => {
    assert.match(panel, /setInterval\(\(\) => \{[^}]*load\(true\); \}, 10_000\)/);
    assert.match(panel, /data-email-thread-retry="" onClick=\{\(\) => load\(\)\}/);
    assert.match(panel, /el\.addEventListener\("load", onLoad, true\)/);
    assert.match(email, /const current = open \? items\.find\(\(t\) => t\.thread === open\.thread\) \|\| open : null;/);
  });
  it("R the empty list in plain words", () => {
    assert.match(email, /Admin isn't reading any mailbox yet\. An admin can switch one on in Automations › Health\./);
    assert.match(email, /No emails on your cards yet\. Switch to Everyone to see the whole team's\./);
  });
});

describe("#4847 M47 board, review, library", () => {
  it("N one button confirms the cards whose stage would not change", () => {
    assert.match(review, /data-review-unchanged="" onClick=\{\(\) => setUnchanged\(true\)\}[^>]*>Confirm cards whose stage wouldn’t change</);
    assert.match(svc, /supabase\.rpc\("crm_review_confirm_unchanged", \{ p_reason: reason \}\)/);
  });
  it("O the business is the folder title; the person shows under it only when known", () => {
    assert.deepEqual(folderTitle({ name: "Ada Lantern", business: "Lantern Room", person_known: true }), { title: "Lantern Room", subtitle: "Ada Lantern" });
    assert.deepEqual(folderTitle({ name: "Harmattan Club", business: "Harmattan Club", person_known: false }), { title: "Harmattan Club", subtitle: null });
    assert.deepEqual(folderTitle({ name: "Ada Lantern", business: "", person_known: true }), { title: "Ada Lantern", subtitle: null });
    assert.doesNotMatch(library, /"Person not known yet"/);
  });
  it("O Last activity is the default sort", () => {
    assert.equal(LIBRARY_SORTS[0].value, "last_activity");
    assert.match(library, /useState\("last_activity"\)/);
  });
  it("P the demo banner names bookings and Review opens Demos to link", () => {
    assert.equal(bannerWords(2), "2 demo bookings aren't on a host card yet (not in Demo booked)");
    assert.equal(bannerWords(0), "");
    assert.match(banner, /href=\{DEMOS_TO_LINK_HREF\}/);
    assert.doesNotMatch(banner, /href="#\/inbound"/);
    assert.equal(wantsDemosToLink(DEMOS_TO_LINK_HREF), true);
    assert.equal(wantsDemosToLink("#/work-board?view=pipeline"), false);
  });
  it("Q Overdue: newest first, more than 14 days folds into Older (N)", () => {
    const now = Date.parse("2026-12-14T12:00:00Z");
    const day = 86_400_000;
    const items = [
      { record_id: "a", due: new Date(now - 30 * day).toISOString() },
      { record_id: "b", due: new Date(now - 1 * day).toISOString() },
      { record_id: "c", due: new Date(now - 15 * day).toISOString() },
      { record_id: "d", due: new Date(now - 3 * day).toISOString() },
    ];
    const { recent, older } = overdueSplit(items, now);
    assert.deepEqual(recent.map((i) => i.record_id), ["b", "d"]);
    assert.deepEqual(older.map((i) => i.record_id), ["c", "a"]);
    assert.match(nextUp, /data-overdue-older=\{older\.length\}/);
    assert.match(nextUp, />Older \(\{older\.length\}\)</);
  });
});
