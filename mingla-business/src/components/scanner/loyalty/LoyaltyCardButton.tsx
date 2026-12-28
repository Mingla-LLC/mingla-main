/**
 * #5022 — "Loyalty card" on a guest who's already in, so staff at the bar can
 * open the card by name. It's there only when loyalty is on for this event, and
 * the guest's card is asked for only when it's pressed. Until then it draws
 * nothing at all, so a list with loyalty off is the list it always was.
 */
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

import { Button } from "../../ui/Button";
import { ASK_AGAIN_MS, askLoyaltyOn, isLoyaltyOn, watchLoyaltyOn } from "./doorLoyaltyOn";

/** How long nobody has touched the list before a row in it may change height. */
export const STILL_MS = 1500;
/** Nobody is aiming at a row yet in a list this new. */
const JUST_DRAWN_MS = 1000;

/** Goes on the screen's outer view: it sees every touch there and takes none of them. */
export interface ListWatch {
  onStartShouldSetResponderCapture?: () => boolean;
  onMoveShouldSetResponderCapture?: () => boolean;
}
/** Each screen's own setter, which is also how its last touch is found. */
export type SetListWatch = (watch: ListWatch) => void;

const useIsOn = (eventId: string): boolean =>
  useSyncExternalStore(
    watchLoyaltyOn,
    () => isLoyaltyOn(eventId),
    () => false,
  );

const NO_WATCH: ListWatch = {};
interface Touched {
  /** When this list was last touched. 0: not seen. */
  at: number;
  watch: ListWatch;
}
const lists = new WeakMap<SetListWatch, Touched>();
function listOf(setWatch: SetListWatch): Touched {
  const known = lists.get(setWatch);
  if (known) return known;
  const seen = (): boolean => {
    list.at = Date.now();
    return false;
  };
  const list: Touched = { at: 0, watch: { onStartShouldSetResponderCapture: seen, onMoveShouldSetResponderCapture: seen } };
  lists.set(setWatch, list);
  return list;
}

export interface LoyaltyCardButtonProps {
  eventId: string;
  guestName: string;
  /** This guest is in. Drawn for every guest, so a row knows it was already on screen. */
  isIn: boolean;
  setWatch: SetListWatch;
  style?: StyleProp<ViewStyle>;
  onPress: () => void;
  /** Filled in by DoorLoyalty: the row may have been drawn long before this code came. */
  drawnAt?: number;
}

export function LoyaltyCardButton({
  eventId,
  guestName,
  isIn,
  setWatch,
  style,
  onPress,
  drawnAt = 0,
}: LoyaltyCardButtonProps): React.ReactElement | null {
  const on = useIsOn(eventId);
  const wanted = on && isIn;
  // Known when the row is first drawn: the button is there from the start.
  const [shown, setShown] = useState(wanted && Date.now() - drawnAt < JUST_DRAWN_MS);

  useEffect(() => {
    // With loyalty off the screen is never watched, and never redrawn to say so.
    if (on) setWatch(listOf(setWatch).watch);
    else if (lists.has(setWatch)) setWatch(NO_WATCH);
  }, [on, setWatch]);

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
      const left = since - drawnAt < JUST_DRAWN_MS ? 0 : Math.max(listOf(setWatch).at, since) + STILL_MS - Date.now();
      if (left <= 0) setShown(wanted);
      else timer = setTimeout(change, left);
    };
    change();
    return () => clearTimeout(timer);
  }, [wanted, shown, setWatch, drawnAt]);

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
