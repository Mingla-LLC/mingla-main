/**
 * issue #3281 — what `publicAddOnsSlot` and `publicAddOnsPickSlot`
 * (components/addOns/publicAddOnsSlot) draw under one card, decided inside the on-use add-ons chunk (addOnsUi) so
 * the eager slot stays a one-line call: under a chosen ticket, the checkout
 * picker (same caps); under one not chosen yet, the list and "Add a … to pick
 * add-ons."; an RSVP card or a card with no count to read (no stepper, no
 * quantityOf) keeps the read-only list.
 */

import React from "react";
import type { OfferingAddOnsSlotContext } from "@mingla/offering-rendering/OfferingAddOnsBlock";
import type { ThemePalette } from "@mingla/offering-rendering/themePalette";

import PublicAddOnsBlock from "./PublicAddOnsBlock";
import PublicAddOnsPicker from "./PublicAddOnsPicker";
import type { PublicAddOnsPickSlotArgs } from "./publicAddOnsPickArgs";

export interface PublicAddOnsPickProps {
  /** Omitted: the read-only list (`publicAddOnsSlot`). */
  args?: PublicAddOnsPickSlotArgs;
  id: string;
  addOns: unknown;
  currency: string | null;
  palette: ThemePalette;
  context?: OfferingAddOnsSlotContext;
}

export default function PublicAddOnsPick({
  args,
  id,
  addOns,
  currency,
  palette,
  context,
}: PublicAddOnsPickProps): React.ReactElement {
  const quantity =
    args === undefined
      ? undefined
      : args.quantityOf !== undefined
        ? args.quantityOf(id)
        : context?.quantity;
  if (args === undefined || id === "rsvp" || context === undefined || quantity === undefined) {
    return <PublicAddOnsBlock id={id} addOns={addOns} currency={currency} palette={palette} />;
  }
  return (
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
  );
}
