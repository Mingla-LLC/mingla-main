// #4847 E1 pressone-events and E7 whatsapp-webhook — implementor suite (SC-35, SC-36 store calls, SC-41 inbound).
// MINGLA-INVARIANT: I-WEBHOOK-SIGNED-OR-REFUSED | issue #4847 | E1 and E7 refuse a bad signature, a stale
//   timestamp (E1, 301 s), a replayed id (E1) and a body altered after signing, storing only the refusal.
// Hermetic: the real handlers over a scripted rpc. Fixtures are hand-built (fixtures/*.json); no real numbers.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handlePressOne,
  mapPressOne,
  toE164,
} from "../pressone-events/handler.ts";
import {
  handleWhatsAppWebhook,
  mapMessage,
} from "../whatsapp-webhook/handler.ts";
import { hmacSha256Hex } from "../_shared/outreachHttp.ts";

const P1 = JSON.parse(
  await Deno.readTextFile(
    new URL("./fixtures/issue_4847_pressone_assumed.json", import.meta.url),
  ),
);
const WA = JSON.parse(
  await Deno.readTextFile(
    new URL("./fixtures/issue_4847_whatsapp_cloud_api.json", import.meta.url),
  ),
);
const SECRET = "test-only-secret-not-real";
const NOW = 1_800_000_000_000;

type Call = { name: string; args: Record<string, unknown> };
function fakeRpc(calls: Call[], seen = new Set<string>()) {
  return (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "provider_webhook_record") {
      const key = args.p_dedupe_key as string | null;
      if (key && seen.has(key)) {
        return Promise.resolve({
          data: { id: null, duplicate: true },
          error: null,
        });
      }
      if (key) seen.add(key);
      return Promise.resolve({
        data: { id: calls.length, duplicate: false },
        error: null,
      });
    }
    if (name === "whatsapp_ingest_message") {
      return Promise.resolve({
        data: { message_id: "m-1", thread_id: "t-1" },
        error: null,
      });
    }
    return Promise.resolve({ data: { ok: true }, error: null });
  };
}

async function pressOneReq(
  body: string,
  opts: { ts?: number | string; sig?: string; secret?: string } = {},
) {
  const ts = String(opts.ts ?? Math.floor(NOW / 1000));
  const sig = opts.sig ??
    await hmacSha256Hex(
      opts.secret ?? SECRET,
      new TextEncoder().encode(`${ts}.${body}`),
    );
  return new Request("https://example.test/functions/v1/pressone-events", {
    method: "POST",
    body,
    headers: {
      "x-webhook-timestamp": ts,
      "x-webhook-signature": sig,
      "content-type": "application/json",
    },
  });
}
const p1deps = (
  calls: Call[],
  mode: "capture" | "process" = "process",
  seen?: Set<string>,
) => ({
  secret: () => SECRET,
  rpc: fakeRpc(calls, seen),
  mode: () => Promise.resolve(mode),
  now: () => NOW,
  log: () => {},
});

Deno.test("E1: a valid signature is stored and, in process mode, the call is ingested", async () => {
  const calls: Call[] = [];
  const res = await handlePressOne(
    await pressOneReq(JSON.stringify(P1.call_completed)),
    p1deps(calls),
  );
  assertEquals(res.status, 200);
  const ingest = calls.find((c) => c.name === "crm_call_ingest");
  assert(ingest, "ingested");
  assertEquals(
    (ingest.args.p_call as Record<string, unknown>).number,
    "+2348000000101",
  );
  assertEquals((ingest.args.p_call as Record<string, unknown>).answered, true);
  assertEquals(
    (ingest.args.p_call as Record<string, unknown>).extension,
    "101",
  );
  assert(calls.some((c) => c.name === "provider_webhook_done"));
});

Deno.test("E1: capture mode stores a webhook.test and does nothing else", async () => {
  const calls: Call[] = [];
  const res = await handlePressOne(
    await pressOneReq(JSON.stringify(P1.webhook_test)),
    p1deps(calls, "capture"),
  );
  assertEquals(res.status, 200);
  assertEquals(calls.map((c) => c.name), ["provider_webhook_record"]);
  assertEquals(calls[0].args.p_signature_ok, true);
});

Deno.test("E1: a wrong signature is refused with 401 and only the refusal is stored", async () => {
  const calls: Call[] = [];
  const res = await handlePressOne(
    await pressOneReq(JSON.stringify(P1.call_completed), {
      secret: "another-secret",
    }),
    p1deps(calls),
  );
  assertEquals(res.status, 401);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].args.p_signature_ok, false);
  assertEquals(calls[0].args.p_payload, null);
});

Deno.test("E1: a timestamp 301 s old is refused even with a right signature", async () => {
  const calls: Call[] = [];
  const res = await handlePressOne(
    await pressOneReq(JSON.stringify(P1.call_completed), {
      ts: Math.floor(NOW / 1000) - 301,
    }),
    p1deps(calls),
  );
  assertEquals(res.status, 401);
  assert(!calls.some((c) => c.name === "crm_call_ingest"));
});

Deno.test("E1: a missing timestamp is refused", async () => {
  const calls: Call[] = [];
  const res = await handlePressOne(
    await pressOneReq(JSON.stringify(P1.call_completed), { ts: "" }),
    p1deps(calls),
  );
  assertEquals(res.status, 401);
});

Deno.test("E1: a body changed after signing is refused", async () => {
  const body = JSON.stringify(P1.call_completed);
  const good = await pressOneReq(body);
  const tampered = new Request(good.url, {
    method: "POST",
    headers: good.headers,
    body: body.replace("101", "102"),
  });
  const calls: Call[] = [];
  const res = await handlePressOne(tampered, p1deps(calls));
  assertEquals(res.status, 401);
  assert(!calls.some((c) => c.name === "crm_call_ingest"));
});

Deno.test("E1: a replayed event id does nothing the second time", async () => {
  const calls: Call[] = [];
  const seen = new Set<string>();
  const body = JSON.stringify(P1.call_completed);
  assertEquals(
    (await handlePressOne(
      await pressOneReq(body),
      p1deps(calls, "process", seen),
    )).status,
    200,
  );
  const res = await handlePressOne(
    await pressOneReq(body),
    p1deps(calls, "process", seen),
  );
  assertEquals(res.status, 200);
  assertEquals((await res.json()).duplicate, true);
  assertEquals(calls.filter((c) => c.name === "crm_call_ingest").length, 1);
});

Deno.test("E1: sha256= prefix accepted; no secret gives 503; bad JSON with a good signature gives 400", async () => {
  const calls: Call[] = [];
  const body = JSON.stringify(P1.recording_ready);
  const sig = "sha256=" +
    await hmacSha256Hex(
      SECRET,
      new TextEncoder().encode(`${Math.floor(NOW / 1000)}.${body}`),
    );
  assertEquals(
    (await handlePressOne(await pressOneReq(body, { sig }), p1deps(calls)))
      .status,
    200,
  );
  assert(calls.some((c) => c.name === "crm_call_recording_ready"));
  const no = await handlePressOne(await pressOneReq(body), {
    ...p1deps([]),
    secret: () => null,
  });
  assertEquals(no.status, 503);
  assertEquals((await no.json()).code, "keys_missing");
  assertEquals(
    (await handlePressOne(await pressOneReq("{not json"), p1deps([]))).status,
    400,
  );
});

Deno.test("E1: mapping turns a missed inbound call into an unanswered inbound call; numbers become E.164", () => {
  const m = mapPressOne(P1.call_missed);
  assertEquals(m.call?.direction, "inbound");
  assertEquals(m.call?.answered, false);
  assertEquals(toE164("08000000101"), "+2348000000101");
  assertEquals(toE164("2348000000101"), "+2348000000101");
  assertEquals(toE164("abc"), null);
});

// ── E7 WhatsApp ──
async function waReq(
  payload: unknown,
  secret = SECRET,
  mutate?: (s: string) => string,
) {
  const body = JSON.stringify(payload);
  const sig = "sha256=" +
    await hmacSha256Hex(secret, new TextEncoder().encode(body));
  return new Request("https://example.test/functions/v1/whatsapp-webhook", {
    method: "POST",
    body: mutate ? mutate(body) : body,
    headers: { "x-hub-signature-256": sig },
  });
}
const waDeps = (calls: Call[], extra: Record<string, unknown> = {}) => ({
  appSecret: () => SECRET,
  verifyToken: () => Promise.resolve("verify-token-0123456789"),
  rpc: fakeRpc(calls),
  log: () => {},
  ...extra,
});

Deno.test("E7: Meta's verify handshake answers the challenge only with the right token", async () => {
  const ok = await handleWhatsAppWebhook(
    new Request(
      "https://x.test/?hub.mode=subscribe&hub.verify_token=verify-token-0123456789&hub.challenge=42",
    ),
    waDeps([]),
  );
  assertEquals([ok.status, await ok.text()], [200, "42"]);
  const bad = await handleWhatsAppWebhook(
    new Request(
      "https://x.test/?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42",
    ),
    waDeps([]),
  );
  assertEquals(bad.status, 403);
});

Deno.test("E7: an inbound text is ingested with the number in E.164 and the profile name", async () => {
  const calls: Call[] = [];
  const res = await handleWhatsAppWebhook(
    await waReq(WA.inbound_text),
    waDeps(calls),
  );
  assertEquals(res.status, 200);
  const p = calls.find((c) => c.name === "whatsapp_ingest_message")?.args
    .p as Record<string, unknown>;
  assertEquals([p.wamid, p.from, p.kind, p.body, p.name], [
    "wamid.FAKE0001",
    "+2348000000101",
    "text",
    "Hi, is the dinner still on?",
    "Ada (Harmattan Club)",
  ]);
});

Deno.test("E7: a photo is ingested and copied into private storage", async () => {
  const calls: Call[] = [];
  const saved: string[] = [];
  const res = await handleWhatsAppWebhook(
    await waReq(WA.inbound_image),
    waDeps(calls, {
      saveMedia: (id: string, msg: string) => {
        saved.push(`${id}:${msg}`);
        return Promise.resolve("2029/01/m-1");
      },
    }),
  );
  assertEquals(res.status, 200);
  assertEquals(saved, ["MEDIA0001:m-1"]);
  assertEquals(calls.find((c) => c.name === "whatsapp_media_set")?.args, {
    p_message: "m-1",
    p_path: "2029/01/m-1",
  });
});

Deno.test("E7: send states update, and a failure carries Meta's reason", async () => {
  const calls: Call[] = [];
  await handleWhatsAppWebhook(await waReq(WA.status_read), waDeps(calls));
  await handleWhatsAppWebhook(await waReq(WA.status_failed), waDeps(calls));
  const st = calls.filter((c) => c.name === "whatsapp_status_update").map((c) =>
    c.args
  );
  assertEquals(st[0], {
    p_wamid: "wamid.OUT0001",
    p_status: "read",
    p_error: null,
  });
  assertEquals(st[1], {
    p_wamid: "wamid.OUT0002",
    p_status: "failed",
    p_error: "Re-engagement message (131047)",
  });
});

Deno.test("E7: an incoming call rings, and its end is logged", async () => {
  const calls: Call[] = [];
  await handleWhatsAppWebhook(await waReq(WA.call_connect), waDeps(calls));
  await handleWhatsAppWebhook(await waReq(WA.call_terminate), waDeps(calls));
  const ev = calls.filter((c) => c.name === "whatsapp_call_event").map((
    c,
  ) => (c.args.p as Record<string, unknown>));
  assertEquals(ev.map((e) => [e.event, e.call_id, e.from]), [[
    "connect",
    "wacid.FAKE0001",
    "+2348000000101",
  ], ["terminate", "wacid.FAKE0001", "+2348000000101"]]);
  assertEquals(ev[0].sdp, "v=0 fake-offer");
});

Deno.test("E7: a bad X-Hub-Signature-256 gives 401 and stores only the refusal", async () => {
  const calls: Call[] = [];
  const res = await handleWhatsAppWebhook(
    await waReq(WA.inbound_text, "wrong-secret"),
    waDeps(calls),
  );
  assertEquals(res.status, 401);
  assertEquals(
    calls.map((c) => [c.name, c.args.p_signature_ok, c.args.p_payload]),
    [["provider_webhook_record", false, null]],
  );
});

Deno.test("E7: a body altered after signing is refused; a missing header too; no secret gives 503", async () => {
  const calls: Call[] = [];
  const res = await handleWhatsAppWebhook(
    await waReq(WA.inbound_text, SECRET, (s) => s.replace("dinner", "lunch")),
    waDeps(calls),
  );
  assertEquals(res.status, 401);
  assert(!calls.some((c) => c.name === "whatsapp_ingest_message"));
  const nohdr = await handleWhatsAppWebhook(
    new Request("https://x.test/", { method: "POST", body: "{}" }),
    waDeps([]),
  );
  assertEquals(nohdr.status, 401);
  const nokey = await handleWhatsAppWebhook(await waReq(WA.inbound_text), {
    ...waDeps([]),
    appSecret: () => null,
  });
  assertEquals(nokey.status, 503);
});

Deno.test("E7: the same delivery twice is ingested once", async () => {
  const calls: Call[] = [];
  const seen = new Set<string>();
  const deps = { ...waDeps(calls), rpc: fakeRpc(calls, seen) };
  await handleWhatsAppWebhook(await waReq(WA.inbound_text), deps);
  const again = await handleWhatsAppWebhook(await waReq(WA.inbound_text), deps);
  assertEquals((await again.json()).duplicate, true);
  assertEquals(
    calls.filter((c) => c.name === "whatsapp_ingest_message").length,
    1,
  );
});

Deno.test("E7: mapMessage refuses a message with no sender", () => {
  assertEquals(mapMessage({ id: "x", type: "text" }, []), null);
});
