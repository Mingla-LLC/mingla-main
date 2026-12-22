/**
 * issue #3281 (bundle 5) — the words of the schedule-save dialogs around
 * "Refund all & change" (see scheduleSaveVerdict): the dialog that stops it
 * before any money moves (which holders still hold a date the change removes,
 * and where the host deals with them), the line naming who keeps their
 * tickets, and the no-money confirm when nobody needs a refund. Cause and next
 * action, no codes (#2590, #4677). Its own module beside dateDropTicketNote,
 * imported only by the live editor.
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

/** Where the holders who keep their tickets keep them. */
export type KeepWhere = "time" | "moved" | "kept";

const count = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

// Door last: its phrase is the longest.
const ORDER: readonly RefundAllResidualKind[] = ["guest_list", "free", "free_tickets", "door"];

const UNITS: Record<RefundAllResidualKind, [string, string]> = {
  guest_list: ["guest-list booking", "guest-list bookings"],
  free: ["free booking", "free bookings"],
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
  const others = phrase(verdict.blocking, ["free", "free_tickets", "door"]);
  if (verdict.by === "guest_list") {
    const g = verdict.blocking.filter((r) => r.kind === "guest_list").length;
    const alsoOthers =
      others.text.length > 0
        ? ` ${others.text} also ${others.one ? "needs" : "need"} refunding or cancelling in Orders.`
        : "";
    return {
      title: "Cancel the guest list first",
      body: `${count(g, "guest-list booking is", "guest-list bookings are")} issued for a date this change removes. This change can only be saved after ${g === 1 ? "it's" : "they're"} cancelled in Guests.${alsoOthers}${thenRefund(verdict.plan)} No money has moved.`,
      primaryLabel: "Open Guests",
    };
  }
  return {
    title: "Refund or cancel these first",
    body: `${others.text} ${others.one ? "holds" : "hold"} tickets for a date this change removes and can't be refunded from here. Refund or cancel ${others.one ? "it" : "them"} in Orders first.${thenRefund(verdict.plan)} No money has moved.`,
    primaryLabel: "Open Orders",
  };
};

const WHERE: Record<KeepWhere, string> = {
  time: " at the new time",
  moved: " on the new date",
  kept: " on the dates you keep",
};

/** " 2 guest-list bookings keep their tickets at the new time.", or "" when none. */
export const keepTicketsSentence = (
  residuals: readonly RefundAllResidual[],
  where: KeepWhere,
): string => {
  const p = phrase(residuals);
  if (p.text.length === 0) return "";
  // A ticket does not keep a ticket: £0 tickets alone "stay valid".
  const verb = residuals.every((r) => r.kind === "free_tickets")
    ? p.one ? "stays valid" : "stay valid"
    : p.one ? "keeps its ticket" : "keep their tickets";
  return ` ${p.text} ${verb}${WHERE[where]}.`;
};

/** The no-money confirm: nobody needs a refund, the holders keep their tickets. */
export const noRefundSaveCopy = (
  residuals: readonly RefundAllResidual[],
  where: KeepWhere,
): { title: string; body: string; primaryLabel: string } => ({
  title: "Save the change?",
  body: `Nobody needs a refund.${keepTicketsSentence(residuals, where)} No money moves.`,
  primaryLabel: "Save change",
});
