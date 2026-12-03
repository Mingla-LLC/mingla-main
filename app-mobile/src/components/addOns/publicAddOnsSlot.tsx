/**
 * issue #3281 S2 — Explorer's `addOns` slot for the shared offering bodies:
 * "Add at checkout:" under each ticket, package and option. Null while
 * FEATURE_FLAG_ADD_ONS is off (on by default since #3281 switch-on; "false" turns it off).
 * Thumbnails are the stored objects in the public `event_covers` bucket, never
 * an image transformation URL (the spend cap is armed).
 */

import React from "react";
import {
  OfferingAddOnsBlock,
  type OfferingAddOnsSlot,
} from "@mingla/offering-rendering/OfferingAddOnsBlock";

import { OfferingAddOnsPicker } from "@mingla/offering-rendering/OfferingAddOnsPicker";
import type { CheckoutAddOnRequest } from "@mingla/offering-rendering/ticketCheckoutContract";

import { FEATURE_FLAG_ADD_ONS } from "../../config/featureFlags";
import { SUPABASE_URL } from "../../config/supabaseProject";

// The public object URL (storage/v1/object/public), built from the one project
// URL owner, so this module imports no client (the detail screens' render
// suites load it). Never /render/image.
export const addOnPhotoUrl = (path: string): string =>
  `${SUPABASE_URL}/storage/v1/object/public/event_covers/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

const slot: OfferingAddOnsSlot = (id, addOns, currency, palette) => (
  <OfferingAddOnsBlock
    enabled
    id={id}
    addOns={addOns}
    currency={currency}
    palette={palette}
    photoUrl={addOnPhotoUrl}
    // The RSVP card lists only what a guest can pick there: free add-ons (#3281 S6).
    freeOnly={id === "rsvp"}
  />
);

export const publicAddOnsSlot = (): OfferingAddOnsSlot | null =>
  FEATURE_FLAG_ADD_ONS ? slot : null;

/** ticket id → the add-ons the buyer picked under it on the page. */
export type PageAddOnPicks = Readonly<Record<string, readonly CheckoutAddOnRequest[]>>;

/**
 * issue #3281 — the slot for a page where buyers pick add-ons before the cart:
 * under a chosen ticket, the cart's own picker (same caps); under one not
 * chosen, the list and "Add a … to pick add-ons.". A card the body gives no
 * count for keeps the read-only list. Null while add-ons are off.
 */
export const publicAddOnsPickSlot = (args: {
  picks: PageAddOnPicks;
  onPick: (ticketId: string, next: readonly CheckoutAddOnRequest[] | undefined) => void;
  lineDatesOf?: (ticketId: string) => readonly string[];
  /** issue #3281 — how many of a ticket, for a body with no stepper (experiences). */
  quantityOf?: (ticketId: string) => number | undefined;
  /** Set when the slot draws "How many" itself (experiences). */
  onQuantityChange?: (ticketId: string, next: number) => void;
  maxQuantityOf?: (ticketId: string) => number | undefined;
}): OfferingAddOnsSlot | null => {
  if (!FEATURE_FLAG_ADD_ONS) return null;
  return (id, addOns, currency, palette, context) => {
    const quantity = args.quantityOf !== undefined ? args.quantityOf(id) : context?.quantity;
    if (id === "rsvp" || context === undefined || quantity === undefined) {
      return slot(id, addOns, currency, palette, context);
    }
    return (
      <OfferingAddOnsPicker
        id={id}
        ticketName={context.ticketName}
        addOns={addOns}
        quantity={quantity}
        selected={args.picks[id]}
        onSelectedChange={(next: readonly CheckoutAddOnRequest[] | undefined) => args.onPick(id, next)}
        lineDates={args.lineDatesOf?.(id)}
        currency={currency}
        palette={palette}
        photoUrl={addOnPhotoUrl}
        onQuantityChange={
          args.onQuantityChange !== undefined
            ? (next: number) => args.onQuantityChange?.(id, next)
            : undefined
        }
        maxQuantity={args.maxQuantityOf?.(id) ?? 12}
      />
    );
  };
};
