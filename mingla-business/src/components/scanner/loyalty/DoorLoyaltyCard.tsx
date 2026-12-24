/**
 * #5022 — the guest card staff see after a check-in: the stamp that just landed
 * and any reward to hand over. It sits beside the scanner, never over it.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { LoyaltyDoorCard as DoorCard, LoyaltyRefusalCode } from "@mingla/loyalty-contract";

import { color, radius, space, type } from "../../../constants/designSystem";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { fetchDoorCard, sendDoorAction, type DoorAction } from "./doorLoyaltyService";

type Reward = DoorCard["rewards"][number];

/** A stamp that is still landing gets one more look by itself. */
const LOOK_AGAIN_MS = 3000;

const CANT_REASONS = ["We’ve run out", "Not on tonight", "Something else"] as const;

export function whyNotWords(code: LoyaltyRefusalCode | null): string | null {
  switch (code) {
    case null:
      return null;
    case "already_used":
      return "Given";
    case "own_card":
      return "This is your own card. Ask someone else on the\u00a0team\u00a0to\u00a0give\u00a0it.";
    case "blackout":
      return "It can’t be used today. It’s one of the days off.";
    case "clock_stopped":
      return "Rewards are paused right now. Their card is safe.";
    case "not_on_now":
      return "Rewards can only be given while the event is on.";
    default:
      return "It can’t be given right now.";
  }
}

export interface DoorLoyaltyCardProps {
  eventId: string;
  /** Who was just let in: "ticket:<id>", "order:<id>" or a roster row's own key. */
  checkInRef: string;
  /** Changes each time this guest is scanned again: look again, keep the card. */
  look: number;
  onClose: () => void;
}

export default function DoorLoyaltyCard({
  eventId,
  checkInRef,
  look: scan,
  onClose,
}: DoorLoyaltyCardProps): React.ReactElement | null {
  const { height } = useWindowDimensions();
  const [card, setCard] = useState<DoorCard | null>(null);
  const [looking, setLooking] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const look = useCallback(async (): Promise<void> => {
    setLooking(true);
    const next = await fetchDoorCard(eventId, checkInRef);
    if (!here.current) return;
    setLooking(false);
    if (next) setCard(next);
  }, [eventId, checkInRef]);

  useEffect(() => void look(), [look, scan]);

  const looked = useRef(false);
  const working = card?.state === "working";
  useEffect(() => {
    if (!working || looked.current) return;
    looked.current = true;
    const timer = setTimeout(() => void look(), LOOK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [working, look]);

  if (card === null) return null;
  const { state, name, lines, rewards } = card;
  return (
    <View style={styles.card} testID={`door-loyalty-${state}`}>
      <View style={styles.head}>
        <Icon name="award" size={20} color={color.accent} />
        <View style={styles.headWords} accessibilityLiveRegion="polite">
          <Text style={styles.name}>{name ?? "Loyalty card"}</Text>
          {state === "no_account" ? (
            <Text style={styles.line}>{"No Mingla account on this ticket, so no\u00a0stamp\u00a0yet."}</Text>
          ) : null}
          {lines.map((line) => (
            <Text key={line} style={styles.line}>
              {line}
            </Text>
          ))}
          {working ? <Text style={styles.line}>Their card is still catching up.</Text> : null}
          {state === "own" && rewards.length === 0 ? <Text style={styles.line}>This is your own card.</Text> : null}
        </View>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close the loyalty card"
          style={styles.close}
          testID="door-loyalty-close"
        >
          <Icon name="close" size={18} color={color.text2} />
        </Pressable>
      </View>
      {working ? (
        <Button
          label="Look again"
          variant="secondary"
          size="md"
          loading={looking}
          disabled={looking}
          onPress={() => void look()}
          testID="door-loyalty-again"
        />
      ) : null}
      {rewards.length > 0 ? (
        <ScrollView style={{ maxHeight: Math.round(height * 0.36) }} contentContainerStyle={styles.rewards}>
          {rewards.map((reward) => (
            <DoorReward
              key={`${reward.rewardId}-${reward.state}`}
              eventId={eventId}
              reward={reward}
              onCard={(next) => {
                if (!here.current) return;
                if (next) setCard(next);
                else onClose();
              }}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

function DoorReward({
  eventId,
  reward,
  onCard,
}: {
  eventId: string;
  reward: Reward;
  onCard: (next: DoorCard | null) => void;
}): React.ReactElement {
  const [busy, setBusy] = useState<DoorAction | null>(null);
  const [cant, setCant] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const send = async (action: DoorAction, reason: string | null): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setBusy(action);
    setProblem(null);
    const answer = await sendDoorAction(eventId, reward.rewardId, action, reason);
    sending.current = false;
    if (!mounted.current) return;
    setBusy(null);
    if (answer.problem !== null) setProblem(answer.problem);
    else onCard(answer.door);
  };

  const why = whyNotWords(reward.whyNot);
  return (
    <View style={styles.reward}>
      <Text style={styles.title}>{reward.title}</Text>
      {reward.state === "held" ? <Text style={styles.line}>They’ve tapped Use on their phone.</Text> : null}
      {reward.checkId && reward.canGive ? (
        <View style={styles.age} testID="door-loyalty-age">
          <Text style={styles.ageTitle}>Check ID first</Text>
          {reward.swapTitle ? (
            <Text style={styles.ageWords}>{`Under age? Give this instead:\n${reward.swapTitle}`}</Text>
          ) : null}
        </View>
      ) : null}
      {problem ? (
        <Text style={styles.problem} accessibilityLiveRegion="assertive" testID="door-loyalty-problem">
          {problem}
        </Text>
      ) : null}
      {reward.canGive && !cant ? (
        <View style={styles.buttons}>
          <Button
            label="Given"
            size="lg"
            loading={busy === "given"}
            disabled={busy !== null}
            onPress={() => void send("given", null)}
            accessibilityLabel={`Given: ${reward.title}`}
            testID="door-loyalty-given"
          />
          <Button
            label="Can’t give it now"
            variant="secondary"
            size="lg"
            disabled={busy !== null}
            onPress={() => setCant(true)}
            testID="door-loyalty-cant"
          />
        </View>
      ) : null}
      {reward.canGive && cant ? (
        <>
          <Text style={styles.line}>Why not? They keep the reward either way.</Text>
          <View style={styles.buttons}>
            {CANT_REASONS.map((reason) => (
              <Button
                key={reason}
                label={reason}
                variant="secondary"
                size="md"
                disabled={busy !== null}
                onPress={() => void send("cant", reason)}
                testID="door-loyalty-reason"
              />
            ))}
            <Button label="Go back" variant="ghost" size="md" disabled={busy !== null} onPress={() => setCant(false)} />
          </View>
        </>
      ) : null}
      {!reward.canGive && why ? <Text style={styles.line}>{why}</Text> : null}
      {reward.canUndo ? (
        <View style={styles.buttons}>
          <Button
            label="Undo"
            variant="secondary"
            size="md"
            loading={busy === "undo"}
            disabled={busy !== null}
            onPress={() => void send("undo", null)}
            accessibilityLabel={`Undo giving ${reward.title}`}
            testID="door-loyalty-undo"
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    padding: space[4],
    gap: space[3],
    backgroundColor: color.card3,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
  },
  head: { flexDirection: "row", gap: space[3], alignItems: "flex-start" },
  headWords: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...type.row, color: color.text1 },
  line: { ...type.small, color: color.text2 },
  close: { width: 44, height: 44, marginTop: -10, marginRight: -10, alignItems: "center", justifyContent: "center" },
  rewards: { gap: space[4] },
  reward: { gap: space[2], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.lineStrong, paddingTop: space[3] },
  title: { ...type.h2, color: color.text1 },
  age: { borderRadius: radius.md, padding: space[3], gap: 2, backgroundColor: color.warningTint },
  ageTitle: { ...type.row, color: color.warningText },
  ageWords: { ...type.small, color: color.text1 },
  problem: { ...type.small, color: color.errorText },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
});
