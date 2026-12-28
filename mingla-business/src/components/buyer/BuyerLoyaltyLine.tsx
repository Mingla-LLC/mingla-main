/**
 * #5022 — "Counts toward your loyalty card" on a buyer page or confirmation.
 * Each page loads this once it is idle, and goes without it if it can't load.
 * Asks one question, with or without a session, and draws only on a yes. A host
 * with no loyalty, an event that doesn't count, a refusal, a missing call and no
 * connection all draw nothing: a bonus leaves nothing for a buyer to retry.
 * A guest with a reward already is told about it, even where the event adds nothing.
 */
import React, { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View, type ViewStyle } from "react-native";
import type { LoyaltyCalls, LoyaltyOffer } from "@mingla/loyalty-contract";
import type { ThemePalette } from "@mingla/offering-rendering/themePalette";

import { supabase } from "../../services/supabase";
import {
  BUYER_LOYALTY_TITLE,
  buyerLoyaltyLines,
  buyerLoyaltyOwned,
  buyerLoyaltyReward,
  type BuyerLoyaltyConfirmed,
} from "./buyerLoyaltyWords";

export interface BuyerLoyaltyColors {
  card: string;
  border: string;
  text: string;
  textSoft: string;
}

export interface BuyerLoyaltyLineProps {
  /** Null: not known yet, so there is nothing to ask. */
  brandId: string | null;
  /** Null on a brand page: anything of theirs may count. */
  eventId: string | null;
  /** A page passes its own light or dark theme as it is. */
  colors: BuyerLoyaltyColors | ThemePalette;
  /** Set on a confirmation: the words become what to do next. */
  confirmed?: BuyerLoyaltyConfirmed | null;
}

const fromTheme = (colors: BuyerLoyaltyColors | ThemePalette): BuyerLoyaltyColors =>
  "panel" in colors
    ? { card: colors.panel, border: colors.panelBorder, text: colors.primaryText, textSoft: colors.secondaryText }
    : colors;

type OfferCall = LoyaltyCalls["loyalty_offer"];

async function readOffer(brandId: string, eventId: string | null): Promise<LoyaltyOffer | null> {
  const args: OfferCall["args"] = { p_brand_id: brandId, p_event_id: eventId };
  const { data, error } = await supabase.rpc("loyalty_offer" as never, args as never);
  if (error !== null) return null;
  const answer = data as OfferCall["answer"] | null;
  const offer = answer?.ok === true ? answer.offer : null;
  return offer && (offer.counts === true || buyerLoyaltyReward(offer) !== null) ? offer : null;
}

export default function BuyerLoyaltyLine({
  brandId,
  eventId,
  colors: pageColors,
  confirmed = null,
}: BuyerLoyaltyLineProps): React.ReactElement | null {
  const [offer, setOffer] = useState<LoyaltyOffer | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    setOffer(null);
    setOpen(false);
    if (Platform.OS !== "web" || brandId === null) return undefined;
    readOffer(brandId, eventId).then(
      (found) => {
        if (live) setOffer(found);
      },
      () => undefined, // No connection: the page is whole without this line.
    );
    return () => {
      live = false;
    };
  }, [brandId, eventId]);
  useEffect(() => {
    if (offer === null) return undefined;
    // One painted frame at no height first, so the line opens instead of jumping in.
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(frame);
  }, [offer]);
  if (offer === null) return null;

  const colors = fromTheme(pageColors);
  const title = offer.counts ? BUYER_LOYALTY_TITLE : buyerLoyaltyOwned(offer.brandName);
  const lines = buyerLoyaltyLines(offer, confirmed);
  return (
    <View style={open ? OPEN : SHUT}>
      <View style={styles.clip}>
        <View
          accessible
          accessibilityLabel={[title, ...lines].join(". ").replace(/\.\./g, ".")}
          style={[styles.box, { backgroundColor: colors.card, borderColor: colors.border }]}
          testID="buyer-loyalty-line"
        >
          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
          {lines.map((line) => (
            <Text key={line} style={[styles.body, { color: colors.textSoft }]}>
              {line}
            </Text>
          ))}
        </View>
      </View>
    </View>
  );
}

// Browser-only layout (this never draws in the native apps): a grid row that
// grows from nothing to the line's own height.
const calm =
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
const row = (size: "0fr" | "1fr"): ViewStyle =>
  ({
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: size,
    transitionDuration: calm ? "0ms" : "240ms",
    transitionProperty: "grid-template-rows",
    transitionTimingFunction: "ease-out",
  }) as object;
const SHUT = row("0fr");
const OPEN = row("1fr");

const styles = StyleSheet.create({
  clip: { minHeight: 0, overflow: "hidden" },
  box: {
    borderRadius: 14,
    borderWidth: 1,
    marginVertical: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  title: { fontSize: 15, fontWeight: "700", lineHeight: 21 },
  body: { fontSize: 14, lineHeight: 20, marginTop: 1 },
});
