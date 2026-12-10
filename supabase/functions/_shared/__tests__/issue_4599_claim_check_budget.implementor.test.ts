// MINGLA-INVARIANT: I-ARI-CLAIM-CHECK-NEVER-SILENT | issue #4599 | The claim check is a two-slot plan (one non-Gemini model with the job's time less a 1.5 s Gemini reserve, then Gemini; Ergo never on the live chain); a check that cannot finish never passes silently: unsupported figures are removed, every brand's host sees the "couldn't double-check" line when a figure or status remains, and the turn is graded claim_check_unverified. The Ergo shadow is measured in the background, capped at 20 attempts, and its answer is never used.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ARI_CLAIM_CHECK_GEMINI_RESERVE_MS,
  callGeminiStructured,
} from "../agentGemini.ts";
import type { GeminiContentMessage } from "../agentGemini.ts";
import { ariClaimCheckUnverified } from "../agentQuality.ts";
import {
  ARI_CLAIM_CHECK_UNVERIFIED_LINE,
  checkReplyClaims,
  statesFigureOrStatus,
  verifyAriTruthClaims,
  withUnverifiedLine,
} from "../ariClaimCheck.ts";
import {
  ARI_SHADOW_ATTEMPTS,
  ARI_SHADOW_HEALTH_TAG,
  ariShadowVerdict,
  runAriClaimCheckShadow,
} from "../ariClaimCheckShadow.ts";
import { markAriSignalDeadline } from "../ariModelDeadline.ts";
import {
  ARI_GEMINI_DEFAULT_TARGET,
  ariClaimCheckChain,
  ariClaimCheckShadowTarget,
  parseAriModelRouting,
} from "../ariModelRouting.ts";
import { setAriProviderCredentialsForTest } from "../ariProviderCommon.ts";
import { callAmazonStructured } from "../ariAmazon.ts";
import { captureHealthRows } from "./_ariHealthCapture.ts";

const OPENAI = { provider: "openai" as const, model: "gpt-6.2-sol" };
const CLAUDE = { provider: "anthropic" as const, model: "claude-haiku-5-5" };
const ERGO = { provider: "amazon" as const, model: "ergo-1.0" };
const USER_ONLY: GeminiContentMessage[] = [{
  role: "user",
  parts: [{ text: "Check this reply." }],
}];
const SCHEMA = { type: "OBJECT", properties: {} } as const;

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

Deno.test("#4599 W2: the claim check chain is one other model then Gemini, never Ergo", () => {
  const all = () => true;
  const routing = parseAriModelRouting({
    claim_check: [
      "amazon:ergo-1.0",
      "openai:gpt-6.2-sol",
      "anthropic:claude-haiku-5-5",
    ],
  });
  assertEquals(ariClaimCheckChain(routing, "gemini", all), [
    OPENAI,
    ARI_GEMINI_DEFAULT_TARGET,
  ]);
  // Ergo only: the live check is Gemini's plain call.
  const ergoOnly = parseAriModelRouting({ claim_check: ["amazon:ergo-1.0"] });
  assertEquals(ariClaimCheckChain(ergoOnly, "gemini", all), undefined);
  for (const answeredBy of ["anthropic", "openai", "gemini"] as const) {
    const chain = ariClaimCheckChain(
      parseAriModelRouting({
        cross_check: true,
        claim_check: [
          "amazon:ergo-1.0",
          "openai:gpt-6.2-sol",
          "anthropic:claude-haiku-5-5",
        ],
      }),
      answeredBy,
      all,
    ) ?? [];
    assert(chain.length <= 2, answeredBy);
    assert(!chain.some((target) => target.provider === "amazon"), answeredBy);
  }
  // The shadow names Ergo only when the pilot row lists it.
  assertEquals(ariClaimCheckShadowTarget(routing, all), ERGO);
  assertEquals(
    ariClaimCheckShadowTarget(
      parseAriModelRouting({ claim_check: ["openai:gpt-6.2-sol"] }),
      all,
    ),
    null,
  );
});

Deno.test("#4599 W2: the first checker gets the time less Gemini's reserve, and middle models are skipped", async () => {
  setAriProviderCredentialsForTest({ openai: "o", anthropic: "a" });
  Deno.env.set("GEMINI_API_KEY_ARI", "test-gemini-key");
  const savedUrl = Deno.env.get("SUPABASE_URL");
  Deno.env.delete("SUPABASE_URL");
  const original = globalThis.fetch;
  const hosts: string[] = [];
  let openaiHeldMs = 0;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    hosts.push(new URL(url).host);
    if (url.includes("generativelanguage")) {
      return Promise.resolve(geminiJson());
    }
    const started = Date.now();
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => {
        openaiHeldMs = Date.now() - started;
        reject(init.signal?.reason);
      }, { once: true });
    });
  }) as typeof fetch;
  const originalInfo = console.info;
  const skips: string[] = [];
  console.info = (...args: unknown[]) => {
    if (args[0] === "[agentGemini] model route skipped") {
      skips.push(String(JSON.parse(String(args[1])).reason));
    }
  };
  try {
    const job = new AbortController();
    markAriSignalDeadline(job.signal, Date.now() + 4_000);
    const timer = setTimeout(() => job.abort(), 4_000);
    try {
      await callGeminiStructured({
        systemPrompt: "s",
        contents: USER_ONLY,
        responseSchema: SCHEMA,
        signal: job.signal,
        modelChain: [OPENAI, CLAUDE, ARI_GEMINI_DEFAULT_TARGET],
        jobKind: "claim_check",
      });
    } finally {
      clearTimeout(timer);
    }
  } finally {
    globalThis.fetch = original;
    console.info = originalInfo;
    setAriProviderCredentialsForTest(null);
    if (savedUrl !== undefined) Deno.env.set("SUPABASE_URL", savedUrl);
  }
  // Today each of three models gets 1,333 ms; now OpenAI gets ~2,500 ms.
  assert(
    openaiHeldMs >= 4_000 - ARI_CLAIM_CHECK_GEMINI_RESERVE_MS - 100,
    `OpenAI held ${openaiHeldMs} ms`,
  );
  assertEquals(hosts, ["api.openai.com", "generativelanguage.googleapis.com"]);
  assert(skips.includes("claim_check_two_slot"));
});

Deno.test("#4599 W2: a check that never finishes is flagged, strips unread figures and tells the host", async () => {
  const reply =
    "Afrobeats Live has sold 11 tickets and made ₦110,200. It is published.";
  const check = await checkReplyClaims({
    text: reply,
    hostMessage: "how many tickets has Afrobeats Live sold?",
    intent: "question",
    recentWrite: false,
    objects: [],
    evidence: [],
    askedWriteThisTurn: false,
    timeoutMs: 700,
    call: () => new Promise<never>(() => {}),
  });
  assertEquals(check.source, "fallback");
  assertEquals(check.reason, "timeout");
  const unverified = ariClaimCheckUnverified(check);
  assert(unverified);
  // The fallback's own text still states a status: the line is added.
  assert(
    withUnverifiedLine(check.text, unverified).endsWith(
      ARI_CLAIM_CHECK_UNVERIFIED_LINE,
    ),
  );
  // This turn read 11 sold and ₦110,200: the figures stay, the line is added.
  const read = verifyAriTruthClaims({
    text: reply,
    ownerTexts: ["how many tickets has Afrobeats Live sold?"],
    observations: [{
      tool: "get_event_sales",
      result: { sold: 11, revenue: 110200 },
    }],
    unverified,
  });
  const shown = withUnverifiedLine(read.text, unverified);
  assert(shown.includes("11 tickets"));
  assert(shown.endsWith(ARI_CLAIM_CHECK_UNVERIFIED_LINE));
  // No read backs the count: it is removed, and the line still shows.
  const unread = verifyAriTruthClaims({
    text: "It has sold 40 tickets so far.",
    ownerTexts: ["how is it selling?"],
    observations: [],
    unverified: true,
  });
  assertEquals(unread.replacements[0]?.reason, "unverified_count_figure");
  assert(!unread.text.includes("40"));
  // A finished check never adds the line, and plain words never get it.
  assertEquals(withUnverifiedLine(reply, false), reply);
  assertEquals(
    withUnverifiedLine("Happy to help with that.", true),
    "Happy to help with that.",
  );
  assert(statesFigureOrStatus("Your event is published."));
  assert(!statesFigureOrStatus("Doors open at 8pm on Saturday."));
});

Deno.test("#4599 W2: the shadow is capped, never returns an answer, and its bar is measurable", async () => {
  const calls: unknown[] = [];
  const request = {
    systemPrompt: "s",
    contents: USER_ONLY,
    responseSchema: SCHEMA,
  };
  // #4599 rework (gate P3): an atomic slot counter shared by concurrent
  // turns; 40 parallel attempts call Ergo exactly 20 times.
  let used = 0;
  const slots = {
    claimSlot: () =>
      Promise.resolve(used < ARI_SHADOW_ATTEMPTS ? ++used : null),
    call: (_target: unknown, req: unknown) => {
      calls.push(req);
      return Promise.resolve({ value: { claims: [] } });
    },
  };
  assertEquals(await runAriClaimCheckShadow(null, request, slots), "no_target");
  const outcomes = await Promise.all(
    Array.from(
      { length: 40 },
      () => runAriClaimCheckShadow(ERGO, request, slots),
    ),
  );
  assertEquals(calls.length, ARI_SHADOW_ATTEMPTS);
  assertEquals(outcomes.filter((o) => o === "answered").length, 20);
  assertEquals(outcomes.filter((o) => o === "bar_reached").length, 20);
  // The claim cannot be read: the shadow stops (fail closed).
  assertEquals(
    await runAriClaimCheckShadow(ERGO, request, {
      claimSlot: () => Promise.reject(new Error("db down")),
      call: () => {
        calls.push("leak");
        return Promise.resolve();
      },
    }),
    "failed",
  );
  assertEquals(calls.length, ARI_SHADOW_ATTEMPTS);
  assertEquals(
    await runAriClaimCheckShadow(ERGO, request, {
      claimSlot: () => Promise.resolve(1),
      call: () => Promise.reject(new Error("boom")),
    }),
    "failed",
  );
  // agent-chat claims the slot through the atomic RPC, never a row count.
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assert(source.includes('"ari_claim_shadow_slot"'));
  assert(!/countAttempts/.test(source));
  const pass = ariShadowVerdict(
    Array.from({ length: 20 }, (_, i) => ({ ok: true, latency_ms: 800 + i })),
  );
  assert(pass.passes);
  const slow = ariShadowVerdict(
    Array.from({ length: 20 }, (_, i) => ({
      ok: true,
      latency_ms: i < 17 ? 900 : 3_000,
    })),
  );
  assertEquals(slow.passes, false);
  const flaky = ariShadowVerdict(
    Array.from({ length: 20 }, (_, i) => ({ ok: i > 1, latency_ms: 900 })),
  );
  assertEquals(flaky.passes, false);
  assertEquals(ariShadowVerdict([]).passes, false);
});

Deno.test("#4599 W2: every shadow API Health row carries the shadow tag", async () => {
  const ergoOk = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "{}" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
        { status: 200 },
      ),
    )) as typeof fetch;
  const hangs =
    ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true },
        )
      )) as typeof fetch;
  const rows = await captureHealthRows(async () => {
    await callAmazonStructured({
      apiKey: "k",
      healthTag: ARI_SHADOW_HEALTH_TAG,
      fetch: ergoOk,
    }, {
      model: "ergo-1.0",
      systemPrompt: "s",
      contents: USER_ONLY,
      responseSchema: SCHEMA,
    });
    await callAmazonStructured({
      apiKey: "k",
      healthTag: ARI_SHADOW_HEALTH_TAG,
      fetch: hangs,
    }, {
      model: "ergo-1.0",
      systemPrompt: "s",
      contents: USER_ONLY,
      responseSchema: SCHEMA,
      signal: AbortSignal.timeout(20),
    }).catch(() => undefined);
    // A live (untagged) call carries no shadow tag.
    await callAmazonStructured({ apiKey: "k", fetch: ergoOk }, {
      model: "ergo-1.0",
      systemPrompt: "s",
      contents: USER_ONLY,
      responseSchema: SCHEMA,
    });
  });
  assertEquals(rows.length, 3);
  assertEquals(rows[0].ok, true);
  assertEquals(rows[0].error_text, ARI_SHADOW_HEALTH_TAG);
  assertEquals(rows[1].ok, false);
  assertEquals(rows[1].error_code, "timeout");
  assertEquals(rows[1].error_text, `${ARI_SHADOW_HEALTH_TAG} ari_cutoff`);
  assertEquals(rows[2].error_text, null);
});

Deno.test("#4599 W2: agent-chat runs the two-slot check, the shadow and the line on every brand", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assert(source.includes('jobKind: "claim_check"'));
  assert(
    source.includes(
      "scheduleClaimCheckShadow(args.meter.modelRoutingForTurn()",
    ),
  );
  assert(
    /check\.text = withUnverifiedLine\(preserveSafety\(truth\.text\), unverified\);/
      .test(source),
  );
  // No brand or pilot condition decides the line.
  const at = source.indexOf(
    "const unverified = ariClaimCheckUnverified(check);",
  );
  const end = source.indexOf("withUnverifiedLine(", at);
  assert(at > 0 && end > at);
  assert(
    !/\b(?:brandId|activeBrand|pilot|modelRoutingForTurn)\b/.test(
      source.slice(at, end).replace(/\/\/.*$/gm, ""),
    ),
  );
});

Deno.test("#4599 rework P1-2: an unfinished check keeps figures this turn's reads support and strips the rest", () => {
  const events = {
    tool: "list_events",
    result: {
      events: [
        { title: "A", status: "draft", tickets_sold: 20 },
        { title: "B", status: "draft", tickets_sold: 25 },
        { title: "C", status: "live", tickets_sold: 0 },
      ],
    },
  };
  const orders = {
    tool: "list_event_orders",
    result: {
      orders: [
        { buyer: "Ada", quantity: 2, total_minor: 1_000_000 },
        { buyer: "Tobi", quantity: 3, total_minor: 1_500_000 },
      ],
    },
  };
  const keep = (text: string, observations: unknown[]) =>
    assertEquals(
      verifyAriTruthClaims({
        text,
        ownerTexts: ["how are my events doing"],
        observations: observations as never,
        unverified: true,
      }).text,
      text,
      text,
    );
  keep("You have 3 events.", [events]);
  keep("You've sold 45 tickets across your events.", [events]);
  keep("You have 2 draft events.", [events]);
  keep("There are 2 orders for 5 tickets.", [orders]);
  keep("Orders total ₦25,000.", [orders]);
  // A figure no read supports still goes.
  const invented = verifyAriTruthClaims({
    text: "You've sold 60 tickets across your events.",
    ownerTexts: ["how are my events doing"],
    observations: [events] as never,
    unverified: true,
  });
  assertEquals(invented.replacements[0]?.reason, "unverified_count_figure");
  assert(!invented.text.includes("60"));
});
