import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { isReconcilableTermiiMessageId } from "./ngSmsEmbargo.ts";

// ===========================================================================
// #2218 T-2 — THE `sig_` ACCEPT-ID.
// ===========================================================================
// The two production values are pinned verbatim. They are the evidence that the
// id shape is systematic rather than a one-off: the first is the founder's
// failed confirmation, the second a controlled re-send 28 minutes later inside
// the same embargo window. Neither can be matched by a Termii delivery report
// or looked up in Termii History, both of which key on the numeric form.
Deno.test("#2218 T-2: only Termii's documented numeric id is reconcilable", () => {
  // Documented / historically observed — reconcilable.
  assert(isReconcilableTermiiMessageId("3017858407816658717238173"));
  assert(isReconcilableTermiiMessageId("3017544054459083819856413"));
  assert(isReconcilableTermiiMessageId(" 30178310418 "), "trimmed");

  // The two ids production actually returned on the failing sends.
  assertEquals(
    isReconcilableTermiiMessageId("sig_7678b296aa6240b4864a6dcb294124b4"),
    false,
    "the id on the founder's undelivered confirmation",
  );
  assertEquals(
    isReconcilableTermiiMessageId("sig_d39356e5a21e477d82194175970f0552"),
    false,
    "the id on the controlled re-send 28 minutes later",
  );

  // Absence is not reconcilability.
  assertEquals(isReconcilableTermiiMessageId(null), false);
  assertEquals(isReconcilableTermiiMessageId(undefined), false);
  assertEquals(isReconcilableTermiiMessageId(""), false);
  assertEquals(isReconcilableTermiiMessageId("   "), false);
  // A Twilio SID is not a Termii id either — the predicate must not be a
  // generic "looks like an id" sniff.
  assertEquals(
    isReconcilableTermiiMessageId("SMd7e8039018f3e8b9b3f1f6c01d141879"),
    false,
  );
});
