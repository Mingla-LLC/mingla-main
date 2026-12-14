// #4847 E8 whatsapp-send and E9 whatsapp-import — implementor suite (SC-40, SC-42).
// MINGLA-INVARIANT: I-WHATSAPP-24H-WINDOW-SERVER | issue #4847 | E8 sends nothing to Meta when the
//   database refuses (24 h window, STOP, Do not contact); the refusal goes back to the person.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleWhatsAppSend } from "../whatsapp-send/handler.ts";
import { handleImport } from "../whatsapp-import/handler.ts";
import { numberFromFileName, parseExport } from "../whatsapp-import/parser.ts";

type Call = { name: string; args: Record<string, unknown> };
const req = (body: unknown) =>
  new Request("https://x.test/", {
    method: "POST",
    headers: { authorization: "Bearer user" },
    body: JSON.stringify(body),
  });

function sendDeps(
  check: Record<string, unknown>,
  calls: Call[],
  graph: string[],
) {
  return {
    token: () => "wa-token",
    phoneNumberId: () => Promise.resolve("000000000000001"),
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({
        data: name === "whatsapp_send_check" ? check : {},
        error: null,
      });
    },
    userRpc: () => (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({
        data: name === "outreach_whoami"
          ? { email: "tao@example.test", name: "Tao" }
          : name === "whatsapp_call_take"
          ? { offer_sdp: "v=0 offer" }
          : { thread: {} },
        error: null,
      });
    },
    sign: () => Promise.resolve("https://signed.test/x"),
    fetcher: ((url: string | URL | Request, init?: RequestInit) => {
      graph.push(`${url} ${init?.body}`);
      return Promise.resolve(
        new Response(JSON.stringify({ messages: [{ id: "wamid.OUT1" }] })),
      );
    }) as typeof fetch,
    log: () => {},
  };
}

Deno.test("E8: outside the 24-hour window text is refused by the server and nothing reaches Meta", async () => {
  const calls: Call[] = [], graph: string[] = [];
  const res = await handleWhatsAppSend(
    req({ action: "send", thread_id: "t1", kind: "text", body: "Hello" }),
    sendDeps(
      {
        ok: false,
        code: "window_closed",
        message:
          "Their last message was more than 24 hours ago. Send a template.",
      },
      calls,
      graph,
    ),
  );
  assertEquals(res.status, 409);
  assertEquals((await res.json()).code, "window_closed");
  assertEquals(graph.length, 0);
  assert(!calls.some((c) => c.name === "whatsapp_record_outbound"));
});

Deno.test("E8: after STOP even a template is refused", async () => {
  const graph: string[] = [];
  const res = await handleWhatsAppSend(
    req({
      action: "send",
      thread_id: "t1",
      kind: "template",
      template: { name: "demo_follow_up", language: "en" },
    }),
    sendDeps(
      { ok: false, code: "opted_out", message: "They wrote STOP." },
      [],
      graph,
    ),
  );
  assertEquals([res.status, graph.length], [409, 0]);
});

Deno.test("E8: inside the window text goes out signed with the sender's name and is recorded as sent", async () => {
  const calls: Call[] = [], graph: string[] = [];
  const res = await handleWhatsAppSend(
    req({
      action: "send",
      thread_id: "t1",
      kind: "text",
      body: "See you at 7",
    }),
    sendDeps({ ok: true, wa_e164: "+2348000000101" }, calls, graph),
  );
  assertEquals(res.status, 200);
  assert(graph[0].includes("/000000000000001/messages"));
  const sent = JSON.parse(graph[0].split(" ").slice(1).join(" "));
  assertEquals([sent.to, sent.text.body], [
    "2348000000101",
    "See you at 7\n\nTao",
  ]);
  const rec = calls.find((c) => c.name === "whatsapp_record_outbound")!.args;
  assertEquals([rec.p_status, rec.p_wamid, rec.p_sender], [
    "sent",
    "wamid.OUT1",
    "tao@example.test",
  ]);
});

Deno.test("E8: Meta's token error marks WhatsApp disconnected and keeps the reason", async () => {
  const calls: Call[] = [];
  const deps = {
    ...sendDeps({ ok: true, wa_e164: "+2348000000101" }, calls, []),
    fetcher: (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { code: 190, message: "Invalid OAuth access token" },
          }),
          { status: 401 },
        ),
      )) as typeof fetch,
  };
  const res = await handleWhatsAppSend(
    req({ action: "send", thread_id: "t1", kind: "text", body: "Hi" }),
    deps,
  );
  assertEquals(res.status, 502);
  assertEquals(
    calls.find((c) => c.name === "whatsapp_set_connection")?.args.p_ok,
    false,
  );
  assertEquals(
    calls.find((c) => c.name === "whatsapp_record_outbound")?.args.p_status,
    "failed",
  );
});

Deno.test("E8: answering a call returns Meta's offer; accept sends pre_accept then accept", async () => {
  const graph: string[] = [];
  const deps = sendDeps({}, [], graph);
  const a = await handleWhatsAppSend(
    req({ action: "call", step: "answer", call_id: "wacid.1" }),
    deps,
  );
  assertEquals((await a.json()).offer_sdp, "v=0 offer");
  await handleWhatsAppSend(
    req({
      action: "call",
      step: "accept",
      call_id: "wacid.1",
      sdp: "v=0 answer",
    }),
    deps,
  );
  assertEquals(
    graph.map((g) => JSON.parse(g.split(" ").slice(1).join(" ")).action),
    ["pre_accept", "accept"],
  );
});

// ── E9 ──
const IOS = `[02/11/2028, 09:15:00] Ada: Can we do the 14th?
[02/11/2028, 09:20:00] Mingla: Yes, the 14th works.
It is a Saturday.
[02/11/2028, 21:21:00] Ada: <attached: 00000012-PHOTO-2028-11-02.jpg>
[02/11/2028, 21:22:00] Messages and calls are end-to-end encrypted.`;
const ANDROID = `02/11/2028, 9:15 pm - Ada: Hello
02/11/2028, 9:16 pm - Ada: <Media omitted>`;

Deno.test("E9: the parser reads iOS and Android lines, continuations, media and skips system lines", () => {
  const a = parseExport(IOS);
  assertEquals(a.lines.map((l) => [l.at, l.author, l.text, l.media]), [
    ["2028-11-02T08:15:00.000Z", "Ada", "Can we do the 14th?", null],
    [
      "2028-11-02T08:20:00.000Z",
      "Mingla",
      "Yes, the 14th works.\nIt is a Saturday.",
      null,
    ],
    ["2028-11-02T20:21:00.000Z", "Ada", null, "00000012-PHOTO-2028-11-02.jpg"],
  ]);
  assertEquals(a.skipped, 1);
  const b = parseExport(ANDROID);
  assertEquals(b.lines.map((l) => [l.at, l.media]), [[
    "2028-11-02T20:15:00.000Z",
    null,
  ], ["2028-11-02T20:16:00.000Z", "omitted"]]);
  assertEquals(
    numberFromFileName("WhatsApp Chat with +234 800 000 0101.txt"),
    "+2348000000101",
  );
  assertEquals(numberFromFileName("WhatsApp Chat with Ada.txt"), null);
});

Deno.test("E9: our lines are marked ours; the number comes from the file name; the database dedupes", async () => {
  const calls: Call[] = [];
  const deps = {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({
        data: { status: "imported", added: 3 },
        error: null,
      });
    },
    userRpc: () => () =>
      Promise.resolve({ data: { email: "seth@example.test" }, error: null }),
    ourNames: () => Promise.resolve(["Mingla"]),
  };
  const res = await handleImport(
    req({ file_name: "WhatsApp Chat with +234 800 000 0101.txt", text: IOS }),
    deps,
  );
  assertEquals(res.status, 200);
  const a = calls[0].args;
  assertEquals([
    a.p_e164,
    (a.p_lines as { ours: boolean }[]).map((l) => l.ours),
  ], ["+2348000000101", [false, true, false]]);
  const bad = await handleImport(
    req({ file_name: "notes.pdf", text: "x" }),
    deps,
  );
  assertEquals(bad.status, 400);
  const empty = await handleImport(
    req({ file_name: "chat.txt", text: "hello there" }),
    deps,
  );
  assertEquals(empty.status, 422);
});
