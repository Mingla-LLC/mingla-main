// #4847 E11 (SC-28) — a qualified lead through the real conversion path.
// MINGLA-INVARIANT: I-QUALIFIED-LEAD-ONCE | issue #4847 | the event id is qualified:<record>:<pipeline>; Meta,
//   TikTok and Reddit get HostQualifiedLead (custom), Snap gets nothing, the grade rides as lead_grade, and
//   the match keys and identity are the card's ad subject's (crm_qualified_leads.subject_id).
// Hermetic: the real fireAdConversion and the real senders over the in-memory table client, fetch captured.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { ConversionSendInput, SenderConnection, SenderResult } from "../adConversionFire.ts";
import { fireHostFunnelConversion } from "../hostFunnelConversion.ts";
import { sendMetaConversion } from "../metaCapi.ts";
import { buildRedditConversionBody } from "../redditCapi.ts";
import { sendSnapConversion } from "../snapCapi.ts";
import { sendTikTokConversion } from "../tiktokEvents.ts";
import { hostFakeDb } from "./hostFunnelFakeDb.issue4238.ts";

// deno-lint-ignore no-explicit-any
type Body = Record<string, any>;
const REC = "48470000-0000-4000-e000-000000000701";
const SUB = "48470000-0000-4000-e000-000000000702";
const EVENT = `qualified:${REC}:hosts`;

function capturing() {
  const bodies: Record<string, unknown> = {};
  const inputs: Array<[string, ConversionSendInput]> = [];
  const fetchFor = (channel: string) => (_u: string | URL | Request, init?: RequestInit) => {
    bodies[channel] = JSON.parse(String((init as { body?: unknown } | undefined)?.body ?? "null"));
    return Promise.resolve(new Response('{"events_received":1,"code":0}', { status: 200 }));
  };
  const conn = (c: SenderConnection): SenderConnection => ({ ...c, pixelId: "PIXEL", tokenEnvVar: "TOKEN" });
  const wrap = (channel: SenderResult["channel"]) => (input: ConversionSendInput, c: SenderConnection): Promise<SenderResult> => {
    inputs.push([channel, input]);
    const deps = { getToken: () => "token", fetchImpl: fetchFor(channel) as typeof fetch };
    if (channel === "meta") return sendMetaConversion(input, conn(c), deps);
    if (channel === "tiktok") return sendTikTokConversion(input, conn(c), deps);
    if (channel === "snap") return sendSnapConversion(input, conn(c), deps);
    if (channel === "reddit") { bodies.reddit = buildRedditConversionBody(input); return Promise.resolve({ channel, status: "sent" }); }
    return Promise.resolve({ channel, status: "skipped", reason: "no_google_click" });
  };
  return { bodies, inputs, fire: { senders: { meta: wrap("meta"), tiktok: wrap("tiktok"), snap: wrap("snap"), reddit: wrap("reddit"), google: wrap("google") } } };
}

function db() {
  return hostFakeDb({
    crm_qualified_leads: [{ event_id: EVENT, record_id: REC, pipeline: "hosts", grade: "A", label: "host", subject_id: `form:${SUB}`, status: "sending" }],
    form_submissions: [{ id: SUB, email: "ada@example.org", phone_e164: "+2348000000000" }],
    ad_match_contexts: [{ subject_type: "lead", subject_id: `form:${SUB}`, fbc: "fb.1.9.QUAL", fbp: "fb.1.9.FBP", ttp: "TTP", ad_tracking_opt_out: false, surface: "web", event_source_url: "https://usemingla.com/hosts" }],
    ad_attribution_touches: [],
    ad_connections: [],
  });
}

Deno.test("SC-28 a first A on an ad card sends HostQualifiedLead with the stable id, the grade and the form's match keys", async () => {
  const d = db();
  const c = capturing();
  const res = await fireHostFunnelConversion(d.client, { kind: "host_qualified_lead", eventId: EVENT, subjectType: "lead", subjectId: `${REC}:hosts`, leadSource: "grade" }, c.fire);
  assert(res?.ok, `fired: ${JSON.stringify(res)}`);
  const meta = (c.bodies.meta as { data: Array<Body> }).data[0];
  assertEquals(meta.event_name, "HostQualifiedLead");
  assertEquals(meta.event_id, EVENT);
  assertEquals(meta.user_data.fbc, "fb.1.9.QUAL");
  assertEquals(meta.custom_data.lead_grade, "A");
  assertEquals(meta.custom_data.content_category, "host_qualified_lead");
  const tt = (c.bodies.tiktok as { data: Array<Body> }).data[0];
  assertEquals(tt.event, "HostQualifiedLead");
  assertEquals(tt.event_id, EVENT);
  const rd = (c.bodies.reddit as { data: { events: Array<Body> } }).data.events[0];
  assertEquals(rd.type.custom_event_name, "HostQualifiedLead");
  assertEquals(c.bodies.snap, undefined, "Snap gets no qualified lead");
  const row = d.row("ad_conversions", (r) => r.event_id === EVENT);
  assertEquals(row?.event_type, "qualified_lead");
  assertEquals(row?.event_name, "HostQualifiedLead");
  assertEquals(row?.lead_label, "host");
});

Deno.test("SC-28 the same event again sends nothing more (one row, deduped)", async () => {
  const d = db();
  const c = capturing();
  await fireHostFunnelConversion(d.client, { kind: "host_qualified_lead", eventId: EVENT, subjectType: "lead", subjectId: `${REC}:hosts` }, c.fire);
  const sent = c.inputs.length;
  const again = await fireHostFunnelConversion(d.client, { kind: "host_qualified_lead", eventId: EVENT, subjectType: "lead", subjectId: `${REC}:hosts` }, c.fire);
  assertEquals(c.inputs.length, sent, "no sender ran the second time");
  assertEquals((d.tables.ad_conversions ?? []).filter((r) => r.event_id === EVENT).length, 1);
  assert(again?.deduped === true || again?.ok === true);
});

Deno.test("a qualified id with no queued row sends nothing", async () => {
  const d = db();
  const c = capturing();
  const res = await fireHostFunnelConversion(d.client, { kind: "host_qualified_lead", eventId: `qualified:${SUB}:hosts`, subjectType: "lead", subjectId: `${SUB}:hosts` }, c.fire);
  assertEquals(c.inputs.length, 0);
  assertEquals(res?.ok ?? false, false);
});
