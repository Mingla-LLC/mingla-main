// #4847 S4b: the masked prefill (op "preview") and "Not you?" (op "not_you") on forms-submit action "flow".
// Hermetic: the real handler over an in-memory SubmitDb. The SQL side (expiry, used, revoked, other flow) is
// issue_4847_flows_followons.implementor.pg17.test.sql T-1.
// MINGLA-INVARIANT: I-4847-FLOW-PREFILL-MASKED-ONLY | issue #4847 | the preview answer carries only kind and masked name, phone and email; never a raw value, the card, the flow key or the token's state; it is rate-limited per IP.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { flowPreviewAnswer, handleFormsRequest, PREVIEW_PER_IP_MINUTE, resetTrackLimiter, type SubmitDb } from "./submit.ts";

const FLOW = "48475400-0000-4000-8000-000000000001";
const TOKEN = "A".repeat(20) + "b".repeat(20) + "-_9";
const ORIGIN = "https://usemingla.com";

function makeDb(preview: Record<string, unknown> | null) {
  const asked: string[] = [];
  const revoked: string[] = [];
  const db = {
    loadForm: () => Promise.reject(new Error("preview never loads the form")),
    countAttempts: () => Promise.resolve({ form10m: 0, ip24h: 0 }),
    recordAttempt: () => Promise.resolve(),
    submitCore: () => Promise.reject(new Error("no submit")),
    setLeadEvent: () => Promise.resolve(),
    trackEvent: () => Promise.resolve(),
    flowPreview: (f: string, t: string) => { asked.push(`${f}:${t}`); return Promise.resolve(preview); },
    flowNotYou: (f: string, t: string) => { revoked.push(`${f}:${t}`); return Promise.resolve(true); },
  } as unknown as SubmitDb;
  return { db, asked, revoked };
}
const deps = (db: SubmitDb) => ({ db, env: () => undefined, log: () => {} });
function post(b: Record<string, unknown>, ip = "198.51.100.54") {
  return new Request("https://fn/forms-submit", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(b),
  });
}

Deno.test("#4847 PV-1 the preview answers only the masked details", async () => {
  resetTrackLimiter();
  const m = makeDb({ kind: "outreach", flow_key: "host-qualify", used: false, known_card: true, crm_record_id: "x",
    masked: { name: "Kemi A.", phone: "+234 ••• 4554", email: "k•••@harmattan.club", raw_email: "kemi@harmattan.club" } });
  const res = await handleFormsRequest(post({ action: "flow", op: "preview", form_id: FLOW, token: TOKEN }), deps(m.db));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { preview: { kind: "outreach", masked: { name: "Kemi A.", phone: "+234 ••• 4554", email: "k•••@harmattan.club" } } });
  assertEquals(m.asked, [`${FLOW}:${TOKEN}`]);
});

Deno.test("#4847 PV-2 an unknown, expired, used or revoked token (the database answers nothing) gives no preview", async () => {
  resetTrackLimiter();
  const m = makeDb(null);
  const res = await handleFormsRequest(post({ action: "flow", op: "preview", form_id: FLOW, token: TOKEN }), deps(m.db));
  assertEquals(await res.json(), { preview: null });
  assertEquals(flowPreviewAnswer({ kind: "outreach", masked: {} }), { preview: null });
  assertEquals(flowPreviewAnswer({ kind: "admin", masked: { name: "X" } }), { preview: null });
});

Deno.test("#4847 PV-3 a malformed token or form is refused before the database is asked", async () => {
  resetTrackLimiter();
  const m = makeDb({ kind: "outreach", masked: { name: "Kemi A." } });
  for (const b of [{ token: "short" }, { token: TOKEN, form_id: "nope" }, {}]) {
    const res = await handleFormsRequest(post({ action: "flow", op: "preview", form_id: FLOW, ...b }), deps(m.db));
    assertEquals(res.status, 400);
  }
  assertEquals(m.asked.length, 0);
});

Deno.test("#4847 PV-4 the preview is rate-limited per IP", async () => {
  resetTrackLimiter();
  const m = makeDb(null);
  let last = 0;
  for (let i = 0; i <= PREVIEW_PER_IP_MINUTE; i++) {
    last = (await handleFormsRequest(post({ action: "flow", op: "preview", form_id: FLOW, token: TOKEN }, "203.0.113.7"), deps(m.db))).status;
  }
  assertEquals(last, 429);
  assertEquals(m.asked.length, PREVIEW_PER_IP_MINUTE);
  assertEquals((await handleFormsRequest(post({ action: "flow", op: "preview", form_id: FLOW, token: TOKEN }, "203.0.113.8"), deps(m.db))).status, 200);
});

Deno.test("#4847 PV-5 Not you? revokes the token and answers the same whatever the token was", async () => {
  resetTrackLimiter();
  const m = makeDb(null);
  const res = await handleFormsRequest(post({ action: "flow", op: "not_you", form_id: FLOW, token: TOKEN }), deps(m.db));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true });
  assertEquals(m.revoked, [`${FLOW}:${TOKEN}`]);
  assert(m.asked.length === 0, "Not you? never reads the details");
});
