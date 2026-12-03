/**
 * tripCartPlanChoice — ORCH-1180 [trip-cart-installment-aware].
 *
 * Two tiny pure helpers that carry the buyer's per-package "pay over time" choice
 * from the public trip page §10 box all the way into the cart-level
 * CartContext.paymentPlanChoice the whole checkout reads. Before this, the
 * per-package choice (selectedLine.paymentPlanChoice) was dropped twice — the
 * public page reserved with `undefined` and the checkout cart seed parsed only
 * {ticketTypeId, quantity} — so the cart never learned the buyer wanted a plan and
 * charged the full price with no deposit/schedule.
 *
 * Both helpers COLLAPSE per-line choices into the single session-wide cart choice
 * (mirrors the consumer ConsumerTripDetailScreen): if ANY selected/seeded line pays
 * over time, the whole cart leads with the deposit; otherwise "full" (NEVER "auto",
 * so no installment rows are minted when no package is on a plan — the pay-in-full
 * opt-out, i-proposed-pay-in-full-opt-out-no-installment-rows). No money is computed
 * here — the cart's existing projectInstallmentSchedule branch owns deposit/schedule.
 */

import type { TripPaymentPlanChoice } from "@mingla/offering-rendering";

/**
 * Minimal line shape both the reserve collapse + the seed resolve read. Only
 * `paymentPlanChoice` is consulted; the real selected/seeded lines carry more
 * fields, which is why the helpers take a structural-supertype generic below.
 */
export interface TripCartLineChoice {
  paymentPlanChoice?: TripPaymentPlanChoice;
}

/**
 * FIX A — collapse the per-package plan choice of the selected lines into the
 * cart-level choice for the public-page Reserve. Any line on a plan → the whole
 * cart goes "installments"; else "full". Generic over the line shape so the real
 * selected/seeded lines (with ticketTypeId/quantity) pass without widening.
 */
export const collapseTripPlanChoice = (
  lines: ReadonlyArray<TripCartLineChoice>,
): TripPaymentPlanChoice =>
  lines.some((l) => l.paymentPlanChoice === "installments")
    ? "installments"
    : "full";

/**
 * issue #4522 — the cart-level choice the page's Reserve hands to checkout. With
 * packages selected it is the collapse of their lines; with NO quantity picked yet
 * there are no lines to collapse, so the choice the buyer made on the page (the
 * cart-level control or any package's own control) is kept instead of being reset
 * to "full".
 */
export const resolveTripReserveChoice = (
  selectedLines: ReadonlyArray<TripCartLineChoice>,
  cartChoice: TripPaymentPlanChoice,
  choiceByTier: Readonly<Record<string, TripPaymentPlanChoice>>,
): TripPaymentPlanChoice => {
  if (selectedLines.length > 0) return collapseTripPlanChoice(selectedLines);
  return cartChoice === "installments" ||
    Object.values(choiceByTier).includes("installments")
    ? "installments"
    : "full";
};

/** A seeded checkout line parsed from the `lines` route param JSON. */
export interface SeededTripLine {
  ticketTypeId: string;
  quantity: number;
  paymentPlanChoice?: TripPaymentPlanChoice;
  /** issue #3281 — add-ons picked under this package on the public page. */
  addOns?: Array<{ addOnId: string; quantity: number }>;
}

/** issue #3281 — reads a row's add-ons; anything malformed is dropped. */
const parseRowAddOns = (
  raw: unknown,
): Array<{ addOnId: string; quantity: number }> | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<{ addOnId: string; quantity: number }> = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object") continue;
    const addOnId = (entry as { addOnId?: unknown }).addOnId;
    const quantity = (entry as { quantity?: unknown }).quantity;
    if (
      typeof addOnId !== "string" ||
      addOnId.length === 0 ||
      typeof quantity !== "number" ||
      !Number.isFinite(quantity) ||
      quantity < 1 ||
      out.some((e) => e.addOnId === addOnId)
    ) {
      continue;
    }
    out.push({ addOnId, quantity: Math.floor(quantity) });
  }
  return out.length > 0 ? out : undefined;
};

/**
 * issue #3281 — the page's Reserve lines with the add-ons picked under each
 * package attached, so checkout opens with them. A package with none picked
 * keeps its line as it was (the `lines` JSON stays byte-identical).
 */
export const withPackageAddOns = <L extends { ticketTypeId: string }>(
  lines: readonly L[],
  picks: Readonly<Record<string, ReadonlyArray<{ addOnId: string; quantity: number }>>>,
): Array<L & { addOns?: ReadonlyArray<{ addOnId: string; quantity: number }> }> =>
  lines.map((line) => {
    const addOns = picks[line.ticketTypeId];
    return addOns !== undefined && addOns.length > 0 ? { ...line, addOns } : line;
  });

/**
 * FIX B — parse the checkout `lines` route param into seeded cart lines, reading
 * each row's OPTIONAL paymentPlanChoice ("full" | "installments"). Malformed input
 * → []. Unknown/absent choice → the line is a plain full-price line (no choice).
 * This is the AUTHORITATIVE pay-over-time source: a stale scalar `plan` param can
 * disagree, but the lines JSON is what the §10 box actually selected.
 */
export const parseSeededTripLines = (
  raw: string | undefined,
): SeededTripLine[] => {
  if (typeof raw !== "string" || raw.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((row) => {
    if (
      row !== null &&
      typeof row === "object" &&
      typeof (row as { ticketTypeId?: unknown }).ticketTypeId === "string" &&
      typeof (row as { quantity?: unknown }).quantity === "number" &&
      (row as { quantity: number }).quantity > 0
    ) {
      const rawChoice = (row as { paymentPlanChoice?: unknown })
        .paymentPlanChoice;
      const choice: TripPaymentPlanChoice | undefined =
        rawChoice === "installments"
          ? "installments"
          : rawChoice === "full"
            ? "full"
            : undefined;
      const addOns = parseRowAddOns((row as { addOns?: unknown }).addOns);
      return [
        {
          ticketTypeId: (row as { ticketTypeId: string }).ticketTypeId,
          quantity: Math.floor((row as { quantity: number }).quantity),
          ...(choice !== undefined ? { paymentPlanChoice: choice } : {}),
          ...(addOns !== undefined ? { addOns } : {}),
        },
      ];
    }
    return [];
  });
};

/**
 * FIX B — given the seeded lines parsed above and the inbound scalar `plan` param,
 * resolve the cart-level choice the seed effect should set. The lines JSON wins: if
 * any seeded line is "installments" the cart leads with the deposit, overriding a
 * possibly-stale scalar param; otherwise honor the scalar param (default "full").
 */
export const resolveSeededCartPlanChoice = (
  seededLines: ReadonlyArray<TripCartLineChoice>,
  scalarPlanParam: TripPaymentPlanChoice,
): TripPaymentPlanChoice =>
  seededLines.some((l) => l.paymentPlanChoice === "installments")
    ? "installments"
    : scalarPlanParam;

/**
 * issue #4522 S-1 — a package that offers paying over time: the old percent
 * plan (`installmentSchedule`) or a v2 plan (`paymentPlan` with `v: 2`). A
 * seeded "installments" choice survives only on these (on any other package it
 * becomes "full"), so the cart line the checkout create sends is the choice the
 * buyer made. Before this a v2 package always seeded "full".
 */
export const tierOffersPlan = (
  tier:
    | {
        installmentSchedule?: unknown;
        paymentPlan?: unknown;
      }
    | undefined,
): boolean => {
  if (tier === undefined) return false;
  if (tier.installmentSchedule !== null && tier.installmentSchedule !== undefined) {
    return true;
  }
  const plan = tier.paymentPlan as { v?: unknown } | null | undefined;
  return plan !== null && plan !== undefined && plan.v === 2;
};
