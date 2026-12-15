// Issue #4847 P6 — Messages › WhatsApp and Email, incoming WhatsApp calls, calls in History, the
// upload link, per-card Pause / Skip / Stop and Health's channel lines, pinned in source and in the
// pure words model (CI has no browser; the browser half is run locally, see the P6 report).
//
//   C-1  Messages has WhatsApp and Email inboxes; the tab row wraps (390 px)
//   C-2  WhatsApp: the composer is only there inside the reply window, a template otherwise
//        (S39.5); STOP, Do not contact and launch day disable replies (S39.11, S31.20); there is
//        no outbound WhatsApp call button, only "Call back on PressOne" (S40.7)
//   C-3  every send goes through whatsapp-send (the server rule), never straight to Meta
//   C-4  a ringing bar on every page for incoming WhatsApp calls, with Answer and Decline (S40.1)
//   C-5  calls in History: Play and Read transcript only when the database says the viewer may
//        hear the call (admins and the card's owners); Undo for an outcome set from the call
//   C-6  the host card makes a What we need link; the card's runs have Pause, Skip and Stop
//   C-7  Health shows storage, cron, PressOne (with the back-fill), Gmail, WhatsApp and webhooks
//   C-8  the words: reply window, send states (S31.22), a call's line
//   C-10 History never renders an edit's metadata object (it crashed the card)
//   C-9  blanks are highlighted inside the email preview (the server's marked copy); Send me a test
//
// Run: node --test src/__tests__/issue4847_p6_channels.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callLine, historyDetail, sendStateWords, windowWords } from "../lib/channelsModel.js";
import { MESSAGES_TABS } from "../lib/messagesModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 P6 channels", () => {
  it("C-1 Messages has WhatsApp and Email, and the tab row wraps", () => {
    const ids = MESSAGES_TABS.map((t) => t.id);
    assert.ok(ids.includes("whatsapp") && ids.includes("email"));
    const body = read("components/messages/MessagesBody.jsx");
    assert.match(body, /tab === "whatsapp" && <WhatsAppInbox \/>/);
    assert.match(body, /tab === "email" && <EmailInbox \/>/);
    assert.match(body, /role="tablist" aria-label="Messages" className="flex shrink-0 flex-wrap/);
  });

  it("C-2 WhatsApp: composer inside the window only; STOP and Do not contact block; no WhatsApp call button", () => {
    const wa = read("components/messages/WhatsAppInbox.jsx");
    assert.match(wa, /: windowOpen \? \(/, "the text composer is gated on the reply window");
    assert.match(wa, />Send a template</);
    // [TEST-MOD #4847 M48] the composer's reasons (line, senders, STOP, Do not contact) are in lib/whatsappLines.js.
    const lines = read("lib/whatsappLines.js");
    assert.match(wa, /composerBlock\(/);
    assert.match(lines, /They wrote STOP\. Do not contact them on WhatsApp\./);
    assert.match(lines, /This card says Do not contact\./);
    assert.match(wa, /WhatsApp moves into Admin on launch day/);
    assert.match(wa, />Call back on PressOne</);
    assert.doesNotMatch(wa, /whatsAppCall\(|>Call on WhatsApp<|>WhatsApp call</, "no outbound WhatsApp call from a chat");
    assert.match(lines, /Imported from the phone export/);
  });

  it("C-3 sends go through whatsapp-send; nothing in Admin calls Meta", () => {
    const svc = read("services/crmService.js");
    assert.match(svc, /invokeFn\("whatsapp-send", \{ action: "send"/);
    for (const f of ["components/messages/WhatsAppInbox.jsx", "components/messages/WaCallBar.jsx", "services/crmService.js"]) {
      assert.doesNotMatch(read(f), /graph\.facebook\.com/);
    }
  });

  it("C-4 a ringing bar on every page, Answer and Decline", () => {
    assert.match(read("components/layout/AppShell.jsx"), /<WaCallBar \/>/);
    const bar = read("components/messages/WaCallBar.jsx");
    assert.match(bar, />Answer</);
    assert.match(bar, />Decline</);
    assert.match(bar, /getUserMedia\(\{ audio: true \}\)/);
    assert.ok(bar.includes(`{muted ? "Unmute" : "Mute"}`));
  });

  it("C-5 calls in History: Play and Read only when the viewer may hear; Undo for Set from the call", () => {
    const row = read("components/work/CallRow.jsx");
    assert.match(row, /call\.recording === "stored" && call\.can_hear &&/);
    assert.match(row, /call\.has_transcript && call\.can_hear &&/);
    assert.match(row, /Set from the call:/);
    assert.match(row, /data-call-undo/);
    assert.match(read("components/work/HostOverview.jsx"), /\{h\.call && <CallRow call=\{h\.call\}/);
    assert.match(read("services/crmService.js"), /invokeFn\("call-recording-fetch", \{ action: "play", call_id: callId \}\)/);
  });

  it("C-6 per-card Pause, Skip and Stop (the old What we need box gave way to setup packs, Seth 13 Dec)", () => {
    assert.doesNotMatch(read("components/work/HostOverview.jsx"), /UploadLinkBox/);
    const ca = read("components/work/CardAutomations.jsx");
    for (const a of ["pause", "resume", "skip", "stop"]) assert.match(ca, new RegExp(`data-run-act="${a}"`));
    assert.match(ca, /crm\.actOnCardRun\(run\.run_id, action/);
  });

  it("C-7 Health: storage, cron, PressOne back-fill, Gmail, WhatsApp import, webhooks", () => {
    const h = read("components/work/ChannelsHealth.jsx");
    for (const t of ["Storage", "Scheduled jobs", "PressOne calls", "Gmail mailboxes", "WhatsApp", "Webhooks, last 24 hours"]) assert.ok(h.includes(`title="${t}"`), t);
    assert.match(h, /data-pressone-backfill/);
    assert.match(h, /data-wa-import/);
    assert.match(read("pages/AutomationsPage.jsx"), /<ChannelsHealth \/>/);
  });

  it("C-9 blanks are highlighted inside the preview frame (S25.5)", () => {
    const a = read("pages/AutomationsPage.jsx");
    assert.match(a, /srcDoc=\{\(\(state\.data\?\.blanks \|\| \[\]\)\.length > 0 && state\.data\?\.marked_html\) \|\| state\.data\?\.html/);
    assert.match(a, /highlighted in the email below/);
    assert.match(a, /data-send-test=""/);
    assert.match(read("services/crmService.js"), /invokeFn\("forms-admin", \{ action: "test_card_email"/);
  });

  it("C-10 a History row never renders an object (an edit's metadata crashed the host card)", () => {
    assert.equal(historyDetail({ detail: { expires_at: "2029-02-01" }, reason: "Made a What we need link" }), "Made a What we need link");
    assert.equal(historyDetail({ detail: { call_id: "x" } }), "");
    assert.equal(historyDetail({ detail: "Missed call" }), "Missed call");
    const ho = read("components/work/HostOverview.jsx");
    assert.match(ho, /historyDetail\(h\)/);
    assert.doesNotMatch(ho, /\{h\.detail\}/, "the raw detail is never a React child");
  });

  it("C-8 the words", () => {
    assert.equal(windowWords(18 * 3600 + 5), "Free reply window: 18 h left");
    assert.equal(windowWords(0), "Reply window closed: templates only");
    assert.equal(windowWords(-5, true), "window closed");
    assert.equal(windowWords(300, true), "window 5 min left");
    assert.deepEqual([sendStateWords("sent").mark, sendStateWords("delivered").mark, sendStateWords("read").pill, sendStateWords("failed").label, sendStateWords(null).label],
      ["✓", "✓✓", true, "Not sent", "Sending"]);
    assert.equal(callLine({ direction: "outbound", provider: "pressone", answered: true, duration_seconds: 95, who: "Tao" }), "Outbound call · 1 min 35 s · Tao");
    assert.equal(callLine({ direction: "inbound", provider: "whatsapp", answered: false }), "Inbound WhatsApp call · not answered");
  });
});
