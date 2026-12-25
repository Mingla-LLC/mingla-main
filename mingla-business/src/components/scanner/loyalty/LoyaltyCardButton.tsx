/**
 * #5022 — "Loyalty card" on a guest who's already in, so staff at the bar can
 * open the card by name. It's there only when loyalty is on for this event, and
 * the guest's card is asked for only when it's pressed. Until then it draws
 * nothing at all, so a list with loyalty off is the list it always was.
 */
import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

import { Button } from "../../ui/Button";
import { ASK_AGAIN_MS, askLoyaltyOn, isLoyaltyOn, watchLoyaltyOn } from "./doorLoyaltyOn";

/** How long nobody has touched the list before a row in it may change height. */
export const STILL_MS = 1500;
/** Nobody is aiming at a row yet in a list this new. */
const JUST_DRAWN_MS = 1000;

/** When this list was last touched. 0: not seen. */
export type ListTouch = React.RefObject<number>;

const useIsOn = (eventId: string): boolean =>
  useSyncExternalStore(
    watchLoyaltyOn,
    () => isLoyaltyOn(eventId),
    () => false,
  );

interface Watch {
  onStartShouldSetResponderCapture?: () => boolean;
  onMoveShouldSetResponderCapture?: () => boolean;
}
const NO_WATCH: Watch = {};

/**
 * `watch` goes on the screen's outer view: it sees every touch there and takes
 * none of them. With loyalty off it's nothing at all.
 */
export function useListTouch(eventId: string | null | undefined): { touch: ListTouch; watch: Watch } {
  const on = useIsOn(eventId ?? "");
  const touch = useRef(0);
  const [watching] = useState<Watch>(() => {
    const seen = (): boolean => {
      touch.current = Date.now();
      return false;
    };
    return { onStartShouldSetResponderCapture: seen, onMoveShouldSetResponderCapture: seen };
  });
  return { touch, watch: on ? watching : NO_WATCH };
}

interface Props {
  eventId: string;
  guestName: string;
  /** This guest is in. Drawn for every guest, so a row knows it was already on screen. */
  isIn: boolean;
  touch: ListTouch;
  style?: StyleProp<ViewStyle>;
  onPress: () => void;
}

export function LoyaltyCardButton({ eventId, guestName, isIn, touch, style, onPress }: Props): React.ReactElement | null {
  const wanted = useIsOn(eventId) && isIn;
  // Known when the row is first drawn: the button is there from the start.
  const [shown, setShown] = useState(wanted);
  const [drawnAt] = useState(Date.now);

  useEffect(() => {
    if (!isIn) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const ask = async (): Promise<void> => {
      if (!(await askLoyaltyOn(eventId)) && !left) timer = setTimeout(() => void ask(), ASK_AGAIN_MS);
    };
    void ask();
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [eventId, isIn]);

  // Later than that it moves the rows below, so it waits until the list is left alone.
  useEffect(() => {
    if (wanted === shown) return;
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const change = (): void => {
      const left = since - drawnAt < JUST_DRAWN_MS ? 0 : Math.max(touch.current, since) + STILL_MS - Date.now();
      if (left <= 0) setShown(wanted);
      else timer = setTimeout(change, left);
    };
    change();
    return () => clearTimeout(timer);
  }, [wanted, shown, touch, drawnAt]);

  if (!shown) return null;
  return (
    <View style={style}>
      <Button
        label="Loyalty card"
        variant="secondary"
        size="md"
        onPress={onPress}
        accessibilityLabel={`Open ${guestName}’s loyalty card`}
        testID="door-loyalty-open"
      />
    </View>
  );
}
