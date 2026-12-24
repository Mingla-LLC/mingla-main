/**
 * issue #3281 (bundle 5) — the words of the dialog that stops "Refund all &
 * change" before any money moves (see scheduleSaveVerdict): which holders
 * refund-all can't refund in full, and where the host deals with them. A
 * schedule change with ticket holders saves only once refund-all can refund
 * every one of them, so nothing here promises a save without refunds. Cause
 * and next action, no codes (#2590, #4677). Its own module beside
 * dateDropTicketNote, imported only by the live editor.
 */
import type {
  RefundAllPlan,
  RefundAllResidual,
  RefundAllResidualKind,
  ScheduleSaveVerdict,
} from "../../services/refundAllPlan";
import type { RefundAllRefusal } from "../../services/businessEvents";
import type { LiveEvent } from "../../store/liveEventStore";
import { tierEditGuardMessage } from "../../services/tierEditGuardCopy";
import { liveEditRuleCopy } from "../../utils/liveEditRuleCopy";
import { describeReportedError, resolvePaidPublishGuardCopy } from "../../utils/paidPublishGuards";

export interface RefundAllBlockCopy {
  title: string;
  body: string;
  primaryLabel: "Open Guests" | "Open Orders";
}

const count = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

// Door last: its phrase is the longest.
const ORDER: readonly RefundAllResidualKind[] = ["guest_list", "free", "paid_extras", "free_tickets", "door"];

const UNITS: Record<RefundAllResidualKind, [string, string]> = {
  guest_list: ["guest-list booking", "guest-list bookings"],
  free: ["free booking", "free bookings"],
  paid_extras: ["booking on a free ticket", "bookings on free tickets"],
  free_tickets: ["free ticket on a paid order", "free tickets on paid orders"],
  door: [
    "door sale taken in cash, by card reader or marked as paid",
    "door sales taken in cash, by card reader or marked as paid",
  ],
};

/** £0 tickets count as tickets; every other holder as one booking or sale. */
const units = (r: RefundAllResidual): number => (r.kind === "free_tickets" ? r.tickets : 1);

interface Phrase {
  text: string;
  /** One thing in all: the verb that follows is singular. */
  one: boolean;
}

const join = (parts: readonly string[]): string =>
  parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/** "2 guest-list bookings and 1 free booking", or "" when none. */
const phrase = (
  residuals: readonly RefundAllResidual[],
  kinds: readonly RefundAllResidualKind[] = ORDER,
): Phrase => {
  let total = 0;
  const parts: string[] = [];
  for (const kind of ORDER) {
    if (!kinds.includes(kind)) continue;
    const n = residuals.filter((r) => r.kind === kind).reduce((s, r) => s + units(r), 0);
    if (n === 0) continue;
    total += n;
    parts.push(count(n, UNITS[kind][0], UNITS[kind][1]));
  }
  return { text: join(parts), one: total === 1 };
};

const thenRefund = (plan: RefundAllPlan): string => {
  const b = plan.refundable.length;
  if (b === 0) return "";
  return ` Then saving asks you to refund ${b === 1 ? "the buyer" : `all ${b} buyers`} in full.`;
};

export const refundAllBlockCopy = (
  verdict: Extract<ScheduleSaveVerdict, { kind: "blocked" }>,
): RefundAllBlockCopy => {
  const residual = verdict.plan.residual;
  const extras = phrase(residual, ["paid_extras"]);
  const others = phrase(residual, ["free", "free_tickets", "door"]);
  if (verdict.by === "orders" && extras.text.length > 0) {
    // issue #3281 (bundle 5) — extras paid on free tickets: refund-all can't
    // return that money, and Mingla Support can.
    const alsoOthers =
      others.text.length > 0
        ? ` ${others.text} also ${others.one ? "holds" : "hold"} tickets that can't be refunded from here: refund or cancel ${others.one ? "it" : "them"} in Orders.`
        : "";
    return {
      title: "Refund the extras first",
      body: `${extras.text} paid for extras, which can't be refunded from here. Ask Mingla Support to refund those extras, then save again.${alsoOthers}${thenRefund(verdict.plan)} No money has moved.`,
      primaryLabel: "Open Orders",
    };
  }
  if (verdict.by === "guest_list") {
    const g = residual.filter((r) => r.kind === "guest_list").length;
    const alsoOthers =
      others.text.length > 0
        ? ` ${others.text} also ${others.one ? "needs" : "need"} refunding or cancelling in Orders.`
        : "";
    const alsoExtras =
      extras.text.length > 0
        ? ` ${extras.text} paid for extras that can't be refunded from here: ask Mingla Support to refund them.`
        : "";
    return {
      title: "Cancel the guest list first",
      body: `${count(g, "guest-list booking holds", "guest-list bookings hold")} tickets for this event, and Refund all can't cancel ${g === 1 ? "it" : "them"}. This change can only be saved after ${g === 1 ? "it's" : "they're"} cancelled in Guests.${alsoOthers}${alsoExtras}${thenRefund(verdict.plan)} No money has moved.`,
      primaryLabel: "Open Guests",
    };
  }
  return {
    title: "Refund or cancel these first",
    body: `${others.text} ${others.one ? "holds" : "hold"} tickets for this event and can't be refunded from here. Refund or cancel ${others.one ? "it" : "them"} in Orders first.${thenRefund(verdict.plan)} No money has moved.`,
    primaryLabel: "Open Orders",
  };
};

/**
 * Sold tickets, but no holder could be read (the order list isn't in): no
 * money moves; Orders shows who holds them.
 */
export const holdersUnknownCopy = (): RefundAllBlockCopy => ({
  title: "Check the orders first",
  body: "Tickets have been sold for this event, but the list of who holds them hasn't loaded, so nothing can be refunded yet. Open Orders, then save again. No money has moved.",
  primaryLabel: "Open Orders",
});

export interface RefundAllRefusedCopy {
  title: string;
  body: string;
  primaryLabel: "Open Orders" | "OK";
}

/** "Sat 19 Dec" in the event's own zone, or null when it can't be read. */
const heldNight = (refusal: RefundAllRefusal): string | null => {
  if (refusal.heldStartAt === null) return null;
  const at = new Date(refusal.heldStartAt);
  if (Number.isNaN(at.getTime())) return null;
  const shape = { weekday: "short", day: "numeric", month: "short" } as const;
  try {
    return at.toLocaleDateString("en-GB", { ...shape, timeZone: refusal.heldTimezone ?? "UTC" });
  } catch {
    return at.toLocaleDateString("en-GB", { ...shape, timeZone: "UTC" });
  }
};

/** What keeps the night (issue_3285_event_date_hold_reason), as a sentence. */
const HELD_BY: Readonly<Record<string, string>> = {
  live_pass:
    "a ticket for it would still be live after the refunds. It may have been scanned already or sent to someone else",
  live_order:
    "an order for it would still be open after the refunds. Someone may be paying right now, or the order may include a free ticket",
  scan_recorded: "tickets have already been scanned for it",
  payout_release: "money from it is already being paid out",
};

/** What a save writes on its own before "Refund all & change" gets to refunds. */
export type SavedLeg = "refund_terms" | "visibility";

/** "Your visibility change was saved. " or "" when nothing was. */
export const alreadySavedNote = (saved: readonly SavedLeg[]): string => {
  if (saved.length === 0) return "";
  const names = saved.map((leg) => (leg === "refund_terms" ? "refund terms" : "visibility"));
  return `Your ${names.join(" and ")} ${names.length === 1 ? "change was" : "changes were"} saved. `;
};

/** Lower refund terms can't be saved while the buyers being refunded still hold them. */
export const lowerTermsAfterRefundsCopy = (): RefundAllRefusedCopy => ({
  title: "Change the refund terms after",
  body: "Lower refund terms can't be saved while buyers hold tickets. Put the refund terms back, save this change with Refund all & change, then lower the terms. No money has moved.",
  primaryLabel: "OK",
});

/** Why an order (or every order) can't be refunded, by code. */
const cannotRefund = (code: string, whose: string): RefundAllRefusedCopy => {
  if (code === "missing_connected_account") {
    return {
      title: "Refunds aren't set up",
      body: "This brand's payment account isn't connected, so buyers can't be refunded. Connect it in Payments, then save again. No money has moved.",
      primaryLabel: "OK",
    };
  }
  const next =
    code === "missing_payment_intent"
      ? "Its card payment can't be found. Ask Mingla Support to refund it, then save again."
      : code === "add_on_plan_open_use_cancel"
        ? "It has an extra still being paid in instalments. Cancel the order in Orders, then save again."
        : "A refund may already be on its way, or part of it may already be refunded. Check it in Orders, then save again.";
  return {
    title: "An order can't be refunded",
    body: `${whose} can't be refunded in full right now. ${next} No money has moved.`,
    primaryLabel: "Open Orders",
  };
};

/**
 * issue #3281 (bundle 7c) — the server checked "Refund all & change" and it
 * would not save. Shown before any refund, so every branch says so.
 */
export const refundAllRefusedCopy = (
  refusal: RefundAllRefusal,
  buyerName: string | null,
  format: LiveEvent["format"],
): RefundAllRefusedCopy => {
  if (refusal.stage === "refund") {
    const whose = buyerName === null || buyerName.trim().length === 0 ? "One order" : `${buyerName.trim()}'s order`;
    return cannotRefund(refusal.code, whose);
  }
  const heldBy = refusal.hold === null ? undefined : HELD_BY[refusal.hold];
  if (heldBy !== undefined) {
    const night = heldNight(refusal);
    return {
      title: "This date has to stay",
      // Ambiguous: the day is still there, but its new times can't be matched to it.
      body:
        refusal.code === "event_date_match_ambiguous"
          ? `${night ?? "One of these dates"} can't be changed this way: ${heldBy}. Put its times back and save again. No money has moved.`
          : `${night ?? "A date you're removing"} can't be removed: ${heldBy}. Keep that date and save again. No money has moved.`,
      primaryLabel:
        refusal.hold === "live_pass" || refusal.hold === "live_order" ? "Open Orders" : "OK",
    };
  }
  if (refusal.code === "stale_client_revision") {
    return {
      title: "This event has changed",
      body: "Someone else updated this event while you had it open. Reopen it and make your change again. No money has moved.",
      primaryLabel: "OK",
    };
  }
  const why =
    tierEditGuardMessage(refusal.code) ??
    resolvePaidPublishGuardCopy(refusal.code)?.body ??
    liveEditRuleCopy(refusal.code, format === "online") ??
    // Not describeUnmappedEditGuard: it says the event was not changed, and
    // refund terms or visibility may just have been saved.
    describeReportedError({
      cause: refusal.code,
      screen: "event_live_edit_refund_all_check",
      fallback: "This change isn't allowed right now.",
    });
  return {
    title: "This change can't be saved",
    body: `${why} No money has moved.`,
    primaryLabel: "OK",
  };
};
