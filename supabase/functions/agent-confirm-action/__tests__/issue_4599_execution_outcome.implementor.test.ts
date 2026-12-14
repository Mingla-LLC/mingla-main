// MINGLA-INVARIANT: I-ARI-LEDGER-MATCHES-OUTCOME | issue #4599 | An executor result states its outcome (applied / not_applied / partial). agent-confirm-action records not_applied as failed with reason ROLLED_BACK and partial as failed with reason PARTLY_APPLIED (the pending status has no partial value), never as executed, and the host hears the server's own sentence for the result.
//
// Live failure (11-25, 2 production rows): a website plan put back after
// Confirm was recorded as executed while the host was told "Nothing was
// changed".
//
// FAILS-ON-REVERT: on eb53a61fa3 executionOutcomeOf / unappliedTerminal did
// not exist, the site result carried no outcome, and confirm-action
// terminalized every returned result as executed.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  executionOutcomeOf,
  unappliedTerminal,
} from "../executionOutcome.ts";
import { siteWorkspaceFollowupText } from "../../_shared/agentSiteWorkspaceTools.ts";
import { mapLegacyAriErrorCode } from "../../_shared/agentReliability.ts";

const ROLLED_BACK = {
  group_id: "g1",
  status: "rolled_back",
  outcome: "not_applied",
  total: 3,
  applied: [],
  failed: { index: 1, label: "Add the menu", reason: "The page is locked." },
  checks: null,
  couldnt: [],
};

Deno.test("#4599 P10: a returned result states its outcome", () => {
  assertEquals(executionOutcomeOf(ROLLED_BACK), "not_applied");
  assertEquals(
    executionOutcomeOf({ ...ROLLED_BACK, outcome: undefined }),
    "not_applied",
  );
  assertEquals(
    executionOutcomeOf({ status: "partly_applied", failed: {} }),
    "partial",
  );
  assertEquals(executionOutcomeOf({ outcome: "partial" }), "partial");
  assertEquals(executionOutcomeOf({ status: "applied" }), "applied");
  assertEquals(executionOutcomeOf({ id: "evt" }), "applied");
  assertEquals(executionOutcomeOf(null), "applied");
});

Deno.test("#4599 P10: rolled back is failed ROLLED_BACK; partial is failed PARTLY_APPLIED", () => {
  const rolled = unappliedTerminal(
    "not_applied",
    siteWorkspaceFollowupText("propose_site_change_set", ROLLED_BACK),
  );
  assertEquals(rolled.failureReason, "ROLLED_BACK");
  assert(rolled.failureReply.text.includes("Nothing was changed"));
  assertEquals(rolled.failureReply.structured.failure.changed_anything, false);
  const partial = unappliedTerminal("partial", null);
  assertEquals(partial.failureReason, "PARTLY_APPLIED");
  assertEquals(partial.failureReply.structured.failure.changed_anything, true);
  assertEquals(partial.failureReply.structured.failure.retryable, false);
  // Both reach the app as a known envelope, never a broken connection.
  assertEquals(mapLegacyAriErrorCode("ROLLED_BACK"), "DOMAIN_ACTION_REFUSED");
  assertEquals(
    mapLegacyAriErrorCode("PARTLY_APPLIED"),
    "DOMAIN_ACTION_REFUSED",
  );
});

Deno.test("#4599 P10: confirm-action checks the outcome before it records executed", async () => {
  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  const check = source.indexOf(
    "const executionOutcome = executionOutcomeOf(result);",
  );
  const failed = source.indexOf(
    "failureReason: unapplied.failureReason,",
    check,
  );
  const executed = source.indexOf(
    'outcome: "executed",\n      result,',
    check,
  );
  assert(check > 0, "outcome check missing");
  assert(failed > check && executed > failed, `${check} ${failed} ${executed}`);
});
