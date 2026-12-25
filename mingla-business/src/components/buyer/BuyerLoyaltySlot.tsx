/**
 * #5022 — where the loyalty line goes on a buyer page. This part is all the
 * page carries: it waits until the browser is idle, then fetches the line and
 * lets it ask its question, so it adds no wait and next to nothing to the boot
 * payload. If the line's code can't load, the page simply goes without it.
 */
import React, { useEffect, useState } from "react";
import { Platform } from "react-native";

import type { ThemePalette } from "@mingla/offering-rendering/themePalette";

import type { BuyerLoyaltyColors, BuyerLoyaltyLineProps } from "./BuyerLoyaltyLine";

type Line = React.ComponentType<BuyerLoyaltyLineProps>;

/** The page's own light or dark theme. */
export const buyerLoyaltyColors = (palette: ThemePalette): BuyerLoyaltyColors => ({
  card: palette.panel,
  border: palette.panelBorder,
  text: palette.primaryText,
  textSoft: palette.secondaryText,
});

/** Places an order holds: add-ons aren't people. */
export const placesInReceipt = (
  receipt: { lines: readonly { qty: number; addOn?: true }[] } | null | undefined,
): number =>
  (receipt?.lines ?? []).reduce((sum, line) => (line.addOn === true ? sum : sum + line.qty), 0);

export function BuyerLoyaltySlot({
  brandId,
  ...props
}: Omit<BuyerLoyaltyLineProps, "brandId"> & { brandId: string | null }): React.ReactElement | null {
  const [Line, setLine] = useState<Line | null>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || brandId === null) return undefined;
    let live = true;
    const load = (): void => {
      if (!live) return;
      import("./BuyerLoyaltyLine").then(
        (module) => {
          if (live) setLine(() => module.default);
        },
        () => undefined, // The page is whole without it.
      );
    };
    const idle = (globalThis as { requestIdleCallback?: (run: () => void) => void })
      .requestIdleCallback;
    if (idle) idle(load);
    else setTimeout(load, 2000);
    return () => {
      live = false;
    };
  }, [brandId]);
  return Line === null || brandId === null ? null : <Line brandId={brandId} {...props} />;
}
