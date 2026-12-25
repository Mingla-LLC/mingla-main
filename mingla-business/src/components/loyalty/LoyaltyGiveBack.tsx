/**
 * #5022 — a card that gives back more than 30%. It can happen to anyone: guests
 * keep older, better deals, and people can start spending less. This says why,
 * that nobody loses anything, and what the host can still do.
 */
import React from "react";
import { Text } from "react-native";
import type { LoyaltyHostCard } from "@mingla/loyalty-contract";

import { ProgramButton, SectionLabel } from "../programs/ProgramKit";
import { Button } from "../ui/Button";
import { LoyaltySheet, loyaltyText, Note } from "./LoyaltyPieces";
import { aboutPercent, keepLastWords, MOST_BPS } from "./loyaltyWords";

export const isOverThirty = (card: LoyaltyHostCard): boolean => card.totalBackBps > MOST_BPS;

export function OverThirtyNote({ card, onOpen }: { card: LoyaltyHostCard; onOpen: () => void }): React.ReactElement | null {
  if (!isOverThirty(card)) return null;
  return (
    <Note
      tone="warn"
      testID="loyalty-over-thirty"
      action={<ProgramButton label="What this means" onPress={onOpen} testID="loyalty-over-thirty-open" />}
    >
      {`Your whole card gives back ${aboutPercent(card.totalBackBps)} of sales. The limit is 30%, so no change can push it higher.`}
    </Note>
  );
}

/** Whether a used reward could be part of the number: only on Visits, and only once one was given. */
export const usedMayCount = (card: LoyaltyHostCard): boolean =>
  card.rewardsGiven > 0 && card.programs.some((program) => program.kind === "visits" && program.stage !== "draft" && program.stage !== "closed");

/** What the host can still do, for the person looking and the programs they have. */
export function overThirtySteps(card: LoyaltyHostCard): string[] {
  if (!card.can.edit) return ["Owners and admins can change the programs."];
  const running = card.programs.filter((program) => program.stage === "live" || program.stage === "stopped");
  return [
    ...(card.on && running.some((program) => program.kind === "visits")
      ? ["Edit Visits to give back less. Guests move to the new deal when they finish the card they’re on."]
      : []),
    ...(card.on && running.some((program) => program.kind === "points")
      ? ["Edit Points to give back less. Everyone moves to the new deal after 90 days."]
      : []),
    ...(running.some((program) => program.stage === "live") ? ["Stop new people, so nobody else joins for now."] : []),
    ...(running.length > 0 ? ["Close a program. It counts until its last day to earn."] : []),
    ...(card.programs.some((program) => program.stage === "closing")
      ? ["A program that’s closing stops counting by itself after its last day to earn."]
      : []),
    ...(card.on
      ? ["Until you’re under 30%, you can’t start another program, and no change can push it higher."]
      : []),
  ];
}

export function OverThirtySheet({
  card,
  open,
  onClose,
}: {
  card: LoyaltyHostCard;
  open: boolean;
  onClose: () => void;
}): React.ReactElement {
  const say = (words: string): React.ReactElement => (
    <Text key={words} style={loyaltyText.body}>
      {keepLastWords(words)}
    </Text>
  );
  return (
    <LoyaltySheet
      visible={open}
      onClose={onClose}
      title={isOverThirty(card) ? "Why it’s above 30%" : "You’re under 30% now"}
      testID="loyalty-over-thirty-sheet"
      footer={<Button label="Got it" size="lg" fullWidth onPress={onClose} testID="loyalty-over-thirty-close" />}
    >
      {say(
        "This number is the most a guest could get back. It counts the best deal anyone still has, including older deals and programs that are closing. It also goes up when people spend less.",
      )}
      {isOverThirty(card) && usedMayCount(card)
        ? say(
            "A reward someone has used can still count for a while, in case it has to be given back. That’s usually 7 days. If they say they never got it, it’s 30 days from then.",
          )
        : null}
      <SectionLabel>Your guests</SectionLabel>
      {say("They keep what they were promised. Nothing is taken away.")}
      {isOverThirty(card) ? (
        <>
          <SectionLabel>What you can do</SectionLabel>
          {overThirtySteps(card).map(say)}
        </>
      ) : null}
    </LoyaltySheet>
  );
}
