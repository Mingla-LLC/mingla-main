/**
 * issue #3281 S2 — the `addOns` slot a Host web / buyer web page shell (and
 * the host previews) hands its shared offering body: "Add at checkout:" under
 * each ticket, package or option. Null while EXPO_PUBLIC_FF_EXTRAS_ENABLED is
 * off (on by default since #3281 switch-on), so every page renders as before.
 *
 * The block and the picker load on use from the one add-ons chunk (addOnsUi,
 * shared with checkout's Extras): the shared bodies sit in the Host web boot
 * payload, so only this slot is eager. A chunk
 * that fails to load is logged and shows nothing (the add-ons are also offered
 * at checkout); it never takes the page down. No UI-kit import here, so the
 * render suites that mount the previews are unaffected.
 */

import React, { Suspense } from "react";
import type { OfferingAddOnsSlot } from "@mingla/offering-rendering/OfferingAddOnsBlock";
import type { CheckoutAddOnRequest } from "@mingla/offering-rendering/ticketCheckoutContract";

import { featureFlags } from "../../config/featureFlags";
import type { PublicAddOnsBlockProps } from "./PublicAddOnsBlock";
import type { PublicAddOnsPickerProps } from "./PublicAddOnsPicker";

type BlockModule = { default: React.ComponentType<PublicAddOnsBlockProps> };

const PublicAddOnsBlock = React.lazy(
  (): Promise<BlockModule> =>
    import("./addOnsUi").then(
      (module): BlockModule => ({ default: module.PublicAddOnsBlock }),
      (error: unknown): BlockModule => {
        console.warn("[publicAddOnsSlot] add-ons list did not load", error);
        return { default: (): null => null };
      },
    ),
);

export const publicAddOnsSlot: OfferingAddOnsSlot | null = featureFlags.extras
  ? (id, addOns, currency, palette) => (
      <Suspense fallback={null}>
        <PublicAddOnsBlock id={id} addOns={addOns} currency={currency} palette={palette} />
      </Suspense>
    )
  : null;

type PickerModule = { default: React.ComponentType<PublicAddOnsPickerProps> };

const PublicAddOnsPicker = React.lazy(
  (): Promise<PickerModule> =>
    import("./addOnsUi").then(
      (module): PickerModule => ({ default: module.PublicAddOnsPicker }),
      (error: unknown): PickerModule => {
        console.warn("[publicAddOnsSlot] add-on picker did not load", error);
        return { default: (): null => null };
      },
    ),
);

/** ticket / package / option id → the add-ons the buyer picked on the page. */
export type PageAddOnPicks = Readonly<Record<string, readonly CheckoutAddOnRequest[]>>;

export interface PublicAddOnsPickSlotArgs {
  picks: PageAddOnPicks;
  /** Replaces one ticket's picks; undefined clears them. */
  onPick: (ticketId: string, next: readonly CheckoutAddOnRequest[] | undefined) => void;
  /**
   * How many of a ticket the buyer has chosen, for a page whose body has no
   * stepper of its own (an experience's option picker). Omitted: the body's
   * own count is used. Undefined for a ticket keeps the read-only list.
   */
  quantityOf?: (ticketId: string) => number | undefined;
  /** The dates the buyer chose (multi-date events); [] when none. */
  lineDatesOf?: (ticketId: string) => readonly string[];
  /**
   * issue #3281 — set when the page body has no stepper (an experience with
   * no time picker): the slot draws "How many" for each option itself.
   */
  onQuantityChange?: (ticketId: string, next: number) => void;
  /** The most of a ticket the stepper offers (places left). */
  maxQuantityOf?: (ticketId: string) => number | undefined;
}

/**
 * issue #3281 — the slot for a public page where buyers pick add-ons before
 * checkout: under a chosen ticket, the checkout picker (same caps); under one
 * not chosen yet, the list and "Add a … to pick add-ons.". A card with no
 * count to read (no stepper, no quantityOf) keeps the read-only list. Null
 * while the add-ons flag is off.
 */
export const publicAddOnsPickSlot = (
  args: PublicAddOnsPickSlotArgs,
): OfferingAddOnsSlot | null => {
  if (publicAddOnsSlot === null) return null;
  const readOnly = publicAddOnsSlot;
  return (id, addOns, currency, palette, context) => {
    const quantity =
      args.quantityOf !== undefined ? args.quantityOf(id) : context?.quantity;
    if (id === "rsvp" || context === undefined || quantity === undefined) {
      return readOnly(id, addOns, currency, palette, context);
    }
    return (
      <Suspense fallback={null}>
        <PublicAddOnsPicker
          id={id}
          ticketName={context.ticketName}
          addOns={addOns}
          quantity={quantity}
          selected={args.picks[id]}
          onSelectedChange={(next) => args.onPick(id, next)}
          lineDates={args.lineDatesOf?.(id)}
          currency={currency}
          palette={palette}
          {...(args.onQuantityChange !== undefined
            ? {
                onQuantityChange: (next: number) => args.onQuantityChange?.(id, next),
                maxQuantity: args.maxQuantityOf?.(id) ?? 12,
              }
            : {})}
        />
      </Suspense>
    );
  };
};
