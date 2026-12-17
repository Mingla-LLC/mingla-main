// #4847 S10 (every free-tool report makes or matches a card): the edge side. Hermetic: the real forms-submit handler
// over an in-memory SubmitDb (flows_step and tool_follow_on_lead_ok faked), the real recordLabelledLead into the
// in-memory ad tables; and the real growth-tools-report follow-on reader over a fake rpc.
// MINGLA-INVARIANT: I-4847-TOOL-FOLLOW-ON-NO-SECOND-LEAD | issue #4847 | a follow-on from a tool report (entry point tool_report, or the card link it opens with) sends no Lead when the same person's tool report already sent one in the last 24 hours (tool_follow_on_lead_ok); any other response is never asked.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { ConversionSendInput, SenderResult } from "../_shared/adConversionFire.ts";
import { hostFakeDb } from "../_shared/__tests__/hostFunnelFakeDb.issue4238.ts";
import { handleFormsRequest, MIN_FILL_MS, type SubmitDb } from "./submit.ts";
import { readFollowOn } from "../growth-tools-report/index.ts";

const FLOW = "48475800-0000-4000-8000-000000000001";
const RESP = "48475800-0000-4000-8000-0000000000a1";
const TOKEN = "A".repeat(43);

function makeDb(leadOk: boolean | "throws") {
  const asked: string[] = [];
  const leadEvents: Record<string, string> = {};
  const ad = hostFakeDb({ ad_attribution_touches: [], ad_connections: [], form_submissions: [] });
  const db: SubmitDb = {
    adClient: ad.client,
    loadForm: () => Promise.resolve({ id: FLOW, key: "tool-follow-on", kind: "flow", audience: "host", status: "live", template: null, version: 1, definition: { fields: [] } as never }),
    countAttempts: () => Promise.resolve({ form10m: 0, ip24h: 0 }),
    recordAttempt: () => Promise.resolve(),
    submitCore: () => Promise.reject(new Error("a flow never goes through forms_submit_core")),
    setLeadEvent: (sub, id) => { leadEvents[sub] = id; return Promise.resolve(); },
    trackEvent: () => Promise.resolve(),
    flowStep: () => Promise.resolve({ response_id: RESP, next_step: { id: "grade_q", type: "questions" }, lead_send: true, lead_label: "host", form_key: "tool-follow-on" }),
    flowSave: () => Promise.resolve({ saved: true }),
    queueQualified: () => Promise.resolve(),
    toolLeadOk: (id) => { asked.push(id); return leadOk === "throws" ? Promise.reject(new Error("down")) : Promise.resolve(leadOk); },
  };
  return { db, asked, leadEvents };
}

const sent: ConversionSendInput[] = [];
const sender = (channel: SenderResult["channel"]) => (input: ConversionSendInput): Promise<SenderResult> => {
  sent.push(input);
  return Promise.resolve({ channel, status: "sent" });
};
const fire = { senders: { meta: sender("meta"), tiktok: sender("tiktok"), snap: sender("snap"), reddit: sender("reddit"), google: sender("google") } };
const deps = (db: SubmitDb) => ({ db, env: () => undefined, fire, log: () => {} });

function post(entry: string) {
  return new Request("https://fn/forms-submit", {
    method: "POST",
    headers: { origin: "https://usemingla.com", "content-type": "application/json", "x-forwarded-for": "198.51.100.58" },
    body: JSON.stringify({
      action: "flow", form_id: FLOW, response_key: crypto.randomUUID(), step_id: "about_you", entry_point: entry, token: TOKEN,
      contact: { name: "Ada Obi", email: "ada@harmattan-club.example", phone_e164: null, phone_country: null },
      page_url: "https://usemingla.com/apply/tool-follow-on", utm: {},
      ad: { fbc: "fb.1.1.Y", tracking_opt_out: false, page_url: "https://usemingla.com/apply/tool-follow-on" },
      hp: "", t_open_ms: MIN_FILL_MS + 4000,
    }),
  });
}

Deno.test("X-1 a tool follow-on after the person's tool Lead the same day sends no second Lead", async () => {
  const m = makeDb(false);
  const out = await (await handleFormsRequest(post("tool_report"), deps(m.db))).json();
  assertEquals(m.asked, [RESP]);
  assertEquals(out.lead_event_id, null);
  assertEquals(Object.keys(m.leadEvents).length, 0);
  assertEquals(out.response_id, RESP);
});

Deno.test("X-2 the card link a tool opened with is asked too; a fresh person still gets their one Lead", async () => {
  const m = makeDb(true);
  const out = await (await handleFormsRequest(post("outreach_link"), deps(m.db))).json();
  assertEquals(m.asked, [RESP]);
  assertEquals(out.lead_event_id, `lead:form:${RESP}`);
});

Deno.test("X-3 any other entry point is never asked and sends its Lead as before", async () => {
  const m = makeDb(false);
  const out = await (await handleFormsRequest(post("own_page"), deps(m.db))).json();
  assertEquals(m.asked, []);
  assertEquals(out.lead_event_id, `lead:form:${RESP}`);
});

Deno.test("X-4 adversarial: a failed check sends the Lead (one Lead per response still holds)", async () => {
  const m = makeDb("throws");
  const out = await (await handleFormsRequest(post("tool_report"), deps(m.db))).json();
  assertEquals(out.lead_event_id, `lead:form:${RESP}`);
});

function rpcStub(answer: unknown, error: unknown = null) {
  const calls: Array<Record<string, unknown>> = [];
  return { calls, client: { rpc: (_n: string, a: Record<string, unknown>) => { calls.push(a); return Promise.resolve({ data: answer, error }); } } };
}

Deno.test("F-1 the report page learns only whether there is a follow-on, then gets a same-site link with the token", async () => {
  const ask = rpcStub({ available: true, flow_key: "book-a-call-website", flow_name: "Book a call", token: TOKEN });
  assertEquals(await readFollowOn(ask.client, RESP, false), { available: true });
  assertEquals(ask.calls[0], { p_tool_lead: RESP, p_issue: false });
  const issue = rpcStub({ available: true, flow_key: "book-a-call-website", token: TOKEN });
  assertEquals(await readFollowOn(issue.client, RESP, true), { available: true, url: `/apply/book-a-call-website?t=${TOKEN}&ep=tool_report` });
});

Deno.test("F-2 adversarial: nothing offered, an error, a bad key or a bad token gives nothing (never a card id or name)", async () => {
  assertEquals(await readFollowOn(rpcStub(null).client, RESP, true), null);
  assertEquals(await readFollowOn(rpcStub(null, { message: "x" }).client, RESP, true), null);
  assertEquals(await readFollowOn(rpcStub({ available: true, flow_key: "../evil", token: TOKEN }).client, RESP, true), null);
  assertEquals(await readFollowOn(rpcStub({ available: true, flow_key: "ok-flow", token: "short" }).client, RESP, true), null);
  const out = await readFollowOn(rpcStub({ available: true, flow_key: "ok-flow", token: TOKEN, crm_record_id: "x", email: "a@b.c" }).client, RESP, true);
  assertEquals(Object.keys(out ?? {}).sort(), ["available", "url"]);
});
