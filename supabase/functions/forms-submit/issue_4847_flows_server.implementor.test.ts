// #4847 S2 (Flows, server rules): the edge side. Hermetic: the real forms-submit handler over an in-memory SubmitDb
// (flows_step faked), the real recordLabelledLead into the in-memory ad tables, the real sender rule and the real
// growth-tools-book booking conversions over the fake ad backend.
// MINGLA-INVARIANT: I-4847-FLOW-STEP-ANSWER-NO-SCORE | issue #4847 | a flow step answer carries only the response id, the next step, the ending, the hand-off token and the Lead id; never a grade, a score or a question set result, even when the server row has them.
// MINGLA-INVARIANT: I-4847-FLOW-ONE-LEAD-PER-RESPONSE | issue #4847 | a flow sends one Lead per response, keyed form:<response id>, when About you is finished; later steps and the booking step send no second Lead.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { ConversionSendInput, SenderResult } from "../_shared/adConversionFire.ts";
import { hostFakeDb } from "../_shared/__tests__/hostFunnelFakeDb.issue4238.ts";
import { parseHostAdContext } from "../_shared/hostFunnelConversion.ts";
import { contactRuleStops, type GateSend } from "../forms-automation-sender/sender.ts";
import { recordBookingConversions, resolveFormLink } from "../growth-tools-book/bookingAdLead.ts";
import { flowClientAnswer, handleFormsRequest, MIN_FILL_MS, type SubmitDb } from "./submit.ts";

const FLOW = "48470000-0000-4000-8000-000000000001";
const RESP = "48470000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://usemingla.com";

function makeDb(stepAnswer: (p: Record<string, unknown>) => Record<string, unknown>) {
  const steps: Array<Record<string, unknown>> = [];
  const leadEvents: Record<string, string> = {};
  const queued: string[] = [];
  const attempts: string[] = [];
  const ad = hostFakeDb({ ad_attribution_touches: [], ad_connections: [], form_submissions: [] });
  const db: SubmitDb = {
    adClient: ad.client,
    loadForm: () => Promise.resolve({ id: FLOW, key: "host-qualify", kind: "flow", audience: "host", status: "live", template: null, version: 1, definition: { fields: [] } as never }),
    countAttempts: () => Promise.resolve({ form10m: 0, ip24h: 0 }),
    recordAttempt: (_h, _f, outcome) => { attempts.push(outcome); return Promise.resolve(); },
    submitCore: () => Promise.reject(new Error("a flow never goes through forms_submit_core")),
    setLeadEvent: (sub, id) => { leadEvents[sub] = id; return Promise.resolve(); },
    trackEvent: () => Promise.resolve(),
    flowStep: (p) => { steps.push(p); return Promise.resolve(stepAnswer(p)); },
    flowSave: () => Promise.resolve({ saved: true }),
    queueQualified: (id) => { queued.push(id); return Promise.resolve(); },
  };
  return { db, steps, leadEvents, queued, attempts, ad };
}

const sent: ConversionSendInput[] = [];
const sender = (channel: SenderResult["channel"]) => (input: ConversionSendInput): Promise<SenderResult> => {
  sent.push(input);
  return Promise.resolve({ channel, status: "sent" });
};
const fire = { senders: { meta: sender("meta"), tiktok: sender("tiktok"), snap: sender("snap"), reddit: sender("reddit"), google: sender("google") } };

function post(b: Record<string, unknown>) {
  return new Request("https://fn/forms-submit", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
    body: JSON.stringify(b),
  });
}
function step(over: Record<string, unknown> = {}) {
  return {
    action: "flow", form_id: FLOW, response_key: crypto.randomUUID(), step_id: "about_you", entry_point: "ad",
    contact: { name: "Tolu Bakare", email: "tolu@harmattan-club.example", phone_e164: "+2348031234418", phone_country: "NG" },
    page_url: "https://usemingla.com/apply/host", utm: { source: "meta", campaign: "hosts-lagos" },
    ad: { fbc: "fb.1.1.X", gbraid: "GBRAIDabc123456", tracking_opt_out: false, page_url: "https://usemingla.com/apply/host" },
    hp: "", t_open_ms: MIN_FILL_MS + 4000, ...over,
  };
}
const deps = (db: SubmitDb) => ({ db, env: () => undefined, fire, log: () => {} });

Deno.test("F-1 About you: one Lead keyed on the response, stored on it, and the qualified-lead queue is fed", async () => {
  const m = makeDb(() => ({ response_id: RESP, next_step: { id: "grade_q", type: "questions" }, lead_send: true, lead_label: "host", form_key: "host-qualify" }));
  const res = await handleFormsRequest(post(step()), deps(m.db));
  const out = await res.json();
  assertEquals(res.status, 200);
  assertEquals(out.response_id, RESP);
  assertEquals(out.next_step, { id: "grade_q", type: "questions" });
  assertEquals(out.lead_event_id, `lead:form:${RESP}`);
  assertEquals(m.leadEvents[RESP], out.lead_event_id);
  assertEquals(m.queued, [RESP]);
  assertEquals(m.steps[0].entry_point, "ad");
});

Deno.test("F-2 a later step (or a repeat of About you) whose response already has its Lead sends no second Lead", async () => {
  const m = makeDb(() => ({ response_id: RESP, next_step: { id: "book", type: "booking" }, lead_send: false, lead_label: "host" }));
  const before = sent.length;
  const out = await (await handleFormsRequest(post(step({ step_id: "grade_q", contact: {} , answers: { budget: "high" } })), deps(m.db))).json();
  assertEquals(out.lead_event_id, null);
  assertEquals(sent.length, before);
  assertEquals(Object.keys(m.leadEvents).length, 0);
});

Deno.test("F-3 adversarial: the server row carries a grade and a score; the visitor sees neither", async () => {
  const m = makeDb(() => ({
    response_id: RESP, next_step: { id: "book", type: "booking", grade: "A" }, grade: "A", score: 27, flow_grade: "A",
    lead_send: false, ending: null, handoff_token: "x".repeat(43), question_set: { score: 27 },
  }));
  const res = await handleFormsRequest(post(step({ step_id: "grade_q", contact: {} })), deps(m.db));
  const text = await res.text();
  assert(!/grade|score|question_set/i.test(text), text);
  const out = JSON.parse(text);
  assertEquals(Object.keys(out).sort(), ["ending", "handoff_token", "lead_event_id", "next_step", "ok", "response_id"]);
  assertEquals(out.next_step, { id: "book", type: "booking" });
  // The pure whitelist, directly.
  assertEquals(Object.keys(flowClientAnswer({ grade: "C", score: 3 }, null)).sort(), ["ending", "lead_event_id", "next_step", "ok", "response_id"]);
});

Deno.test("F-4 adversarial: a bot on About you gets a fake 200; the server step never runs", async () => {
  const m = makeDb(() => ({ response_id: RESP, lead_send: true }));
  for (const over of [{ hp: "bot@x.com" }, { t_open_ms: 100 }]) {
    const out = await (await handleFormsRequest(post(step(over)), deps(m.db))).json();
    assertEquals(out.response_id, null);
  }
  assertEquals(m.steps.length, 0);
  assertEquals(m.attempts, ["bot", "bot"]);
});

Deno.test("F-5 server refusals map to the page's errors; a bad key or step id is 400 before the database", async () => {
  for (const [code, status, error] of [["flow_paused", 410, "flow_paused"], ["flow_changed", 409, "form_changed"], ["validation", 400, "validation"], ["flow_closed", 410, "form_closed"]] as const) {
    const m = makeDb(() => { throw Object.assign(new Error(code), { message: code }); });
    m.db.flowStep = () => Promise.reject(new Error(code));
    const res = await handleFormsRequest(post(step({ contact: {} })), deps(m.db));
    assertEquals([res.status, (await res.json()).error], [status, error]);
  }
  const m = makeDb(() => ({}));
  assertEquals((await handleFormsRequest(post(step({ response_key: "nope" })), deps(m.db))).status, 400);
  assertEquals((await handleFormsRequest(post(step({ step_id: "Route!" })), deps(m.db))).status, 400);
  assertEquals(m.steps.length, 0);
});

Deno.test("F-5b final gate 3: a refused answer names its field (from the SQL DETAIL), so the page can mark it", async () => {
  for (const [message, field] of [
    ["validation: name", "name"], ["validation: email", "email"], ["validation: phone", "phone"],
    ["validation: field:venue", "venue"], ["validation: field:full_name", "full_name"],
    ["validation: answers", undefined], ["validation", undefined], ["validation: field:Bad-Key", undefined],
  ] as const) {
    const m = makeDb(() => ({}));
    m.db.flowStep = () => Promise.reject(new Error(message));
    const res = await handleFormsRequest(post(step()), deps(m.db));
    const body = await res.json();
    assertEquals([res.status, body.error, body.field], [400, "validation", field], message);
  }
  // Another refusal never carries a field.
  const m = makeDb(() => ({}));
  m.db.flowStep = () => Promise.reject(new Error("flow_changed: name"));
  const res = await handleFormsRequest(post(step()), deps(m.db));
  assertEquals([res.status, (await res.json()).field], [409, undefined]);
});

Deno.test("F-6 adversarial: a flow cannot be sent as one form (action submit)", async () => {
  const m = makeDb(() => ({}));
  const res = await handleFormsRequest(post({ action: "submit", idempotency_key: crypto.randomUUID(), form_id: FLOW, placement: "inline", answers: {}, hp: "", t_open_ms: MIN_FILL_MS + 10 }), deps(m.db));
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error, "use_flow");
});

Deno.test("F-7 gbraid and wbraid are kept on the ad context, and dropped with ads off", () => {
  const req = new Request("https://fn", { headers: { "x-forwarded-for": "1.2.3.4" } });
  const on = parseHostAdContext({ gbraid: "GBRAIDabc123456", wbraid: "WBRAIDxyz987654" }, req);
  assertEquals([on?.gbraid, on?.wbraid], ["GBRAIDabc123456", "WBRAIDxyz987654"]);
  const off = parseHostAdContext({ gbraid: "GBRAIDabc123456", wbraid: "WBRAIDxyz987654", tracking_opt_out: true }, req);
  assertEquals([off?.gbraid, off?.wbraid], [null, null]);
  assertEquals(parseHostAdContext({ gbraid: "bad id with spaces" }, req)?.gbraid, null);
});

Deno.test("F-8 the response's Lead stores gbraid on its match context", async () => {
  const m = makeDb(() => ({ response_id: RESP, lead_send: true, lead_label: "host", form_key: "host-qualify" }));
  await handleFormsRequest(post(step()), deps(m.db));
  assertEquals(m.ad.row("ad_match_contexts", (r) => r.subject_id === `form:${RESP}`)?.gbraid, "GBRAIDabc123456");
});

function gate(over: Partial<GateSend>, rule: string | null): GateSend {
  return {
    action: "send", send_id: "s", run_id: "r", attempts: 1, email_kind: "follow_up", step: {}, to: "a@b.co", is_test: false,
    person: {} as GateSend["person"], form: {} as GateSend["form"],
    card: { id: "c", name: "Harmattan Club", contact: null, pipeline: "hosts", label: "host", email: null, city: null, country: null,
            zone: null, icp: null, grade: null, stage: "prospect", owner_email: null, owner_name: null, contact_rule: rule },
    automation: { id: "a", name: null, origin: "form" }, ...over,
  };
}

Deno.test("F-9 Do not contact and Warm intro only stop follow-ups and card emails; a form's own confirmation and team alerts still go", () => {
  for (const rule of ["do_not_contact", "warm_intro_only"]) {
    assertEquals(contactRuleStops(gate({}, rule)), true, `${rule} follow-up`);
    assertEquals(contactRuleStops(gate({ email_kind: "confirmation", automation: { id: "a", name: null, origin: "pipeline" } }, rule)), true, `${rule} card email`);
    assertEquals(contactRuleStops(gate({ email_kind: "confirmation" }, rule)), false, `${rule} form confirmation`);
    assertEquals(contactRuleStops(gate({ email_kind: "team_alert" }, rule)), false, `${rule} team alert`);
  }
  assertEquals(contactRuleStops(gate({}, null)), false);
});

// growth-tools-book: a flow booking sends no second Lead, even with a changed email, and its Schedule is credited to
// the response's own click.
function bookingDb(rows: Record<string, Array<Record<string, unknown>>>) {
  const ad = hostFakeDb({ ad_attribution_touches: [], ad_connections: [], form_submissions: [], ...rows });
  return ad;
}

Deno.test("F-10 a flow booking (changed email) links to its response: no Lead; the Schedule is credited to form:<response>", async () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const ad = bookingDb({
    form_submissions: [{ id: RESP, email: "tolu@harmattan-club.example", lead_label: "host", created_at: "2026-12-16T11:00:00Z", is_test: false, form_id: FLOW }],
    forms: [{ id: FLOW, kind: "flow" }],
    book_call_leads: [{ id: "48470000-0000-4000-8000-0000000000b1", booking_key: "bk-1", email: "bookings@harmattan-club.example", name: "Tolu", venue: "Harmattan Club" }],
    ad_match_contexts: [{ subject_type: "lead", subject_id: `form:${RESP}`, fbc: "fb.1.1.X", fbp: "fb.1.2.Y", ad_tracking_opt_out: false, surface: "web",
                         event_source_url: "https://usemingla.com/apply/host", client_ip: "1.2.3.4", client_user_agent: "UA" }],
  });
  const link = await resolveFormLink(RESP, "bookings@harmattan-club.example", { supabaseUrl: "x", serviceKey: "y" }, { db: ad.client }, now);
  assertEquals(link, { id: RESP, label: "host", flow: true });
  const r = await recordBookingConversions("bk-1", "host", null, link, { supabaseUrl: "x", serviceKey: "y" }, { db: ad.client, fire });
  assertEquals(r.leadEventId, null, "the booking step sends no second Lead");
  assertEquals(r.goalEventId, "host_call:48470000-0000-4000-8000-0000000000b1");
  const conv = ad.row("ad_conversions", (c) => c.event_id === r.goalEventId);
  // The response's stored click was found (a booking-only lookup has no web context and skips every platform).
  const reasons = Object.values((conv?.provider_response ?? {}) as Record<string, { reason?: string }>).map((p) => p.reason);
  assert(reasons.length > 0 && !reasons.includes("no_web_context"), JSON.stringify(conv?.provider_response));
  assertEquals(ad.row("ad_conversions", (c) => String(c.event_id).startsWith("lead:")), undefined);
});

Deno.test("F-11 adversarial: a plain form's booking with another email is not linked (a direct booking keeps its own Lead)", async () => {
  const ad = bookingDb({
    form_submissions: [{ id: RESP, email: "tolu@harmattan-club.example", lead_label: "host", created_at: "2026-12-16T11:00:00Z", is_test: false, form_id: FLOW }],
    forms: [{ id: FLOW, kind: "form" }],
  });
  const link = await resolveFormLink(RESP, "someone@else.example", { supabaseUrl: "x", serviceKey: "y" }, { db: ad.client }, Date.parse("2026-12-16T12:00:00Z"));
  assertEquals(link, null);
});

Deno.test("F-12 Q4: a plain form's booking (same email) also credits its Schedule to the form submission's click", async () => {
  const ad = bookingDb({
    form_submissions: [{ id: RESP, email: "tolu@harmattan-club.example", lead_label: "host", created_at: "2026-12-16T11:00:00Z", is_test: false, form_id: FLOW }],
    forms: [{ id: FLOW, kind: "form" }],
    book_call_leads: [{ id: "48470000-0000-4000-8000-0000000000b2", booking_key: "bk-2", email: "tolu@harmattan-club.example", name: "Tolu", venue: "Harmattan Club" }],
    ad_match_contexts: [{ subject_type: "lead", subject_id: `form:${RESP}`, fbc: "fb.1.1.X", fbp: "fb.1.2.Y", ad_tracking_opt_out: false, surface: "web",
                         event_source_url: "https://usemingla.com/hosts", client_ip: "1.2.3.4", client_user_agent: "UA" }],
  });
  const link = await resolveFormLink(RESP, "tolu@harmattan-club.example", { supabaseUrl: "x", serviceKey: "y" }, { db: ad.client }, Date.parse("2026-12-16T12:00:00Z"));
  assertEquals(link, { id: RESP, label: "host" });
  const r = await recordBookingConversions("bk-2", "host", null, link, { supabaseUrl: "x", serviceKey: "y" }, { db: ad.client, fire });
  assertEquals(r.leadEventId, null);
  const conv = ad.row("ad_conversions", (c) => c.event_id === r.goalEventId);
  const reasons = Object.values((conv?.provider_response ?? {}) as Record<string, { reason?: string }>).map((p) => p.reason);
  assert(reasons.length > 0 && !reasons.includes("no_web_context"), JSON.stringify(conv?.provider_response));
});

Deno.test("F-13 adversarial: a direct booking (no form) keeps its own subject (its own opted-out context), never a form's click", async () => {
  const ad = bookingDb({
    book_call_leads: [{ id: "48470000-0000-4000-8000-0000000000b3", booking_key: "bk-3", email: "walkin@harmattan-club.example", name: "Walk In", venue: "Harmattan Club" }],
    ad_match_contexts: [{ subject_type: "lead", subject_id: `form:${RESP}`, fbc: "fb.1.1.X", ad_tracking_opt_out: false, surface: "web" }],
  });
  const r = await recordBookingConversions("bk-3", "host", null, null, { supabaseUrl: "x", serviceKey: "y" }, { db: ad.client, fire });
  const conv = ad.row("ad_conversions", (c) => c.event_id === r.goalEventId);
  const reasons = Object.values((conv?.provider_response ?? {}) as Record<string, { reason?: string }>).map((p) => p.reason);
  assert(reasons.includes("consent_rejected"), JSON.stringify(conv?.provider_response));
});
