/** #5022 — running one program: the numbers, the deal, and what can be done with it. */
import React, { useState } from "react";
import { Text } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { LoyaltyHostCard, LoyaltyHostProgram, LoyaltyStageAction } from "@mingla/loyalty-contract";

import { useResponsiveLayout } from "../../../hooks/useResponsiveLayout";
import { latestOf, useLoyaltyHostCard } from "../../../hooks/useLoyaltyHost";
import { programMoney } from "../../../utils/creatorProgramFormat";
import {
  ListGroup,
  ProgramColumns,
  ProgramLoading,
  ProgramScreen,
  SectionLabel,
} from "../../programs/ProgramKit";
import { useRefreshOnFocus } from "../../programs/useScreenLifecycle";
import { Button } from "../../ui/Button";
import { wholeEnding } from "../../ui/Words";
import { OverThirtyNote, OverThirtySheet } from "../LoyaltyGiveBack";
import { loyaltyText, Note, Problem, Row, StatGrid, usePull } from "../LoyaltyPieces";
import { LoyaltyStageSheet } from "../LoyaltyStageSheet";
import { loyaltyHref, oneParam } from "../loyaltyRoutes";
import {
  count,
  countsLine,
  dealLine,
  kindName,
  localToday,
  loyaltyDay,
  people,
  percent,
  whyStopped,
} from "../loyaltyWords";

export default function LoyaltyProgramScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ id: string | string[]; programId: string | string[] }>();
  const brandId = oneParam(params.id);
  const programId = oneParam(params.programId);
  const router = useRouter();
  const query = useLoyaltyHostCard(brandId);
  const [sheet, setSheet] = useState<{ action: LoyaltyStageAction; open: boolean }>({ action: "stop", open: false });
  const [why, setWhy] = useState(false);
  useRefreshOnFocus(query.refetch);
  const pull = usePull(query.refetch);
  const card = latestOf(query);
  const program = card?.programs.find((row) => row.programId === programId) ?? null;
  const back = brandId ? loyaltyHref.card(brandId) : "/(tabs)/marketing";
  const ask = (action: LoyaltyStageAction): void => setSheet({ action, open: true });
  const edit = (): void => {
    if (card && program) router.push(loyaltyHref.edit(card.brandId, program.programId) as never);
  };

  return (
    <ProgramScreen
      title={program ? kindName(program.kind) : "Loyalty"}
      fallback={back}
      desktopWidth="detail"
      {...pull}
      testID="loyalty-program-screen"
      footer={
        card?.can.edit && program?.stage === "draft" && card.on ? (
          <Button wrapLabel label="Start it" size="lg" fullWidth onPress={() => ask("start")} testID="loyalty-start" />
        ) : undefined
      }
      overlay={
        card && brandId ? (
          <>
            <LoyaltyStageSheet
              brandId={brandId}
              card={card}
              program={sheet.open ? program : null}
              action={sheet.action}
              onClose={() => setSheet((now) => ({ ...now, open: false }))}
              onDone={(answer) => {
                if (answer.program === null) router.replace(back as never);
              }}
              onEdit={edit}
            />
            <OverThirtySheet card={card} open={why} onClose={() => setWhy(false)} />
          </>
        ) : undefined
      }
    >
      {!card ? (
        query.isError ? (
          <Problem error={query.error} retry={() => void query.refetch()} />
        ) : (
          <ProgramLoading label="Loading this program" />
        )
      ) : !program ? (
        <Note testID="loyalty-program-gone">This program isn’t on your card anymore.</Note>
      ) : (
        <ProgramBody
          card={card}
          program={program}
          ask={ask}
          edit={edit}
          onWhy={() => setWhy(true)}
        />
      )}
    </ProgramScreen>
  );
}

function ProgramBody({
  card,
  program,
  ask,
  edit,
  onWhy,
}: {
  card: LoyaltyHostCard;
  program: LoyaltyHostProgram;
  ask: (action: LoyaltyStageAction) => void;
  edit: () => void;
  onWhy: () => void;
}): React.ReactElement {
  const { isWideDesktop } = useResponsiveLayout();
  const today = localToday();
  const { deal, stage } = program;
  const can = card.can.edit;

  const numbers =
    stage === "draft" ? (
      <Note>Not started yet. Guests can’t see it until you start it.</Note>
    ) : (
      <>
        <StatGrid
          items={[
            { value: program.people.toLocaleString("en-US"), label: program.people === 1 ? "person collecting" : "people collecting" },
            { value: program.cameBackThisMonth.toLocaleString("en-US"), label: "came back this month" },
            { value: program.rewardsOwed.toLocaleString("en-US"), label: program.rewardsOwed === 1 ? "reward you owe" : "rewards you owe" },
            { value: programMoney(program.owedWorthMinor, card.currency), label: program.rewardsOwed === 1 ? "what it’s worth" : "what they’re worth" },
          ]}
        />
        {program.oneVisitAway > 0 && stage !== "closed" ? (
          <Text style={loyaltyText.strong}>
            {wholeEnding(
              `${people(program.oneVisitAway)} ${program.oneVisitAway === 1 ? "is" : "are"} one visit away`,
            )}
          </Text>
        ) : null}
      </>
    );

  const state =
    stage === "stopped" ? (
      <Note tone={program.stoppedBy === "host" ? "plain" : "warn"} testID="loyalty-stopped-note">
        {whyStopped(program.stoppedBy)}
      </Note>
    ) : stage === "closing" ? (
      <Note tone="warn" testID="loyalty-closing-note">
        {`Closing. ${program.lastEarnOn ? `Last day to earn ${program.lastEarnOn < today ? "was" : "is"} ${loyaltyDay(program.lastEarnOn, today)}` : ""}${program.lastUseOn ? `, and last day to use a reward is ${loyaltyDay(program.lastUseOn, today)}` : ""}.`}
      </Note>
    ) : stage === "closed" ? (
      <Note>{`Closed${program.lastUseOn ? `. The last day to use a reward was ${loyaltyDay(program.lastUseOn, today)}` : ""}.`}</Note>
    ) : null;

  const terms = (
    <>
      <SectionLabel>{stage === "draft" ? "What guests will get" : stage === "live" ? "What new people get" : "The deal"}</SectionLabel>
      <ListGroup>
        {deal.rewards.map((reward) => (
          <Row
            key={reward.key}
            icon="gift"
            title={reward.title}
            detail={
              reward.checkId
                ? `Check their age. Under age: ${reward.swapTitle ?? "something else"}`
                : `Worth ${programMoney(reward.worthMinor, card.currency)}`
            }
            value={
              deal.kind === "visits"
                ? count(deal.visitsNeeded ?? 0, "visit", "visits")
                : count(Number(reward.price), "point", "points")
            }
          />
        ))}
        <Row title="What counts" value={countsLine(deal.counts)} />
        <Row title="Rewards last" value={count(deal.rewardDays, "day", "days")} />
        <Row
          title="Days off"
          value={deal.blackoutDays.length === 0 ? "None" : count(deal.blackoutDays.length, "day", "days")}
          detail={
            deal.blackoutDays.length === 0
              ? null
              : `${deal.blackoutDays.slice(0, 3).map((day) => loyaltyDay(day, today)).join(", ")}${deal.blackoutDays.length > 3 ? ` and ${deal.blackoutDays.length - 3} more` : ""}`
          }
        />
        {deal.freeVisitPoints !== null ? (
          <Row title="A free visit earns" value={count(deal.freeVisitPoints, "point", "points")} />
        ) : null}
        {program.backBps > 0 && stage !== "closed" ? (
          <Row
            title="Gives back"
            value={`About ${percent(program.backBps)}`}
            detail={stage === "draft" ? null : "Counts the best deal any guest still has"}
          />
        ) : null}
      </ListGroup>
      {stage !== "closed" ? <OverThirtyNote card={card} onOpen={onWhy} /> : null}
      {program.change ? (
        <Note tone="warn" testID="loyalty-change-note">
          {`From ${loyaltyDay(program.change.startsOn, today)}: ${dealLine(program.change.deal)}. Until then everyone keeps today’s deal.`}
        </Note>
      ) : null}
    </>
  );

  const closingCanStop = stage === "closing" && program.lastEarnOn !== null && program.lastEarnOn >= today;
  const actions = can ? (
    <>
      <SectionLabel>Change it</SectionLabel>
      <ListGroup>
        {card.on && (stage === "draft" || stage === "live" || stage === "stopped") ? (
          <Row icon="edit" title="Edit" onPress={edit} testID="loyalty-edit" />
        ) : null}
        {stage === "live" ? (
          <Row icon="pause" title="Stop new people" onPress={() => ask("stop")} testID="loyalty-stop" />
        ) : null}
        {card.on && stage === "stopped" && program.stoppedBy === "host" ? (
          <Row icon="play" title="Take new people again" onPress={() => ask("resume")} testID="loyalty-resume" />
        ) : null}
        {card.on && closingCanStop ? (
          <Row icon="refund" title="Keep it going" onPress={() => ask("cancel_close")} testID="loyalty-keep" />
        ) : null}
        {stage === "live" || stage === "stopped" ? (
          <Row icon="close" title="Close this program" danger onPress={() => ask("close")} testID="loyalty-close" />
        ) : null}
        {program.canDelete ? (
          <Row icon="trash" title="Delete" danger onPress={() => ask("delete")} testID="loyalty-delete" />
        ) : null}
      </ListGroup>
      {!program.canDelete && (stage === "live" || stage === "stopped") ? (
        <Note testID="loyalty-no-delete">
          {`There’s no delete. ${people(program.people)} ${program.people === 1 ? "is" : "are"} collecting.`}
        </Note>
      ) : null}
    </>
  ) : (
    <Note testID="loyalty-read-only">You can look, but only owners and admins change the programs.</Note>
  );

  // Nothing left to do on a closed program that people held.
  const support = stage === "closed" && !program.canDelete ? null : actions;
  if (isWideDesktop && support) {
    return (
      <ProgramColumns
        primary={
          <>
            {state}
            {numbers}
            {terms}
          </>
        }
        support={support}
      />
    );
  }
  return (
    <>
      {state}
      {numbers}
      {support && stage !== "draft" ? support : null}
      {terms}
      {support && stage === "draft" ? support : null}
    </>
  );
}
