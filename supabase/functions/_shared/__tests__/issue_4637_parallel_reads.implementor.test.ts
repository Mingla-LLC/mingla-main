// MINGLA-INVARIANT: I-ARI-PARALLEL-READS-ONLY | issue #4637 | A batch of model-selected reads may run with concurrency at most four and preserves observation order; any batch containing a write remains on the sequential proposal boundary.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { mapWithConcurrency, runAgentLoop } from "../agentLoop.ts";

Deno.test("#4637 bounded mapper preserves order", async () => {
  let active = 0;
  let peak = 0;
  const result = await mapWithConcurrency([30, 5, 20, 1, 10], 3, async (ms) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, ms));
    active -= 1;
    return ms;
  });
  assertEquals(result, [30, 5, 20, 1, 10]);
  assert(peak <= 3);
  assert(peak > 1);
});

Deno.test("#4637 loop parallelizes only an all-read model batch", async () => {
  let modelCalls = 0;
  let active = 0;
  let peak = 0;
  const result = await runAgentLoop({
    parallelReads: true,
    callModel: () => {
      modelCalls += 1;
      return Promise.resolve(
        modelCalls === 1
          ? {
            toolCalls: ["one", "two", "three"].map((name) => ({
              name,
              args: {},
            })),
          }
          : { textResponse: "Done", toolCalls: [] },
      );
    },
    classifyTool: () => "read",
    executeTool: async (call) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return call.name;
    },
  });
  assertEquals(result.kind, "text");
  assertEquals(result.observations.map((item) => item.tool), [
    "one",
    "two",
    "three",
  ]);
  assert(peak > 1 && peak <= 4);
});

Deno.test("#4637 rollout-off loop keeps read calls sequential", async () => {
  let modelCalls = 0;
  let active = 0;
  let peak = 0;
  const result = await runAgentLoop({
    parallelReads: false,
    callModel: () => {
      modelCalls += 1;
      return Promise.resolve(
        modelCalls === 1
          ? {
            toolCalls: ["one", "two"].map((name) => ({ name, args: {} })),
          }
          : { textResponse: "Done", toolCalls: [] },
      );
    },
    classifyTool: () => "read",
    executeTool: async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return {};
    },
  });
  assertEquals(result.kind, "text");
  assertEquals(peak, 1);
});

Deno.test("#4637 a write in the batch stops at the proposal", async () => {
  let executed = 0;
  const result = await runAgentLoop({
    callModel: () =>
      Promise.resolve({
        toolCalls: [
          { name: "read_one", args: {} },
          { name: "write_one", args: {} },
          { name: "read_two", args: {} },
        ],
      }),
    classifyTool: (call) => call.name.startsWith("write") ? "write" : "read",
    executeTool: () => {
      executed += 1;
      return Promise.resolve({});
    },
  });
  assertEquals(result.kind, "proposal");
  assertEquals(executed, 1);
});
