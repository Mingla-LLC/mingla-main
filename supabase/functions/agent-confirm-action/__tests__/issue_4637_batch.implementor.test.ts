// MINGLA-INVARIANT: I-ARI-BATCH-ONE-CONFIRM | issue #4637 | Only an advertised, rollout-enabled client may receive one 2-20 item allowlisted batch; confirmation executes rows in order with stable per-item keys, preserves partial success, and never repeats a durable done row.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ARI_BATCH_TOOL,
  ariBatchOperationKey,
  buildAriBatchPresentation,
  executeAriBatchItems,
  parseAriBatchProposal,
  readAriBatchSelection,
  withAriBatchSelection,
} from "../../_shared/ariBatch.ts";
import {
  ARI_RENDITION_BLOCK_TYPES,
  parseAriUiCapabilities,
} from "../../_shared/ariRendition.ts";
import { ToolError } from "../../_shared/agentToolHelpers.ts";

const discount = (index: number) => ({
  name: "create_discount",
  args: {
    brand_id: crypto.randomUUID(),
    kind: "code",
    code: `HOST${index}`,
    name: `Promoter ${index}`,
    value_type: "percent",
    value_bps: 1_000,
    scope_kind: "brand",
    targets: [{ target_kind: "listing_kind", listing_kind: "event" }],
  },
});

Deno.test("#4637 fourteen discount calls become one ordered batch", () => {
  const batch = parseAriBatchProposal(
    Array.from({ length: 14 }, (_, index) => discount(index + 1)),
  );
  assert(batch);
  assertEquals(batch.tool, "create_discount");
  assertEquals(batch.items.length, 14);
  assertEquals(batch.items[13].index, 13);

  const virtual = parseAriBatchProposal([{
    name: ARI_BATCH_TOOL,
    args: {
      tool: "create_discount",
      items: batch.items.map((item) => ({ args: item.args })),
    },
  }]);
  assertEquals(virtual, batch);
});

Deno.test("#4637 non-allowlisted and unsafe discount batches are rejected", () => {
  assertEquals(
    parseAriBatchProposal([
      { name: "refund_order", args: { order_id: "one" } },
      { name: "refund_order", args: { order_id: "two" } },
    ]),
    null,
  );
  assertEquals(
    parseAriBatchProposal([
      { ...discount(1), args: { ...discount(1).args, kind: "automatic" } },
      { ...discount(2), args: { ...discount(2).args, kind: "automatic" } },
    ]),
    null,
  );
  assertEquals(parseAriBatchProposal([discount(1)]), null);
  assertEquals(
    parseAriBatchProposal(
      Array.from({ length: 21 }, (_, index) => discount(index)),
    ),
    null,
  );
});

Deno.test("#4637 item five can fail without stopping the other thirteen", async () => {
  const calls = Array.from({ length: 14 }, (_, index) => discount(index + 1));
  const batch = parseAriBatchProposal(calls)!;
  const order: number[] = [];
  const execution = await executeAriBatchItems({
    pendingId: "pending-4637",
    items: batch.items,
    authorize: () => Promise.resolve(),
    execute: (item, key) => {
      order.push(item.index);
      assertEquals(key, `pending-4637:${item.index}`);
      if (item.index === 4) {
        return Promise.reject(new Error("Code already exists"));
      }
      return Promise.resolve({ code: item.args.code });
    },
  });
  assertEquals(order, Array.from({ length: 14 }, (_, index) => index));
  assertEquals(
    execution.receipt.filter((item) => item.status === "done").length,
    13,
  );
  assertEquals(execution.receipt[4].status, "not_done");
  assertStringIncludes(execution.receipt[4].reason ?? "", "already exists");
});

Deno.test("#4637 retry skips every durable outcome and reuses stable keys", async () => {
  const calls = Array.from({ length: 3 }, (_, index) => discount(index + 1));
  const batch = parseAriBatchProposal(calls)!;
  let executions = 0;
  const first = await executeAriBatchItems({
    pendingId: "pending-4637",
    items: batch.items,
    authorize: () => Promise.resolve(),
    execute: (item, key) => {
      executions += 1;
      assertEquals(key, ariBatchOperationKey("pending-4637", item.index));
      return Promise.resolve({ ok: true });
    },
  });
  const second = await executeAriBatchItems({
    pendingId: "pending-4637",
    items: first.items.map((item, index) =>
      index === 1
        ? { ...item, status: "not_done" as const, reason: "Already refused" }
        : item
    ),
    authorize: () =>
      Promise.reject(new Error("done rows must not reauthorize")),
    execute: () => {
      executions += 1;
      return Promise.resolve(null);
    },
  });
  assertEquals(executions, 3);
  assertEquals(second.receipt[0].status, "done");
  assertEquals(second.receipt[1].status, "not_done");
  assertEquals(second.receipt[2].status, "done");
});

Deno.test("#4637 an ambiguous transport failure stays replayable", async () => {
  const batch = parseAriBatchProposal([discount(1), discount(2)])!;
  let attempts = 0;
  await assertRejects(
    () =>
      executeAriBatchItems({
        pendingId: "pending-4637",
        items: batch.items,
        authorize: () => Promise.resolve(),
        isAmbiguousFailure: (error) =>
          error instanceof ToolError && error.code === "EDGE_FAILED",
        execute: () => {
          attempts += 1;
          throw new ToolError("EDGE_FAILED", "response lost");
        },
      }),
    ToolError,
    "response lost",
  );
  assertEquals(attempts, 1);

  const replay = await executeAriBatchItems({
    pendingId: "pending-4637",
    items: batch.items,
    authorize: () => Promise.resolve(),
    execute: (_item, key) => {
      attempts += 1;
      return Promise.resolve({ key });
    },
  });
  assertEquals(attempts, 3);
  assertEquals(replay.receipt.map((item) => item.status), ["done", "done"]);
});

Deno.test("#4637 the claim durably binds the owner's exact selection", () => {
  const stored = withAriBatchSelection(
    { brand_id: "brand", __proposal_context: { presentation: "kept" } },
    [3, 0, 2],
  );
  assertEquals(readAriBatchSelection(stored, 4), [0, 2, 3]);
  assertEquals(
    (stored.__proposal_context as Record<string, unknown>).presentation,
    "kept",
  );
  assertEquals(
    readAriBatchSelection(
      {
        __proposal_context: {
          ari_batch_selected_indexes: [0, 0],
        },
      },
      4,
    ),
    null,
  );
});

Deno.test("#4637 presentation moves identical terms into shared rows", () => {
  assertEquals(
    buildAriBatchPresentation([
      [{ label: "Code", value: "ADA10" }, { label: "Value", value: "10%" }],
      [{ label: "Code", value: "BAYO10" }, { label: "Value", value: "10%" }],
    ]),
    {
      shared: [{ label: "Value", value: "10%" }],
      items: [
        { index: 0, args_summary: [{ label: "Code", value: "ADA10" }] },
        { index: 1, args_summary: [{ label: "Code", value: "BAYO10" }] },
      ],
    },
  );
});

Deno.test("#4637 batch capability is additive and fail-closed", () => {
  const base = {
    protocol_version: 2,
    max_schema_version: 2,
    block_version: 1,
    action_version: 1,
    block_types: [...ARI_RENDITION_BLOCK_TYPES],
    graphic_types: ["none"],
    platform: "android",
    app_version: "1.0.0",
    runtime_version: null,
  };
  assertEquals(
    parseAriUiCapabilities({ ...base, features: { batch: 1 } })?.features,
    { batch: 1 },
  );
  assertEquals(
    parseAriUiCapabilities({ ...base, features: { batch: true } })?.features,
    undefined,
  );
});

Deno.test("#4637 runtime wiring gates, persists, and replays batches", async () => {
  const root = new URL("../../", import.meta.url);
  const chat = await Deno.readTextFile(new URL("agent-chat/index.ts", root));
  const confirm = await Deno.readTextFile(
    new URL("agent-confirm-action/index.ts", root),
  );
  assertStringIncludes(
    chat,
    "w1Batch.on && ariUiCapabilities?.features?.batch === 1",
  );
  assertStringIncludes(chat, "batch_items: storedBatchItems");
  assertStringIncludes(chat, "const batchStatedSlots: StatedSlotCheck");
  assertStringIncludes(confirm, ".update({ batch_items: nextItems })");
  assertStringIncludes(confirm, "withAriBatchSelection(");
  assertStringIncludes(confirm, "readAriBatchSelection(");
  assertStringIncludes(confirm, "isAmbiguousExecutionFailure(true, error)");
  assertStringIncludes(confirm, "CLIENT_CAPABILITY_REQUIRED");
  assertStringIncludes(confirm, "pending.batch_items !== null");
  assertStringIncludes(confirm, "claimBatchPendingForConfirm(");
  assertStringIncludes(confirm, "index >= items.length");
  assertStringIncludes(confirm, 'args.pending.status === "executed"');
  assertStringIncludes(confirm, "operationId: operationKey");
  const confirmHandler = confirm.slice(
    confirm.indexOf("async function handleConfirmAction"),
  );
  assert(
    confirmHandler.indexOf("probePendingForConfirm(") <
      confirmHandler.indexOf("// Batch confirmation shares"),
    "DB-clock expiry/amendment preflight must run before batch dispatch",
  );
  const batchConfirm = confirm.slice(
    confirm.indexOf("async function confirmAriBatch"),
    confirm.indexOf("async function handleConfirmAction"),
  );
  assertStringIncludes(batchConfirm, "code: typeof canonicalItems");
  assertStringIncludes(batchConfirm, "assistantMessageId: terminalMessageId");
  assert(
    !batchConfirm.includes('.from("agent_messages")'),
    "batch receipt must be the atomic terminal tool row, not a fail-soft assistant insert",
  );
});
