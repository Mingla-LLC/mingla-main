/**
 * issue #3281 — add-ons picked on the public page (buyer web, Explorer).
 *
 * Under a ticket, package or option the buyer has chosen (quantity ≥ 1), the
 * same TicketExtrasPicker the checkout cart uses, with the same caps
 * (maxPerTicket × tickets, then places left and dates; extraCap). Under one
 * not chosen yet, the read-only list of what it comes with and
 * "Add a {ticket} to pick add-ons." The picks are the page's; the page hands
 * them to checkout, which fits them again and the server prices them.
 *
 * Imported by its deep path and loaded on use (it reads the cart helpers),
 * never through the package barrel and never by the shared bodies.
 */

import React, { useEffect, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { CheckoutAddOnRequest } from "./ticketCheckoutContract";
import { OfferingAddOnsBlock } from "./OfferingAddOnsBlock";
import { TicketExtrasPicker } from "./TicketExtrasPicker";
import { formatAddOnMoney, publicAddOnChips } from "./offeringAddOnChips";
import { publicPickableExtras } from "./publicAddOnPicks";
import {
  extraCap,
  extraSoldOutOnLine,
  fitExtrasToLine,
  withExtraQuantity,
} from "./ticketExtrasCart";
import { themeTextAccent, type ThemePalette } from "./themePalette";

export interface OfferingAddOnsPickerProps {
  /** The ticket, package or option id. */
  id: string;
  ticketName: string;
  /** The reader's raw list for that ticket. */
  addOns: unknown;
  /** Tickets of this kind the buyer has chosen on the page. */
  quantity: number;
  /** The add-ons picked on this ticket so far. */
  selected: readonly CheckoutAddOnRequest[] | undefined;
  /** Replaces this ticket's picks; undefined clears them. */
  onSelectedChange: (next: readonly CheckoutAddOnRequest[] | undefined) => void;
  /** The dates the ticket is for (multi-date events); [] when single-date. */
  lineDates?: readonly string[];
  currency: string | null;
  palette: ThemePalette;
  photoUrl?: (path: string) => string | null;
}

const NO_DATES: readonly string[] = [];

/** "Add a Kids ticket" style lead; "an" before a vowel sound's letter. */
export const addOnPickHint = (ticketName: string): string => {
  const name = ticketName.trim().length > 0 ? ticketName.trim() : "ticket";
  const article = /^[aeiou]/i.test(name) ? "an" : "a";
  return `Add ${article} ${name} to pick add-ons.`;
};

export const OfferingAddOnsPicker: React.FC<OfferingAddOnsPickerProps> = ({
  id,
  ticketName,
  addOns,
  quantity,
  selected,
  onSelectedChange,
  lineDates = NO_DATES,
  currency,
  palette,
  photoUrl,
}) => {
  const extras = useMemo(() => publicPickableExtras(addOns), [addOns]);
  const parentCount = Number.isInteger(quantity) && quantity > 0 ? quantity : 0;
  const caps = useMemo(() => {
    const out: Record<string, number> = {};
    for (const extra of extras) out[extra.id] = extraCap(extra, parentCount, lineDates);
    return out;
  }, [extras, parentCount, lineDates]);

  // Fewer tickets, other dates or an add-on gone: bring the picks down to
  // what the ticket can carry, as the cart does (CartTicketExtras).
  useEffect(() => {
    const fitted = fitExtrasToLine(selected, extras, parentCount, lineDates);
    if (fitted !== selected) onSelectedChange(fitted);
  }, [selected, extras, parentCount, lineDates, onSelectedChange]);

  const testID = `issue-3281-page-add-ons-${id}`;
  if (parentCount === 0) {
    if (publicAddOnChips(addOns).length === 0) return null;
    return (
      <View testID={testID}>
        <OfferingAddOnsBlock
          enabled
          id={id}
          addOns={addOns}
          currency={currency}
          palette={palette}
          photoUrl={photoUrl}
        />
        <Text
          style={[styles.hint, { color: palette.tertiaryText }]}
          testID={`${testID}-hint`}
        >
          {addOnPickHint(ticketName)}
        </Text>
      </View>
    );
  }
  if (extras.length === 0) return null;
  return (
    <TicketExtrasPicker
      ticketName={ticketName}
      extras={extras}
      selected={selected}
      caps={caps}
      onChange={(addOnId, next) => onSelectedChange(withExtraQuantity(selected, addOnId, next))}
      formatMoney={(cents) => formatAddOnMoney(cents, currency)}
      soldOut={(extra) => extraSoldOutOnLine(extra, lineDates)}
      theme={{
        accent: themeTextAccent(palette),
        textPrimary: palette.primaryText,
        textSecondary: palette.secondaryText,
        textTertiary: palette.tertiaryText,
        border: palette.panelBorder,
      }}
      testID={testID}
    />
  );
};

const styles = StyleSheet.create({
  hint: { fontSize: 12, lineHeight: 16, marginTop: 4 },
});
