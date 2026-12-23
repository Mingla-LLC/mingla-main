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
