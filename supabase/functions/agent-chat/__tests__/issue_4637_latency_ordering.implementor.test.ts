// MINGLA-INVARIANT: I-ARI-DIRECT-READ-BOUNDED | issue #4637 | The direct-read lane selects exactly one tool from a closed read-only allowlist and never invents missing tenant or event scope.
// MINGLA-INVARIANT: I-ARI-STABLE-PROMPT-PREFIX | issue #4637 | Stable Ari rules precede authenticated per-turn context and tool declarations compile in stable name order once per isolate key.

import {
  assert,
  assertEquals,
  assertStrictEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  compileGeminiToolDeclarations,
  geminiDeclarationCacheSize,
  resetGeminiDeclarationCache,
} from "../../_shared/agentGemini.ts";
import {
  ARI_DIRECT_READ_TOOLS,
  ariDirectReadCall,
  ariDirectReadEligible,
} from "../../_shared/ariDirectRead.ts";
import { buildSystemPrompt } from "../../_shared/agentSystemPrompt.ts";
import { ariRolloutConfigForBrand } from "../../_shared/ariRollout.ts";

Deno.test("#4637 direct read planner is closed and scope safe", () => {
  assertEquals(ARI_DIRECT_READ_TOOLS.length, 6);
  assertEquals(
    ariDirectReadCall({
      target: "list_events",
      brandId: "brand-1",
    }),
    {
      name: "list_events",
      args: { brand_id: "brand-1", upcoming_only: false, limit: 50 },
    },
  );
  assertEquals(
    ariDirectReadCall({
      target: "get_event_settings",
      brandId: "brand-1",
    }),
    null,
  );
  assertEquals(
    ariDirectReadCall({ target: "create_event", brandId: "b" }),
    null,
  );
  assertEquals(
    ariDirectReadEligible({
      rolloutOn: true,
      source: "model",
      intent: "question",
      confidence: 0.8,
      difficultyReasons: [],
      deterministicReasons: [],
      text: "list my events",
    }),
    true,
  );
  assertEquals(
    ariDirectReadEligible({
      rolloutOn: true,
      source: "model",
      intent: "question",
      confidence: 0.79,
      difficultyReasons: [],
      deterministicReasons: [],
      text: "list my events",
    }),
    false,
  );
  assertEquals(
    ariDirectReadEligible({
      rolloutOn: true,
      source: "model",
      intent: "question",
      confidence: 0.99,
      difficultyReasons: ["multi_part"],
      deterministicReasons: [],
      text: "list my events",
    }),
    false,
  );
});

Deno.test("#4637 declarations are stable, sorted, and cached per isolate", () => {
  resetGeminiDeclarationCache();
  const tools = [
    { name: "z_read", description: "Z", parameters: { type: "object" } },
    { name: "a_read", description: "A", parameters: { type: "object" } },
  ];
  const first = compileGeminiToolDeclarations(tools, { stable: true });
  const second = compileGeminiToolDeclarations([...tools].reverse(), {
    stable: true,
  });
  assertEquals(first.map((tool) => tool.name), ["a_read", "z_read"]);
  assertStrictEquals(first, second);
  assertEquals(
    compileGeminiToolDeclarations(tools).map((tool) => tool.name),
    ["z_read", "a_read"],
  );
  for (let index = 0; index < 80; index += 1) {
    compileGeminiToolDeclarations(
      [{
        name: `read_${index}`,
        description: "Read",
        parameters: { type: "object" },
      }],
      { stable: true },
    );
  }
  assert(geminiDeclarationCacheSize() <= 64);
});

Deno.test("#4637 stable prompt rules precede per-turn context", () => {
  const prompt = buildSystemPrompt(null, [], {
    injectStrictReminder: false,
    stablePrefix: true,
  });
  assert(prompt.indexOf("TOOL FAILURES vs MISSING CAPABILITIES") >= 0);
  assert(prompt.indexOf("PER-TURN CONTEXT") >= 0);
  assert(
    prompt.indexOf("TOOL FAILURES vs MISSING CAPABILITIES") <
      prompt.indexOf("PER-TURN CONTEXT"),
  );
  const rolloutOff = buildSystemPrompt(null, [], {
    injectStrictReminder: false,
    stablePrefix: false,
  });
  assert(
    rolloutOff.indexOf("KNOWN CONTEXT FOR THIS USER") <
      rolloutOff.indexOf("EVENT PLANNING"),
  );
});

Deno.test("#4637 a brand-scoped rollout config overrides only that brand", () => {
  const rows = [
    {
      status: "active",
      audience: {
        all: true,
        config: { pace: { first_word_floor_ms: 5_000 } },
      },
      rollout_percent: 100,
    },
    {
      status: "pilot",
      audience: {
        brand_ids: ["brand-a"],
        config: { pace: { first_word_floor_ms: 0 } },
      },
      rollout_percent: 0,
    },
  ];
  const base = { pace: { first_word_floor_ms: 5_700, short_floor_ms: 2_000 } };
  assertEquals(
    ariRolloutConfigForBrand(base, rows, "brand-a"),
    { pace: { first_word_floor_ms: 0, short_floor_ms: 2_000 } },
  );
  assertEquals(
    ariRolloutConfigForBrand(base, rows, "brand-b"),
    { pace: { first_word_floor_ms: 5_000, short_floor_ms: 2_000 } },
  );
});

Deno.test("#4637 hot progress, global budget, and truth guards stay wired", async () => {
  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  const hotDetail = source.indexOf(
    "if (w2ActivityOn && claimed.created === true)",
  );
  assert(hotDetail > source.indexOf("w2ActivityOn = w2Activity.on"));
  assert(hotDetail < source.indexOf("if (!w2LatencyOn)"));
  assert(source.includes("!earlyUnderstandingDetailEmitted"));
  assert(source.includes(".range(offset, offset + pageSize - 1)"));
  assert(!source.includes('.eq("conversation.brand_id", brandId)'));
  assert(source.includes("const guardedParallelText = await guardReplyClaims"));
  assert(source.includes('errorCode: "TOOL_RECEIPT_FAILED"'));
});
