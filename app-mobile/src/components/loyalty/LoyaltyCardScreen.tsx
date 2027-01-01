/**
 * #5022 — one host's card: what's in your hand right now, how far along you
 * are, what you can use, what's changing, your visits, your deal, and the two
 * things to say when something went wrong.
 */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { LoyaltyGuestCard, LoyaltyGuestReward, LoyaltyWhenUsable } from "@mingla/loyalty-contract";
import { wordWidth } from "@mingla/offering-rendering/wordFit";
import { ROW_STACKS_ABOVE, WordRow } from "@mingla/offering-rendering/WordRow";

import { useIsOnline, useLoyaltyCard, useLoyaltyCards } from "../../hooks/useLoyalty";
import { useReturnToStartOnSignOut } from "../../hooks/useReturnToStartOnSignOut";
import { LoyaltyRefusedError } from "../../services/loyaltyService";
import { useAppStore } from "../../store/appStore";
import {
  holdEnding,
  earningEndWords,
  loyaltyDay,
  notNowWords,
  quietWords,
  lastUseDay,
  widestWordEm,
  type HoldEnding,
} from "../../utils/loyaltyModel";
import { LoyaltyHeldPanel } from "./LoyaltyHeldPanel";
import { LoyaltyHero } from "./LoyaltyHero";
import {
  LoyaltyButton,
  LoyaltyFreshness,
  LoyaltyLinkRow,
  LoyaltyLoading,
  LoyaltyMessage,
  LoyaltyNote,
  LoyaltyOff,
  LoyaltyPage,
  LoyaltySection,
  LoyaltySignIn,
  useLoyaltyTop,
  useLoyaltyWords,
} from "./loyaltyParts";
import { LoyaltyText as Text } from "./loyaltyText";
import { MissingStampSheet, NotGivenSheet, UseRewardSheet, type UseChoice } from "./LoyaltySheets";
import { useLoyaltyColors } from "./loyaltyTheme";

type HeldReward = LoyaltyGuestReward & { heldUntil: string };

const isHeld = (reward: LoyaltyGuestReward): reward is HeldReward =>
  reward.state === "held" && reward.heldUntil !== null;

const FIRST_VISITS = 5;

export function LoyaltyCardScreen(): React.ReactElement {
  useReturnToStartOnSignOut();
  const { t } = useLoyaltyWords();
  const router = useRouter();
  const params = useLocalSearchParams<{ cardId?: string | string[] }>();
  const cardId = (Array.isArray(params.cardId) ? params.cardId[0] : params.cardId) ?? "";
  const userId = useAppStore((state) => state.user?.id ?? null);
  const online = useIsOnline();
  const query = useLoyaltyCard(userId, cardId);
  const gone = query.error instanceof LoyaltyRefusedError;
  // A card that can't be opened because loyalty is off says so here, rather than a page later.
  const cards = useLoyaltyCards(gone ? userId : null);
  const off = gone && cards.data?.on === false && cards.data.cards.length === 0;
  const retry = { label: t("retry"), onPress: () => void query.refetch() };

  let body: React.ReactNode;
  if (userId === null) {
    body = <LoyaltySignIn path={`/loyalty/${encodeURIComponent(cardId)}`} />;
  } else if (off) {
    body = <LoyaltyOff />;
  } else if (gone) {
    body = (
      <LoyaltyMessage
        title={t("goneTitle")}
        body={t("goneBody")}
        action={{ label: t("allCards"), onPress: () => router.replace("/loyalty" as never) }}
      />
    );
  } else if (query.data !== undefined) {
    body = (
      <>
        <LoyaltyFreshness online={online} failed={query.isError} updatedAt={query.dataUpdatedAt} />
        <CardBody
          key={cardId}
          answeredAt={query.dataUpdatedAt}
          card={query.data}
          checking={query.isFetching}
          onCheck={() => void query.refetch()}
          online={online}
          userId={userId}
        />
      </>
    );
  } else if (!online) {
    body = <LoyaltyMessage title={t("offlineTitle")} body={t("offlineBody")} action={retry} />;
  } else if (query.isError) {
    body = <LoyaltyMessage title={t("errorTitle")} body={t("errorBody")} action={retry} />;
  } else {
    body = <LoyaltyLoading label={t("loading")} />;
  }

  return (
    <LoyaltyPage
      title={t("cardTitle")}
      backTo="/loyalty"
      onRefresh={userId === null ? undefined : () => query.refetch()}
    >
      {body}
    </LoyaltyPage>
  );
}

/** Follows a held reward to its ending, across leaving and reopening the app. */
function useHoldEnding(card: LoyaltyGuestCard): { reward: HeldReward; ending: HoldEnding } | null {
  const last = useRef<HeldReward | null>(null);
  const [ended, setEnded] = useState<{ reward: HeldReward; ending: HoldEnding } | null>(null);
  useEffect(() => {
    const held = card.rewards.find(isHeld);
    if (held) {
      last.current = held;
      setEnded(null);
      return;
    }
    if (last.current === null) return;
    const ending = holdEnding(last.current, card);
    if (ending !== null) setEnded({ reward: last.current, ending });
    last.current = null;
  }, [card]);
  return ended;
}

function CardBody({
  card,
  userId,
  online,
  answeredAt,
  checking,
  onCheck,
}: {
  card: LoyaltyGuestCard;
  userId: string;
  online: boolean;
  answeredAt: number;
  checking: boolean;
  onCheck: () => void;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const { t, say, locale } = useLoyaltyWords();
  const router = useRouter();
  const [choice, setChoice] = useState<UseChoice | null>(null);
  const [notGiven, setNotGiven] = useState<LoyaltyGuestReward | null>(null);
  /** Where "I didn't get it" was tapped, so the thanks shows right there. */
  const tappedAt = useRef<string | null>(null);
  const [told, setTold] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [allVisits, setAllVisits] = useState(false);
  const ended = useHoldEnding(card);

  const year = new Date(card.now).getFullYear();
  const day = (ymd: string): string => loyaltyDay(ymd, locale, year);

  const held = card.rewards.find(isHeld) ?? null;
  // They may have tapped "Use" far down the page: the countdown opens in full view.
  const heldId = held?.rewardId ?? null;
  const toTop = useLoyaltyTop();
  useEffect(() => {
    if (heldId !== null) toTop();
  }, [heldId, toTop]);
  const onHold = held?.pointsPrice ?? null;
  const quiet = quietWords(card);
  const thanks = <LoyaltyNote live body={t("notGivenSent")} />;
  const stopped = card.hostLeft || card.paused;
  const waiting = card.rewards.filter((reward) => reward.state === "ready");
  // An older server sends no `canUse`: there, ready is all there is to go by.
  const ready = waiting.filter((reward) => reward.canUse !== false);
  const past = card.rewards.filter(
    (reward) => reward.state === "used" || reward.state === "expired",
  );
  const swapFor = (programId: string, key: string): string | null =>
    card.programs
      .find((program) => program.programId === programId)
      ?.deal.rewards.find((reward) => reward.key === key)?.swapTitle ?? null;
  const usable = card.pointsChoices.filter((reward) => reward.canUse);
  // Theirs, but not to use now: said with the reason, and with no button.
  const notNow = card.hostLeft
    ? []
    : [
        ...waiting.filter((reward) => reward.canUse === false),
        ...card.pointsChoices.filter((reward) => !reward.canUse && reward.reason != null),
      ];
  const why = (when: LoyaltyWhenUsable): string | null => {
    const words = notNowWords(when);
    return words && say(words, year);
  };
  // "To go" only where another visit still adds something.
  const canEarn = (programId: string): boolean =>
    card.programs.find((program) => program.programId === programId)?.canEarn !== false;
  const later = card.pointsChoices.filter(
    (reward) => !reward.canUse && reward.reason == null && canEarn(reward.programId),
  );
  const open = card.programs.filter((program) => program.stage !== "closed");
  const visits = allVisits ? card.visits : card.visits.slice(0, FIRST_VISITS);

  return (
    <>
      {held !== null ? (
        <LoyaltyHeldPanel
          key={`${held.rewardId}:${held.heldUntil}`}
          answeredAt={answeredAt}
          brandName={card.brandName}
          checking={checking}
          onCheck={onCheck}
          reward={held}
          serverNow={card.now}
        />
      ) : ended !== null ? (
        <>
          <EndingNote
            card={card}
            ended={ended}
            onNotGiven={() => {
              tappedAt.current = "top";
              setNotGiven(
                card.rewards.find((reward) => reward.rewardId === ended.reward.rewardId) ?? null,
              );
            }}
          />
          {told === "top" ? thanks : null}
        </>
      ) : null}

      {card.hostLeft ? (
        <LoyaltyNote title={t("hostLeft")} body={t("hostLeftBody")} />
      ) : card.paused ? (
        <LoyaltyNote title={t("pausedTitle")} body={t("pausedBody")} />
      ) : null}

      <LoyaltyHero card={card} />

      <Dates card={card} day={day} />

      {!stopped && held === null && ready.length + usable.length > 0 ? (
        <LoyaltySection title={t("useNow")}>
          {ready.map((reward) => (
            <RewardRow
              key={reward.rewardId}
              title={reward.title}
              body={t("readyUntil", { date: day(reward.endsOn) })}
              disabled={!online}
              onUse={() =>
                setChoice({
                  target: { rewardId: reward.rewardId },
                  title: reward.title,
                  points: null,
                  checkId: reward.checkId,
                  swapTitle: reward.swapTitle,
                })
              }
            />
          ))}
          {usable.map((reward) => (
            <RewardRow
              key={`${reward.programId}:${reward.rewardKey}`}
              title={reward.title}
              body={t("pointsCount", { n: reward.price })}
              disabled={!online}
              onUse={() =>
                setChoice({
                  target: { programId: reward.programId, rewardKey: reward.rewardKey },
                  title: reward.title,
                  points: reward.price,
                  checkId: reward.checkId,
                  swapTitle: swapFor(reward.programId, reward.rewardKey),
                })
              }
            />
          ))}
        </LoyaltySection>
      ) : null}

      {notNow.length > 0 ? (
        <LoyaltySection>
          {notNow.map((reward) => (
            <RewardRow
              key={"rewardId" in reward ? reward.rewardId : `${reward.programId}:${reward.rewardKey}`}
              title={reward.title}
              body={[
                "price" in reward ? t("pointsCount", { n: reward.price }) : null,
                why(reward),
                "endsOn" in reward && reward.nextOn ? t("goodUntil", { date: day(reward.endsOn) }) : null,
              ]
                .filter(Boolean)
                .join("\n")}
            />
          ))}
        </LoyaltySection>
      ) : null}

      {!stopped && later.length > 0 ? (
        <LoyaltySection title={t("moreRewards")}>
          {later.map((reward) => (
            <RewardRow
              key={`${reward.programId}:${reward.rewardKey}`}
              title={reward.title}
              // How many more depends on whether the ones on hold are used.
              body={
                onHold === null
                  ? `${t("pointsCount", { n: reward.price })}. ${t("pointsToGo", { n: reward.shortBy })}`
                  : t("pointsCount", { n: reward.price })
              }
            />
          ))}
        </LoyaltySection>
      ) : null}

      <LoyaltySection title={t("history")}>
        {card.visits.length === 0 ? (
          <RewardRow title={t("historyEmpty")} plain />
        ) : (
          visits.map((visit, index) => (
            <VisitRow
              key={`${visit.on}:${index}`}
              title={
                visit.how === "head_start"
                  ? t("headStart")
                  : visit.how === "hand"
                    ? t("addedByHost")
                    : visit.title
              }
              when={day(visit.on)}
              points={visit.points !== 0 ? t("pointsAdded", { n: visit.points }) : null}
            />
          ))
        )}
        {!allVisits && card.visits.length > FIRST_VISITS ? (
          <LoyaltyLinkRow title={t("showAll")} onPress={() => setAllVisits(true)} />
        ) : null}
      </LoyaltySection>

      {quiet !== null && !stopped ? (
        <Text style={[styles.quiet, { color: c.textSoft }]}>
          {t(quiet.key, { date: day(quiet.on) })}
        </Text>
      ) : null}

      {past.length > 0 ? (
        <LoyaltySection title={t("usedRewards")}>
          {past.map((reward) => (
            <RewardRow
              key={reward.rewardId}
              title={reward.title}
              body={
                reward.state === "used"
                  ? t("usedOn", { date: day(reward.usedOn ?? reward.endsOn) })
                  : t("endedOn", { date: day(reward.endsOn) })
              }
              action={
                reward.canSayMissing && online && told !== reward.rewardId
                  ? {
                      label: t("notGiven"),
                      onPress: () => {
                        tappedAt.current = reward.rewardId;
                        setNotGiven(reward);
                      },
                    }
                  : undefined
              }
              note={told === reward.rewardId ? thanks : undefined}
            />
          ))}
        </LoyaltySection>
      ) : null}

      {open.length > 0 ? (
        <LoyaltySection>
          {open.map((program) => (
            <LoyaltyLinkRow
              key={program.programId}
              title={t(program.kind === "visits" ? "visitsDeal" : "pointsDeal")}
              onPress={() =>
                router.push(
                  `/loyalty/${encodeURIComponent(card.cardId)}/deal?program=${encodeURIComponent(program.programId)}` as never,
                )
              }
              testID={`loyalty-deal-${program.kind}`}
            />
          ))}
          {!card.hostLeft && online ? (
            <LoyaltyLinkRow
              title={t("missingTitle")}
              onPress={() => setAsking(true)}
              testID="loyalty-missing-stamp"
            />
          ) : null}
        </LoyaltySection>
      ) : null}

      {card.requests.length > 0 ? (
        <View accessibilityLiveRegion="polite" style={styles.asks}>
          {card.requests.map((ask) => (
            <LoyaltyNote
              key={ask.requestId}
              body={t(
                ask.answer === null
                  ? "askWaiting"
                  : ask.answer === "added"
                    ? "askAdded"
                    : ask.endedByClosing
                      ? "askEnded"
                      : "askNotFound",
                { date: day(ask.visitOn) },
              )}
            />
          ))}
        </View>
      ) : null}

      <UseRewardSheet
        cardId={card.cardId}
        choice={choice}
        onClose={() => setChoice(null)}
        userId={userId}
      />
      <NotGivenSheet
        cardId={card.cardId}
        onClose={(sent) => {
          setNotGiven(null);
          if (sent) setTold(tappedAt.current);
        }}
        reward={notGiven}
        userId={userId}
      />
      <MissingStampSheet
        card={card}
        onClose={() => setAsking(false)}
        userId={userId}
        visible={asking}
      />
    </>
  );
}

function EndingNote({
  card,
  ended,
  onNotGiven,
}: {
  card: LoyaltyGuestCard;
  ended: { reward: HeldReward; ending: HoldEnding };
  onNotGiven: () => void;
}): React.ReactElement {
  const { t } = useLoyaltyWords();
  const now = card.rewards.find((reward) => reward.rewardId === ended.reward.rewardId);
  const words = { reward: ended.reward.title };
  if (ended.ending === "given") {
    return (
      <View testID="loyalty-given">
        <LoyaltyNote live title={t("givenTitle")} body={t("givenBody", words)} />
        {now?.canSayMissing ? (
          <LoyaltyButton quiet label={t("notGiven")} onPress={onNotGiven} style={styles.under} />
        ) : null}
      </View>
    );
  }
  if (ended.ending === "points_taken_back") {
    const program = card.programs.find((one) => one.programId === ended.reward.programId);
    return <LoyaltyNote live body={t("pointsTakenBack", { have: Math.max(0, program?.have ?? 0) })} />;
  }
  return (
    <LoyaltyNote
      live
      title={t(ended.ending === "ran_out" ? "ranOutTitle" : "refusedTitle")}
      body={t(now?.state === "expired" ? "endedMeanwhile" : "backOnCard", words)}
    />
  );
}

/** What's ending or changing, each with its day. */
function Dates({
  card,
  day,
}: {
  card: LoyaltyGuestCard;
  day: (ymd: string) => string;
}): React.ReactElement | null {
  const { t, say } = useLoyaltyWords();
  if (card.hostLeft) return null;
  const year = new Date(card.now).getFullYear();
  const several = card.programs.length > 1;
  const notes: { key: string; title?: string; body: string[] }[] = [];
  for (const program of card.programs) {
    const name = several ? t(program.kind) : undefined;
    const lines: string[] = [];
    const earning = earningEndWords(program, card.now);
    if (earning !== null) lines.push(say(earning, year));
    const useBy = lastUseDay(card, program);
    if (useBy !== null) lines.push(t("useBy", { date: day(useBy) }));
    if (program.change !== null) lines.push(t("changeSoon", { date: day(program.change.startsOn) }));
    if (lines.length > 0) {
      notes.push({ key: program.programId, title: name, body: lines });
    }
  }
  if (notes.length === 0) return null;
  return (
    <View style={styles.dates}>
      {notes.map(({ key, title, body }) => (
        <LoyaltyNote key={key} title={title} body={body} />
      ))}
    </View>
  );
}

/** What a reward's words keep beside its button. */
const REWARD_WORDS = 130;
/** The page's margins, the box's border, the row's padding. */
const AROUND_REWARD = 70;
/** The gap before the button, and the button's own padding. */
const AROUND_USE = 50;

function RewardRow({
  title,
  body,
  plain = false,
  disabled = false,
  onUse,
  action,
  note,
}: {
  title: string;
  body?: string;
  plain?: boolean;
  disabled?: boolean;
  onUse?: () => void;
  action?: { label: string; onPress: () => void };
  /** Under the row, across its whole width. */
  note?: React.ReactNode;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const { t } = useLoyaltyWords();
  // A name longer than its share gets the whole line, and the button goes under it.
  const { width, fontScale } = useWindowDimensions();
  const long = widestWordEm(title) * styles.title.fontSize * fontScale > REWARD_WORDS;
  // A button that leaves the words too little goes under them.
  const line = width - AROUND_REWARD;
  const beside = line - (onUse ? AROUND_USE + wordWidth(t("use")) * 16 * fontScale : 0);
  const room = long || fontScale > ROW_STACKS_ABOVE || beside < REWARD_WORDS ? line : beside;
  return (
    <WordRow style={styles.reward} stacked={long}>
      <View accessible={action === undefined} style={styles.rewardWords}>
        <Text style={plain ? [styles.body, { color: c.textSoft }] : [styles.title, { color: c.text }]} room={room}>
          {title}
        </Text>
        {body ? <Text style={[styles.body, { color: c.textSoft }]} room={room}>{body}</Text> : null}
        {action ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${action.label}. ${title}`}
            hitSlop={8}
            onPress={action.onPress}
            style={({ pressed }) => [styles.link, pressed && styles.pressed]}
          >
            <Text style={[styles.linkText, { color: c.accentText }]}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
      {onUse ? (
        <LoyaltyButton
          disabled={disabled}
          label={t("use")}
          onPress={onUse}
          spoken={t("useSpoken", { reward: title })}
        />
      ) : null}
      {note ? <View style={styles.rowNote}>{note}</View> : null}
    </WordRow>
  );
}

function VisitRow({
  title,
  when,
  points,
}: {
  title: string;
  when: string;
  points: string | null;
}): React.ReactElement {
  const c = useLoyaltyColors();
  return (
    <WordRow
      accessible
      accessibilityLabel={[title, when, points].filter(Boolean).join(". ")}
      style={styles.visit}
    >
      <Text style={[styles.title, { color: c.text }]}>{title}</Text>
      <Text style={[styles.body, { color: c.textSoft }]}>
        {points === null ? when : `${when} · ${points}`}
      </Text>
    </WordRow>
  );
}

const styles = StyleSheet.create({
  under: { marginBottom: 12 },
  dates: { marginTop: 14 },
  asks: { marginTop: 14 },
  quiet: { fontSize: 14, lineHeight: 20, marginHorizontal: 4, marginTop: 10 },
  reward: {
    alignItems: "center",
    columnGap: 14,
    flexDirection: "row",
    flexWrap: "wrap",
    minHeight: 60,
    paddingHorizontal: 16,
    paddingVertical: 13,
    rowGap: 10,
  },
  // Wide enough to read: a long button in another language drops underneath.
  // Not allowed to shrink: a phone would then squeeze the words before it wraps the row.
  rewardWords: { flexGrow: 1, flexBasis: REWARD_WORDS, maxWidth: "100%" },
  rowNote: { marginBottom: -12, width: "100%" },
  title: { flexShrink: 1, fontSize: 16, fontWeight: "600", lineHeight: 22 },
  body: { flexShrink: 1, fontSize: 15, lineHeight: 21 },
  link: { alignSelf: "flex-start", justifyContent: "center", minHeight: 36 },
  linkText: { fontSize: 15, fontWeight: "700", lineHeight: 21 },
  visit: {
    alignItems: "center",
    columnGap: 14,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  pressed: { opacity: 0.72 },
});
