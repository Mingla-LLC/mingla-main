/**
 * #5022 — all of loyalty that the door screens and buyer pages carry. Each door
 * part draws nothing until a guest is in, and only then is its code fetched. Code
 * that can't load leaves the screen as it is, and is tried again the next time the
 * screen draws. BuyerLoyalty, at the end, is the buyer pages' one line.
 * Several pages share this file, so it is in every web visitor's first download:
 * keep it this small, and import nothing here but React and types.
 */
import { createElement, useEffect, useState } from "react";

import type { BuyerLoyaltyLineProps } from "../../buyer/BuyerLoyaltyLine";
import type { DoorLoyaltySlotProps } from "./DoorLoyaltySlot";
import type { LoyaltyCardButtonProps } from "./LoyaltyCardButton";

type DoorLoyaltyProps =
  /** Where the guest's card goes. */
  | ({ part: "DoorLoyaltySlot"; isIn?: undefined } & DoorLoyaltySlotProps)
  /** "Loyalty card" on a guest who's already in. */
  | ({ part: "LoyaltyCardButton"; checkIn?: undefined } & LoyaltyCardButtonProps);

let parts: typeof import("./doorLoyaltyParts") | undefined;

export function DoorLoyalty(props: DoorLoyaltyProps): React.ReactElement | null {
  const [drawnAt] = useState(Date.now);
  const redraw = useState<unknown>()[1];
  // After every draw: another draw is the next try. A list asks many times, and
  // import() itself makes that one download.
  useEffect(() => {
    if (parts || !(props.checkIn || props.isIn)) return;
    import("./doorLoyaltyParts").then(
      (loaded) => redraw((parts = loaded)),
      () => undefined,
    );
  });
  return parts ? createElement(parts[props.part] as React.ElementType, { ...props, drawnAt }) : null;
}

/** Not every browser, and no phone app, has these. */
type Idle = Partial<Pick<typeof globalThis, "requestIdleCallback" | "cancelIdleCallback">>;

interface BuyerLoyaltyProps extends BuyerLoyaltyLineProps {
  /** The page's own import() of BuyerLoyaltyLine, made once outside the page. */
  load: () => Promise<{ default: React.ComponentType<BuyerLoyaltyLineProps> }>;
}

/**
 * The one way a buyer page shows the loyalty line. Its code is fetched once the
 * browser is idle or, where a browser can't say so, as soon as the page has been
 * drawn. There is no timer, so a page dropped without unmounting leaves nothing
 * waiting; after unmounting nothing is fetched or set. The page is whole while
 * the line is absent, and stays so if its code can't load.
 */
export function BuyerLoyalty(props: BuyerLoyaltyProps): React.ReactElement | null {
  const [Line, setLine] = useState<React.ComponentType<BuyerLoyaltyLineProps>>();
  const { load } = props;
  useEffect(() => {
    let live = true;
    const fetchLine = (): void => {
      if (live) load().then((found) => live && setLine(() => found.default), () => undefined);
    };
    const page: Idle = globalThis;
    const idle = page.requestIdleCallback?.(fetchLine) ?? 0; // A real one is never 0.
    if (!idle) fetchLine();
    return () => {
      live = false;
      page.cancelIdleCallback?.(idle);
    };
  }, [load]);
  return Line ? createElement(Line, props) : null;
}
