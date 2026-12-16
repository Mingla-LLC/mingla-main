// #4847 E2 call-recording-fetch, E3 call-transcribe, E4 pressone-backfill — implementor suite (SC-37, SC-38).
// Hermetic: the real handlers over scripted rpc, storage and fetch. Fake ids and numbers only.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleRecordingFetch,
  recordingPath,
} from "../call-recording-fetch/handler.ts";
import {
  checkSummary,
  handleTranscribe,
  summaryPrompt,
} from "../call-transcribe/handler.ts";
import { handleBackfill } from "../pressone-backfill/handler.ts";
import { audioMimeType } from "../_shared/audioMime.ts";

type Call = { name: string; args: Record<string, unknown> };
const post = (body: unknown = {}, auth = "Bearer service") =>
  new Request("https://x.test/", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { authorization: auth },
  });

function fetchDeps(
  due: unknown,
  calls: Call[],
  uploads: string[],
  fetcher: typeof fetch,
) {
  return {
    isCron: (a: string | null) => Promise.resolve(a === "Bearer service"),
    apiKey: () => "pk-test",
    accountId: () => Promise.resolve("acc-1"),
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({
        data: name === "crm_calls_recordings_due" ? due : {},
        error: null,
      });
    },
    userRpc: (_a: string) => (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve(
        args.p_call === "mine"
          ? {
            data: { bucket: "call-recordings", path: "2029/01/mine.mp3" },
            error: null,
          }
          : {
            data: null,
            error: {
              message:
                "forbidden: Only admins and this card's owners can play its calls.",
            },
          },
      );
    },
    upload: (p: string) => {
      uploads.push(p);
      return Promise.resolve({ error: null });
    },
    sign: (_b: string, p: string, s: number) =>
      Promise.resolve(`https://storage.test/${p}?exp=${s}`),
    fetcher,
    log: () => {},
  };
}

Deno.test("E2: over the storage ceiling nothing is fetched or stored, and it says why", async () => {
  const calls: Call[] = [], uploads: string[] = [];
  let fetched = 0;
  const res = await handleRecordingFetch(
    post(),
    fetchDeps(
      {
        may_store: false,
        why_not: "over_ceiling",
        calls: [{
          call_id: "c1",
          recording_ref: "r1",
          started_at: "2029-01-14T10:00:00Z",
        }],
      },
      calls,
      uploads,
      () => {
        fetched++;
        return Promise.resolve(new Response("{}"));
      },
    ),
  );
  assertEquals(res.status, 200);
  assertEquals((await res.json()).why_not, "over_ceiling");
  assertEquals([fetched, uploads.length], [0, 0]);
});

Deno.test("E2: a ready recording is stored at call-recordings/<yyyy>/<mm>/<call>.mp3 and marked stored", async () => {
  const calls: Call[] = [], uploads: string[] = [];
  const fetcher = (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("/download-url")) {
      return Promise.resolve(
        new Response(JSON.stringify({ url: "https://files.test/r1.mp3" })),
      );
    }
    return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
  };
  const id = "00000000-0000-4000-8000-000000000001";
  await handleRecordingFetch(
    post(),
    fetchDeps(
      {
        may_store: true,
        calls: [{
          call_id: id,
          recording_ref: "r1",
          started_at: "2029-01-14T10:00:00Z",
        }],
      },
      calls,
      uploads,
      fetcher as typeof fetch,
    ),
  );
  assertEquals(uploads, [`2029/01/${id}.mp3`]);
  assertEquals(calls.find((c) => c.name === "crm_call_recording_set")?.args, {
    p_call: id,
    p_status: "stored",
    p_path: `2029/01/${id}.mp3`,
    p_bytes: 3,
  });
  assertEquals(
    recordingPath("x", new Date("2029-12-31T23:00:00Z")),
    "2029/12/x.mp3",
  );
});

Deno.test("E2: a failed download counts a try; an expired link marks it expired", async () => {
  const calls: Call[] = [];
  await handleRecordingFetch(
    post(),
    fetchDeps(
      {
        may_store: true,
        calls: [{
          call_id: "c1",
          recording_ref: "r1",
          started_at: "2029-01-14T10:00:00Z",
        }],
      },
      calls,
      [],
      (() =>
        Promise.resolve(new Response("x", { status: 500 }))) as typeof fetch,
    ),
  );
  assertEquals(
    calls.find((c) => c.name === "crm_call_recording_set")?.args.p_status,
    "retry",
  );
  const calls2: Call[] = [];
  await handleRecordingFetch(
    post(),
    fetchDeps(
      {
        may_store: true,
        calls: [{
          call_id: "c1",
          recording_ref: "r1",
          started_at: "2029-01-14T10:00:00Z",
        }],
      },
      calls2,
      [],
      (() =>
        Promise.resolve(new Response("x", { status: 404 }))) as typeof fetch,
    ),
  );
  assertEquals(
    calls2.find((c) => c.name === "crm_call_recording_set")?.args.p_status,
    "expired",
  );
});

Deno.test("E2: only the scheduled caller fetches", async () => {
  const res = await handleRecordingFetch(
    post({}, "Bearer someone"),
    fetchDeps({ may_store: true, calls: [] }, [], [], fetch),
  );
  assertEquals(res.status, 401);
});

Deno.test("E2 Play: an owner gets a 5-minute link; anyone else is refused with 403", async () => {
  const deps = fetchDeps({}, [], [], fetch);
  const ok = await handleRecordingFetch(
    post({ action: "play", call_id: "mine" }, "Bearer user"),
    deps,
  );
  assertEquals(ok.status, 200);
  const b = await ok.json();
  assertEquals([b.expires_in, b.url], [
    300,
    "https://storage.test/2029/01/mine.mp3?exp=300",
  ]);
  const no = await handleRecordingFetch(
    post({ action: "play", call_id: "theirs" }, "Bearer user"),
    deps,
  );
  assertEquals(no.status, 403);
});

// ── E3 ──
const ctx = {
  call_id: "c1",
  recording_path: "2029/01/c1.mp3",
  business: "Harmattan Club",
  contact: "Ada",
  team: ["Tao", "Kemi"],
  questions: [{ key: "paid_sales", text: "Do you sell paid tickets?" }],
  model: { transcribe_model: "t-model", summary_model: "s-model" },
};
function transcribeDeps(calls: Call[], answer: string, on = true) {
  const models: string[] = [];
  return {
    models,
    deps: {
      isCron: () => Promise.resolve(true),
      geminiKey: () => "g-test",
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "crm_calls_ai_due") {
          return Promise.resolve({ data: { on, calls: ["c1"] }, error: null });
        }
        if (name === "crm_call_ai_context") {
          return Promise.resolve({ data: ctx, error: null });
        }
        return Promise.resolve({ data: {}, error: null });
      },
      download: () => Promise.resolve(new Uint8Array([9, 9, 9])),
      fetcher: ((url: string | URL | Request) => {
        const m = /models\/([^:]+):/.exec(String(url))?.[1] ?? "";
        models.push(m);
        const text = m === "t-model" ? "Mingla: Hello. Host: Hi." : answer;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text }] } }],
            }),
          ),
        );
      }) as typeof fetch,
      log: () => {},
    },
  };
}

Deno.test("E3: transcript, then summary; a valid answer is stored with both models", async () => {
  const calls: Call[] = [];
  const good = JSON.stringify({
    summary: "They want a demo.",
    outcome: "demo_booked",
    confidence: 0.9,
    next_contact_at: null,
    promises: ["Send the link"],
    answers: [],
    unsure: [],
    cut_off: false,
  });
  const t = transcribeDeps(calls, good);
  await handleTranscribe(post(), t.deps);
  assertEquals(t.models, ["t-model", "s-model"]);
  const r = calls.find((c) => c.name === "crm_call_ai_result")!;
  assertEquals([r.args.p_status, r.args.p_model, r.args.p_transcript], [
    "done",
    "t-model+s-model",
    "Mingla: Hello. Host: Hi.",
  ]);
});

Deno.test("E3: invalid model JSON gives failed, nothing applied", async () => {
  const calls: Call[] = [];
  const t = transcribeDeps(
    calls,
    JSON.stringify({ summary: "x", outcome: "maybe", confidence: 2 }),
  );
  await handleTranscribe(post(), t.deps);
  const r = calls.find((c) => c.name === "crm_call_ai_result")!;
  assertEquals(r.args.p_status, "failed");
  assert(!("p_summary" in r.args));
});

Deno.test("E3: off means nothing is sent to the model", async () => {
  const calls: Call[] = [];
  const t = transcribeDeps(calls, "{}", false);
  const res = await handleTranscribe(post(), t.deps);
  assertEquals((await res.json()).skipped, "off");
  assertEquals(t.models.length, 0);
});

Deno.test("E3: the prompt carries the card's names and tells call_back from spoke_follow_up", () => {
  const p = summaryPrompt(ctx, "…");
  assert(p.includes("Harmattan Club") && p.includes("Tao, Kemi"));
  assert(
    p.includes(
      "call_back: the host asked to be rung back at a time they named",
    ),
  );
  assert(p.includes("spoke_follow_up: a real conversation happened"));
  assertEquals(
    checkSummary({
      summary: "ok",
      outcome: null,
      confidence: 0.2,
      promises: [],
      answers: [],
      unsure: [],
      cut_off: true,
    })?.cut_off,
    true,
  );
  assertEquals(
    checkSummary({
      summary: "ok",
      outcome: "call_back",
      confidence: 0.2,
      cut_off: "no",
    }),
    null,
  );
});

// ── E4 ──
Deno.test("E4: admins only; pages through PressOne within the day's budget and saves the cursor", async () => {
  const calls: Call[] = [];
  let pages = 0;
  const deps = {
    apiKey: () => "pk",
    userRpc: (_a: string) => (name: string) =>
      Promise.resolve(
        name === "outreach_admin_check"
          ? { data: { email: "seth@example.test" }, error: null }
          : { data: null, error: null },
      ),
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({ data: {}, error: null });
    },
    settings: () =>
      Promise.resolve({
        account_id: "acc",
        daily_budget: 300,
        backfill_used: { day: "2029-01-14", n: 298 },
      }),
    now: () => new Date("2029-01-14T12:00:00Z"),
    fetcher: (() => {
      pages++;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: [{
              call_id: `s${pages}`,
              direction: "outbound",
              to: "08000000101",
              duration: 30,
              status: "answered",
            }],
            next_cursor: `c${pages}`,
          }),
        ),
      );
    }) as typeof fetch,
  };
  const res = await handleBackfill(post({}, "Bearer admin"), deps);
  const b = await res.json();
  assertEquals([b.requests, b.calls, pages], [2, 2, 2]);
  assertEquals(
    calls.filter((c) => c.name === "crm_call_ingest").map((c) => c.args.p_via),
    ["backfill", "backfill"],
  );
  const patch = calls.find((c) => c.name === "outreach_setting_patch")!.args
    .p_patch as Record<string, unknown>;
  assertEquals([
    patch.backfill_cursor,
    (patch.backfill_used as { n: number }).n,
  ], ["c2", 300]);
  const none = await handleBackfill(post({}, "Bearer admin"), {
    ...deps,
    settings: () =>
      Promise.resolve({
        account_id: "acc",
        daily_budget: 300,
        backfill_used: { day: "2029-01-14", n: 300 },
      }),
  });
  assertEquals((await none.json()).paused, "budget");
  const notAdmin = await handleBackfill(post({}, "Bearer growth"), {
    ...deps,
    userRpc: () => () =>
      Promise.resolve({ data: null, error: { message: "forbidden" } }),
  });
  assertEquals(notAdmin.status, 403);
});

// A PressOne recording is WAV: the type comes from the file's own bytes, not the .mp3 name.
const wavHead = new Uint8Array([
  ...new TextEncoder().encode("RIFF"),
  0x24,
  0,
  0,
  0,
  ...new TextEncoder().encode("WAVEfmt "),
]);

Deno.test("Audio type: WAV, Ogg and FLAC are read from the bytes; anything else stays audio/mpeg", () => {
  assertEquals(audioMimeType(wavHead), "audio/wav");
  assertEquals(
    audioMimeType(new TextEncoder().encode("OggS....")),
    "audio/ogg",
  );
  assertEquals(
    audioMimeType(new TextEncoder().encode("fLaC....")),
    "audio/flac",
  );
  assertEquals(
    audioMimeType(new Uint8Array([0x49, 0x44, 0x33, 4])),
    "audio/mpeg",
  );
  assertEquals(audioMimeType(new Uint8Array([9])), "audio/mpeg");
});

Deno.test("E3: a WAV recording is sent to the transcribe model as audio/wav", async () => {
  const calls: Call[] = [];
  const t = transcribeDeps(calls, "{}");
  const mimes: string[] = [];
  const inner = t.deps.fetcher;
  t.deps.download = () => Promise.resolve(wavHead);
  t.deps.fetcher = ((url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    for (const c of body.contents ?? []) {
      for (const p of c.parts ?? []) {
        if (p.inline_data) mimes.push(p.inline_data.mime_type);
      }
    }
    return inner(url, init);
  }) as typeof fetch;
  await handleTranscribe(post(), t.deps);
  assertEquals(mimes, ["audio/wav"]);
});
