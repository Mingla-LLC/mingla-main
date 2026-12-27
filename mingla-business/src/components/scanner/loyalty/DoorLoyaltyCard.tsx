/**
 * #5022 — the guest card staff see after a check-in: the stamp that just landed
 * and any reward to hand over. It sits beside the scanner, never over it.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type TextProps, type TextStyle } from "react-native";
import type { LoyaltyDoorCard as DoorCard, LoyaltyRefusalCode } from "@mingla/loyalty-contract";

import { color, radius, space, type } from "../../../constants/designSystem";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { wholeEnding } from "../../ui/Words";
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
export const NOT_GIVEN = "Not given. They keep the reward.";

/** Did a tap nobody answered go through? Told from how the reward is now. */
export function wentThrough(action: DoorAction, before: Reward, now: Reward | undefined): boolean {
  if (action === "given") return now?.state === "used";
  if (action === "undo") return now?.state !== "used";
  return now === undefined || now.state !== before.state || now.endsOn !== before.endsOn;
}
const PROBLEM_AFTER_LOOK = {
  done: "We didn’t hear back, but it did go through.",
  notDone: "It doesn’t look like that went through. You can try again.",
  /** On its last possible day a reward looks the same whether "can't" landed or not. */
  cantTell: "We didn’t hear back. You can try again.",
} as const;

/** The icon, the close button and the gaps around the words at the top. */
const HEAD_SIDES = 20 + 34 + 2 * space[3];

/** The bar stops short of the card's round corners. */
const THUMB_ENDS = 12;

/** A stamp that is still landing gets one more look by itself. */
const LOOK_AGAIN_MS = 3000;

/**
 * After an answer lands the buttons have changed under the finger. A tap this
 * soon was meant for what stood there before, so it does nothing.
 */
const SETTLE_MS = 1000;

/** The rewards stay where they were: the server lists a given one last, which would move the next one's buttons up. */
export function keepOrder(before: readonly Reward[], after: readonly Reward[]): Reward[] {
  const place = new Map(before.map((reward, index) => [reward.rewardId, index]));
  const at = (reward: Reward): number => place.get(reward.rewardId) ?? before.length;
  return [...after].sort((a, b) => at(a) - at(b));
}

/** The rewards never take more of the screen than this, so the camera stays usable. */
const MOST_OF_SCREEN = 0.45;

/** How wide a word draws, as a share of its size: a little too much, so it is never a hair too wide. */
const wordWidth = (word: string): number =>
  [...word].reduce((sum, letter) => sum + (/[.,:’']/.test(letter) ? 0.32 : /[mwMW@•₦%−]/.test(letter) ? 0.95 : /[A-Z$0-9]/.test(letter) ? 0.76 : 0.62), 0);

/**
 * The most a line may grow before its longest word is wider than the room it has.
 * The loyalty pages have the same sum in offering-rendering's wordFit.ts: the door is its own download,
 * and one file for both would be added to what every web page loads first.
 */
export const doorGrowth = (text: string, size: number, room: number): number =>
  Math.max(1, room / (size * Math.max(0.01, ...text.split(/[\s-]/).map(wordWidth))));

/**
 * Words here never end on a lonely one, and never break inside one either: at
 * the largest text a line grows only as far as its longest word fits.
 */
function Say({ children, style, inside = 0, ...rest }: Omit<TextProps, "children"> & {
  children: string;
  style: TextStyle;
  /** What stands beside the words and around them. */
  inside?: number;
}): React.ReactElement {
  const { width } = useWindowDimensions();
  return (
    <Text
      {...rest}
      style={style}
      maxFontSizeMultiplier={doorGrowth(children, style.fontSize ?? type.small.fontSize, width - 2 * space[4] - 2 - inside)}
    >
      {wholeEnding(children)}
    </Text>
  );
}

const noAccountWords = (ref: string): string =>
  `No Mingla account on this ${/^(rsvp|guest):/.test(ref) ? "RSVP" : "ticket"}, so no stamp yet.`;

const CANT_REASONS = ["We’ve run out", "Not on tonight", "Something else"] as const;

export function whyNotWords(code: LoyaltyRefusalCode | null): string | null {
  switch (code) {
    case null:
      return null;
    case "already_used":
      return "Given";
    case "own_card":
      return "This is your own card. Ask someone else on the team to give it.";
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
  /** Inside a sheet that already scrolls: the sheet moves, the card is drawn whole. */
  inSheet?: boolean;
  /** That sheet's own scroller. */
  scroller?: React.RefObject<ScrollView | null>;
}

export default function DoorLoyaltyCard({
  eventId,
  checkInRef,
  look: scan,
  opened = false,
  onClose,
  onAnswer,
  bottomInset = 0,
  inSheet = false,
  scroller,
}: DoorLoyaltyCardProps): React.ReactElement | null {
  const { height } = useWindowDimensions();
  const [top, setTop] = useState(0);
  const [card, setCard] = useState<DoorCard | null>(null);
  const [looking, setLooking] = useState(false);
  const [said, setSaid] = useState<Record<string, Said>>({});
  /** Saying why a reward can’t be given takes the whole list, so every choice is in reach. */
  const [asking, setAsking] = useState<string | null>(null);
  /** Where "Why not?" starts in the open reward. At the largest text its name alone can fill a small phone. */
  const [whyAt, setWhyAt] = useState<number | null>(null);
  const why = useRef<View>(null);
  const [sizes, setSizes] = useState<Record<string, DoorRowSize>>({});
  /** Why there's no card, for staff who asked to see it. */
  const [none, setNone] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ rewardId: string; action: DoorAction } | null>(null);
  /** This guest's last tap is still on its way from before they were scanned again. */
  const [held, setHeld] = useState(false);
  const here = useRef(true);
  /** One tap, one call: set in the same instant as the tap, before anything redraws. */
  const sending = useRef(false);
  /** When the last answer changed what's under the finger. */
  const settledAt = useRef(0);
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
          const words = PROBLEM_AFTER_LOOK[done ? "done" : one.over === "cant" ? "cantTell" : "notDone"];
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
      setCard((now) => ({ ...next, rewards: keepOrder(now?.rewards ?? [], next.rewards) }));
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
    if (sending.current || held || Date.now() - settledAt.current < SETTLE_MS) return;
    sending.current = true;
    newest.current += 1; // A look already on its way is older than this tap.
    setLooking(false);
    setBusy({ rewardId: reward.rewardId, action });
    setSaid(({ [reward.rewardId]: _, ...rest }) => rest);
    const answer = await sendDoorAction(eventId, reward.rewardId, action, reason, checkInRef);
    sending.current = false;
    if (!here.current) return;
    settledAt.current = Date.now();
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
      const { door } = answer;
      if (door) setCard((now) => ({ ...door, rewards: keepOrder(now?.rewards ?? [], door.rewards) }));
      else if (action !== "cant") onClose();
      else setCard((now) => now && { ...now, rewards: now.rewards.filter((row) => row.rewardId !== reward.rewardId) });
      return;
    }
    const lost = answer.why === "lost" ? reward : null;
    const over = answer.why === "again" ? null : action;
    if (lost) setAsking(null);
    setSaid((now) => ({ ...now, [reward.rewardId]: { words: answer.problem, over, lost } }));
    if (over) void look();
  };

  const choosing = asking !== null && whyAt !== null;
  useEffect(() => {
    if (!choosing || !inSheet || why.current === null) return;
    if (Platform.OS === "web") {
      // react-native-web: a View ref is its DOM node.
      (why.current as unknown as { scrollIntoView?: (to: { block: string }) => void }).scrollIntoView?.({ block: "start" });
      return;
    }
    // React Native has getInnerViewRef; its types only know the older name.
    const sheet = scroller?.current as (ScrollView & { getInnerViewRef?: () => unknown }) | null | undefined;
    const inside = sheet?.getInnerViewRef?.();
    if (inside) why.current.measureLayout(inside as never, (_x, y) => sheet?.scrollTo({ y, animated: false }));
  }, [choosing, inSheet, scroller]);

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
      <Box testID="door-loyalty-none" bottomInset={bottomInset} inSheet={inSheet}>
        <View style={styles.head}>
          <Icon name="award" size={20} color={color.accent} />
          <View style={styles.headWords} accessibilityLiveRegion="polite">
            <Say style={styles.name} inside={HEAD_SIDES}>Loyalty card</Say>
            <Say style={styles.line} inside={HEAD_SIDES}>{none === null || looking ? "Opening their card…" : none}</Say>
          </View>
          <CloseButton onClose={onClose} />
        </View>
      </Box>
    );
  }
  const { state, name, lines, rewards } = card;
  const unsure = Object.values(said).some((one) => one.lost !== null);
  const gone = Object.entries(said).filter(([id]) => !rewards.some((reward) => reward.rewardId === id));
  const asked = rewards.filter((reward) => reward.rewardId === asking && reward.canGive);
  const shown = asked.length > 0 ? asked : rewards;
  const measured = shown.map((reward) => sizes[reward.rewardId]).filter((size) => size !== undefined);
  const most = Math.round(height * MOST_OF_SCREEN);
  const list = measured.length === shown.length ? doorRewardsHeight(measured, space[4], most) : most;
  return (
    <Box
      testID={`door-loyalty-${state}`}
      bottomInset={bottomInset}
      inSheet={inSheet}
      tall={rewards.length > 0 ? top + list : undefined}
      to={asked.length > 0 && whyAt !== null ? top + whyAt : null}
    >
      <View style={styles.head}>
        <Icon name="award" size={20} color={color.accent} />
        <View style={styles.headWords} accessibilityLiveRegion="polite">
          <Say style={styles.name} inside={HEAD_SIDES}>{name ?? "Loyalty card"}</Say>
          {state === "no_account" ? (
            <Say style={styles.line} inside={HEAD_SIDES}>{noAccountWords(checkInRef)}</Say>
          ) : null}
          {lines.map((line) => (
            <Say key={line} style={styles.line} inside={HEAD_SIDES}>
              {line}
            </Say>
          ))}
          {gone.map(([id, { words, done }]) => (
            <Say key={id} style={done ? styles.done : styles.problem} inside={HEAD_SIDES} testID={done ? "door-loyalty-not-given" : "door-loyalty-problem"}>
              {words}
            </Say>
          ))}
          {working ? <Say style={styles.line} inside={HEAD_SIDES}>Their card is still catching up.</Say> : null}
          {state === "own" && rewards.length === 0 ? <Say style={styles.line} inside={HEAD_SIDES}>This is your own card.</Say> : null}
        </View>
        <CloseButton onClose={onClose} />
      </View>
      {working || unsure ? (
        <Button
          wrapLabel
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
        <View
          style={styles.rewards}
          onLayout={({ nativeEvent: { layout } }) => setTop(layout.y)}
          testID="door-loyalty-rewards"
        >
          {shown.map((reward) => (
            <DoorReward
              key={reward.rewardId}
              reward={reward}
              said={said[reward.rewardId] ?? null}
              cant={asking === reward.rewardId}
              onCant={(on) => {
                setWhyAt(null);
                setAsking(on ? reward.rewardId : null);
              }}
              whyRef={why}
              onWhy={setWhyAt}
              onSize={(size) => setSizes((now) => ({ ...now, [reward.rewardId]: size }))}
              busy={busy?.rewardId === reward.rewardId ? busy.action : null}
              waiting={busy !== null || held}
              onSend={(action, reason) => send(reward, action, reason)}
            />
          ))}
        </View>
      ) : null}
    </Box>
  );
}

/**
 * The card's one scroller. It is never taller than the room the screen has left,
 * and everything in it moves together, so whatever the text size its last button
 * can be brought into view. The bar on the right stays while there is more.
 */
function Box({
  children,
  testID,
  bottomInset,
  inSheet,
  tall,
  to = null,
}: {
  children: React.ReactNode;
  testID: string;
  bottomInset: number;
  inSheet: boolean;
  /** At most this much of it shows, even with room for more. */
  tall?: number;
  /** Where to start reading when this changes. */
  to?: number | null;
}): React.ReactElement {
  const padding = { paddingBottom: space[4] + bottomInset };
  const scroller = useRef<ScrollView>(null);
  const [size, setSize] = useState({ view: 0, all: 0 });
  const at = useRef(new Animated.Value(0)).current;
  const now = useRef(0);
  const jump = useRef<number | null>(null);
  const over = Math.max(0, size.all - size.view);
  const reading = to !== null;
  useEffect(() => {
    if (reading) jump.current = to;
  }, [reading]); // eslint-disable-line react-hooks/exhaustive-deps
  // What's left after something went is never scrolled past its end.
  useEffect(() => {
    const y = Math.min(jump.current ?? now.current, over);
    jump.current = null;
    if (y !== now.current) scroller.current?.scrollTo({ y, animated: false });
  }, [over, reading]);
  if (inSheet) {
    return (
      <View style={[styles.card, styles.inside, padding]} testID={testID}>
        {children}
      </View>
    );
  }
  const thumb = size.all > 0 ? Math.max(24, (size.view * size.view) / size.all - 2 * THUMB_ENDS) : 0;
  return (
    <View style={styles.card} testID={testID}>
      <ScrollView
        ref={scroller}
        style={[styles.scroll, { maxHeight: tall === undefined ? undefined : tall + padding.paddingBottom }]}
        contentContainerStyle={[styles.inside, padding]}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={({ nativeEvent: { contentOffset } }) => {
          now.current = contentOffset.y;
          at.setValue(contentOffset.y);
        }}
        onLayout={({ nativeEvent: { layout } }) => setSize((was) => ({ ...was, view: layout.height }))}
        onContentSizeChange={(_, all) => setSize((was) => ({ ...was, all }))}
        testID="door-loyalty-scroll"
      >
        {children}
      </ScrollView>
      {over > 1 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              height: thumb,
              transform: [
                { translateY: at.interpolate({ inputRange: [0, over], outputRange: [THUMB_ENDS, size.view - thumb - THUMB_ENDS], extrapolate: "clamp" }) },
              ],
            },
          ]}
          testID="door-loyalty-more"
        />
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
  whyRef,
  onWhy,
  onSize,
  busy,
  waiting,
  onSend: send,
}: {
  reward: Reward;
  said: Said | null;
  cant: boolean;
  onCant: (on: boolean) => void;
  whyRef: React.RefObject<View | null>;
  /** Where the choices start, once they're drawn. */
  onWhy: (y: number) => void;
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
      <Say
        style={styles.title}
        onLayout={({ nativeEvent: { layout } }) => measure({ title: layout.y + layout.height })}
      >{reward.title}</Say>
      {reward.state === "held" ? <Say style={styles.line}>They’ve tapped Use on their phone.</Say> : null}
      {reward.checkId && canGive ? (
        <View style={styles.age} testID="door-loyalty-age">
          <Say style={styles.ageTitle} inside={2 * space[3]}>Check ID first</Say>
          {reward.swapTitle ? (
            <>
              <Say style={styles.ageWords} inside={2 * space[3]}>Under age? Give this instead:</Say>
              <Say style={styles.ageWords} inside={2 * space[3]}>{reward.swapTitle}</Say>
            </>
          ) : null}
        </View>
      ) : null}
      {said ? (
        <Say
          style={said.done ? styles.done : styles.problem}
          accessibilityLiveRegion="assertive"
          testID={said.done ? "door-loyalty-not-given" : "door-loyalty-problem"}
        >
          {said.words}
        </Say>
      ) : null}
      {canGive && !cant ? (
        <View style={styles.buttons}>
          <Button
            wrapLabel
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
              wrapLabel
              // Where it needs two lines, the second is never one lonely word.
              label={"Can’t give\u00a0it\u00a0now"}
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
          <View ref={whyRef} onLayout={({ nativeEvent: { layout } }) => onWhy(layout.y)} testID="door-loyalty-why">
            {/* No larger than the choices below it, so a small phone at the largest text shows both. */}
            <Text style={styles.line} maxFontSizeMultiplier={2.2}>{wholeEnding("Why not? They keep the reward either way.")}</Text>
          </View>
          <View style={styles.buttons}>
            {CANT_REASONS.map((reason) => (
              <Button
                wrapLabel
                key={reason}
                label={reason}
                variant="secondary"
                size="md"
                disabled={waiting}
                onPress={() => send("cant", reason)}
                testID="door-loyalty-reason"
              />
            ))}
            <Button wrapLabel label="Go back" variant="ghost" size="md" disabled={waiting} onPress={() => onCant(false)} />
          </View>
        </>
      ) : null}
      {!reward.canGive && why ? <Say style={styles.line}>{why}</Say> : null}
      {reward.canUndo && over !== "undo" && !said?.lost ? (
        <View style={styles.buttons}>
          <Button
            wrapLabel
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
    overflow: "hidden",
    // As tall as it needs to be, but it gives way before it leaves the screen.
    flexShrink: 1,
    minHeight: 0,
    backgroundColor: color.card3,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  // The edges scroll with the words, so the close button is never cut into.
  inside: { gap: space[3], padding: space[4] },
  thumb: { position: "absolute", top: 0, right: 6, width: 4, borderRadius: 2, backgroundColor: color.lineStrong },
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
