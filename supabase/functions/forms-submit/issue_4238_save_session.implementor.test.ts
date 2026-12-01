// #4238 forms-submit action "save": unfinished answers reach forms_session_save
// with the session key, bounded context and no IP; malformed input is 400; a
// filled honeypot writes nothing; a save never fires an ad event.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleFormsRequest,
  resetTrackLimiter,
  SAVE_PER_IP_MINUTE,
  type SubmitDb,
} from "./submit.ts";

const FORM_ID = "42380000-0000-4000-8000-000000000010";
const KEY = "42380000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://usemingla.com";

function makeDb(
  answer: Record<string, unknown> | Error = {
    saved: true,
    accepted: ["name"],
    contact: { name: true, email: false, phone: false },
  },
) {
  const calls: Record<string, unknown>[] = [];
  const other: string[] = [];
  const db: SubmitDb = {
    adClient: {
      from() {
        other.push("adClient");
        throw new Error("no ad writes on save");
      },
    },
    loadForm() {
      other.push("loadForm");
      return Promise.resolve(null);
    },
    countAttempts() {
      other.push("countAttempts");
      return Promise.resolve({ form10m: 0, ip24h: 0 });
    },
    recordAttempt() {
      other.push("recordAttempt");
      return Promise.resolve();
    },
    submitCore() {
      other.push("submitCore");
      return Promise.resolve({});
    },
    setLeadEvent() {
      other.push("setLeadEvent");
      return Promise.resolve();
    },
    trackEvent() {
      other.push("trackEvent");
      return Promise.resolve();
    },
    saveSession(payload) {
      calls.push(payload);
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    },
  };
  return { db, calls, other };
}

function req(body: unknown, ip = "203.0.113.9"): Request {
  return new Request("https://x.supabase.co/functions/v1/forms-submit", {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      "x-forwarded-for": ip,
      "user-agent": "TestAgent/1.0",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const saveBody = (extra: Record<string, unknown> = {}) => ({
  action: "save",
  form_id: FORM_ID,
  session_key: KEY,
  answers: { name: "Ada Okafor" },
  last_field: "name",
  page_url: "https://usemingla.com/host?utm_source=meta",
  placement: "inline",
  utm: { source: "meta", content: "video-a" },
  ad: { click_id: "abcdefgh-1234", fbc: "fb.1.123.abc", click_source: "meta" },
  time_zone: "Africa/Lagos",
  hp: "",
  ...extra,
});

Deno.test("#4238 a save reaches forms_session_save with the session key and bounded context", async () => {
  resetTrackLimiter();
  const { db, calls, other } = makeDb();
  const fired: string[] = [];
  const res = await handleFormsRequest(req(saveBody()), {
    db,
    env: () => undefined,
    fire: new Proxy({}, {
      get(_t, k) {
        fired.push(String(k));
        return undefined;
      },
    }),
    log: () => {},
  });
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const body = await res.json();
  assertEquals(body.ok, true);
  assertEquals(body.saved, true);
  assertEquals(body.accepted, ["name"]);
  assertEquals(calls.length, 1);
  const p = calls[0];
  assertEquals(p.form_id, FORM_ID);
  assertEquals(p.session_key, KEY);
  assertEquals(p.answers, { name: "Ada Okafor" });
  assertEquals(p.last_field, "name");
  assertEquals(p.page_path, "/host");
  assertEquals(p.placement, "inline");
  assertEquals(p.utm, { source: "meta", content: "video-a" });
  assertEquals(p.ad, {
    click_source: "meta",
    click_id: "abcdefgh-1234",
    fbc: "fb.1.123.abc",
  });
  assertEquals(typeof p.today, "string");
  // Never an IP or a user agent; no submit, attempt, track or ad write; no ad event.
  assertEquals(JSON.stringify(p).includes("203.0.113.9"), false);
  assertEquals(JSON.stringify(p).includes("TestAgent"), false);
  assertEquals(other, []);
  assertEquals(fired, []);
});

Deno.test("#4238 ads off keeps no ad context", async () => {
  resetTrackLimiter();
  const { db, calls } = makeDb();
  await handleFormsRequest(
    req(
      saveBody({ ad: { tracking_opt_out: true, click_id: "abcdefgh-1234" } }),
    ),
    { db, env: () => undefined, log: () => {} },
  );
  assertEquals(calls[0].ad, {});
});

Deno.test("#4238 malformed saves are 400 and write nothing", async () => {
  resetTrackLimiter();
  const { db, calls } = makeDb();
  const deps = { db, env: () => undefined, log: () => {} };
  for (
    const bad of [
      saveBody({ form_id: "nope" }),
      saveBody({ session_key: "42380000-0000-1000-8000-0000000000a1" }),
      saveBody({ answers: null }),
      saveBody({ answers: ["x"] }),
      saveBody({ answers: "x" }),
      saveBody({ answers: { long: "x".repeat(17000) } }),
    ]
  ) {
    const res = await handleFormsRequest(req(bad), deps);
    assertEquals(res.status, 400);
    assertEquals((await res.json()).error, "validation");
  }
  const res = await handleFormsRequest(req("{not json"), deps);
  assertEquals(res.status, 400);
  await res.body?.cancel();
  assertEquals(calls.length, 0);
});

Deno.test("#4238 a filled honeypot looks fine and saves nothing", async () => {
  resetTrackLimiter();
  const { db, calls } = makeDb();
  const res = await handleFormsRequest(req(saveBody({ hp: "spam" })), {
    db,
    env: () => undefined,
    log: () => {},
  });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).saved, false);
  assertEquals(calls.length, 0);
});

Deno.test("#4238 the SQL's validation error is 400; any other failure is a JSON 500 with CORS", async () => {
  resetTrackLimiter();
  const deps1 = {
    db: makeDb(new Error("validation")).db,
    env: () => undefined,
    log: () => {},
  };
  const r1 = await handleFormsRequest(req(saveBody()), deps1);
  assertEquals(r1.status, 400);
  await r1.body?.cancel();
  const lines: string[] = [];
  const deps2 = {
    db: makeDb(new Error("boom")).db,
    env: () => undefined,
    log: (l: string) => lines.push(l),
  };
  const r2 = await handleFormsRequest(req(saveBody()), deps2);
  assertEquals(r2.status, 500);
  assertEquals(r2.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assertEquals((await r2.json()).error, "server");
  // Logs carry the form id only, never an answer.
  assertEquals(lines.some((l) => l.includes("Ada")), false);
});

Deno.test("#4238 the kill switch pauses saves; a bad origin is refused", async () => {
  resetTrackLimiter();
  const { db, calls } = makeDb();
  const r1 = await handleFormsRequest(req(saveBody()), {
    db,
    env: (n) => (n === "FORMS_KILL_SWITCH" ? "1" : undefined),
    log: () => {},
  });
  assertEquals(r1.status, 503);
  await r1.body?.cancel();
  const evil = new Request("https://x.supabase.co/functions/v1/forms-submit", {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      "content-type": "application/json",
    },
    body: JSON.stringify(saveBody()),
  });
  const r2 = await handleFormsRequest(evil, {
    db,
    env: () => undefined,
    log: () => {},
  });
  assertEquals(r2.status, 403);
  await r2.body?.cancel();
  assertEquals(calls.length, 0);
});

Deno.test("#4238 saves are rate limited per IP", async () => {
  resetTrackLimiter();
  const { db } = makeDb();
  const deps = {
    db,
    env: () => undefined,
    log: () => {},
    now: () => 1_000_000,
  };
  for (let i = 0; i < SAVE_PER_IP_MINUTE; i++) {
    const r = await handleFormsRequest(req(saveBody(), "198.51.100.7"), deps);
    assertEquals(r.status, 200);
    await r.body?.cancel();
  }
  const over = await handleFormsRequest(req(saveBody(), "198.51.100.7"), deps);
  assertEquals(over.status, 429);
  await over.body?.cancel();
  const other = await handleFormsRequest(req(saveBody(), "198.51.100.8"), deps);
  assertEquals(other.status, 200);
  await other.body?.cancel();
});

Deno.test("#4238 a runtime without the save seam answers saved:false", async () => {
  resetTrackLimiter();
  const { db } = makeDb();
  delete (db as { saveSession?: unknown }).saveSession;
  const res = await handleFormsRequest(req(saveBody()), {
    db,
    env: () => undefined,
    log: () => {},
  });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).saved, false);
});
