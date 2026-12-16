// #4847 PressOne go-live: the mapping, back-fill and recording download read PressOne's real
// shapes (checked against the live API on 16 Dec 2026). Hermetic; fake ids and numbers only.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { mapPressOne } from "../pressone-events/handler.ts";
import { handleBackfill } from "../pressone-backfill/handler.ts";
import { handleRecordingFetch } from "../call-recording-fetch/handler.ts";

const L = JSON.parse(
  await Deno.readTextFile(
    new URL("./fixtures/issue_4847_pressone_live.json", import.meta.url),
  ),
);
type Call = { name: string; args: Record<string, unknown> };

Deno.test("live shape: an answered outbound session maps to its csn id, the other party, extension, time and talk time", () => {
  const m = mapPressOne({ event: "call.completed", data: L.session_answered });
  assertEquals(m.call, {
    call_id: "csn_FAKE0000000000000000000001",
    direction: "outbound",
    number: "+2348000000101",
    extension: "102",
    started_at: "2029-01-14T10:00:00Z",
    answered: true,
    duration_seconds: 95,
    recording_ref: null,
  });
  assertEquals(m.id, "call.completed:csn_FAKE0000000000000000000001");
});

Deno.test("live shape: a failed call is not answered and keeps 0 s, not the ring time", () => {
  const m = mapPressOne({ event: "call.completed", data: L.session_failed });
  assertEquals(m.call?.answered, false);
  assertEquals(m.call?.duration_seconds, 0);
  assertEquals(m.call?.number, "+2348000000102");
});

Deno.test("live shape: isMissedCall wins even on call.completed; a local number becomes E.164", () => {
  const m = mapPressOne({
    event: "call.completed",
    data: L.session_missed_inbound,
  });
  assertEquals(m.call?.direction, "inbound");
  assertEquals(m.call?.answered, false);
  assertEquals(m.call?.number, "+2348000000999");
});

Deno.test("live shape: a session at the top level of the webhook maps the same as one under data", () => {
  const flat = mapPressOne({ event: "call.completed", ...L.session_answered });
  const nested = mapPressOne({
    event: "call.completed",
    data: L.session_answered,
  });
  assertEquals(flat.call, nested.call);
  assertEquals(flat.id, nested.id);
});

Deno.test("live shape: recording.ready names the session and the rec id; webhook.test has no dedupe id", () => {
  for (
    const p of [
      { event: "recording.ready", data: L.recording },
      { event: "recording.ready", recording: L.recording },
      { event: "recording.ready", ...L.recording },
    ]
  ) {
    const m = mapPressOne(p);
    assertEquals(m.recording, {
      call_id: "csn_FAKE0000000000000000000001",
      recording_ref: "rec_FAKE0000000000000000000001",
    });
  }
  const t = mapPressOne(L.webhook_test);
  assertEquals([t.type, t.id], ["webhook.test", null]);
});

Deno.test("back-fill: sessions by nextCursor until hasMore is false, then recordings by offset, then done", async () => {
  const calls: Call[] = [];
  const urls: string[] = [];
  const fetcher = ((url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    if (u.includes("/call-sessions")) {
      const second = u.includes("cursor=c1");
      return Promise.resolve(
        new Response(JSON.stringify({
          items: [second ? L.session_missed_inbound : L.session_answered],
          pageSize: 100,
          hasMore: !second,
          nextCursor: second ? null : "c1",
        })),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ items: [L.recording] })),
    );
  }) as typeof fetch;
  const res = await handleBackfill(
    new Request("https://x.test/", {
      method: "POST",
      body: "{}",
      headers: { authorization: "Bearer admin" },
    }),
    {
      apiKey: () => "pk",
      userRpc: () => () =>
        Promise.resolve({ data: { email: "a@example.test" }, error: null }),
      rpc: (name, args) => {
        calls.push({ name, args });
        return Promise.resolve({ data: {}, error: null });
      },
      settings: () => Promise.resolve({ account_id: "acc", daily_budget: 300 }),
      now: () => new Date("2029-01-14T12:00:00Z"),
      fetcher,
    },
  );
  const b = await res.json();
  assertEquals([b.calls, b.recordings, b.requests, b.finished], [
    2,
    1,
    3,
    true,
  ]);
  const ingests = calls.filter((c) => c.name === "crm_call_ingest").map((
    c,
  ) => (c.args.p_call as Record<string, unknown>));
  assertEquals(ingests.map((c) => [c.call_id, c.answered]), [
    ["csn_FAKE0000000000000000000001", true],
    ["csn_FAKE0000000000000000000003", false],
  ]);
  assertEquals(
    calls.find((c) => c.name === "crm_call_recording_ready")?.args,
    {
      p_provider: "pressone",
      p_call_id: "csn_FAKE0000000000000000000001",
      p_recording_ref: "rec_FAKE0000000000000000000001",
    },
  );
  assert(urls[2].includes("/call-recordings?") && urls[2].includes("offset=0"));
  const patch = calls.find((c) => c.name === "outreach_setting_patch")!.args
    .p_patch as Record<string, unknown>;
  assertEquals(patch.backfill_cursor, null);
  assertEquals(patch.recordings_offset, 1);
  assert(patch.sessions_done_at && patch.backfill_done_at);
});

Deno.test("back-fill: a run that stops mid-recordings resumes at its offset without re-reading sessions", async () => {
  const urls: string[] = [];
  const res = await handleBackfill(
    new Request("https://x.test/", {
      method: "POST",
      body: "{}",
      headers: { authorization: "Bearer admin" },
    }),
    {
      apiKey: () => "pk",
      userRpc: () => () => Promise.resolve({ data: {}, error: null }),
      rpc: () => Promise.resolve({ data: {}, error: null }),
      settings: () =>
        Promise.resolve({
          account_id: "acc",
          sessions_done_at: "2029-01-13T00:00:00Z",
          recordings_offset: 200,
        }),
      now: () => new Date("2029-01-14T12:00:00Z"),
      fetcher: ((url: string) => {
        urls.push(String(url));
        return Promise.resolve(new Response(JSON.stringify({ items: [] })));
      }) as typeof fetch,
    },
  );
  assertEquals((await res.json()).finished, true);
  assertEquals(urls.length, 1);
  assert(
    urls[0].includes("/call-recordings?") && urls[0].includes("offset=200"),
  );
});

Deno.test("recording fetch: reads PressOne's downloadUrl", async () => {
  const uploads: string[] = [];
  const calls: Call[] = [];
  const id = "00000000-0000-4000-8000-000000000009";
  await handleRecordingFetch(
    new Request("https://x.test/", {
      method: "POST",
      body: "{}",
      headers: { authorization: "Bearer service" },
    }),
    {
      isCron: (a: string | null) => Promise.resolve(a === "Bearer service"),
      apiKey: () => "pk",
      accountId: () => Promise.resolve("acc"),
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return Promise.resolve({
          data: name === "crm_calls_recordings_due"
            ? {
              may_store: true,
              calls: [{
                call_id: id,
                recording_ref: "rec_FAKE0000000000000000000001",
                started_at: "2029-01-14T10:00:00Z",
              }],
            }
            : {},
          error: null,
        });
      },
      userRpc: () => () => Promise.resolve({ data: null, error: null }),
      upload: (p: string) => {
        uploads.push(p);
        return Promise.resolve({ error: null });
      },
      sign: () => Promise.resolve(""),
      fetcher: ((url: string) =>
        Promise.resolve(
          String(url).includes("/download-url")
            ? new Response(JSON.stringify(L.download_url))
            : new Response(new Uint8Array([1, 2, 3, 4])),
        )) as typeof fetch,
      log: () => {},
    },
  );
  assertEquals(uploads, [`2029/01/${id}.mp3`]);
  assertEquals(
    calls.find((c) => c.name === "crm_call_recording_set")?.args.p_status,
    "stored",
  );
});
