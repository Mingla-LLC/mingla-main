// MINGLA-INVARIANT: I-ARI-REQUIREMENT-RECEIPT | issue #4637 | Confirmation re-runs requirement mapping against the canonical execution result, persists the reconciliation in the assistant receipt, and names any condition the result could not verify instead of claiming complete success.

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariStructuredReconciliation,
  reconcileAriRequirements,
} from "../../_shared/ariRequirements.ts";

Deno.test("#4637 receipt reconciliation uses execution result evidence", () => {
  const rows = reconcileAriRequirements(
    [{
      key: "capacity",
      text: "capacity 60",
      kind: "limit",
    }, {
      key: "guest_copy",
      text: "mention the rooftop entrance",
      kind: "content",
    }],
    "update_event",
    {
      event_id: "event-1",
      execution_result: {
        event: { capacity: 60 },
        status: "saved",
      },
    },
  );
  assertEquals(rows[0].status, "satisfied");
  assertEquals(rows[1].status, "needs_review");
  assertEquals(ariStructuredReconciliation(rows, { phase: "receipt" }), {
    v: 1,
    status: "partial",
    covered: [{ text: "capacity 60" }],
    not_covered: [{
      text: "mention the rooftop entrance",
      reason: "not_saved",
    }],
  });

  const capacity = [{
    key: "capacity",
    text: "capacity 60",
    kind: "limit" as const,
  }];
  assertEquals(
    reconcileAriRequirements(capacity, "update_event", { capacity: 60 })[0]
      .status,
    "satisfied",
  );
  assertEquals(
    reconcileAriRequirements(capacity, "update_event", {
      execution_result: { event: { capacity: 80 } },
    })[0].status,
    "needs_review",
  );
  assertEquals(
    reconcileAriRequirements(capacity, "update_event", {
      execution_result: { event: { id: "event-1" } },
    })[0].status,
    "needs_review",
  );

  const timing = [{
    key: "starts_at",
    text: "starts at 7pm",
    kind: "timing" as const,
  }];
  assertEquals(
    reconcileAriRequirements(timing, "update_event", { starts_at: "19:00" })[0]
      .status,
    "satisfied",
  );
  assertEquals(
    reconcileAriRequirements(timing, "update_event", { starts_at: "21:00" })[0]
      .status,
    "needs_review",
  );

  const percent = [{
    key: "percent_off",
    text: "10% off",
    kind: "value" as const,
  }];
  assertEquals(
    reconcileAriRequirements(percent, "create_discount", {
      execution_result: { discount: { value_bps: 1_000 } },
    })[0].status,
    "satisfied",
  );
  assertEquals(
    reconcileAriRequirements(percent, "create_discount", {
      execution_result: { discount: { value_bps: 2_000 } },
    })[0].status,
    "needs_review",
  );
});

Deno.test("#4637 confirmation persists structured partial receipt and warning copy", async () => {
  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  const readStored = source.indexOf("ariRequirementsFromProposalArgs(");
  const finalMap = source.indexOf(
    "const requirementReconciliation = reconcileAriRequirements(",
    readStored,
  );
  const terminalize = source.indexOf("terminalizePending(", finalMap);
  assert(readStored > 0 && finalMap > readStored && terminalize > finalMap);
  assertStringIncludes(
    source.slice(finalMap, terminalize),
    "execution_result: result",
  );
  assertStringIncludes(
    source,
    "requirement_reconciliation: displayRequirementReconciliation",
  );
  assertStringIncludes(source, "const displayRequirementReconciliation =");
  assertStringIncludes(source, '"card_value"');
  assertStringIncludes(
    source,
    "I couldn't verify these conditions in the saved result",
  );
  assertStringIncludes(
    source,
    "const storedRequirements = ariRequirementsFromProposalArgs(",
  );
  assertStringIncludes(source, "let assistantReceiptPersisted = false");
  assertStringIncludes(
    source,
    "assistantReceiptPersisted = !assistantReceiptError",
  );
  assertStringIncludes(source, "assistantMessageId: assistantReceiptPersisted");
  assertStringIncludes(source, "w1Memory: w1MemoryOn");
  assertStringIncludes(source, "const replacementBrief = w1MemoryOn");
});
