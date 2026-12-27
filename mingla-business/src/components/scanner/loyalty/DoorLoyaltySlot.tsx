/**
 * #5022 — where the guest card goes. After a check-in it's fetched only once
 * someone is let in; if it can't load, or breaks, this shows nothing. When
 * staff press "Loyalty card" they are told what happened instead.
 */
import React from "react";
import { StyleSheet, Text } from "react-native";

import { color, space, type } from "../../../constants/designSystem";
import type { DoorLoyaltyCardProps } from "./DoorLoyaltyCard";
import { checkLoyaltyStillOn, noteLoyaltyOn } from "./doorLoyaltyOn";

/** Whose card to show. A new object each time they're let in or their card is opened. */
export interface DoorLoyaltyGuest {
  ref: string;
  /** Staff pressed "Loyalty card" for this guest. */
  opened?: true;
}

export interface DoorLoyaltySlotProps {
  eventId: string;
  /** Null: nobody just checked in, or the next check-in has started. */
  checkIn: DoorLoyaltyGuest | null;
  onClose: () => void;
  /** The phone's own bar, where this is the last thing on the screen. */
  bottomInset?: number;
  /** Inside a sheet that already scrolls. */
  inSheet?: boolean;
  scroller?: DoorLoyaltyCardProps["scroller"];
}
interface State {
  Card: React.ComponentType<DoorLoyaltyCardProps> | null;
  failed: boolean;
}

export class DoorLoyaltySlot extends React.Component<DoorLoyaltySlotProps, State> {
  state: State = { Card: null, failed: false };
  private gone = false;

  componentDidMount(): void {
    this.gone = false;
    this.load();
  }
  componentDidUpdate(before: DoorLoyaltySlotProps): void {
    if (before.checkIn !== this.props.checkIn) this.load();
  }
  componentWillUnmount(): void {
    this.gone = true;
  }
  /** A card that breaks goes away; the next check-in starts a fresh one. */
  static getDerivedStateFromError(): Partial<State> {
    return { Card: null, failed: true };
  }

  /** A guest's card also says whether loyalty is on, so the lists needn't ask. */
  private answered = (hasCard: boolean): void => {
    if (hasCard) noteLoyaltyOn(this.props.eventId);
    else void checkLoyaltyStillOn(this.props.eventId);
  };

  private load(): void {
    if (this.props.checkIn === null || this.state.Card !== null) return;
    import("./DoorLoyaltyCard").then(
      (mod) => {
        if (!this.gone) this.setState({ Card: mod.default, failed: false });
      },
      () => {
        if (!this.gone) this.setState({ failed: true }); // The next check-in tries again.
      },
    );
  }

  render(): React.ReactNode {
    const { checkIn, eventId, onClose, bottomInset = 0, inSheet = false, scroller } = this.props;
    const { Card, failed } = this.state;
    if (checkIn === null) return null;
    if (Card === null) {
      return checkIn.opened && failed ? (
        <Text style={[styles.failed, { paddingBottom: space[4] + bottomInset }]} accessibilityLiveRegion="polite" testID="door-loyalty-failed">
          {"Their card didn’t open. Check your connection and\u00a0try\u00a0again."}
        </Text>
      ) : null;
    }
    return (
      <Card
        key={checkIn.ref}
        eventId={eventId}
        checkInRef={checkIn.ref}
        look={checkIn}
        opened={checkIn.opened === true}
        onClose={onClose}
        onAnswer={this.answered}
        bottomInset={bottomInset}
        inSheet={inSheet}
        scroller={scroller}
      />
    );
  }
}

const styles = StyleSheet.create({
  failed: { ...type.small, color: color.errorText, padding: space[4] },
});
