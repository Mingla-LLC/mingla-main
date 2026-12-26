/**
 * #5022 — the guest card staff see after a check-in: the stamp that just landed
 * and any reward to hand over. It sits beside the scanner, never over it.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { LoyaltyDoorCard as DoorCard, LoyaltyRefusalCode } from "@mingla/loyalty-contract";

import { color, radius, space, type } from "../../../constants/designSystem";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { doorRewardsHeight, type DoorRowSize } from "./doorRewardsHeight";
import { fetchDoorCard, lookUpDoorCard, sendDoorAction, stillSending, type DoorAction, type OnAnswer } from "./doorLoyaltyService";

type Reward = DoorCard["rewards"][number];

/** What came back when staff tapped a button and it didn't happen. */
interface Said {
  words: string;
  /** Not null: this action is over for this reward, so its button goes. */
  over: DoorAction | null;
  /** No answer came: how the reward was before the tap, to tell if it changed. */
  lost: Reward | null;
  /** Good news: it did happen. */
  done?: boolean;
}

/** After "Can’t give it now", so staff know the tap counted. */
export const NOT_GIVEN = "Not given. They\u00a0keep\u00a0the\u00a0reward.";

/** Did a tap nobody answered go through? Told from how the reward is now. */
export function wentThrough(action: DoorAction, before: Reward, now: Reward | undefined): boolean {
  if (action === "given") return now?.state === "used";
  if (action === "undo") return now?.state !== "used";
  return now === undefined || now.state !== before.state || now.expiresAt !== before.expiresAt;
}
const PROBLEM_AFTER_LOOK = {
  done: "We didn’t hear back, but it did go through.",
  notDone: "It doesn’t look like that went through. You can try again.",
  /** On its last possible day a reward looks the same whether "can't" landed or not. */
  cantTell: "We didn’t hear back. You can try again.",
} as const;

/** A stamp that is still landing gets one more look by itself. */
const LOOK_AGAIN_MS = 3000;

/** The rewards never take more of the screen than this, so the camera stays usable. */
const MOST_OF_SCREEN = 0.45;

/** The last words stay together, so no line ends in one lonely word. */
const together = (words: string): string => words.replace(/ (\S+) (\S+)$/, "\u00a0$1\u00a0$2");
/** The same for a host's own words, unless they are too long to fit on one line. */
const hostWords = (words: string): string =>
  (/\S+ \S+ \S+$/.exec(words)?.[0].length ?? 99) <= 20 ? together(words) : words;

const noAccountWords = (ref: string): string =>
  `No Mingla account on this ${/^(rsvp|guest):/.test(ref) ? "RSVP" : "ticket"}, so no\u00a0stamp\u00a0yet.`;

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
  /** Who was just let in: "ticket:<id>", "order:<id>", "rsvp:<id>", "guest:<id>" or a roster row's own key. */
  checkInRef: string;
  /** Changes each time this guest is scanned again: look again, keep the card. */
  look: object;
  /** Staff pressed "Loyalty card" for this guest, so they're told whatever comes back. */
  opened?: boolean;
  onClose: () => void;
  /** Loading this file may not load what the lists know, so the slot is told instead. */
  onAnswer?: OnAnswer;
  /** The phone's own bar, where this is the last thing on the screen. */
  bottomInset?: number;
}

export default function DoorLoyaltyCard({
  eventId,
  checkInRef,
  look: scan,
  opened = false,
  onClose,
  onAnswer,
  bottomInset = 0,
}: DoorLoyaltyCardProps): React.ReactElement | null {
  const { height } = useWindowDimensions();
  const box = [styles.card, { paddingBottom: space[4] + bottomInset }];
  const [card, setCard] = useState<DoorCard | null>(null);
  const [looking, setLooking] = useState(false);
  const [said, setSaid] = useState<Record<string, Said>>({});
  /** Saying why a reward can’t be given takes the whole list, so every choice is in reach. */
  const [asking, setAsking] = useState<string | null>(null);
  const [sizes, setSizes] = useState<Record<string, DoorRowSize>>({});
  /** Why there's no card, for staff who asked to see it. */
  const [none, setNone] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ rewardId: string; action: DoorAction } | null>(null);
  /** This guest's last tap is still on its way from before they were scanned again. */
  const [held, setHeld] = useState(false);
  const here = useRef(true);
  /** One tap, one call: set in the same instant as the tap, before anything redraws. */
  const sending = useRef(false);
  /** Counts what was asked for this guest. Only the newest may change the card. */
  const newest = useRef(0);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  /** A tap that got no answer is settled by the next look at how things are. */
  const settle = useCallback((next: DoorCard): void => {
    setSaid((now) =>
      Object.fromEntries(
        Object.entries(now).map(([id, one]) => {
          if (one.lost === null || one.over === null) return [id, one];
          const done = wentThrough(one.over, one.lost, next.rewards.find((row) => row.rewardId === id));
          const words = together(PROBLEM_AFTER_LOOK[done ? "done" : one.over === "cant" ? "cantTell" : "notDone"]);
          return [id, { words, over: null, lost: null }];
        }),
      ),
    );
  }, []);

  /** `fresh`: what's on screen is known to be old, so it goes if nothing newer comes. */
  const look = useCallback(async (fresh = false): Promise<void> => {
    const mine = ++newest.current;
    setLooking(true);
    const { card: next, words } = opened
      ? await lookUpDoorCard(eventId, checkInRef, onAnswer)
      : { card: await fetchDoorCard(eventId, checkInRef, onAnswer), words: null };
    if (!here.current || mine !== newest.current) return;
    setLooking(false);
    setNone(words);
    if (next) {
      setCard(next);
      settle(next);
    } else if (fresh) setCard(null);
  }, [eventId, checkInRef, opened, onAnswer, settle]);

  useEffect(() => {
    // What nobody answered stays until a look settles it.
    setSaid((now) => Object.fromEntries(Object.entries(now).filter(([, one]) => one.lost !== null)));
    setAsking(null);
    void look();
    const before = stillSending(eventId, checkInRef);
    if (before === undefined) return;
    setHeld(true);
    void before
      .then(() => (here.current ? look(true) : undefined))
      .then(() => {
        if (here.current) setHeld(false);
      });
  }, [look, scan, eventId, checkInRef]);

  const send = async (reward: Reward, action: DoorAction, reason: string | null): Promise<void> => {
    if (sending.current || held) return;
    sending.current = true;
    newest.current += 1; // A look already on its way is older than this tap.
    setLooking(false);
    setBusy({ rewardId: reward.rewardId, action });
    setSaid(({ [reward.rewardId]: _, ...rest }) => rest);
    const answer = await sendDoorAction(eventId, reward.rewardId, action, reason, checkInRef);
    sending.current = false;
    if (!here.current) return;
    newest.current += 1;
    setLooking(false);
    setBusy(null);
    if (answer.problem === null) {
      setAsking(null);
      if (action === "cant") {
        setSaid((now) => ({ ...now, [reward.rewardId]: { words: NOT_GIVEN, over: null, lost: null, done: true } }));
        // iPhones have no live regions; Android and the web read the note itself.
        if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(NOT_GIVEN);
      }
      if (answer.door) setCard(answer.door);
      else if (action !== "cant") onClose();
      else setCard((now) => now && { ...now, rewards: now.rewards.filter((row) => row.rewardId !== reward.rewardId) });
      return;
    }
    const lost = answer.why === "lost" ? reward : null;
    const over = answer.why === "again" ? null : action;
    if (lost) setAsking(null);
    setSaid((now) => ({ ...now, [reward.rewardId]: { words: together(answer.problem), over, lost } }));
    if (over) void look();
  };

  const looked = useRef(false);
  const working = card?.state === "working";
  useEffect(() => {
    if (!working || looked.current) return;
    looked.current = true;
    const timer = setTimeout(() => void look(), LOOK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [working, look]);

  if (card === null) {
    if (!opened) return null;
    return (
      <View style={box} testID="door-loyalty-none">
        <View style={styles.head}>
          <Icon name="award" size={20} color={color.accent} />
          <View style={styles.headWords} accessibilityLiveRegion="polite">
            <Text style={styles.name}>Loyalty card</Text>
            <Text style={styles.line}>{none === null || looking ? "Opening their card…" : together(none)}</Text>
          </View>
          <CloseButton onClose={onClose} />
        </View>
      </View>
    );
  }
  const { state, name, lines, rewards } = card;
  const unsure = Object.values(said).some((one) => one.lost !== null);
  const gone = Object.entries(said).filter(([id]) => !rewards.some((reward) => reward.rewardId === id));
  const asked = rewards.filter((reward) => reward.rewardId === asking && reward.canGive);
  const shown = asked.length > 0 ? asked : rewards;
  const measured = shown.map((reward) => sizes[reward.rewardId]).filter((size) => size !== undefined);
  const most = Math.round(height * MOST_OF_SCREEN);
  const tall = measured.length === shown.length ? doorRewardsHeight(measured, space[4], most) : most;
  return (
    <View style={box} testID={`door-loyalty-${state}`}>
      <View style={styles.head}>
        <Icon name="award" size={20} color={color.accent} />
        <View style={styles.headWords} accessibilityLiveRegion="polite">
          <Text style={styles.name}>{name ?? "Loyalty card"}</Text>
          {state === "no_account" ? (
            <Text style={styles.line}>{noAccountWords(checkInRef)}</Text>
          ) : null}
          {lines.map((line) => (
            <Text key={line} style={styles.line}>
              {line}
            </Text>
          ))}
          {gone.map(([id, { words, done }]) => (
            <Text key={id} style={done ? styles.done : styles.problem} testID={done ? "door-loyalty-not-given" : "door-loyalty-problem"}>
              {words}
            </Text>
          ))}
          {working ? <Text style={styles.line}>Their card is still catching up.</Text> : null}
          {state === "own" && rewards.length === 0 ? <Text style={styles.line}>This is your own card.</Text> : null}
        </View>
        <CloseButton onClose={onClose} />
      </View>
      {working || unsure ? (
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
          nestedScrollEnabled
          testID="door-loyalty-rewards"
        >
          {shown.map((reward) => (
            <DoorReward
              key={reward.rewardId}
              reward={reward}
              said={said[reward.rewardId] ?? null}
              cant={asking === reward.rewardId}
              onCant={(on) => setAsking(on ? reward.rewardId : null)}
              onSize={(size) => setSizes((now) => ({ ...now, [reward.rewardId]: size }))}
              busy={busy?.rewardId === reward.rewardId ? busy.action : null}
              waiting={busy !== null || held}
              onSend={(action, reason) => send(reward, action, reason)}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

function CloseButton({ onClose }: { onClose: () => void }): React.ReactElement {
  return (
    <Pressable
      onPress={onClose}
      accessibilityRole="button"
      accessibilityLabel="Close the loyalty card"
      style={styles.close}
      testID="door-loyalty-close"
    >
      <Icon name="close" size={18} color={color.text2} />
    </Pressable>
  );
}

function DoorReward({
  reward,
  said,
  cant,
  onCant,
  onSize,
  busy,
  waiting,
  onSend: send,
}: {
  reward: Reward;
  said: Said | null;
  cant: boolean;
  onCant: (on: boolean) => void;
  onSize: (size: DoorRowSize) => void;
  /** What's on its way for this reward. */
  busy: DoorAction | null;
  /** Something is on its way for this guest, so nothing else can be tapped. */
  waiting: boolean;
  onSend: (action: DoorAction, reason: string | null) => void;
}): React.ReactElement {
  const size = useRef<DoorRowSize>({ height: 0, title: 0 });

  const measure = (next: Partial<DoorRowSize>): void => {
    size.current = { ...size.current, ...next };
    if (size.current.height > 0 && size.current.title > 0) onSize(size.current);
  };

  const over = said?.over ?? null;
  const canGive = reward.canGive && (over === null || (over === "undo" && !said?.lost));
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
      >{hostWords(reward.title)}</Text>
      {reward.state === "held" ? <Text style={styles.line}>{"They’ve tapped Use on\u00a0their\u00a0phone."}</Text> : null}
      {reward.checkId && canGive ? (
        <View style={styles.age} testID="door-loyalty-age">
          <Text style={styles.ageTitle}>Check ID first</Text>
          {reward.swapTitle ? (
            <Text style={styles.ageWords}>{`Under age? Give\u00a0this\u00a0instead: \n${hostWords(reward.swapTitle)}`}</Text>
          ) : null}
        </View>
      ) : null}
      {said ? (
        <Text
          style={said.done ? styles.done : styles.problem}
          accessibilityLiveRegion="assertive"
          testID={said.done ? "door-loyalty-not-given" : "door-loyalty-problem"}
        >
          {said.words}
        </Text>
      ) : null}
      {canGive && !cant ? (
        <View style={styles.buttons}>
          <Button
            label="Given"
            size="lg"
            loading={busy === "given"}
            disabled={waiting}
            onPress={() => send("given", null)}
            accessibilityLabel={`Given: ${reward.title}`}
            testID="door-loyalty-given"
          />
          {/* Said once is enough. It can still be given if that changes. */}
          {said?.done ? null : (
            <Button
              label="Can’t give it now"
              variant="secondary"
              size="lg"
              disabled={waiting}
              onPress={() => onCant(true)}
              testID="door-loyalty-cant"
            />
          )}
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
                disabled={waiting}
                onPress={() => send("cant", reason)}
                testID="door-loyalty-reason"
              />
            ))}
            <Button label="Go back" variant="ghost" size="md" disabled={waiting} onPress={() => onCant(false)} />
          </View>
        </>
      ) : null}
      {!reward.canGive && why ? <Text style={styles.line}>{why}</Text> : null}
      {reward.canUndo && over !== "undo" && !said?.lost ? (
        <View style={styles.buttons}>
          <Button
            label="Undo"
            variant="secondary"
            size="md"
            loading={busy === "undo"}
            disabled={waiting}
            onPress={() => send("undo", null)}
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
  done: { ...type.small, color: color.successText },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
});
