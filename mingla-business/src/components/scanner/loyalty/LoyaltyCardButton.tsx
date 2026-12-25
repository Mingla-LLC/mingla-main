/**
 * #5022 — "Loyalty card" on a guest who's already in, so staff at the bar can
 * open the card by name. It's there only when loyalty is on for this event, and
 * the guest's card is asked for only when it's pressed.
 */
import React, { useEffect, useSyncExternalStore } from "react";

import { Button } from "../../ui/Button";
import { askLoyaltyOn, isLoyaltyOn, watchLoyaltyOn } from "./doorLoyaltyOn";

export function LoyaltyCardButton({
  eventId,
  guestName,
  onPress,
}: {
  eventId: string;
  guestName: string;
  onPress: () => void;
}): React.ReactElement | null {
  const shown = useSyncExternalStore(
    watchLoyaltyOn,
    () => isLoyaltyOn(eventId),
    () => false,
  );
  useEffect(() => {
    void askLoyaltyOn(eventId);
  }, [eventId]);
  if (!shown) return null;
  return (
    <Button
      label="Loyalty card"
      variant="secondary"
      size="md"
      onPress={onPress}
      accessibilityLabel={`Open ${guestName}’s loyalty card`}
      testID="door-loyalty-open"
    />
  );
}
