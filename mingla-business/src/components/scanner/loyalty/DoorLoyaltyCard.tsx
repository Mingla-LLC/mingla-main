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
import { doorRewardsHeight, type DoorRowSize } from "./doorRewardsHeight";
import { fetchDoorCard, sendDoorAction, type DoorAction } from "./doorLoyaltyService";

type Reward = DoorCard["rewards"][number];

/** What came back when staff tapped a button and it didn't happen. */
interface Said {
  words: string;
  /** Not null: this action is over for this reward, so its button goes. */
  over: DoorAction | null;
}

/** A stamp that is still landing gets one more look by itself. */
const LOOK_AGAIN_MS = 3000;

/** The rewards never take more of the screen than this, so the camera stays usable. */
const MOST_OF_SCREEN = 0.45;

/** The last words stay together, so no line ends in one lonely word. */
const together = (words: string): string => words.replace(/ (\S+) (\S+)$/, "\u00a0$1\u00a0$2");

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
  const [said, setSaid] = useState<Record<string, Said>>({});
  /** Saying why a reward can’t be given takes the whole list, so every choice is in reach. */
  const [asking, setAsking] = useState<string | null>(null);
  const [sizes, setSizes] = useState<Record<string, DoorRowSize>>({});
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

  useEffect(() => {
    setSaid({});
    setAsking(null);
    void look();
  }, [look, scan]);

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
  const gone = Object.entries(said).filter(([id]) => !rewards.some((reward) => reward.rewardId === id));
  const asked = rewards.filter((reward) => reward.rewardId === asking && reward.canGive);
  const shown = asked.length > 0 ? asked : rewards;
  const measured = shown.map((reward) => sizes[reward.rewardId]).filter((size) => size !== undefined);
  const most = Math.round(height * MOST_OF_SCREEN);
  const tall = measured.length === shown.length ? doorRewardsHeight(measured, space[4], most) : most;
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
          {gone.map(([id, { words }]) => (
            <Text key={id} style={styles.problem} testID="door-loyalty-problem">
              {words}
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
        <ScrollView
          style={{ maxHeight: tall }}
          contentContainerStyle={styles.rewards}
          persistentScrollbar
          testID="door-loyalty-rewards"
        >
          {shown.map((reward) => (
            <DoorReward
              key={`${reward.rewardId}-${reward.state}`}
              eventId={eventId}
              reward={reward}
              said={said[reward.rewardId] ?? null}
              cant={asking === reward.rewardId}
              onCant={(on) => setAsking(on ? reward.rewardId : null)}
              onSize={(size) => setSizes((now) => ({ ...now, [reward.rewardId]: size }))}
              onSaid={(next) => {
                if (!here.current) return;
                setSaid(({ [reward.rewardId]: _, ...rest }) => (next ? { ...rest, [reward.rewardId]: next } : rest));
                if (next?.over) void look();
              }}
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
  said,
  cant,
  onCant,
  onSize,
  onSaid,
  onCard,
}: {
  eventId: string;
  reward: Reward;
  said: Said | null;
  cant: boolean;
  onCant: (on: boolean) => void;
  onSize: (size: DoorRowSize) => void;
  onSaid: (said: Said | null) => void;
  onCard: (next: DoorCard | null) => void;
}): React.ReactElement {
  const [busy, setBusy] = useState<DoorAction | null>(null);
  const size = useRef<DoorRowSize>({ height: 0, title: 0 });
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
    onSaid(null);
    const answer = await sendDoorAction(eventId, reward.rewardId, action, reason);
    sending.current = false;
    if (!mounted.current) return;
    setBusy(null);
    if (answer.problem !== null) onSaid({ words: together(answer.problem), over: answer.settled ? action : null });
    else onCard(answer.door);
  };

  const measure = (next: Partial<DoorRowSize>): void => {
    size.current = { ...size.current, ...next };
    if (size.current.height > 0 && size.current.title > 0) onSize(size.current);
  };

  const over = said?.over ?? null;
  const canGive = reward.canGive && (over === null || over === "undo");
  // The refusal's own words already say it.
  const why = over === null ? whyNotWords(reward.whyNot) : null;
  return (
    <View
      style={styles.reward}
      testID="door-loyalty-row"
      onLayout={({ nativeEvent: { layout } }) => measure({ height: layout.height })}
    >
      <Text
        style={styles.title}
        onLayout={({ nativeEvent: { layout } }) => measure({ title: layout.y + layout.height })}
      >{reward.title}</Text>
      {reward.state === "held" ? <Text style={styles.line}>{"They’ve tapped Use on\u00a0their\u00a0phone."}</Text> : null}
      {reward.checkId && canGive ? (
        <View style={styles.age} testID="door-loyalty-age">
          <Text style={styles.ageTitle}>Check ID first</Text>
          {reward.swapTitle ? (
            <Text style={styles.ageWords}>{`Under age? Give this instead:\n${reward.swapTitle}`}</Text>
          ) : null}
        </View>
      ) : null}
      {said ? (
        <Text style={styles.problem} accessibilityLiveRegion="assertive" testID="door-loyalty-problem">
          {said.words}
        </Text>
      ) : null}
      {canGive && !cant ? (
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
            onPress={() => onCant(true)}
            testID="door-loyalty-cant"
          />
        </View>
      ) : null}
      {canGive && cant ? (
        <>
          <Text style={styles.line}>{"Why not? They keep the\u00a0reward\u00a0either\u00a0way."}</Text>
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
            <Button label="Go back" variant="ghost" size="md" disabled={busy !== null} onPress={() => onCant(false)} />
          </View>
        </>
      ) : null}
      {!reward.canGive && why ? <Text style={styles.line}>{why}</Text> : null}
      {reward.canUndo && over !== "undo" ? (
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
