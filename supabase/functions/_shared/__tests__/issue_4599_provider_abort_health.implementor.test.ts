// MINGLA-INVARIANT: I-ARI-PROVIDER-ABORT-RECORDED | issue #4599 | A routed Ari model attempt that is cut off (its own time cap, the job's deadline, or Stop) is recorded as a failed call in API Health with error code timeout, deadline or aborted, and every failed model-route log line names an error_kind.

import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariRouteErrorKind,
  callGemini,
  callGeminiStructured,
} from "../agentGemini.ts";
import type { GeminiContentMessage } from "../agentGemini.ts";
import { callAmazonStructured } from "../ariAmazon.ts";
import { callAnthropicAri, callAnthropicStructured } from "../ariAnthropic.ts";
import {
  ariAbortCode,
  linkAriSignal,
  markAriSignalDeadline,
} from "../ariModelDeadline.ts";
import { ARI_GEMINI_DEFAULT_TARGET } from "../ariModelRouting.ts";
import { callOpenAIStructured } from "../ariOpenAI.ts";
import { setAriProviderCredentialsForTest } from "../ariProviderCommon.ts";
import { captureHealthRows } from "./_ariHealthCapture.ts";

const OPENAI = { provider: "openai" as const, model: "gpt-6.2-sol" };
const ERGO = { provider: "amazon" as const, model: "ergo-1.0" };
const USER_ONLY: GeminiContentMessage[] = [{
  role: "user",
  parts: [{ text: "How many tickets has my event sold?" }],
}];
const SCHEMA = { type: "OBJECT", properties: {} } as const;
const TOOLS = [{
  name: "list_events",
  description: "List the brand's events.",
  parameters: { type: "OBJECT", properties: {} },
}];

interface ApiCallLine {
  service: string;
  ok: boolean;
  errorCode: string | null;
}

interface Captured {
  apiCalls: ApiCallLine[];
  routes: Record<string, unknown>[];
}

function hangs(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

function geminiJson(): Response {
  return new Response(
    JSON.stringify({
      candidates: [{
        content: { parts: [{ text: "{}" }] },
        finishReason: "STOP",
      }],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 4,
        totalTokenCount: 14,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/**
 * Runs `run` with every provider request hanging until its signal fires
 * (Gemini answers at once), and captures the API Health log lines and the
 * model-route lines. No database: the recorder only logs without a URL.
 */
async function capture(run: () => Promise<void>): Promise<Captured> {
  const savedUrl = Deno.env.get("SUPABASE_URL");
  Deno.env.delete("SUPABASE_URL");
  Deno.env.set("GEMINI_API_KEY_ARI", "test-gemini-key");
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const originalInfo = console.info;
  const captured: Captured = { apiCalls: [], routes: [] };
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const signal = init?.signal ??
      (input instanceof Request ? input.signal : undefined);
    if (url.includes("generativelanguage")) {
      return Promise.resolve(geminiJson());
    }
    return hangs(signal);
  }) as typeof fetch;
  console.log = (...args: unknown[]) => {
    const line = String(args[0] ?? "");
    if (line.includes('"message":"api_call"')) {
      const parsed = JSON.parse(line) as ApiCallLine;
      captured.apiCalls.push(parsed);
    }
  };
  console.info = (...args: unknown[]) => {
    if (args[0] === "[agentGemini] model route") {
      captured.routes.push(JSON.parse(String(args[1])));
    }
  };
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    console.info = originalInfo;
    setAriProviderCredentialsForTest(null);
    if (savedUrl !== undefined) Deno.env.set("SUPABASE_URL", savedUrl);
  }
  // Let fire-and-forget recorders settle.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return captured;
}

function failed(captured: Captured, service: string): ApiCallLine[] {
  return captured.apiCalls.filter((line) =>
    line.service === service && line.ok === false
  );
}

Deno.test("#4599 W1: an Ergo attempt cut off by its time cap is recorded as a timeout", async () => {
  const captured = await capture(async () => {
    await assertRejects(() =>
      callAmazonStructured({ apiKey: "test-bedrock" }, {
        model: "ergo-1.0",
        systemPrompt: "s",
        contents: USER_ONLY,
        responseSchema: SCHEMA,
        signal: AbortSignal.timeout(10),
      })
    );
  });
  assertEquals(
    failed(captured, "amazon").map((line) => line.errorCode),
    ["timeout"],
  );
});

Deno.test("#4599 W1: an OpenAI attempt cut off by its time cap is recorded as a timeout", async () => {
  const captured = await capture(async () => {
    await assertRejects(() =>
      callOpenAIStructured({ apiKey: "test-openai" }, {
        model: "gpt-6.2-sol",
        systemPrompt: "s",
        contents: USER_ONLY,
        responseSchema: SCHEMA,
        signal: AbortSignal.timeout(10),
      })
    );
  });
  assertEquals(
    failed(captured, "openai").map((line) => line.errorCode),
    ["timeout"],
  );
});

Deno.test("#4599 W1: a Claude attempt cut off by its time cap is recorded as a timeout", async () => {
  const captured = await capture(async () => {
    await assertRejects(() =>
      callAnthropicStructured({ apiKey: "test-anthropic" }, {
        model: "claude-haiku-5-5",
        systemPrompt: "s",
        contents: USER_ONLY,
        responseSchema: SCHEMA,
        signal: AbortSignal.timeout(10),
      })
    );
  });
  assertEquals(
    failed(captured, "anthropic").map((line) => line.errorCode),
    ["timeout"],
  );
});

Deno.test("#4599 W1: the router's per-model share is a timeout and is logged with its kind", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const captured = await capture(async () => {
    // A 2.6-second job: OpenAI gets about half, then Gemini answers.
    const job = new AbortController();
    markAriSignalDeadline(job.signal, Date.now() + 2_600);
    const timer = setTimeout(() => job.abort(), 2_600);
    try {
      await callGeminiStructured({
        systemPrompt: "s",
        contents: USER_ONLY,
        responseSchema: SCHEMA,
        signal: job.signal,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
    } finally {
      clearTimeout(timer);
    }
  });
  assertEquals(
    failed(captured, "openai").map((line) => line.errorCode),
    ["timeout"],
  );
  const openaiRoute = captured.routes.find((line) =>
    line.provider === "openai"
  );
  assertEquals(openaiRoute?.outcome, "failed_over");
  assertEquals(openaiRoute?.error_kind, "timeout");
  const geminiRoute = captured.routes.find((line) =>
    line.provider === "gemini"
  );
  assertEquals(geminiRoute?.outcome, "answered");
  assertEquals("error_kind" in (geminiRoute ?? {}), false);
});

Deno.test("#4599 W1: the job's own deadline firing mid-attempt is recorded as a deadline", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const captured = await capture(async () => {
    // The claim check's own timer fires (controller.abort(), as
    // runAriClaimCheck does) while the first model still has its share.
    const job = new AbortController();
    markAriSignalDeadline(job.signal, Date.now() + 4_000);
    const timer = setTimeout(() => job.abort(), 50);
    try {
      await assertRejects(() =>
        callGeminiStructured({
          systemPrompt: "s",
          contents: USER_ONLY,
          responseSchema: SCHEMA,
          signal: job.signal,
          modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
        })
      );
    } finally {
      clearTimeout(timer);
    }
  });
  assertEquals(
    failed(captured, "openai").map((line) => line.errorCode),
    ["deadline"],
  );
  const route = captured.routes.find((line) => line.provider === "openai");
  assertEquals(route?.outcome, "failed");
  assertEquals(route?.error_kind, "deadline");
});

Deno.test("#4599 W1: Stop during an Ergo attempt is recorded as aborted", async () => {
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  const stop = new Error("ari_stream_stopped");
  const captured = await capture(async () => {
    const error = await assertRejects(() =>
      callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
        onStreamPulse: () => {
          throw stop;
        },
      })
    );
    assertEquals(error, stop);
  });
  assertEquals(
    failed(captured, "amazon").map((line) => line.errorCode),
    ["aborted"],
  );
  const route = captured.routes.find((line) => line.provider === "amazon");
  assertEquals(route?.outcome, "failed");
  assertEquals(route?.error_kind, "aborted");
});

Deno.test("#4599 W1: a failed attempt's error kind is never absent", () => {
  assertEquals(ariRouteErrorKind(new Error("boom"), undefined), "unknown");
  assertEquals(ariRouteErrorKind({ kind: "http" }, undefined), "http");
  const live = new AbortController();
  assertEquals(ariRouteErrorKind(new Error("boom"), live.signal), "unknown");
  const timedOut = AbortSignal.abort(
    new DOMException("cap", "TimeoutError"),
  );
  assertEquals(ariRouteErrorKind(new Error("boom"), timedOut), "timeout");
});

Deno.test("#4599 W1: abort codes follow the signal that fired first", () => {
  const job = new AbortController();
  markAriSignalDeadline(job.signal, Date.now() + 1_000);
  const cap = new AbortController();
  const attempt = linkAriSignal(
    AbortSignal.any([job.signal, cap.signal]),
    job.signal,
  );
  job.abort();
  assert(attempt.aborted);
  assertEquals(ariAbortCode(attempt), "deadline");

  const job2 = new AbortController();
  markAriSignalDeadline(job2.signal, Date.now() + 1_000);
  const cap2 = new AbortController();
  const attempt2 = linkAriSignal(
    AbortSignal.any([job2.signal, cap2.signal]),
    job2.signal,
  );
  cap2.abort(new DOMException("cap", "TimeoutError"));
  assertEquals(ariAbortCode(attempt2), "timeout");

  const stopped = new AbortController();
  stopped.abort(new Error("ari_stream_stopped"));
  assertEquals(ariAbortCode(stopped.signal), "aborted");
});

// ── #4599 W1 rework (P3-3): only a real abort is an abort ───────────────────

async function captureClaude(
  respond: (signal: AbortSignal | undefined) => Promise<Response>,
  run: (fetcher: typeof fetch) => Promise<void>,
): Promise<ApiCallLine[]> {
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal ??
      (input instanceof Request ? input.signal : undefined);
    return respond(signal ?? undefined);
  }) as typeof fetch;
  const captured = await capture(() => run(fetcher));
  return failed(captured, "anthropic");
}

Deno.test("#4599 W1 rework: a non-abort error in a Claude attempt is unknown, never aborted", async () => {
  // A malformed response object makes the SDK throw a plain TypeError: a
  // bug, not Stop and not a cut-off.
  const lines = await captureClaude(
    () => Promise.resolve({} as Response),
    async (fetcher) => {
      await assertRejects(() =>
        callAnthropicAri({ apiKey: "test-anthropic", fetch: fetcher }, {
          model: "claude-haiku-5-5",
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
        })
      );
    },
  );
  assertEquals(lines.map((line) => line.errorCode), ["unknown"]);
});

Deno.test("#4599 W1 rework: Stop from the caller during a Claude attempt is still aborted", async () => {
  const stop = new Error("ari_stream_stopped");
  const lines = await captureClaude(
    (signal) => hangs(signal),
    async (fetcher) => {
      // Called directly, the adapter wraps the caller's error; the router
      // (ari_multi_model) passes Stop through unchanged.
      await assertRejects(() =>
        callAnthropicAri({ apiKey: "test-anthropic", fetch: fetcher }, {
          model: "claude-haiku-5-5",
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
          onStreamPulse: () => {
            throw stop;
          },
        })
      );
    },
  );
  assertEquals(lines.map((line) => line.errorCode), ["aborted"]);
});

// ── #4599 W2: Gemini's own cut-offs are recorded, marked ──────────────────

Deno.test("#4599 W2: a cut-off Ari Gemini call is a marked API Health row", async () => {
  Deno.env.set("GEMINI_API_KEY_ARI", "test-gemini-key");
  const original = globalThis.fetch;
  const rows = await captureHealthRows(async () => {
    const inner = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("generativelanguage")) return hangs(init?.signal);
      return inner(input, init);
    }) as typeof fetch;
    try {
      // The claim check / intent read path.
      await assertRejects(() =>
        callGeminiStructured({
          systemPrompt: "s",
          contents: USER_ONLY,
          responseSchema: SCHEMA,
          signal: AbortSignal.timeout(10),
        })
      );
      // The answer path.
      await assertRejects(() =>
        callGemini({
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
          signal: AbortSignal.timeout(10),
        })
      );
    } finally {
      globalThis.fetch = inner;
    }
  });
  globalThis.fetch = original;
  const gemini = rows.filter((row) => row.service_key === "gemini");
  assertEquals(gemini.length, 2);
  for (const row of gemini) {
    assertEquals(row.ok, false);
    assertEquals(row.error_code, "timeout");
    assertEquals(row.error_text, "ari_cutoff");
  }
});

Deno.test("#4599 W2: every provider's cut-off row carries the Ari marker", async () => {
  const rows = await captureHealthRows(async () => {
    const inner = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith("http://health.test")) return inner(input, init);
      return hangs(
        init?.signal ?? (input instanceof Request ? input.signal : undefined),
      );
    }) as typeof fetch;
    try {
      for (
        const call of [
          () =>
            callAmazonStructured({ apiKey: "k" }, {
              model: "ergo-1.0",
              systemPrompt: "s",
              contents: USER_ONLY,
              responseSchema: SCHEMA,
              signal: AbortSignal.timeout(10),
            }),
          () =>
            callOpenAIStructured({ apiKey: "k" }, {
              model: "gpt-6.2-sol",
              systemPrompt: "s",
              contents: USER_ONLY,
              responseSchema: SCHEMA,
              signal: AbortSignal.timeout(10),
            }),
          () =>
            callAnthropicStructured({ apiKey: "k" }, {
              model: "claude-haiku-5-5",
              systemPrompt: "s",
              contents: USER_ONLY,
              responseSchema: SCHEMA,
              signal: AbortSignal.timeout(10),
            }),
        ]
      ) {
        await assertRejects(call);
      }
    } finally {
      globalThis.fetch = inner;
    }
  });
  assertEquals(
    rows.map((row) => [row.service_key, row.error_code, row.error_text]),
    [
      ["amazon", "timeout", "ari_cutoff"],
      ["openai", "timeout", "ari_cutoff"],
      ["anthropic", "timeout", "ari_cutoff"],
    ],
  );
});
