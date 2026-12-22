/**
 * issue #3281 (bundle 5) — the words of the dialog that stops "Refund all &
 * change" before any money moves (see refundAllBlock): which holders refund-all
 * can't refund, where the host deals with them, and what saving asks next.
 * Its own module beside dateDropTicketNote, imported only by the live editor.
 */
import type { RefundAllBlock, RefundAllPlan } from "../../services/refundAllPlan";

export interface RefundAllBlockCopy {
  title: string;
  body: string;
  primaryLabel: "Open Guests" | "Open Orders";
}

const count = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/** "1 free booking and 2 cash or manual door sales", or "" when none. */
const othersPhrase = (plan: RefundAllPlan): string =>
  [
    plan.free > 0 ? count(plan.free, "free booking", "free bookings") : "",
    plan.door > 0
      ? count(plan.door, "cash or manual door sale", "cash or manual door sales")
      : "",
  ]
    .filter((part) => part.length > 0)
    .join(" and ");

const thenRefund = (plan: RefundAllPlan): string => {
  const b = plan.refundable.length;
  if (b === 0) return "";
  return ` Then saving asks you to refund ${b === 1 ? "the buyer" : `all ${b} buyers`} in full.`;
};

export const refundAllBlockCopy = (
  plan: RefundAllPlan,
  block: RefundAllBlock,
): RefundAllBlockCopy => {
  const others = othersPhrase(plan);
  const othersCount = plan.free + plan.door;
  if (block === "guest_list") {
    const g = plan.guestList;
    const alsoOthers =
      others.length > 0
        ? ` ${others} also ${othersCount === 1 ? "needs" : "need"} refunding or cancelling in Orders.`
        : "";
    return {
      title: "Cancel the guest list first",
      body: `${count(g, "guest-list booking is", "guest-list bookings are")} issued for this event. This change can only be saved after ${g === 1 ? "it's" : "they're"} cancelled in Guests.${alsoOthers}${thenRefund(plan)} No money has moved.`,
      primaryLabel: "Open Guests",
    };
  }
  return {
    title: "Refund or cancel these first",
    body: `${others} can't be refunded from here. Refund or cancel ${othersCount === 1 ? "it" : "them"} in Orders first.${thenRefund(plan)} No money has moved.`,
    primaryLabel: "Open Orders",
  };
};
