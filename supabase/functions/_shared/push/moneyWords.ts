// #4931: which of our sentences is this money alert? Kept out of the payment code, which only says
// what happened.
import { STRIPE_PAYOUT_FAILURE_MESSAGES } from "../stripeKycRemediation.ts";
import { ALERT_WORDS } from "./alerts.ts";
import { type OutcomeOf, type Said, type SaidWords, say } from "./words.ts";

/** Stripe's own reason, or `other` for one we have no sentence for. The same choice mapPayoutFailureCode makes. */
export function stripePayoutFailedWords(code: string): Said {
  const known = Object.hasOwn(STRIPE_PAYOUT_FAILURE_MESSAGES, code) && Object.hasOwn(ALERT_WORDS["stripe.payout_failed"], code);
  return say("stripe.payout_failed", known ? code as OutcomeOf<"stripe.payout_failed"> : "other", {});
}

/** A refund's sentence is written once and also goes out by email and text, and the queue checks it is
 *  never changed after. So the outcome is found here, when the push is made: only a sentence that is
 *  letter for letter the one we would write counts. Anything else goes out as it was written. */
export function refundWords(kind: "source_refund_buyer_state" | "source_refund_brand_state", message: string, amount: unknown): SaidWords | null {
  if (typeof amount !== "string") return null;
  const source = kind === "source_refund_brand_state" ? message.slice(0, Math.max(0, message.indexOf(": "))) : "";
  const speak = say as (alert: string, outcome: string, details: Record<string, string>) => Said;
  for (const [outcome, words] of Object.entries(ALERT_WORDS[kind])) {
    if ("fixed" in words) continue;
    const said = speak(kind, outcome, kind === "source_refund_brand_state" ? { source, amount } : { amount });
    if (said.body === message) return said.words;
  }
  return null;
}
