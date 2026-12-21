// #4238 Admin › Forms: "Save unfinished answers" and the Unfinished tab.
// Rules are tested on the pure model; components are rendered from their real
// source (esbuild + react-dom/server, the #4452 harness) with the services
// stubbed, so no network is touched.
//
//   U-A1  the switch sits on the Leads and lead label tab, off by default, and
//         stores capture.unfinished (off removes it); view-only is disabled.
//   U-A2  the tab: stats, rows (person + contact, form, n of m bar, utm_content,
//         left x ago, status badge) with Open and a wa.me WhatsApp link.
//   U-A3  the detail: answers so far (unanswered greyed), the timeline, the ad
//         source, Message on WhatsApp / Open Work card / Add to Hosts pipeline.
//   U-A4  the route: #/forms?tab=unfinished, and the tab shows the count.
//
// Run: node --test src/__tests__/issue4238_unfinished_forms_admin.implementor.test.js (from mingla-admin).
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHarness, readSrc } from "./support/issue4452Harness.js";

let h;
before(async () => {
  h = await buildHarness(`
import { renderToStaticMarkup as r } from "react-dom/server";
import * as M from "../../lib/formsModel.js";
import { RoutingTab } from "../../components/forms/RoutingTab.jsx";
import { UnfinishedTab, SessionDetail } from "../../components/forms/UnfinishedTab.jsx";
export { M };
export const routing = (p) => r(<RoutingTab edit={() => {}} {...p} />);
export const tab = (p) => r(<UnfinishedTab {...p} />);
export const detail = (p) => r(<SessionDetail busy={false} onAddToPipeline={() => {}} {...p} />);
`, {
    name: "issue4238-unfinished",
    stubs: {
      "context/ToastContext": "export const useToast = () => ({ addToast() {} });",
      "services/formsService": "export const crmChoices = () => Promise.resolve({ stages: [], team: [] }); export const formsErrorWords = (e) => e?.message || 'x'; export const getFormSession = () => new Promise(() => {}); export const linkFormSessionRecord = async () => ({});",
      "services/crmService": "export const createRecord = async () => ({}); export const newRequestKey = () => 'k';",
    },
  });
});

const DEF = () => ({
  v: 1, audience: "host",
  fields: [{ key: "name", type: "name", label: "Your name", required: true }],
  ads: { lead_on: true, goal: "call_booked" },
  routing: { card: { on: false } },
});

describe("#4238 U-A1 the Save unfinished answers switch", () => {
  it("setCapture stores capture.unfinished and off removes it", () => {
    const on = h.M.setCapture(DEF(), true);
    assert.deepEqual(on.capture, { unfinished: true });
    assert.equal("capture" in h.M.setCapture(on, false), false);
    assert.equal(h.M.CAPTURE_TITLE, "Save unfinished answers");
  });
  it("renders off by default with its one-line explanation, and disabled for view-only", () => {
    const html = h.routing({ def: DEF(), canEdit: true });
    assert.match(html, /data-capture-switch=""/);
    assert.match(html, /Save unfinished answers/);
    assert.match(html, /Keeps what people type before they press Send, so the team can follow up if they stop\./);
    const sw = html.slice(html.indexOf("data-capture-switch"));
    assert.match(sw, /aria-checked="false"|checked=""|data-state="off"/);
    const ro = h.routing({ def: h.M.setCapture(DEF(), true), canEdit: false });
    const roSw = ro.slice(ro.indexOf("data-capture-switch"));
    assert.match(roSw, /disabled=""/);
  });
});

const ROWS = [
  { id: "s1", form_id: "f1", form_name: "Host demo", name: "Ada Okafor", phone: "+2348012345678", email: "ada@adaevents.ng", answered_count: 4, field_count: 6, utm_content: "video-a", last_activity_at: new Date(Date.now() - 2 * 3600_000).toISOString(), badge: "card_made", work_card_id: "c1", card_number: 81 },
  { id: "s2", form_id: "f1", form_name: "Host demo", name: "Nnamdi", phone: null, email: null, answered_count: 1, field_count: 6, utm_content: null, last_activity_at: new Date().toISOString(), badge: "no_number" },
  { id: "s3", form_id: "f2", form_name: "Creators", name: "Chidi", phone: "+2348033334444", answered_count: 2, field_count: 5, last_activity_at: new Date().toISOString(), badge: "noted_existing" },
];

describe("#4238 U-A2 the Unfinished tab", () => {
  it("shows the four stats and a row per person with progress, ad, left and status", () => {
    const html = h.tab({ sessions: { status: "ready", data: { stats: { started_7d: 9, finished_7d: 4, left_with_contact_7d: 3, came_back_7d: 1 }, count: 3, rows: ROWS } }, forms: [{ id: "f1", name: "Host demo" }] });
    for (const words of ["Started this week", "Finished", "Left with name + number", "Came back and finished"]) assert.match(html, new RegExp(words.replace("+", "\\+")));
    assert.equal((html.match(/data-session-row=/g) || []).length, 3);
    assert.match(html, /Ada Okafor/);
    assert.match(html, /\+2348012345678 · ada@adaevents\.ng/);
    assert.match(html, /4 of 6/);
    assert.match(html, /aria-valuenow="67"/);
    assert.match(html, /video-a/);
    assert.match(html, /2h ago/);
    assert.match(html, /Card made/);
    assert.match(html, /No number/);
    assert.match(html, /Noted on existing/);
    assert.match(html, /href="https:\/\/wa\.me\/2348012345678"/);
    assert.equal((html.match(/href="https:\/\/wa\.me\//g) || []).length, 2, "no WhatsApp link without a number");
  });
  it("an empty list says what turns it on", () => {
    const html = h.tab({ sessions: { status: "ready", data: { stats: {}, count: 0, rows: [] } }, forms: [] });
    assert.match(html, /data-unfinished-empty=""/);
    assert.match(html, /Save unfinished answers/);
  });
  it("whatsappHref, sessionProgress and answerWords", () => {
    assert.equal(h.M.whatsappHref("+234 801 234 5678"), "https://wa.me/2348012345678");
    assert.equal(h.M.whatsappHref(null), null);
    assert.deepEqual(h.M.sessionProgress({ answered_count: 2, field_count: 5 }), { n: 2, m: 5, pct: 40, words: "2 of 5" });
    assert.equal(h.M.answerWords(["Reels", "Stories"]), "Reels, Stories");
    assert.equal(h.M.answerWords({ label: "Lagos, Nigeria" }), "Lagos, Nigeria");
    assert.equal(h.M.answerWords({ platform: "instagram", url: "https://instagram.com/ada" }), "https://instagram.com/ada");
  });
});

describe("#4238 U-A3 the detail", () => {
  const DATA = {
    session: { id: "s1", form_name: "Host demo", name: "Ada Okafor", phone: "+2348012345678", email: "ada@adaevents.ng", answered_count: 2, field_count: 3, badge: "card_made",
      answers: { name: "Ada Okafor", phone: "+2348012345678" }, utm: { source: "meta", campaign: "hosts-lagos", content: "video-a" }, click_source: "meta", page_path: "/host", crm_record_id: null },
    fields: [{ key: "name", label: "Your name" }, { key: "phone", label: "Phone number" }, { key: "venue", label: "What is the place called?" }],
    card: { id: "c1", number: 81, title: "Follow up", status: "todo" },
    timeline: [{ kind: "opened", at: "2026-11-30T10:00:00Z" }, { kind: "contact_saved", at: "2026-11-30T10:01:00Z" }, { kind: "last_answer", at: "2026-11-30T10:02:00Z", detail: "phone" }, { kind: "marked_unfinished", at: "2026-11-30T10:35:00Z" }, { kind: "card_made", at: "2026-11-30T10:35:00Z" }],
    can_add_to_pipeline: true,
  };
  it("answers so far, unanswered greyed, the timeline and the ad source", () => {
    const html = h.detail({ data: DATA });
    assert.match(html, /data-answer="venue" data-answered="no"/);
    assert.match(html, /Not answered/);
    assert.match(html, /data-answer="name" data-answered="yes"/);
    for (const words of ["Opened the form", "Name and number saved", "Last answer \\(phone\\)", "Marked unfinished", "Pipeline card made"]) assert.match(html, new RegExp(words));
    assert.match(html, /Ad: meta · meta · hosts-lagos · video-a/);
  });
  it("Message on WhatsApp, Open Work card and Grade and make a card", () => {
    const html = h.detail({ data: DATA });
    assert.match(html, /href="https:\/\/wa\.me\/2348012345678"[^>]*>.*Message on WhatsApp/);
    assert.match(html, /href="#\/work-board\?card=c1"/);
    // [TEST-MOD #4847] M60 (C-2, spec 5): a card is made only graded, so the button opens the response's grading.
    assert.match(html, /Grade and make a card/);
    const linked = h.detail({ data: { ...DATA, session: { ...DATA.session, crm_record_id: "r1" } } });
    assert.doesNotMatch(linked, /Grade and make a card/);
    assert.match(linked, /href="#\/outreach\?tab=hosts&amp;card=r1"/);
    const fields = h.M.sessionCardFields(DATA.session);
    assert.deepEqual(fields, { name: "Ada Okafor", source: "inbound", identifiers: [{ kind: "phone", value: "+2348012345678" }, { kind: "email", value: "ada@adaevents.ng" }], channel: "whatsapp", contact: "+2348012345678" });
    // [TEST-MOD #4847] M60: admin_form_session_link_record is dropped; the session's response panel grades and makes the card.
    assert.doesNotMatch(readSrc("components/forms/UnfinishedTab.jsx"), /linkFormSessionRecord/);
  });
});

describe("#4238 U-A4 the route and the tab count", () => {
  it("#/forms?tab=unfinished is a list tab", () => {
    assert.deepEqual(h.M.formsRoute("#/forms?tab=unfinished"), { id: null, tab: "unfinished" });
    assert.deepEqual(h.M.formsRoute("#/forms?tab=bogus"), { id: null, tab: null });
  });
  it("the sessions service calls stay (the Forms page itself is gone, #4847 S6: Unfinished lives in Flows › Responses)", () => {
    const svc = readSrc("services/formsService.js");
    assert.match(svc, /rpc\("admin_form_sessions", \{ p_form_id: formId, p_status: status \}\)/);
    assert.match(svc, /rpc\("admin_form_session_get", \{ p_id: id \}\)/);
    // [TEST-MOD #4847] M60: admin_form_session_link_record is dropped (the card is made graded from the response panel).
    assert.doesNotMatch(svc, /admin_form_session_link_record/);
  });
});
