// Issue #4847 M48 — two WhatsApp lines in Admin (Mingla US, Mingla Nigeria). The pure rules run here; the screens are
// pinned in source (CI has no browser); the database side is proven in SQL (issue_4847_m48_whatsapp_lines pg17).
//
//   W-1  the filter row: All | US n | NG n (unread in orange), Mine and Needs reply chips, remembered per person
//   W-2  every chat row has a line tag; the tag colours are tokens readable in light and dark
//   W-3  the composer: Sending as, the line's senders, not connected, switched off, "or reply from the phone"
//   W-4  New message: Send from defaults (the last line, +234 → Mingla Nigeria, else Mingla US), hidden lines
//   W-5  Health: one row per line, status words, Settings (name, owner, senders, the replies switch per line)
//   W-6  the thread header: line tag, Owner ▾, "Also on", "from phone" / "from Admin", the dividers
//   W-7  the card's WhatsApp opens New message; an alert's ?wa= opens the chat
//   W-8  the filter row stays on ONE line (WhatsApp and Email share its styles); a line that isn't connected can't be
//        picked in New message, and with no connected line the button is off and the sheet says why
//
// Run: node --test src/__tests__/issue4847_whatsapp_lines.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  composerBlock, defaultSendLine, importedDividerWords, inboxQuery, lineConnected, lineSegments, lineStatusWords, lineSubtitle,
  lineTagStyle, loadInboxFilters, newMessageHash, saveInboxFilters, sentFromWords, typedNumber, waLinkFromHash,
  windowClosedWords,
} from "../lib/whatsappLines.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const wa = read("components/messages/WhatsAppInbox.jsx");
const sheet = read("components/messages/WhatsAppNewMessage.jsx");
const health = read("components/work/ChannelsHealth.jsx");
const svc = read("services/crmService.js");
const css = read("globals.css");
const email = read("components/messages/EmailInbox.jsx");
const rowStyles = read("components/messages/filterRowStyles.js");

const US = { key: "us", label: "Mingla US", short_label: "US", provider: "twilio", mode: "api", status: "online", inbox_live: true, unread: 2, can_send: true };
const NG = { key: "ng", label: "Mingla Nigeria", short_label: "NG", provider: "meta", mode: "coexistence", status: "online", inbox_live: true, unread: 5, can_send: true };

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

describe("#4847 M48 W-1 the filter row", () => {
  it("All | US n | NG n with the unread counts", () => {
    assert.deepEqual(lineSegments([US, NG]).map((s) => [s.key, s.label, s.unread]), [["all", "All", 0], ["us", "US", 2], ["ng", "NG", 5]]);
    assert.match(wa, /lineSegments\(lines\)\.map/);
    assert.match(wa, /data-wa-line-unread=\{s\.key\} className="text-\[12px\] font-bold text-\[var\(--color-brand-500\)\]"/);
  });
  it("Mine replaces Everyone/Mine; off is everyone's; Needs reply is a chip", () => {
    assert.deepEqual(inboxQuery({ line: "ng", mine: true, needsReply: true }), { scope: "mine", filter: "needs_reply", line: "ng" });
    assert.deepEqual(inboxQuery({}), { scope: "everyone", filter: "all", line: null });
    assert.deepEqual(inboxQuery({ unlinked: true }).filter, "unlinked");
    assert.doesNotMatch(wa, /\["everyone", "Everyone"\], \["mine", "Mine"\]/);
    assert.match(wa, /\["mine", "Mine", [^\]]+\], \["needsReply", "Needs reply", [^\]]+\], \["unlinked", "Unlinked", "Unlinked: needs linking to a card"\]/);
    assert.match(svc, /supabase\.rpc\("whatsapp_inbox", \{ p_scope: scope, p_filter: filter, p_search: search, p_line: line \}\)/);
  });
  it("the choices are remembered per person, and a broken store never throws", () => {
    const st = memoryStorage();
    assert.deepEqual(loadInboxFilters("kunle@example.test", st), { line: "all", mine: false, needsReply: false, unlinked: false });
    assert.equal(saveInboxFilters("Kunle@example.test", { line: "ng", mine: true }, st), true);
    assert.deepEqual(loadInboxFilters("kunle@example.test", st), { line: "ng", mine: true, needsReply: false, unlinked: false });
    assert.deepEqual(loadInboxFilters("seth@example.test", st).line, "all", "another person starts fresh");
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    assert.equal(loadInboxFilters("x", broken).line, "all");
    assert.equal(saveInboxFilters("x", { line: "us" }, broken), false);
    st.m.set("mingla.admin.whatsapp.filters.bad@example.test", "{not json");
    assert.equal(loadInboxFilters("bad@example.test", st).line, "all");
    assert.match(wa, /useState\(\(\) => loadInboxFilters\(me\)\)/);
    assert.match(wa, /saveInboxFilters\(me, next\)/);
  });
});

describe("#4847 M48 W-2 line tags", () => {
  it("blue for Mingla US and green for Mingla Nigeria, as tokens", () => {
    assert.deepEqual(lineTagStyle("us"), { color: "var(--a-line-us-ink)", background: "var(--a-line-us-bg)" });
    assert.deepEqual(lineTagStyle("ng"), { color: "var(--a-line-ng-ink)", background: "var(--a-line-ng-bg)" });
    assert.match(wa, /<WhatsAppLineTag lineKey=\{t\.line_key\} short=\{t\.line_short\} label=\{t\.line_label\} \/>/);
  });
  it("the tag tokens are at least 4.5:1 in light and both dark blocks", () => {
    const lum = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    for (const k of ["us", "ng"]) {
      const ink = [...css.matchAll(new RegExp(`--a-line-${k}-ink:(#[0-9a-f]{6});`, "gi"))].map((m) => m[1]);
      const bg = [...css.matchAll(new RegExp(`--a-line-${k}-bg:(#[0-9a-f]{6});`, "gi"))].map((m) => m[1]);
      assert.equal(ink.length, 3, `${k}: light, dark (OS) and dark (toggle)`);
      for (let i = 0; i < 3; i++) assert.ok(ratio(ink[i], bg[i]) >= 4.5, `${k} ${i}: ${ratio(ink[i], bg[i]).toFixed(2)}`);
    }
  });
});

describe("#4847 M48 W-3 the composer", () => {
  it("names the line it sends as", () => {
    assert.match(wa, /data-wa-sending-as=""[^>]*>Sending as <b className="text-\[var\(--a-ink\)\]">\{ln\.label\}<\/b>/);
  });
  it("says why it cannot send, in order", () => {
    assert.equal(composerBlock({ line: NG, thread: { can_send: false } }), "Only the line's senders can send from Mingla Nigeria.");
    assert.equal(composerBlock({ line: { ...NG, status: "not_connected" }, thread: {} }), "Mingla Nigeria isn't connected yet.");
    assert.equal(composerBlock({ line: { ...NG, status: "disconnected" }, thread: {} }), "Mingla Nigeria is disconnected.");
    assert.equal(composerBlock({ line: { ...NG, status: "history_importing" }, thread: {} }), "", "sends are allowed while history imports");
    assert.equal(composerBlock({ line: { ...NG, inbox_live: false }, thread: {} }), "Replies from Mingla Nigeria are switched off.");
    assert.equal(composerBlock({ line: { ...US, inbox_live: false }, thread: {} }), "WhatsApp moves into Admin on launch day.");
    assert.equal(composerBlock({ line: NG, thread: { opted_out: true } }), "They wrote STOP. Do not contact them on WhatsApp.");
    assert.equal(composerBlock({ line: NG, thread: {}, card: { contact_rule: "do_not_contact" } }), "This card says Do not contact.");
    assert.equal(composerBlock({ line: NG, thread: {}, disconnected: true }), "Replies are off while WhatsApp is disconnected.");
    assert.equal(composerBlock({ line: US, thread: { can_send: true } }), "");
  });
  it("outside 24 hours a coexistence line adds the phone", () => {
    assert.equal(windowClosedWords(NG), "Outside the 24-hour window only an approved template can go, or reply from the Mingla Nigeria phone.");
    assert.equal(windowClosedWords(US), "Outside the 24-hour window only an approved template can go.");
    assert.equal(windowClosedWords(US, true), "Outside the 24-hour window only an approved template can go. No approved Twilio template yet.");
    assert.match(wa, /\{windowClosedWords\(ln, noTemplate\)\}/);
  });
});

describe("#4847 M48 W-4 New message: Send from", () => {
  it("defaults to the line the host last talked on, else +234 to Mingla Nigeria, else Mingla US", () => {
    assert.equal(defaultSendLine("+2348000011111", [US, NG]), "ng");
    assert.equal(defaultSendLine("+15550111222", [US, NG]), "us");
    assert.equal(defaultSendLine("+2348000011111", [US, NG], [{ line_key: "us", last_at: "2029-01-18T10:00:00Z" }]), "us");
    assert.equal(defaultSendLine("+15550111222", [US, NG], [
      { line_key: "us", last_at: "2029-01-17T10:00:00Z" }, { line_key: "ng", last_at: "2029-01-18T10:00:00Z" }]), "ng");
  });
  it("lines the person cannot send from are left out", () => {
    assert.equal(defaultSendLine("+2348000011111", [US, { ...NG, can_send: false }]), "us");
    assert.equal(defaultSendLine("+2348000011111", [US, { ...NG, can_send: false }], [{ line_key: "ng", last_at: "2029-01-18" }]), "us");
    assert.equal(defaultSendLine("+2348000011111", [{ ...US, can_send: false }, { ...NG, can_send: false }]), null);
    assert.match(sheet, /\.filter\(\(l\) => l\.can_send !== false\)/);
  });
  it("a typed number needs its country code", () => {
    assert.equal(typedNumber("+234 800 001 1111"), "+2348000011111");
    assert.equal(typedNumber("00234 800 001 1111"), "+2348000011111");
    assert.equal(typedNumber("0800 001 1111"), null);
    assert.equal(typedNumber("Harmattan Club"), null);
  });
  it("an existing chat opens; a new one starts at the template step", () => {
    assert.match(sheet, /\{busy \? "Opening…" : hasChat \? "Open the chat" : "Choose template"\}/);
    assert.match(sheet, /crm\.openWhatsAppThread\(chosen\.key, number, card\?\.id \|\| null\)/);
    assert.match(sheet, /onOpened\?\.\(r\.thread_id, \{ template: r\.created === true \}\)/);
    assert.match(svc, /supabase\.rpc\("whatsapp_thread_open", \{ p_line_key: lineKey, p_e164: number, p_record: recordId \}\)/);
    assert.match(wa, /data-wa-new="" onClick=\{\(\) => setNewOpen\(true\)\} className=\{BTN\}>New message<\/button>/);
  });
});

describe("#4847 M48 W-5 Health: one row per line", () => {
  it("status words", () => {
    assert.deepEqual(["not_connected", "connecting", "online", "disconnected"].map((s) => lineStatusWords({ status: s })),
      ["Not connected", "Connecting", "Online", "Disconnected"]);
    assert.equal(lineStatusWords({ status: "history_importing", history_progress: 62 }), "History importing 62%");
    assert.equal(lineSubtitle({ ...US, e164: "+17165550100" }), "+1 · Twilio · replies on");
    assert.equal(lineSubtitle(NG), "+234 · Meta direct · phone + Admin");
  });
  it("rows, Settings and the replies switch per line; no Connect button yet", () => {
    assert.match(health, /<WhatsAppLineRow key=\{l\.key\} line=\{l\}/);
    assert.match(health, /data-wa-line-settings=\{line\.key\} aria-expanded=\{open\} onClick=\{\(\) => setOpen\(\(o\) => !o\)\} className=\{BTN\}>Settings<\/button>/);
    assert.match(health, /Connected by engineering through Meta/);
    assert.doesNotMatch(health, />Connect</);
    assert.match(health, /crm\.updateWhatsAppLine\(line\.key, \{ label: label\.trim\(\), owner_email: owner \|\| null, senders \}\)/);
    assert.match(health, /\{admin && \(\s*<button type="button" data-wa-inbox-live=/);
    assert.match(health, /await crm\.setWhatsAppInboxLive\(on, null, line\.key\)/);
    assert.match(svc, /supabase\.rpc\("whatsapp_lines_list"\)/);
    assert.match(svc, /supabase\.rpc\("whatsapp_line_update", \{ p_key: key, p_patch: patch \}\)/);
  });
});

describe("#4847 M48 W-6 the chat", () => {
  it("the header: line tag, Owner ▾ (the side panel keeps Assign), Also on", () => {
    assert.match(wa, /<select data-wa-owner="" aria-label="Owner" value=\{t\.assignee_email \|\| ""\} onChange=\{\(e\) => assign\(e\.target\.value\)\}/);
    assert.match(wa, /<select data-wa-assign="" value=\{t\.assignee_email \|\| ""\} onChange=\{\(e\) => assign\(e\.target\.value\)\}/);
    assert.match(wa, /data-wa-also-on=\{o\.key\} onClick=\{\(\) => onOpen\?\.\(o\.thread_id\)\}/);
    assert.match(wa, />Also on \{o\.label\} · \{o\.messages\}/);
  });
  it("from phone / from Admin under our messages, and the dividers", () => {
    assert.equal(sentFromWords({ direction: "outbound", source: "phone", sent_by: "Kunle" }), "Kunle · from phone");
    assert.equal(sentFromWords({ direction: "outbound", source: "admin", sent_by: "Seth" }), "Seth · from Admin");
    assert.equal(sentFromWords({ direction: "outbound", source: "history", sent_by: "Kunle" }), "Kunle · from phone");
    assert.equal(sentFromWords({ direction: "inbound", source: "contact" }), "");
    assert.equal(sentFromWords({ direction: "outbound", source: "import" }), "");
    assert.equal(importedDividerWords([{ source: "history" }]), "Imported from the phone (history)");
    assert.equal(importedDividerWords([{ source: "import" }]), "Imported from the phone export");
    assert.match(wa, /<Divider>Live from here<\/Divider>/);
    assert.doesNotMatch(wa, /Kunle's line/);
  });
});

describe("#4847 M48 W-7 links into the inbox", () => {
  it("the card's WhatsApp opens New message; an alert opens the chat", () => {
    assert.equal(newMessageHash("+2348000011111", "rec-1"), "#/messages?tab=whatsapp&new=%2B2348000011111&record=rec-1");
    assert.deepEqual(waLinkFromHash("#/messages?tab=whatsapp&new=%2B2348000011111&record=rec-1"), { thread: null, number: "+2348000011111", record: "rec-1" });
    assert.deepEqual(waLinkFromHash("#/messages?tab=whatsapp&wa=t-1"), { thread: "t-1", number: null, record: null });
    assert.deepEqual(waLinkFromHash("#/messages"), { thread: null, number: null, record: null });
    assert.match(read("components/work/HostOverview.jsx"), /href=\{newMessageHash\(digits, record\.id\)\} data-contact-icon="whatsapp"/);
  });
});

describe("#4847 M48 W-8 the filter row fits one line; a line that isn't connected can't be picked", () => {
  it("the filter row never wraps: no flex-wrap, scrolls sideways with no visible scrollbar, tight chips", () => {
    assert.match(rowStyles, /export const FILTER_ROW = "admin-control-scroll [^"]*flex-nowrap[^"]*overflow-x-auto/);
    assert.doesNotMatch(rowStyles, /\bflex-wrap\b/);
    assert.match(css, /\.admin-control-scroll \{[^}]*scrollbar-width: none;/);
    assert.match(css, /\.admin-control-scroll::-webkit-scrollbar \{\s*display: none;/);
    // every button stays one line and keeps its width (the row scrolls rather than squeezing or wrapping)
    for (const fn of ["filterSegmentClass", "filterChipClass"]) {
      const body = rowStyles.slice(rowStyles.indexOf(`export function ${fn}`));
      assert.match(body.slice(0, body.indexOf("\n}")), /shrink-0 [^`]*whitespace-nowrap[^`]*px-2 text-\[12px\]/, fn);
    }
  });
  it("WhatsApp and Email both use the shared one-line row", () => {
    assert.match(wa, /<div data-wa-filter-row="" className=\{FILTER_ROW\}>/);
    assert.match(wa, /<span role="group" aria-label="Line" className=\{FILTER_SEGMENT\}>/);
    assert.match(wa, /className=\{filterChipClass\(filters\[k\] === true\)\}/);
    assert.match(wa, /aria-label=\{full\} title=\{full\}/);
    assert.match(email, /<div data-email-filter-row="" className=\{FILTER_ROW\}>/);
    assert.match(email, /className=\{filterChipClass\(filter === v\)\}/);
    for (const src of [wa, email]) {
      const row = src.slice(src.indexOf("filter-row=\"\""), src.indexOf('<input type="search"'));
      assert.doesNotMatch(row, /flex-wrap|"Needs linking"/);
    }
  });
  it("only online or history-importing lines are connected", () => {
    assert.equal(lineConnected(US), true);
    assert.equal(lineConnected({ ...NG, status: "history_importing" }), true);
    for (const status of ["not_connected", "connecting", "disconnected"]) assert.equal(lineConnected({ ...NG, status }), false, status);
    assert.equal(lineConnected({ key: "us" }), true, "an older payload with no status");
  });
  it("Send from defaults to the first connected line; none connected is null", () => {
    const ngOff = { ...NG, status: "not_connected" };
    assert.equal(defaultSendLine("+2348000011111", [US, ngOff]), "us", "a +234 number falls back to the connected line");
    assert.equal(defaultSendLine("+2348000011111", [US, ngOff], [{ line_key: "ng", last_at: "2029-01-18" }]), "us", "a chat on a line that isn't connected is skipped");
    assert.equal(defaultSendLine(null, [{ ...US, status: "disconnected" }, NG]), "ng");
    assert.equal(defaultSendLine("+15550111222", [{ ...US, status: "not_connected" }, ngOff]), null);
  });
  it("the sheet: a line that isn't connected is disabled, dimmed and reads Not connected yet; none connected says why", () => {
    assert.match(sheet, /const connected = useMemo\(\(\) => sendable\.filter\(lineConnected\), \[sendable\]\);/);
    assert.match(sheet, /const chosen = connected\.find\(\(l\) => l\.key === line\) \|\| null;/);
    assert.match(sheet, /const off = !lineConnected\(l\);/);
    assert.match(sheet, /<input type="radio" name="wa-send-from" value=\{l\.key\} disabled=\{off\} checked=\{!off && line === l\.key\}/);
    assert.match(sheet, /off \? "cursor-not-allowed border-\[var\(--a-line\)\] opacity-50"/);
    assert.match(sheet, /\{off \? "Not connected yet"/);
    assert.match(sheet, /data-wa-new-none-connected="" role="status"[^>]*>No WhatsApp line is connected yet, so nothing can be sent\./);
    assert.match(sheet, /data-wa-new-go="" disabled=\{!number \|\| !chosen \|\| busy\}/);
  });
});
