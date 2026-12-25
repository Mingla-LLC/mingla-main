/**
 * #5022 — all of loyalty that the door screens carry. Each part draws nothing
 * until a guest is in, and only then is its code fetched. Code that can't load
 * leaves the screen as it is, and is tried again the next time the screen draws.
 * Several pages share this file, so it is in every web visitor's first download:
 * keep it this small, and import nothing here but React and types.
 */
import { createElement, useEffect, useState } from "react";

import type { DoorLoyaltySlotProps } from "./DoorLoyaltySlot";
import type { LoyaltyCardButtonProps } from "./LoyaltyCardButton";

type DoorLoyaltyProps =
  /** Where the guest's card goes. */
  | ({ part: "DoorLoyaltySlot"; isIn?: undefined } & DoorLoyaltySlotProps)
  /** "Loyalty card" on a guest who's already in. */
  | ({ part: "LoyaltyCardButton"; checkIn?: undefined } & LoyaltyCardButtonProps);

let parts: typeof import("./doorLoyaltyParts") | undefined;
let coming: Promise<void> | undefined;

export function DoorLoyalty(props: DoorLoyaltyProps): React.ReactElement | null {
  const [drawnAt] = useState(Date.now);
  const redraw = useState<unknown>()[1];
  // After every draw: another draw is the next try.
  useEffect(() => {
    if (parts || !(props.checkIn || props.isIn)) return;
    coming ??= import("./doorLoyaltyParts").then(
      (loaded) => void (parts = loaded),
      () => void (coming = undefined),
    );
    void coming.then(() => redraw(parts));
  });
  return parts ? createElement(parts[props.part] as React.ElementType, { ...props, drawnAt }) : null;
}
