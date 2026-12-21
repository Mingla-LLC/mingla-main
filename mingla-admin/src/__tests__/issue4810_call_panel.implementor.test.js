// Issue #4810 — the Calendar's call panel shows everything needed to reach the
// lead, and the Lead drawer reads in plain words (Spec v1 as amended by Spec v2:
// every form newest first; both phones when they differ).
//
//   T1  answerView: the social object reads "Instagram · @JT_VISUALS_STUIDIOS";
//       a phone is spaced with a tel: link; an unknown object never shows JSON.
//   T2  sourceLine and pageName: plain lines; no "/", no slug underscore, never
//       "meta" next to "No ad".
//   T3  Call panel with a lead: Join, Call, WhatsApp and Email; phone, email,
//       social and answers once each; two form cards newest first; two Phone
//       rows when the booking and form phones differ; one when they match by
//       digits.
//   T4  Without Leads access: the hidden-details line, no Call, WhatsApp or
//       Email.
//   T5  A cancelled call: no Join; Call stays.
//   T6  The Lead drawer uses the same rules (no JSON.stringify, no raw join).
//   T7  States: loading, no lead, a load error with Try again, and a read for
//       another person never shows here.
//   T8  The migration adds person_id by a checked patch and never an email.
//
// FAILS-ON-REVERT: putting JSON.stringify back in LeadDrawer fails T6; dropping
// the digits comparison shows two Phone rows for one number (T3); returning
// Call for a no-access read fails T4.
//
// Run: node --test src/__tests__/issue4810_call_panel.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { answerView, leadIdFromQuery, socialView, filterFromQuery, campaignWords, eventSourceLine, pageName, panelConsentLine, phoneDisplay, sourceLine } from "../lib/leadsModel.js";
import { callLeadView, callView, leadReadState, loadPersonLead } from "../lib/calendarCalls.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(SRC, "../..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const strip = (s) => s.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const PERSON = "48100000-0000-4000-8000-000000000001";
const CALL = {
  id: "48100000-0000-4000-8000-0000000000c1",
  lead_id: "48100000-0000-4000-8000-0000000000c1",
  person_id: PERSON,
  audience: "host",
  name: "Jide Taiwo",
  call_at: "2031-03-11T10:40:00Z",
  icp: "events",
  venue: "Harmattan Club",
  city: "Lagos",
  social_platform: "instagram",
  social_handle: null,
  social_url: "https://instagram.com/JT_VISUALS_STUIDIOS",
  work_url: "https://harmattan.example/work",
  website: "https://harmattan.example",
  booker_time_zone: "Africa/Lagos",
  meet_url: "https://meet.google.com/abc-defg-hij",
  event_url: "https://calendar.google.com/event?eid=x",
  status: "booked",
};
const BOOKING_EVENT = {
  id: "e-booking", source: "book_a_call", source_table: "book_call_leads", source_id: CALL.id, page_path: "/schedule",
  utm_source: "meta", utm_campaign: "ng_host_demo", ad: "none", summary: {}, occurred_at: "2031-03-01T11:00:00+00:00",
  booking: { audience: "host", phone: "+2347042950813", city: "Lagos" },
};
const FORM_NEW = {
  id: "e-form-new", source: "form", source_table: "form_submissions", source_id: "s1", page_path: "/apply/paid-host-demo",
  utm_source: "meta", utm_campaign: "ng_host_demo", ad: "meta_click", occurred_at: "2031-03-01T10:50:00+00:00",
  summary: { form_name: "Paid Host demo — Large events" },
  answers: {
    phone: "+2348031234567",
    values: [
      { key: "email", label: "Email", type: "email", value: "jide@private-mail.ng" },
      { key: "size", label: "How many guests?", type: "choice", value: { value: "500", label: "500 or more" } },
      { key: "social", label: "Your Instagram", type: "social", value: { url: "https://instagram.com/JT_VISUALS_STUIDIOS", platform: "instagram" } },
      { key: "mobile", label: "Phone", type: "phone", value: "+2348031234567" },
      { key: "city", label: "City", type: "short_text", value: "lagos" },
      { key: "extra", label: "Anything else", type: "group", value: { note: "Rooftop", nested: { a: 1 }, empty: "" } },
    ],
  },
};
const FORM_OLD = {
  id: "e-form-old", source: "form", source_table: "form_submissions", source_id: "s0", page_path: "/apply/host-waitlist",
  utm_source: null, utm_campaign: null, ad: "none", occurred_at: "2031-02-20T09:00:00+00:00",
  summary: { form_name: "Host waitlist" },
  answers: { phone: null, values: [{ key: "events", label: "Events a month", type: "choice", value: [{ label: "2" }, { label: "3" }] }, { key: "paid", label: "Paid events?", type: "yes_no", value: true }] },
};
const LEAD = { id: PERSON, email: "jide@private-mail.ng", name: "Jide Taiwo", marketing_consent: false, consent_at: null };
const ready = (events, lead = LEAD) => ({ status: "ready", data: { personId: PERSON, data: { lead, events, can: {} } }, error: null });
const noJson = (s) => !/[{}"]/.test(String(s)) || /^Came from|^Booked on/.test(String(s));

describe("#4810 T1: answerView", () => {
  it("the social object reads as the platform and handle, linking the https profile", () => {
    const v = answerView({ type: "social", value: { url: "https://www.instagram.com/JT_VISUALS_STUIDIOS/", platform: "instagram" } });
    assert.deepEqual(v, { text: "Instagram · @JT_VISUALS_STUIDIOS", href: "https://www.instagram.com/JT_VISUALS_STUIDIOS/", kind: "social" });
    assert.equal(answerView({ type: "social", value: { url: "http://instagram.com/x", platform: "instagram" } }).href, null, "https only");
  });
  it("a phone is spaced, with tel:", () => {
    assert.deepEqual(answerView({ type: "phone", value: "+2347042950813" }), { text: "+234 704 295 0813", href: "tel:+2347042950813", kind: "phone" });
    assert.equal(answerView({ type: "short_text", value: "+14155550134" }).text, "+1 415 555 0134", "an E.164 string is a phone");
    assert.equal(phoneDisplay("+447911123456"), "+44 7911123456");
    assert.equal(phoneDisplay("+233241234567"), "+233 241234567");
  });
  it("email, choice, list, yes/no and link read as words", () => {
    assert.deepEqual(answerView({ type: "email", value: "a@b.co" }), { text: "a@b.co", href: "mailto:a@b.co", kind: "email" });
    assert.equal(answerView({ type: "choice", value: { value: "x", label: "Large events" } }).text, "Large events");
    assert.equal(answerView({ value: [{ label: "A" }, { label: "B" }] }).text, "A, B");
    assert.equal(answerView({ value: true }).text, "Yes");
    assert.equal(answerView({ value: false }).text, "No");
    assert.deepEqual(answerView({ value: "https://jt.studio/work/" }), { text: "jt.studio/work", href: "https://jt.studio/work/", kind: "link" });
  });
  it("an unknown object never shows JSON", () => {
    for (const value of [{ note: "Rooftop", nested: { a: 1 } }, { a: { b: "c" } }, {}, [{}], { url: 3 }]) {
      const text = answerView({ type: "group", value }).text;
      assert.doesNotMatch(text, /[{}"]/, JSON.stringify(value));
    }
    assert.equal(answerView({ type: "group", value: { note: "Rooftop", nested: { a: 1 }, empty: "" } }).text, "Rooftop");
  });
});

describe("#4810 T2: sourceLine and pageName", () => {
  it("the JT events read as plain lines", () => {
    assert.equal(sourceLine(BOOKING_EVENT), 'Came from Meta, campaign "Ng host demo"');
    assert.equal(sourceLine({ ad: "meta_click" }), "Came from a Meta ad");
    assert.equal(sourceLine({ ad: "none" }), "Came straight to the site");
    assert.equal(sourceLine({ ad: "ads_off", utm_source: "meta" }), "Ad cookies off");
    assert.equal(campaignWords("ng_host-demo"), "Ng host demo");
    assert.equal(pageName("/schedule"), "Book a call page");
    assert.equal(pageName("/schedule/creators"), "Creator call page");
    assert.equal(pageName("/schedule/locals/"), "Local call page");
    assert.equal(pageName("/apply/paid-host-demo", "Paid Host demo — Large events"), "Paid Host demo — Large events");
    assert.equal(pageName("/apply/paid-host-demo"), "the website");
    assert.equal(pageName("/something"), "the website");
    assert.equal(eventSourceLine(BOOKING_EVENT), 'Book a call page · Came from Meta, campaign "Ng host demo"');
  });
  it("no line carries a path, a slug underscore, or meta beside No ad", () => {
    for (const e of [BOOKING_EVENT, FORM_NEW, FORM_OLD, { page_path: "/x/y_z", utm_source: "meta", ad: "none" }]) {
      const line = eventSourceLine(e);
      assert.doesNotMatch(line, /\//, line);
      assert.doesNotMatch(line, /_/, line);
      assert.ok(!(/meta/i.test(line) && /No ad/.test(line)), line);
    }
  });
  it("the consent line", () => {
    assert.equal(panelConsentLine(LEAD), "No marketing consent. One-to-one replies are fine.");
    assert.equal(panelConsentLine({ marketing_consent: true, consent_at: "2026-12-04T10:00:00Z" }), "Agreed to marketing email on 4 Dec 2026");
  });
});

describe("#4810 T3: the call panel with a lead", () => {
  const v = callView(CALL, "America/New_York");
  const lv = callLeadView(v, ready([BOOKING_EVENT, FORM_NEW, FORM_OLD]));
  it("the feed's person_id is the lead the panel loads", () => {
    assert.equal(v.personId, PERSON);
    assert.equal(v.leadHash, `#/inbound?lead=${PERSON}`);
    assert.equal(v.bookerLine, "11:40 AM their time, Lagos");
    assert.equal(callView({ ...CALL, call_at: "2031-03-11T23:30:00Z" }, "America/Los_Angeles").bookerLine, "Wednesday 12:30 AM their time, Lagos");
  });
  it("Join, Call, WhatsApp and Email render; Call and WhatsApp use the booking's phone", () => {
    assert.equal(lv.state, "ready");
    assert.equal(lv.actions.join, CALL.meet_url);
    assert.equal(lv.actions.call, "tel:+2347042950813");
    assert.equal(lv.actions.whatsapp, "https://wa.me/2347042950813");
    assert.deepEqual(lv.actions.email, { hash: `#/email?lead=${PERSON}`, label: "Email Jide" });
  });
  it("two Phone rows when the booking and form phones differ, each tagged", () => {
    assert.deepEqual(lv.phones.map((p) => [p.text, p.tag]), [["+234 704 295 0813", "from the booking"], ["+234 803 123 4567", "from the form"]]);
    assert.equal(lv.phones[1].tel, "tel:+2348031234567");
    assert.equal(lv.phones[1].whatsapp, "https://wa.me/2348031234567");
  });
  it("one Phone row when they match after removing spaces and symbols", () => {
    const same = { ...FORM_NEW, answers: { ...FORM_NEW.answers, phone: "+234 (704) 295-0813", values: [] } };
    const one = callLeadView(v, ready([BOOKING_EVENT, same]));
    assert.deepEqual(one.phones.map((p) => p.tag), ["from the booking"]);
    // No booking phone: the newest form's number drives Call and WhatsApp.
    const noBookingPhone = callLeadView(v, ready([{ ...BOOKING_EVENT, booking: { phone: null } }, FORM_NEW, { ...FORM_OLD, answers: { ...FORM_OLD.answers, phone: "+2348031234567" } }]));
    assert.deepEqual(noBookingPhone.phones.map((p) => p.tag), ["from the form"]);
    assert.equal(noBookingPhone.actions.call, "tel:+2348031234567");
  });
  it("two form cards, newest first, each under its own questions", () => {
    assert.deepEqual(lv.forms.map((f) => f.name), ["Paid Host demo — Large events", "Host waitlist"]);
    assert.deepEqual(lv.forms[0].answers.map((a) => [a.label, a.text]), [["How many guests?", "500 or more"], ["Anything else", "Rooftop"]]);
    assert.deepEqual(lv.forms[1].answers.map((a) => [a.label, a.text]), [["Events a month", "2, 3"], ["Paid events?", "Yes"]]);
  });
  it("phone, email, social and answers show once each; nothing reads as code", () => {
    const all = [...lv.phones.map((p) => p.text), lv.email.text, lv.social.text, ...lv.forms.flatMap((f) => f.answers.map((a) => a.text))];
    assert.equal(all.filter((t) => t === "jide@private-mail.ng").length, 1, "email once");
    assert.equal(all.filter((t) => t === "Instagram · @JT_VISUALS_STUIDIOS").length, 1, "social once");
    assert.equal(all.filter((t) => /803 123 4567/.test(t)).length, 1, "the form phone once");
    assert.ok(!all.some((t) => t.toLowerCase() === "lagos" && t !== lv.social.text), "City answer equal to About them is skipped");
    for (const t of all) assert.doesNotMatch(t, /[{}"]/, t);
    assert.equal(lv.email.href, "mailto:jide@private-mail.ng");
    assert.equal(lv.consent, "No marketing consent. One-to-one replies are fine.");
  });
  it("where they came from, in one plain line", () => {
    assert.equal(lv.cameFrom, 'Booked on the Book a call page after the form "Paid Host demo — Large events" · Came from Meta, campaign "Ng host demo"');
    assert.ok(noJson(lv.cameFrom));
  });
  it("the page renders each piece once, in the spec's order, buttons one line", () => {
    const page = strip(read("pages/ContentCalendarPage.jsx"));
    const panel = page.slice(page.indexOf("function CallPanel("), page.indexOf("function eventRow("));
    const order = ["data-call-when", "data-call-actions", "data-call-reach", "data-call-about", "data-call-told", "<DemoTaker", "data-call-came-from", "data-call-record", "data-call-lead="];
    let at = -1;
    for (const marker of order) {
      const next = panel.indexOf(marker);
      assert.ok(next > at, `${marker} after the previous section`);
      at = next;
    }
    assert.match(panel, /\{lv\.actions\.call && <a href=\{lv\.actions\.call\} data-call-dial=""/);
    assert.match(panel, /\{lv\.actions\.whatsapp && <a href=\{lv\.actions\.whatsapp\} target="_blank" rel="noopener noreferrer" data-call-whatsapp=""/);
    assert.match(panel, /\{lv\.actions\.email && <a href=\{lv\.actions\.email\.hash\} data-call-email=""/);
    assert.match(page, /const PANEL_ACTION = `inline-flex min-h-11 items-center whitespace-nowrap/, "action buttons never wrap to two lines");
    assert.match(panel, /lv\.phones\.map\(\(p\) => \(/);
    assert.match(panel, /lv\.forms\.map\(\(f\) => \(/);
    assert.match(panel, /loadPersonLead\(personId, getLead\)/, "the lead comes from admin_lead_get only");
    assert.doesNotMatch(panel, /JSON\.stringify/);
  });
});

describe("#4810 T4: without Leads access", () => {
  const v = callView(CALL, "America/New_York");
  const denied = { status: "error", data: null, error: { code: "42501", message: "not_authorized", personId: PERSON } };
  const lv = callLeadView(v, denied);
  it("says who can see the details and offers no Call, WhatsApp or Email", () => {
    assert.equal(lv.state, "no_access");
    assert.equal(lv.actions.call, null);
    assert.equal(lv.actions.whatsapp, null);
    assert.equal(lv.actions.email, null);
    assert.deepEqual(lv.phones, []);
    assert.equal(lv.email, null);
    assert.deepEqual(lv.forms, []);
    assert.equal(lv.actions.join, CALL.meet_url, "Join still works");
    const page = strip(read("pages/ContentCalendarPage.jsx"));
    assert.match(page, /\{lv\.state === "no_access" && <p[^>]*data-call-no-access="">Contact details are for teammates who can see Leads\. Ask an admin\.<\/p>\}/);
  });
});

describe("#4810 T5: a cancelled or declined call", () => {
  for (const status of ["cancelled", "declined"]) {
    it(`${status}: no Join; Call, WhatsApp and Email stay to rebook`, () => {
      const v = callView({ ...CALL, status }, "America/New_York");
      const lv = callLeadView(v, ready([BOOKING_EVENT, FORM_NEW]));
      assert.equal(v.off, true);
      assert.equal(lv.actions.join, null);
      assert.equal(lv.actions.call, "tel:+2347042950813");
      assert.ok(lv.actions.whatsapp);
      assert.ok(lv.actions.email);
    });
  }
  it("the page draws Join from the view, never from meetUrl alone", () => {
    const page = strip(read("pages/ContentCalendarPage.jsx"));
    assert.match(page, /\{lv\.actions\.join && <a href=\{lv\.actions\.join\}[^>]*data-call-meet=""/);
    assert.doesNotMatch(page, /\{v\.meetUrl && <a/);
  });
});

describe("#4810 T6: the response panel (which replaced the Lead drawer) never shows code", () => {
  // [TEST-MOD #4847] M60: the Lead drawer is retired; a person's answers open in Flows › Responses, whose panel shows
  // the server's question and answer words (flows_answer_lines), never a stored key or JSON.
  const panel = strip(read("components/flows/ResponsePanel.jsx"));
  it("answers are the server's words, never JSON", () => {
    assert.ok(!fs.existsSync(path.join(SRC, "components/leads/LeadDrawer.jsx")));
    assert.doesNotMatch(panel, /JSON\.stringify/);
    assert.doesNotMatch(panel, /adLine\(/);
    assert.match(panel, /<dt className="[^"]*">\{line\.question\}<\/dt><dd className="[^"]*">\{line\.answer\}<\/dd>/);
  });
  it("the JT social answer and source read as words in the drawer too", () => {
    const social = FORM_NEW.answers.values.find((a) => a.key === "social");
    assert.equal(answerView(social).text, "Instagram · @JT_VISUALS_STUIDIOS");
    assert.equal(eventSourceLine(FORM_NEW), 'Paid Host demo — Large events · Came from a Meta ad, campaign "Ng host demo"');
  });
});

describe("#4810 T7: states", () => {
  const v = callView(CALL, "America/New_York");
  it("loading: Join only, skeletons for Reach them and the forms", () => {
    const lv = callLeadView(v, { status: "loading", data: null, error: null });
    assert.equal(lv.state, "loading");
    assert.equal(lv.actions.join, CALL.meet_url);
    assert.equal(lv.actions.call, null);
    assert.ok(lv.social, "the booking's own social shows at once");
    const page = strip(read("pages/ContentCalendarPage.jsx"));
    assert.match(page, /\{lv\.state === "loading" && <PanelSkeleton label="Loading their details" \/>\}/);
    assert.match(page, /lv\.state === "loading" \? <PanelSkeleton label="Loading their forms" \/>/);
  });
  it("no person_id, or no lead row: No lead record yet", () => {
    assert.equal(callLeadView(callView({ ...CALL, person_id: null }, "America/New_York"), { status: "ready", data: null }).state, "none");
    assert.equal(leadReadState(PERSON, { status: "ready", data: { personId: PERSON, data: null } }), "none");
    const page = strip(read("pages/ContentCalendarPage.jsx"));
    assert.match(page, /No lead record for this booking yet\. <a href=\{v\.leadHash\}[^>]*>Open lead<\/a>/);
  });
  it("a load error says so and offers Try again", () => {
    assert.equal(leadReadState(PERSON, { status: "error", data: null, error: { message: "fetch failed", personId: PERSON } }), "error");
    const page = strip(read("pages/ContentCalendarPage.jsx"));
    assert.match(page, /Couldn’t load their details\.<\/span>\s*<Button[^>]*disabled=\{!online\} onClick=\{leadRead\.retry\}>Try again<\/Button>/);
  });
  it("a read for another person never shows in this panel", () => {
    const other = { status: "ready", data: { personId: "someone-else", data: { lead: LEAD, events: [BOOKING_EVENT] } } };
    assert.equal(callLeadView(v, other).state, "loading");
    assert.equal(leadReadState(PERSON, { status: "error", error: { code: "42501", personId: "someone-else" } }), "loading");
  });
  it("loadPersonLead tags the answer and the error with the person", async () => {
    assert.deepEqual(await loadPersonLead(PERSON, async (id) => ({ lead: { id } })), { personId: PERSON, data: { lead: { id: PERSON } } });
    await assert.rejects(loadPersonLead(PERSON, async () => { throw { code: "42501", message: "not_authorized" }; }), (e) => e.code === "42501" && e.personId === PERSON);
  });
});

describe("#4810 T8: the migration", () => {
  const dir = path.join(ROOT, "supabase/migrations");
  const file = fs.readdirSync(dir).find((f) => /^\d{14}_issue_4810_.*\.sql$/.test(f));
  const sql = file ? fs.readFileSync(path.join(dir, file), "utf8") : "";
  it("adds person_id by a checked patch on the installed admin_calendar_calls, never an email or phone", () => {
    assert.ok(file, "the #4810 migration exists");
    assert.match(sql, /pg_temp\.issue_4810_patch\(\s*'public\.admin_calendar_calls\(timestamptz, timestamptz, boolean\)'::regprocedure/);
    assert.match(sql, /'person_id', \(SELECT le\.lead_id FROM public\.lead_events le\s+WHERE le\.source_table = 'book_call_leads' AND le\.source_id = c\.id\)/);
    assert.match(sql, /RAISE EXCEPTION 'issue_4810 patch precondition failed/);
    assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /'email'|'phone'|phone_e164|email_key/);
  });
});

describe("#4810 follow-up: link-shaped social handles and Open lead", () => {
  it("a full profile link stored as the handle reads as the handle", () => {
    assert.equal(socialView("https://instagram.com/JT_VISUALS_STUIDIOS", "instagram", "https://instagram.com/JT_VISUALS_STUIDIOS").text, "Instagram · @JT_VISUALS_STUIDIOS");
    assert.equal(socialView("", "instagram", "https://instagram.com/JT_VISUALS_STUIDIOS?igsh=1").text, "Instagram · @JT_VISUALS_STUIDIOS");
    assert.equal(socialView("https://www.tiktok.com/@gracebeauty2", "tiktok", "https://www.tiktok.com/@gracebeauty2").text, "TikTok · @gracebeauty2");
    assert.equal(socialView("https://www.tiktok.com/@gracebeauty2", "tiktok", "tiktok.com/@gracebeauty2").text, "TikTok · @gracebeauty2");
  });
  it("a plain handle is unchanged", () => {
    assert.equal(socialView("https://instagram.com/name", "instagram", "@name").text, "Instagram · @name");
    assert.equal(socialView("https://instagram.com/name", "instagram", "name").text, "Instagram · @name");
  });
  it("Open lead carries the lead id only when there is a person_id", () => {
    assert.equal(callView(CALL, "America/New_York").leadHash, `#/inbound?lead=${PERSON}`);
    assert.equal(callView({ ...CALL, person_id: null }, "America/New_York").leadHash, "#/inbound");
  });
  it("the Leads list reads ?lead= from the address and never filters by it", () => {
    assert.equal(leadIdFromQuery(`lead=${PERSON}&label=x`), PERSON);
    assert.equal(leadIdFromQuery("lead=not-a-uuid"), null);
    assert.equal(leadIdFromQuery(""), null);
    assert.equal(filterFromQuery(`lead=${PERSON}`).lead, undefined);
    assert.deepEqual(filterFromQuery(`lead=${PERSON}`), {});
  });
  it("Open lead lands on Flows › Responses, the lead id kept in the address", async () => {
    // [TEST-MOD #4847] M60: the Leads list and its drawer are retired; #/inbound redirects to Responses.
    assert.ok(!fs.existsSync(path.join(SRC, "components/leads/LeadsList.jsx")));
    const { redirectHash } = await import("../lib/adminRoutes.js");
    assert.equal(redirectHash(`#/inbound?lead=${PERSON}`), `#/flows?tab=responses&lead=${PERSON}`);
    assert.equal(redirectHash("#/inbound"), "#/flows?tab=responses");
  });
});

// ---- Follow-up: the day's calls beside the open call; Join beside Meet ----
import { meetWindowPlan } from "../lib/calendarCalls.js";
import { CALENDAR_SIDE_KINDS, parseSide } from "../lib/panelStack.js";

describe("#4810 follow-up: meetWindowPlan", () => {
  it("1440 wide desktop: Meet takes the left half, Admin the right half", () => {
    const p = meetWindowPlan({ availWidth: 1440, availHeight: 860, availLeft: 0, availTop: 25, coarse: false });
    assert.equal(p.half, 720);
    assert.equal(p.features, "popup,left=0,top=25,width=720,height=860");
    assert.deepEqual(p.admin, { left: 720, top: 25, width: 720, height: 860 });
  });
  it("odd widths round down; a second screen's left edge is kept", () => {
    const p = meetWindowPlan({ availWidth: 1281, availHeight: 800, availLeft: -1281, availTop: 0, coarse: false });
    assert.equal(p.half, 640);
    assert.match(p.features, /^popup,left=-1281,top=0,width=640,height=800$/);
    assert.equal(p.admin.left, -1281 + 640);
  });
  it("a touch device, a narrow screen or unknown numbers get the plain link", () => {
    assert.equal(meetWindowPlan({ availWidth: 1440, availHeight: 860, coarse: true }), null);
    assert.equal(meetWindowPlan({ availWidth: 900, availHeight: 860, coarse: false }), null);
    assert.equal(meetWindowPlan({}), null);
  });
});

describe("#4810 follow-up: the day's list and the open call side by side", () => {
  const page = strip(read("pages/ContentCalendarPage.jsx"));
  it("a call in the day list opens as panel two through stack.openSide, kind call", () => {
    assert.match(page, /<DayPanel [^>]*onCall=\{\(id\) => stack\.openSide\(\{ kind: "call", id \}, \{ fresh: true \}\)\}/);
    assert.match(page, /usePanelStack\(search, setSearch, \{ kinds: CALENDAR_SIDE_KINDS \}\)/);
  });
  it("sidePanel draws a CallPanel for kind call; the list marks the open call", () => {
    assert.match(page, /const sidePanel = \(side, onClose\) => side\.kind === "call" \? \(\s*<CallPanel /);
    assert.match(page, /currentCall=\{stack\.side\?\.kind === "call" \? stack\.side\.id : null\}/);
    assert.match(page, /data-day-call=\{e\.callId\} aria-current=/);
    assert.match(page, /border-\[var\(--color-brand-800\)\] bg-\[var\(--color-brand-50\)\] shadow-\[inset_3px_0_0_var\(--color-brand-800\)\]/);
  });
  it("the address carries both: day=<date>&side=call:<id>", () => {
    const id = "48100000-0000-4000-8000-000000000002";
    assert.deepEqual(parseSide(`day=2026-12-07&side=call:${id}`, CALENDAR_SIDE_KINDS), { kind: "call", id });
    assert.equal(parseSide(`side=call:${id}`), null, "other pages do not accept call panels");
  });
  it("opening a call from the grid or week still uses panel one", () => {
    assert.match(page, /const openCall = \(id\) => openFirst\("call", id\);/);
  });
});

describe("#4810 follow-up: Join keeps the panel and sits beside Meet", () => {
  const page = strip(read("pages/ContentCalendarPage.jsx"));
  const join = page.slice(page.indexOf("const joinCall"), page.indexOf("const smallLink"));
  it("the handler never closes the panel and reuses one named window", () => {
    assert.ok(join.length > 200);
    assert.doesNotMatch(join, /onClose|closeFirst|closeSide/);
    assert.match(join, /window\.open\(url, MEET_WINDOW_NAME, plan\.features\)/);
    assert.match(join, /w\.focus\(\)/);
    assert.match(join, /window\.moveTo[\s\S]*window\.resizeTo/);
  });
  it("the link stays a real link, the label becomes Rejoin call, a blocked pop-up toasts", () => {
    assert.match(page, /<a href=\{lv\.actions\.join\} target="_blank"[^>]*onClick=\{\(event\) => joinCall\(event, lv\.actions\.join\)\}/);
    assert.match(page, /"Rejoin call" : "Join video call"/);
    assert.match(join, /Your browser opened the call in a tab\./);
    assert.match(join, /Allow pop-ups for Admin to get it side by side\./);
  });
});
