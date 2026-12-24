/**
 * #5022 — where the guest card goes after a check-in. The card is fetched only
 * once someone is let in; if it can't load, or breaks, this shows nothing.
 */
import React from "react";

import type { DoorLoyaltyCardProps } from "./DoorLoyaltyCard";

interface Props {
  eventId: string;
  /** Null: nobody just checked in. `key` changes with every check-in. */
  checkIn: { ref: string; key: number } | null;
  onClose: () => void;
}
interface State {
  Card: React.ComponentType<DoorLoyaltyCardProps> | null;
}

export class DoorLoyaltySlot extends React.Component<Props, State> {
  state: State = { Card: null };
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
    return { Card: null };
  }

  private load(): void {
    if (this.props.checkIn === null || this.state.Card !== null) return;
    import("./DoorLoyaltyCard").then(
      (mod) => {
        if (!this.gone) this.setState({ Card: mod.default });
      },
      () => undefined, // No signal: the next check-in tries again.
    );
  }

  render(): React.ReactNode {
    const { checkIn, eventId, onClose } = this.props;
    const { Card } = this.state;
    if (checkIn === null || Card === null) return null;
    return <Card key={checkIn.ref} eventId={eventId} checkInRef={checkIn.ref} look={checkIn.key} onClose={onClose} />;
  }
}
