/**
 * issue #3281 — what a public page hands the add-on pick slot. Its own module so
 * the on-use PublicAddOnsPick and the eager publicAddOnsSlot both read it
 * without importing each other (no require cycle). Types only.
 */

import type { CheckoutAddOnRequest } from "@mingla/offering-rendering/ticketCheckoutContract";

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
