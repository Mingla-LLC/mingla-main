// MINGLA-INVARIANT: I-4847-TOOL-ABOUT-BEFORE-REPORT | issue #4847 | a free tool's full report (and its follow-on) is returned only once "About your business" is saved (ICP, the questions, a city or Somewhere else); until then growth-tools-report answers 409 about_required and asks About with the emailed token.
// #4847 M60 (G-3): growth-tools-report holds the full report until About is saved, so an older page that sent only the
// email (no About) still gets its link, and the link asks About first. The server checks About (tool_about_save); the
// card waits for it (tool_report_card returns waiting_for_about; SQL: issue_4847_card_links.implementor.pg17 S-10).
//   R-1  no About saved: the report and the follow-on are refused (409 about_required), never the report body
//   R-2  the About step is asked with the emailed token; a wrong token is 403 and asks nothing
//   R-3  about_save: a wrong or incomplete About is 400 about_incomplete with what is missing; nothing is returned
//   R-4  about_save: a complete About is saved through tool_about_save and the report is returned
//   R-5  About already saved: the report is returned as before
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { installStub, post } from "../growth-tools-run/__tests__/harness_1734.ts";
import { handler } from "./index.ts";

const RUN = "7e7e7e7e-1111-4222-8333-444444444444";
const TOKEN = "t".repeat(43);
const CITY = "5c5c5c5c-1111-4222-8333-444444444444";
const ABOUT = { icp: "event_organizer", answers: { eo_freq: "a" }, country: "NG", region_id: CITY };

function lead(about: unknown = null) {
  return { id: RUN, tool: "events", lane: "web", status: "emailed", report: { secret_full: true }, input: { name: "Lantern Room" }, report_token: TOKEN, email: "host@example.test", about };
}

function rpcSpy(reply: (fn: string, body: string) => Response | null) {
  const seen: Array<{ fn: string; body: string }> = [];
  const inner = globalThis.fetch;
  globalThis.fetch = (input: Request | URL | string, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const m = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/);
    if (m) {
      const body = String(init?.body ?? "");
      seen.push({ fn: m[1], body });
      const r = reply(m[1], body);
      if (r) return Promise.resolve(r);
    }
    return inner(input, init);
  };
  return { seen, restore: () => { globalThis.fetch = inner; } };
}

const jsonRes = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

Deno.test("R-1 no About: the report and the follow-on are refused", async () => {
  const stub = installStub({ toolLeads: [lead()] });
  try {
    const r = await post(handler, { run_id: RUN, token: TOKEN });
    assertEquals(r.status, 409);
    assertEquals(r.body.error, "about_required");
    assert(!JSON.stringify(r.body).includes("secret_full"), "no report body");
    const f = await post(handler, { action: "follow_on", run_id: RUN, token: TOKEN, issue: true });
    assertEquals(f.status, 409);
    assertEquals(f.body.error, "about_required");
  } finally {
    stub.restore();
  }
});

Deno.test("R-2 the About step needs the emailed token", async () => {
  const stub = installStub({ toolLeads: [lead()] });
  const spy = rpcSpy((fn) => fn === "tool_about_questions" ? jsonRes({ icp: "event_organizer", icp_choices: [], questions: [], prefill: {}, city: null, country: "NG", cities: [] }) : null);
  try {
    const ok = await post(handler, { action: "about", run_id: RUN, token: TOKEN });
    assertEquals(ok.status, 200);
    assertEquals(ok.body.icp, "event_organizer");
    const bad = await post(handler, { action: "about", run_id: RUN, token: "x".repeat(43) });
    assertEquals(bad.status, 403);
    assertEquals(spy.seen.filter((s) => s.fn === "tool_about_questions").length, 1, "a wrong token asks nothing");
  } finally {
    spy.restore();
    stub.restore();
  }
});

Deno.test("R-3 a wrong or incomplete About is refused with what is missing", async () => {
  const stub = installStub({ toolLeads: [lead()] });
  const spy = rpcSpy((fn) => fn === "tool_about_save"
    ? jsonRes({ code: "22023", message: "about_incomplete", details: '["eo_freq"]', hint: null }, 400)
    : null);
  try {
    const shape = await post(handler, { action: "about_save", run_id: RUN, token: TOKEN, about: { icp: "event_organizer" } });
    assertEquals(shape.status, 400);
    assertEquals(shape.body.error, "about_incomplete");
    assertEquals(spy.seen.length, 0, "a wrong shape never reaches the server");
    const r = await post(handler, { action: "about_save", run_id: RUN, token: TOKEN, about: ABOUT });
    assertEquals(r.status, 400);
    assertEquals(r.body.missing, ["eo_freq"]);
    assert(!JSON.stringify(r.body).includes("secret_full"), "no report body");
  } finally {
    spy.restore();
    stub.restore();
  }
});

Deno.test("R-4 a complete About is saved and the report returned", async () => {
  const stub = installStub({ toolLeads: [lead()] });
  const spy = rpcSpy((fn) => fn === "tool_about_save" ? jsonRes({ ok: true, card_state: "on_card" }) : null);
  try {
    const r = await post(handler, { action: "about_save", run_id: RUN, token: TOKEN, about: ABOUT });
    assertEquals(r.status, 200);
    assertEquals(r.body.report.secret_full, true);
    const save = spy.seen.find((s) => s.fn === "tool_about_save")!;
    assertEquals(JSON.parse(save.body).p_tool_lead, RUN);
    assertEquals(JSON.parse(save.body).p_about.region_id, CITY);
  } finally {
    spy.restore();
    stub.restore();
  }
});

Deno.test("R-5 About already saved: the report is returned as before", async () => {
  const stub = installStub({ toolLeads: [lead(ABOUT)] });
  try {
    const r = await post(handler, { run_id: RUN, token: TOKEN });
    assertEquals(r.status, 200);
    assertEquals(r.body.report.secret_full, true);
  } finally {
    stub.restore();
  }
});
