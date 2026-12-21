// MINGLA-INVARIANT: I-4847-TOOL-ABOUT-BEFORE-REPORT | issue #4847 | a free tool's full report (and its follow-on) is returned only once "About your business" is saved (ICP, the questions, a city or Somewhere else); until then growth-tools-report answers 409 about_required and asks About with the emailed token.
// #4847 M60 (G-3): growth-tools-report holds the full report until About is saved, so an older page that sent only the
// email (no About) still gets its link, and the link asks About first. The server checks About (tool_about_save); the
// card waits for it (tool_report_card returns waiting_for_about; SQL: issue_4847_card_links.implementor.pg17 S-10).
//   R-1  no About saved: the report and the follow-on are refused (409 about_required), never the report body
//   R-2  the About step is asked with the emailed token; a wrong token is 403 and asks nothing
//   R-3  about_save: a wrong or incomplete About is 400 about_incomplete with what is missing; nothing is returned
//   R-4  about_save: a complete About is saved through tool_about_save and the report is returned
//   R-5  About already saved: the report is returned as before
//   R-6  the suite sets no process state at load and restores the environment and fetch after each test
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handler } from "./index.ts";

// This suite runs in the one-process Deno 2.x lane beside every other locally declared suite, so it changes no process
// state at load time (no shared harness that sets SUPABASE_URL and the service key on import): each test sets the
// environment and a fetch stub for itself and puts both back afterwards (an ari suite reads them; see #4847 retest).
const STUB_URL = "https://stub-4847-report.local";
type Row = Record<string, unknown>;
const jsonRes = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

async function withStub(
  rows: Row[],
  rpc: (fn: string, body: string) => Response | null,
  fn: (seen: Array<{ fn: string; body: string }>) => Promise<void>,
) {
  const keys = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] as const;
  const before = keys.map((k) => Deno.env.get(k));
  const innerFetch = globalThis.fetch;
  const seen: Array<{ fn: string; body: string }> = [];
  Deno.env.set("SUPABASE_URL", STUB_URL);
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "stub-service-role-key");
  globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const m = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (m) {
      const body = String(init?.body ?? "");
      seen.push({ fn: m[1], body });
      return Promise.resolve(rpc(m[1], body) ?? jsonRes(null));
    }
    if (url.pathname === "/rest/v1/tool_leads") {
      const id = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
      const cols = (url.searchParams.get("select") ?? "*").split(",").map((c) => c.trim());
      const hit = rows.filter((r) => r.id === id).map((r) => cols[0] === "*" ? r : Object.fromEntries(cols.map((c) => [c, r[c] ?? null])));
      return Promise.resolve(jsonRes(hit));
    }
    return Promise.resolve(jsonRes({ message: "not_found" }, 404));
  }) as typeof fetch;
  try {
    await fn(seen);
  } finally {
    globalThis.fetch = innerFetch;
    keys.forEach((k, i) => before[i] === undefined ? Deno.env.delete(k) : Deno.env.set(k, before[i] as string));
  }
}

async function post(body: unknown): Promise<{ status: number; body: Row }> {
  const res = await handler(new Request(`${STUB_URL}/functions/v1/growth-tools-report`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

const RUN = "7e7e7e7e-1111-4222-8333-444444444444";
const TOKEN = "t".repeat(43);
const CITY = "5c5c5c5c-1111-4222-8333-444444444444";
const ABOUT = { icp: "event_organizer", answers: { eo_freq: "a" }, country: "NG", region_id: CITY };

function lead(about: unknown = null) {
  return { id: RUN, tool: "events", lane: "web", status: "emailed", report: { secret_full: true }, input: { name: "Lantern Room" }, report_token: TOKEN, email: "host@example.test", about };
}

Deno.test("R-1 no About: the report and the follow-on are refused", async () => {
  await withStub([lead()], () => null, async () => {
    const r = await post({ run_id: RUN, token: TOKEN });
    assertEquals(r.status, 409);
    assertEquals(r.body.error, "about_required");
    assert(!JSON.stringify(r.body).includes("secret_full"), "no report body");
    const f = await post({ action: "follow_on", run_id: RUN, token: TOKEN, issue: true });
    assertEquals(f.status, 409);
    assertEquals(f.body.error, "about_required");
  });
});

Deno.test("R-2 the About step needs the emailed token", async () => {
  const step = { icp: "event_organizer", icp_choices: [], questions: [], prefill: {}, city: null, country: "NG", cities: [] };
  await withStub([lead()], (fn) => fn === "tool_about_questions" ? jsonRes(step) : null, async (seen) => {
    const ok = await post({ action: "about", run_id: RUN, token: TOKEN });
    assertEquals(ok.status, 200);
    assertEquals(ok.body.icp, "event_organizer");
    const bad = await post({ action: "about", run_id: RUN, token: "x".repeat(43) });
    assertEquals(bad.status, 403);
    assertEquals(seen.filter((x) => x.fn === "tool_about_questions").length, 1, "a wrong token asks nothing");
  });
});

Deno.test("R-3 a wrong or incomplete About is refused with what is missing", async () => {
  const refuse = (fn: string) => fn === "tool_about_save"
    ? jsonRes({ code: "22023", message: "about_incomplete", details: '["eo_freq"]', hint: null }, 400)
    : null;
  await withStub([lead()], refuse, async (seen) => {
    const shape = await post({ action: "about_save", run_id: RUN, token: TOKEN, about: { icp: "event_organizer" } });
    assertEquals(shape.status, 400);
    assertEquals(shape.body.error, "about_incomplete");
    assertEquals(seen.length, 0, "a wrong shape never reaches the server");
    const r = await post({ action: "about_save", run_id: RUN, token: TOKEN, about: ABOUT });
    assertEquals(r.status, 400);
    assertEquals(r.body.missing, ["eo_freq"]);
    assert(!JSON.stringify(r.body).includes("secret_full"), "no report body");
  });
});

Deno.test("R-4 a complete About is saved and the report returned", async () => {
  await withStub([lead()], (fn) => fn === "tool_about_save" ? jsonRes({ ok: true, card_state: "on_card" }) : null, async (seen) => {
    const r = await post({ action: "about_save", run_id: RUN, token: TOKEN, about: ABOUT });
    assertEquals(r.status, 200);
    assertEquals((r.body.report as Row).secret_full, true);
    const save = seen.find((x) => x.fn === "tool_about_save")!;
    assertEquals(JSON.parse(save.body).p_tool_lead, RUN);
    assertEquals(JSON.parse(save.body).p_about.region_id, CITY);
  });
});

Deno.test("R-5 About already saved: the report is returned as before", async () => {
  await withStub([lead(ABOUT)], () => null, async () => {
    const r = await post({ run_id: RUN, token: TOKEN });
    assertEquals(r.status, 200);
    assertEquals((r.body.report as Row).secret_full, true);
  });
});

Deno.test("R-6 the suite leaves the environment and fetch as it found them", async () => {
  const url = Deno.env.get("SUPABASE_URL");
  const f = globalThis.fetch;
  await withStub([lead()], () => null, async () => {
    assertEquals(Deno.env.get("SUPABASE_URL"), STUB_URL);
  });
  assertEquals(Deno.env.get("SUPABASE_URL"), url);
  assert(globalThis.fetch === f);
});
