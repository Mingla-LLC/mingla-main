// #4847 M60 (G-3, spec 7.1): growth-tools-gate's About step. The full report itself is held until About is saved by
// growth-tools-report (I-4847-TOOL-ABOUT-BEFORE-REPORT, declared in growth-tools-report/issue_4847_about_report.implementor.test.ts).
//   A-1  the About shape: an ICP and a city choice are required; "Somewhere else" (region_id null) is allowed
//   A-2  an email without About (an older page) is still captured and its link mailed; a wrong About is refused
//        (400 about_incomplete) before anything is saved; an unknown run is still the #1734 404
//   A-3  the server's missing list (tool_about_save DETAIL) is passed on
//   A-4  the About step answers {action:"about"} and refuses a bad run id
//   A-5  an unlock with an About saves it through tool_about_save before the email (the stub records the call)
// The pre-fills per tool (events size, pricing sessions and price, trips price, venue place type) and the server
// refusal are tested in SQL: supabase/migrations/__tests__/issue_4847_card_links.implementor.pg17.test.sql (S-7).
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { installStub, post } from "../growth-tools-run/__tests__/harness_1734.ts";
import { aboutMissing, handler, parseAbout } from "./index.ts";

const RUN = "4b4b4b4b-1111-4222-8333-444444444444";
const CITY = "5c5c5c5c-1111-4222-8333-444444444444";
const RUN2 = "4b4b4b4b-1111-4222-8333-555555555555";

Deno.test("A-1 the About shape", () => {
  assertEquals(parseAbout(null), null);
  assertEquals(parseAbout({ answers: {} , region_id: CITY }), null, "no ICP");
  assertEquals(parseAbout({ icp: "event_organizer", answers: {} }), null, "no city choice");
  assertEquals(parseAbout({ icp: "event_organizer", answers: { eo_size: "maybe!" }, region_id: CITY }), null, "a bad answer");
  assertEquals(parseAbout({ icp: "event_organizer", answers: {}, region_id: "not-a-uuid" }), null);
  const ok = parseAbout({ icp: "event_organizer", answers: { eo_size: "a", next: "b" }, country: "NG", region_id: CITY });
  assertEquals(ok, { icp: "event_organizer", answers: { eo_size: "a", next: "b" }, country: "NG", region_id: CITY });
  assertEquals(parseAbout({ icp: "event_organizer", answers: {}, region_id: null })?.region_id, null, "Somewhere else unlocks");
});

Deno.test("A-2 an older page (no About) still gets its link; a wrong About is refused before anything is saved; an unknown run is the #1734 404", async () => {
  const stub = installStub({
    toolLeads: [
      { id: RUN, tool: "events", lane: "web", status: "report_ready", report: { ok: true }, input: { name: "Lantern Room", city: "Lagos" }, report_token: null, email: null },
      { id: RUN2, tool: "events", lane: "web", status: "report_ready", report: { ok: true }, input: { name: "Lantern Room", city: "Lagos" }, report_token: null, email: null },
    ],
  });
  try {
    const old = await post(handler, { run_id: RUN, email: "host@example.test" });
    assertEquals(old.status, 200, "an older page without About still unlocks the email step");
    const row = stub.state.toolLeads.find((x) => x.id === RUN)!;
    assertEquals(row.email, "host@example.test", "the email is captured");
    assert(typeof row.report_token === "string" && (row.report_token as string).length >= 32, "the link token is minted");
    assert(stub.state.resendSends.some((s) => Array.isArray(s.to) && s.to[0] === "host@example.test"), "the link is mailed");

    const bad = await post(handler, { run_id: RUN2, email: "host2@example.test", about: { icp: "event_organizer", answers: {} } });
    assertEquals(bad.status, 400);
    assertEquals(bad.body.error, "about_incomplete");
    const row2 = stub.state.toolLeads.find((x) => x.id === RUN2)!;
    assertEquals(row2.email, null, "no email captured");
    assertEquals(row2.report_token, null, "no token minted");

    const unknown = await post(handler, { run_id: "6d6d6d6d-1111-4222-8333-444444444444", email: "host@example.test" });
    assertEquals(unknown.status, 404, "the run lookup comes first");
  } finally {
    stub.restore();
  }
});

Deno.test("A-3 the server's missing list is passed on", () => {
  assertEquals(aboutMissing('["eo_freq","city"]'), ["eo_freq", "city"]);
  assertEquals(aboutMissing("not json"), []);
  assertEquals(aboutMissing(undefined), []);
});

Deno.test("A-4 the About step refuses a bad run id", async () => {
  const r = await post(handler, { action: "about", run_id: "nope" });
  assertEquals(r.status, 400);
  assertEquals(r.body.error, "validation");
});

Deno.test("A-5 an unlock with About saves it through tool_about_save", async () => {
  const stub = installStub({
    toolLeads: [{ id: RUN, tool: "events", lane: "web", status: "report_ready", report: { ok: true }, input: { name: "Lantern Room", city: "Lagos" }, report_token: null, email: null }],
  });
  const seen: string[] = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (input: Request | URL | string, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/rpc/tool_about_save")) seen.push(String(init?.body ?? ""));
    return inner(input, init);
  };
  try {
    await post(handler, { run_id: RUN, email: "host@example.test", about: { icp: "event_organizer", answers: { eo_freq: "a" }, country: "NG", region_id: CITY } });
    assertEquals(seen.length, 1, "tool_about_save was called once");
    const sent = JSON.parse(seen[0]);
    assertEquals(sent.p_tool_lead, RUN);
    assertEquals(sent.p_about.icp, "event_organizer");
    assert(sent.p_about.region_id === CITY);
  } finally {
    globalThis.fetch = inner;
    stub.restore();
  }
});
