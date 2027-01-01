// Issue #5022 — the loyalty round, run after the discount work of the same tick.
//
// Four steps: work out waiting check-ins in small batches, give the head starts
// hosts asked for, let time do its work (closing days, holds, the nightly
// check), then email what Mingla should look at. Every call is small, so
// nobody at a door waits for a long one. Nothing here can throw: a loyalty problem never fails the job it
// rides on.
//
// I-5022-LOYALTY-ALERT-AFTER-EMAIL (declared in this file's test):
// an alert is marked sent only after its email went out, so a failed email is
// tried again on the next tick.

import { apiHealthAlertRecipients } from "../_shared/secretBundle.ts";
import {
  type OpsAlertEmailInput,
  type OpsAlertEmailResult,
  sendOpsAlertEmail,
} from "../_shared/stripeOpsAlertEmail.ts";

type RpcResult = { data: unknown; error: { message: string } | null };
export interface LoyaltyRoundDeps {
  rpc(name: string, args: Record<string, unknown>): Promise<RpcResult>;
  send?: (input: OpsAlertEmailInput) => Promise<OpsAlertEmailResult>;
  recipients?: () => string[];
  now?: () => number;
}
export interface LoyaltyRoundOutcome {
  queue: "ok" | "failed";
  headStarts: "ok" | "failed";
  care: "ok" | "failed";
  alerts: "none" | "sent" | "failed";
}

/** The most loyalty_run_queue takes in one call. */
const BATCH = 20;
const ALERTS = 50;
/** Stop taking new batches after this long; the rest wait for the next tick. */
const QUEUE_BUDGET_MS = 40_000;
const HEAD_START_BUDGET_MS = 30_000;
/** Cards not reached in this time are the first ones of the next tick. */
const CARE_BUDGET_MS = 30_000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Every alert the database can raise, in words. */
export const TITLES: Record<string, string> = {
  refusals: "Three guests did not get their reward, so new people are paused",
  missing_reward: "A guest says they did not get a reward",
  stuck_note: "A check-in could not be turned into a stamp after five tries",
  care_failed: "The loyalty round failed for a card",
  message_failed: "Loyalty messages did not all go out",
  message_waiting: "Loyalty messages have been waiting for over an hour",
  nightly_failed: "The nightly loyalty check failed",
  owed_nothing_on:
    "Guests hold rewards and the host has nothing on to use them at",
  balance_differs: "A balance and its records differ",
  earned_differs: "Points earned and their records differ",
  stamp_differs: "A stamp and its records differ",
  stamp_without_check_in: "A stamp has no check-in behind it",
  check_in_without_answer: "A check-in was never worked out",
  payment_not_counted: "A guest paid, but it never reached their card",
  refund_not_taken_back: "Money went back and its points did not",
};

async function call(
  deps: LoyaltyRoundDeps,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { data, error } = await deps.rpc(name, args);
  if (error) throw new Error(name);
  return data;
}

function failed(step: string, error: unknown): void {
  console.error(JSON.stringify({
    event: "loyalty_round_failed",
    step,
    reason: error instanceof Error ? error.message.slice(0, 120) : "threw",
  }));
}

/** What an alert about messages counts: a whole day, once it is over, or what waits right now. */
function messagesLine(kind: string, detail: unknown): string {
  const n = isObject(detail) ? detail : {};
  if (kind === "message_waiting") {
    return ` · ${Number(n.waiting ?? 0)} waiting, the oldest since ${String(n.since ?? "").slice(0, 16).replace("T", " ")} UTC`;
  }
  return ` · ${Number(n.failed ?? 0)} failed every try for two days, ${Number(n.expired ?? 0)} never tried, ${
    Number(n.refused ?? 0)
  } emails refused by the mail provider (the address, or our own sender settings)`;
}

/** Ids and safe codes only, never a guest's name or contact. */
function alertLine(alert: Record<string, unknown>): string {
  const kind = String(alert.kind);
  return `${TITLES[kind] ?? kind} · brand ${alert.brandId ?? "none"} · ${
    String(alert.about ?? "").slice(0, 120)
  }${kind.startsWith("message_") ? messagesLine(kind, alert.detail) : ""}`;
}

async function sendAlerts(
  deps: LoyaltyRoundDeps,
): Promise<LoyaltyRoundOutcome["alerts"]> {
  const data = await call(deps, "loyalty_alerts_next", {
    p_sent: [],
    p_limit: ALERTS,
  });
  const alerts = (Array.isArray(data) ? data : []).filter(isObject);
  if (alerts.length === 0) return "none";
  const ids = alerts.map((alert) => Number(alert.id)).sort((a, b) => a - b);
  const result = await (deps.send ?? sendOpsAlertEmail)({
    subject: `Loyalty needs a look (${alerts.length})`,
    paragraphs: [
      "Ids and codes only: look the brand up with loyalty_admin.",
      ...alerts.map(alertLine),
    ],
    recipients: (deps.recipients ?? apiHealthAlertRecipients)(),
    idempotencyKey: `issue5022:${ids[0]}:${ids[ids.length - 1]}:${ids.length}`,
  });
  if (result.succeeded === 0) throw new Error("alert_email_failed");
  await call(deps, "loyalty_alerts_next", { p_sent: ids, p_limit: 1 });
  return "sent";
}

export async function runLoyaltyRound(
  deps: LoyaltyRoundDeps,
): Promise<LoyaltyRoundOutcome> {
  const now = deps.now ?? Date.now;
  const outcome: LoyaltyRoundOutcome = {
    queue: "ok",
    headStarts: "ok",
    care: "ok",
    alerts: "none",
  };
  try {
    const until = now() + QUEUE_BUDGET_MS;
    for (;;) {
      const data = await call(deps, "loyalty_run_queue", { p_limit: BATCH });
      const worked = isObject(data)
        ? Number(data.done ?? 0) + Number(data.failed ?? 0)
        : 0;
      if (worked < BATCH || now() >= until) break;
    }
  } catch (error) {
    outcome.queue = "failed";
    failed("queue", error);
  }
  try {
    const until = now() + HEAD_START_BUDGET_MS;
    for (;;) {
      const data = await call(deps, "loyalty_head_starts", {});
      if (!isObject(data) || data.more !== true || now() >= until) break;
    }
  } catch (error) {
    outcome.headStarts = "failed";
    failed("head_starts", error);
  }
  try {
    const until = now() + CARE_BUDGET_MS;
    let round: unknown = null;
    do {
      const data = await call(deps, "loyalty_care_next", { p_round: round });
      const cards = isObject(data) && Array.isArray(data.cards)
        ? data.cards
        : [];
      if (!isObject(data) || cards.length === 0) break;
      round = data.round;
      // These had their turn. A call that breaks leaves them for the next
      // round and never holds up the cards after them.
      try {
        await call(deps, "loyalty_care", { p_cards: cards });
      } catch (error) {
        outcome.care = "failed";
        failed("care", error);
      }
    } while (now() < until);
  } catch (error) {
    outcome.care = "failed";
    failed("care", error);
  }
  try {
    // The last step, whatever happened above: find what was missed, and the night.
    await call(deps, "loyalty_care", { p_cards: null });
  } catch (error) {
    outcome.care = "failed";
    failed("night", error);
  }
  try {
    outcome.alerts = await sendAlerts(deps);
  } catch (error) {
    outcome.alerts = "failed";
    failed("alerts", error);
  }
  return outcome;
}
