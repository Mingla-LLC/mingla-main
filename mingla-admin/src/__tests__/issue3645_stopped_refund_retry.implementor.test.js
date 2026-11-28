// Issue #3645 (audit item 5): a Paystack source refund that stopped for
// support review (a leg at failed_terminal) is never picked up by the sweep
// again, so Admin offers "Retry refund" (retry_terminal) for it instead of
// "Reconcile provider", which would change nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const {
  actOnSourceRefund,
  SOURCE_REFUND_ACTION_LABELS,
  sourceRefundOperatorActions,
} = await import("../services/refundOperationsService.js");

test("a stopped refund offers Retry refund, never Reconcile provider", () => {
  for (
    const summary of [
      { buyer_state: "failed_terminal", fee_state: "not_required" },
      { buyer_state: "failed_terminal", fee_state: "queued" },
      { buyer_state: "processed", fee_state: "failed_terminal" },
    ]
  ) {
    assert.deepEqual(
      sourceRefundOperatorActions(summary),
      ["retry_terminal", "escalate", "resolve_ops"],
      JSON.stringify(summary),
    );
  }
});

test("a live refund keeps today's actions, and a finished one has none", () => {
  for (const buyer_state of ["queued", "provider_pending", "failed_retryable", "needs_attention"]) {
    assert.deepEqual(
      sourceRefundOperatorActions({ buyer_state, fee_state: "queued" }),
      ["reconcile_provider", "escalate", "resolve_ops"],
      buyer_state,
    );
  }
  assert.deepEqual(sourceRefundOperatorActions({ buyer_state: "processed", fee_state: "processed" }), []);
  assert.deepEqual(sourceRefundOperatorActions({ buyer_state: "processed", fee_state: "not_required" }), []);
  assert.deepEqual(sourceRefundOperatorActions(null), []);
});

test("every offered action has a label", () => {
  for (const action of ["retry_terminal", "reconcile_provider", "escalate", "resolve_ops"]) {
    assert.ok(SOURCE_REFUND_ACTION_LABELS[action], action);
  }
  assert.equal(SOURCE_REFUND_ACTION_LABELS.retry_terminal, "Retry refund");
});

test("Retry refund sends retry_terminal with the reason", async () => {
  const calls = [];
  await actOnSourceRefund(
    { refundId: "36450000-0000-4000-8000-000000000001", action: "retry_terminal", reason: "Paystack balance topped up" },
    (name, options) => {
      calls.push([name, options]);
      return Promise.resolve({ data: { refund: { refund_id: "x" } }, error: null });
    },
  );
  assert.deepEqual(calls, [[
    "admin-source-refund-action",
    { body: { refundId: "36450000-0000-4000-8000-000000000001", action: "retry_terminal", reason: "Paystack balance topped up" } },
  ]]);
});

test("the page renders its action buttons from sourceRefundOperatorActions", () => {
  const page = fs.readFileSync(path.resolve(here, "../pages/RefundOperationsPage.jsx"), "utf8");
  assert.match(page, /const operatorActions = sourceRefundOperatorActions\(selected\?\.summary\);/);
  assert.match(page, /operatorActions\.map\(\(action\) => \(/);
  assert.match(page, /onClick=\{\(\) => void act\(action\)\}/);
  assert.match(page, /\{SOURCE_REFUND_ACTION_LABELS\[action\]\}/);
  assert.doesNotMatch(page, /act\("reconcile_provider"\)/);
});
