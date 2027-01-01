/** #5022 — the brand's loyalty card, from the host's side. */
import React, { useEffect, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { LoyaltyHostCard, LoyaltyProgramKind } from "@mingla/loyalty-contract";

import { useResponsiveLayout } from "../../../hooks/useResponsiveLayout";
import { latestOf, useLoyaltyHostCard } from "../../../hooks/useLoyaltyHost";
import { programMoney } from "../../../utils/creatorProgramFormat";
import {
  ListGroup,
  ProgramButton,
  ProgramColumns,
  ProgramLoading,
  ProgramScreen,
  SectionLabel,
} from "../../programs/ProgramKit";
import { Button } from "../../ui/Button";
import { OverThirtyNote, OverThirtySheet } from "../LoyaltyGiveBack";
import { LoyaltyStageSheet } from "../LoyaltyStageSheet";
import { CardFace, LoyaltySheet, Note, Problem, PROGRAM_ICON, Row, StatGrid } from "../LoyaltyPieces";
import { loyaltyHref, oneParam } from "../loyaltyRoutes";
import { count, kindName, kindsToAdd, localToday, loyaltyDay, PAUSED_CARD, people, programLine, stageTag } from "../loyaltyWords";
import { useHeadStartWatch } from "../useHeadStartWatch";

/** On a button that has been pressed, until its answer is in. */
const CHECKING = "Checking now";
const OUT_OF_DATE = "This might be out of date. Check your connection.";

const ADD_WORDS: Record<LoyaltyProgramKind, string> = {
  visits: "A stamp each day they turn up",
  points: "For money spent",
};

export default function LoyaltyCardScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const brandId = oneParam(params.id);
  const router = useRouter();
  const query = useLoyaltyHostCard(brandId);
  const { refetch } = query;
  const [adding, setAdding] = useState(false);
  const [headStart, setHeadStart] = useState(false);
  const [why, setWhy] = useState(false);
  const [pulled, setPulled] = useState(false);
  /** A pull that failed is told at the top, where the host pulled. */
  const [pullFailed, setPullFailed] = useState(false);

  const card = latestOf(query);
  const giving = card?.headStart != null && !card.headStart.done;
  // While a head start is being given, the count moves on its own, for a while.
  const watch = useHeadStartWatch(giving && !query.isError ? (card?.headStart?.askedAt ?? null) : null, refetch);
  // Only a pull shows the spinner: the looks above are quiet.
  const pull = (): void => {
    setPulled(true);
    void refetch()
      .then((answer) => setPullFailed(answer.isError))
      .finally(() => setPulled(false));
  };
  const failed = card !== undefined && card !== null && query.isError;
  useEffect(() => {
    if (!failed) setPullFailed(false);
    // iPhones have no live regions; Android and the web read the note itself.
    else if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(OUT_OF_DATE);
  }, [failed]);

  const go = (path: string): void => router.push(path as never);
  const toAdd = card ? kindsToAdd(card) : [];
  const live = card?.programs.find((program) => program.stage === "live") ?? null;

  return (
    <ProgramScreen
      title="Loyalty"
      fallback="/(tabs)/marketing"
      desktopWidth="detail"
      refreshing={pulled}
      onRefresh={pull}
      testID="loyalty-card-screen"
      footer={
        card && toAdd.length > 0 && card.programs.length > 0 ? (
          <Button
            wrapLabel
            label="Add a program"
            leadingIcon="plus"
            size="lg"
            fullWidth
            onPress={() => setAdding(true)}
            testID="loyalty-add"
          />
        ) : undefined
      }
      overlay={
        card && brandId ? (
          <>
            <LoyaltySheet
              visible={adding}
              onClose={() => setAdding(false)}
              title="Add a program"
              testID="loyalty-add-sheet"
              footer={<Button wrapLabel label="Not now" variant="secondary" size="lg" fullWidth onPress={() => setAdding(false)} />}
            >
              <WaysToEarn
                card={card}
                onAdd={(kind) => {
                  setAdding(false);
                  go(loyaltyHref.add(brandId, kind));
                }}
              />
            </LoyaltySheet>
            <LoyaltyStageSheet
              brandId={brandId}
              card={card}
              program={headStart ? live : null}
              action="head_start"
              onClose={() => setHeadStart(false)}
            />
            <OverThirtySheet card={card} open={why} onClose={() => setWhy(false)} />
          </>
        ) : undefined
      }
    >
      {!card ? (
        query.isError ? (
          <Problem error={query.error} retry={() => void refetch()} />
        ) : (
          <ProgramLoading label="Loading your loyalty card" />
        )
      ) : (
        <CardBody
          card={card}
          failed={failed}
          failedAtTop={pullFailed || !giving}
          retry={watch.retry}
          retrying={watch.checking === "retry"}
          onAdd={(kind) => go(loyaltyHref.add(card.brandId, kind))}
          go={go}
          onHeadStart={live ? () => setHeadStart(true) : null}
          onWhy={() => setWhy(true)}
          onCheckAgain={watch.stopped || watch.checking === "again" ? watch.checkAgain : null}
          checking={watch.checking === "again"}
        />
      )}
    </ProgramScreen>
  );
}

function CardBody({
  card,
  failed,
  failedAtTop,
  retry,
  retrying,
  onAdd,
  go,
  onHeadStart,
  onWhy,
  onCheckAgain,
  checking,
}: {
  card: LoyaltyHostCard;
  failed: boolean;
  /** Else it is told beside the head start, where the host is watching. */
  failedAtTop: boolean;
  retry: () => void;
  retrying: boolean;
  onAdd: (kind: LoyaltyProgramKind) => void;
  go: (path: string) => void;
  onHeadStart: (() => void) | null;
  onWhy: () => void;
  onCheckAgain: (() => void) | null;
  checking: boolean;
}): React.ReactElement {
  const { isWideDesktop } = useResponsiveLayout();
  const today = localToday();
  const empty = card.programs.length === 0;
  const toDo = (
    <ToDo
      card={card}
      go={go}
      today={today}
      onHeadStart={onHeadStart}
      // A check that failed is told once.
      onCheckAgain={failed && failedAtTop ? null : onCheckAgain}
      checking={checking}
      failed={failed && !failedAtTop}
      retry={retry}
      retrying={retrying}
    />
  );
  const regulars = !empty ? (
    <ListGroup>
      <Row
        icon="users"
        title="Regulars"
        detail={card.people === 0 ? "Nobody’s collecting yet" : people(card.people)}
        onPress={() => go(loyaltyHref.regulars(card.brandId))}
        testID="loyalty-regulars"
      />
    </ListGroup>
  ) : null;

  const main = (
    <>
      {failed && failedAtTop ? (
        <Note tone="warn" action={<ProgramButton wrapLabel label={retrying ? CHECKING : "Try again"} disabled={retrying} onPress={retry} />}>
          {OUT_OF_DATE}
        </Note>
      ) : null}
      {/* A paused card is the bigger news: with it, what they've earned can't be used either. */}
      {card.paused ? (
        <Note testID="loyalty-paused-note">{PAUSED_CARD}</Note>
      ) : !card.on ? (
        <Note testID="loyalty-off-note">
          Loyalty is switched off for this brand. Guests can still use what they’ve earned.
        </Note>
      ) : null}
      <CardFace card={card} />
      {!isWideDesktop ? toDo : null}
      {empty ? (
        card.can.edit && card.on ? (
          <>
            <SectionLabel>Start with one</SectionLabel>
            <WaysToEarn card={card} onAdd={onAdd} />
          </>
        ) : (
          <Note>There’s no program on this card yet. An owner or admin can add one.</Note>
        )
      ) : (
        <>
          <StatGrid
            items={[
              { value: card.people.toLocaleString("en-US"), label: card.people === 1 ? "person collecting" : "people collecting" },
              { value: card.rewardsGiven.toLocaleString("en-US"), label: card.rewardsGiven === 1 ? "reward given" : "rewards given" },
              { value: card.rewardsOwed.toLocaleString("en-US"), label: card.rewardsOwed === 1 ? "reward you owe" : "rewards you owe" },
              { value: programMoney(card.owedWorthMinor, card.currency), label: card.rewardsOwed === 1 ? "what it’s worth" : "what they’re worth" },
            ]}
          />
          <OverThirtyNote card={card} onOpen={onWhy} />
          <SectionLabel>On this card</SectionLabel>
          <ListGroup>
            {card.programs.map((program) => (
              <Row
                key={program.programId}
                icon={PROGRAM_ICON[program.kind]}
                title={kindName(program.kind)}
                detail={programLine(program)}
                tag={stageTag(program.stage, card.paused)}
                onPress={() => go(loyaltyHref.program(card.brandId, program.programId))}
                testID={`loyalty-program-${program.kind}-${program.stage}`}
              />
            ))}
          </ListGroup>
          {!isWideDesktop ? regulars : null}
          {!card.can.edit ? (
            <Note testID="loyalty-read-only">
              {card.can.fix
                ? "You can fix stamps and answer guests. Owners and admins change the programs."
                : "You can look, but only owners and admins change the programs."}
            </Note>
          ) : null}
        </>
      )}
    </>
  );
  if (!isWideDesktop || empty) return main;
  return (
    <ProgramColumns
      primary={main}
      support={
        <>
          {toDo}
          {regulars}
        </>
      }
    />
  );
}

function ToDo({
  card,
  go,
  today,
  onHeadStart,
  onCheckAgain,
  checking,
  failed,
  retry,
  retrying,
}: {
  card: LoyaltyHostCard;
  go: (path: string) => void;
  today: string;
  onHeadStart: (() => void) | null;
  /** Set once this page has stopped looking on its own. */
  onCheckAgain: (() => void) | null;
  checking: boolean;
  failed: boolean;
  retry: () => void;
  retrying: boolean;
}): React.ReactElement | null {
  const giving = card.headStart !== null && card.headStart !== undefined && !card.headStart.done ? card.headStart : null;
  const rows = [
    giving ? (
      <Row
        key="giving"
        icon="gift"
        title="Giving the head start"
        detail={`${giving.given.toLocaleString("en-US")} of ${giving.people.toLocaleString("en-US")} so far. You can leave this page.`}
        testID="loyalty-head-start-progress"
      />
    ) : null,
    !giving && card.can.edit && card.headStartPeople > 0 && onHeadStart ? (
      <Row
        key="head"
        icon="gift"
        title={`Give ${count(card.headStartPeople, "past guest", "past guests")} a head start`}
        detail="One visit for people who came in the last 6 months"
        onPress={onHeadStart}
        testID="loyalty-head-start"
      />
    ) : null,
    ...(card.can.fix
      ? card.whoCame.map((event) => (
          <Row
            key={event.eventId}
            icon="check"
            title={`Who came to ${event.title}?`}
            detail={`${loyaltyDay(event.on, today)}: ${people(event.waiting)} not checked in. Tick who came within 7 days and their stamps land.`}
            onPress={() => go(loyaltyHref.came(card.brandId, event.eventId))}
            testID="loyalty-who-came"
          />
        ))
      : []),
    card.can.fix && card.openRequests > 0 ? (
      <Row
        key="ask"
        icon="chat"
        title={`${count(card.openRequests, "guest says", "guests say")} a stamp is missing`}
        detail="Have a look and answer"
        onPress={() => go(loyaltyHref.requests(card.brandId))}
        testID="loyalty-requests"
      />
    ) : null,
  ].filter((row): row is React.ReactElement => row !== null);
  if (rows.length === 0) return null;
  return (
    <>
      <SectionLabel>To do</SectionLabel>
      <ListGroup>{rows}</ListGroup>
      {/* One note, whose words change where it stands: nothing moves, and focus stays. */}
      {giving && (failed || onCheckAgain) ? (
        <Note
          tone="warn"
          testID={failed ? "loyalty-head-start-failed" : "loyalty-head-start-stopped"}
          action={
            <ProgramButton
              wrapLabel
              label={checking || retrying ? CHECKING : failed ? "Try again" : "Check again"}
              disabled={checking || retrying}
              onPress={failed ? retry : (onCheckAgain ?? retry)}
              testID="loyalty-head-start-check"
            />
          }
        >
          {failed
            ? OUT_OF_DATE
            : checking
              ? "The head start is still being given."
              : "The head start is still being given. This page has stopped checking on its own."}
        </Note>
      ) : null}
    </>
  );
}

function WaysToEarn({
  card,
  onAdd,
}: {
  card: LoyaltyHostCard;
  onAdd: (kind: LoyaltyProgramKind) => void;
}): React.ReactElement {
  const open = kindsToAdd(card);
  return (
    <>
      <ListGroup>
        {(["visits", "points"] as const).map((kind) => (
          <Row
            key={kind}
            icon={PROGRAM_ICON[kind]}
            title={kindName(kind)}
            detail={ADD_WORDS[kind]}
            tag={open.includes(kind) ? undefined : { label: "On your card", tone: "done" }}
            onPress={open.includes(kind) ? () => onAdd(kind) : undefined}
            testID={`loyalty-add-${kind}`}
          />
        ))}
      </ListGroup>
      {card.programs.length > 0 ? <Note>Adding one never changes what people are already collecting.</Note> : null}
    </>
  );
}
