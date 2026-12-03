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
import type { PublicAddOnsPickProps } from "./PublicAddOnsPick";

type PickModule = { default: React.ComponentType<PublicAddOnsPickProps> };

// One loader for the list and the picker: both live in the add-ons chunk.
const PublicAddOnsPick = React.lazy(
  (): Promise<PickModule> =>
    import("./addOnsUi").then(
      (module): PickModule => ({ default: module.PublicAddOnsPick }),
      (error: unknown): PickModule => {
        console.warn("[publicAddOnsSlot] add-ons did not load", error);
        return { default: (): null => null };
      },
    ),
);

export const publicAddOnsSlot: OfferingAddOnsSlot | null = featureFlags.extras
  ? (id, addOns, currency, palette) => (
      <Suspense fallback={null}>
        <PublicAddOnsPick id={id} addOns={addOns} currency={currency} palette={palette} />
      </Suspense>
    )
  : null;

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
 * count to read (no stepper, no quantityOf) keeps the read-only list. The
 * choice is made in the on-use chunk (PublicAddOnsPick). Null while the
 * add-ons flag is off.
 */
export const publicAddOnsPickSlot = (
  args: PublicAddOnsPickSlotArgs,
): OfferingAddOnsSlot | null =>
  publicAddOnsSlot === null
    ? null
    : (id, addOns, currency, palette, context) => (
        <Suspense fallback={null}>
          <PublicAddOnsPick
            args={args}
            id={id}
            addOns={addOns}
            currency={currency}
            palette={palette}
            context={context}
          />
        </Suspense>
      );
