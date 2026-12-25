/**
 * #5022 — where the guest card goes. After a check-in it's fetched only once
 * someone is let in; if it can't load, or breaks, this shows nothing. When
 * staff press "Loyalty card" they are told what happened instead.
 */
import React from "react";
import { StyleSheet, Text } from "react-native";

import { color, space, type } from "../../../constants/designSystem";
import type { DoorLoyaltyCardProps } from "./DoorLoyaltyCard";

/** Whose card to show. `key` changes with every check-in or press. */
export interface DoorLoyaltyGuest {
  ref: string;
  key: number;
  /** Staff pressed "Loyalty card" for this guest. */
  opened?: true;
}

let lastKey = 0;
const nextKey = (): number => (lastKey = Math.max(lastKey + 1, Date.now()));
export const justCheckedIn = (ref: string): DoorLoyaltyGuest => ({ ref, key: nextKey() });
export const openedByName = (ref: string): DoorLoyaltyGuest => ({ ref, key: nextKey(), opened: true });

interface Props {
  eventId: string;
  /** Null: nobody just checked in, or the next check-in has started. */
  checkIn: DoorLoyaltyGuest | null;
  onClose: () => void;
  /** The phone's own bar, where this is the last thing on the screen. */
  bottomInset?: number;
}
interface State {
  Card: React.ComponentType<DoorLoyaltyCardProps> | null;
  failed: boolean;
}

export class DoorLoyaltySlot extends React.Component<Props, State> {
  state: State = { Card: null, failed: false };
  private gone = false;

  componentDidMount(): void {
    this.gone = false;
    this.load();
  }
  componentDidUpdate(before: Props): void {
    if (before.checkIn?.key !== this.props.checkIn?.key) this.load();
  }
  componentWillUnmount(): void {
    this.gone = true;
  }
  /** A card that breaks goes away; the next check-in starts a fresh one. */
  static getDerivedStateFromError(): Partial<State> {
    return { Card: null, failed: true };
  }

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
    const { checkIn, eventId, onClose, bottomInset = 0 } = this.props;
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
        look={checkIn.key}
        opened={checkIn.opened === true}
        onClose={onClose}
        bottomInset={bottomInset}
      />
    );
  }
}

const styles = StyleSheet.create({
  failed: { ...type.small, color: color.errorText, padding: space[4] },
});
