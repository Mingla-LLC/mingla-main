/** #5022 — one regular: their card, their visits here, and fixing a visit by hand. */
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import type { LoyaltyPersonDetail, LoyaltyRewardState } from "@mingla/loyalty-contract";

import { color, radius, space, type } from "../../../constants/designSystem";
import { latestOf, useChangeLoyaltyVisit, useLoyaltyHostCard, useLoyaltyPerson } from "../../../hooks/useLoyaltyHost";
import { canTryAgain, isPaused, loyaltyProblemWords } from "../../../services/loyaltyHostService";
import {
  Card,
  FieldError,
  ListGroup,
  ProgramLoading,
  ProgramScreen,
  SectionLabel,
} from "../../programs/ProgramKit";
import { useRefreshOnFocus } from "../../programs/useScreenLifecycle";
import { Avatar } from "../../ui/Avatar";
import { Button } from "../../ui/Button";
import { DateField } from "../../ui/DateField";
import { wholeEnding } from "../../ui/Words";
import { WordsField } from "../LoyaltyFields";
import { LoyaltySheet, loyaltyText, Note, Problem, Row, sayDone, usePull } from "../LoyaltyPieces";
import { loyaltyHref, oneParam } from "../loyaltyRoutes";
import {
  count,
  howWords,
  kindName,
  localToday,
  loyaltyDay,
  loyaltyMonth,
  personProgramLine,
} from "../loyaltyWords";

const REWARD_STATE: Record<LoyaltyRewardState, string> = {
  ready: "Ready to use",
  held: "Using it now",
  used: "Given",
  expired: "Ended",
  taken_back: "Taken back",
  released: "Not used",
};

/**
 * A reward they still have. "Ready" only when a tap on Use would work now; if not, its own reason.
 * `otherwise` is for a server that doesn't say per reward.
 */
function waitingWords(reward: LoyaltyPersonDetail["rewards"][number], today: string, otherwise: string): string {
  const goodUntil = `Good until ${loyaltyDay(reward.endsOn, today)}`;
  if (reward.canUse === undefined) return `${otherwise} ${loyaltyDay(reward.endsOn, today)}`;
  if (reward.canUse) return `Ready until ${loyaltyDay(reward.endsOn, today)}`;
  switch (reward.reason) {
    case "clock_stopped":
      return "Rewards are paused right now. Their card is safe.";
    case "already_held":
      return `They’re using another reward right now. ${goodUntil}`;
    case "blackout":
      // With no day left to use it on, its last day would promise one.
      return reward.nextOn
        ? `They can use it from ${loyaltyDay(reward.nextOn, today)}. ${goodUntil}`
        : "It can’t be used today. It’s one of the days off.";
    default:
      return `Can’t be used right now. ${goodUntil}`;
  }
}

export default function LoyaltyPersonScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ id: string | string[]; holderId: string | string[] }>();
  const brandId = oneParam(params.id);
  const holderId = oneParam(params.holderId);
  const query = useLoyaltyPerson(brandId, holderId);
  const card = latestOf(useLoyaltyHostCard(brandId));
  const [fixing, setFixing] = useState<{ action: "add" | "remove"; on: string } | null>(null);
  useRefreshOnFocus(query.refetch);
  const pull = usePull(query.refetch);
  const person = latestOf(query);
  // While the host is paused every change to a visit is refused, so none is offered.
  const paused = card?.paused === true || person?.rewards.some((reward) => reward.reason === "clock_stopped") === true;
  const mayFix = card?.can.fix === true;
  const canFix = mayFix && !paused;

  return (
    <ProgramScreen
      title="Regular"
      fallback={brandId ? loyaltyHref.regulars(brandId) : "/(tabs)/marketing"}
      {...pull}
      testID="loyalty-person-screen"
      footer={
        person && canFix ? (
          <Button
            wrapLabel
            label="Add a visit"
            leadingIcon="plus"
            size="lg"
            fullWidth
            onPress={() => setFixing({ action: "add", on: "" })}
            testID="loyalty-visit-add"
          />
        ) : undefined
      }
      overlay={
        person && canFix && brandId && holderId ? (
          <VisitSheet brandId={brandId} person={person} fixing={fixing} onClose={() => setFixing(null)} />
        ) : undefined
      }
    >
      {!person ? (
        query.isError ? (
          <Problem error={query.error} retry={() => void query.refetch()} />
        ) : (
          <ProgramLoading label="Loading this person" />
        )
      ) : (
        <PersonBody
          person={person}
          pausedForHost={mayFix && paused}
          onRemove={canFix ? (on) => setFixing({ action: "remove", on }) : null}
        />
      )}
    </ProgramScreen>
  );
}

function PersonBody({
  person,
  pausedForHost,
  onRemove,
}: {
  person: LoyaltyPersonDetail;
  /** Says why there's nothing to add or take off, to someone who usually could. */
  pausedForHost: boolean;
  onRemove: ((on: string) => void) | null;
}): React.ReactElement {
  const today = localToday();
  // An older server only counts what a tap on Use would take now, so nothing is called ready unless all are.
  const owned = person.rewards.filter((reward) => reward.state === "ready").length;
  const until =
    person.rewardsReady >= owned ? "Ready until" : person.rewardsReady === 0 ? "Can’t be used right now. Good until" : "Good until";
  return (
    <>
      <View style={styles.head}>
        <Avatar name={person.name} photo={person.photoUrl ?? undefined} size="hero" />
        <Text style={styles.name} accessibilityRole="header">
          {person.name}
        </Text>
        <Text style={[loyaltyText.soft, styles.middle]}>
          {`${count(person.visits, "visit", "visits")}${person.firstVisitOn ? ` · first came in ${loyaltyMonth(person.firstVisitOn, today)}` : ""}`}
        </Text>
      </View>
      {pausedForHost ? (
        <Note testID="loyalty-visits-paused">
          Your loyalty card is paused, so visits can’t be added or taken off right now. Everyone keeps what they have.
        </Note>
      ) : null}
      {person.programs.map((program) => (
        <Card key={program.programId}>
          <Text style={loyaltyText.strong}>{kindName(program.kind)}</Text>
          <Text style={loyaltyText.soft}>{wholeEnding(personProgramLine(program))}</Text>
          {program.kind === "visits" ? (
            <View style={styles.stamps} accessible accessibilityLabel={`${program.have} of ${program.need} stamps`}>
              {Array.from({ length: program.need }, (_, index) => (
                <View key={index} style={[styles.stamp, index < program.have ? styles.stampOn : null]}>
                  <Text style={[styles.stampText, index < program.have ? styles.stampTextOn : null]}>{index + 1}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Card>
      ))}
      {person.rewards.length > 0 ? (
        <>
          <SectionLabel>Rewards</SectionLabel>
          <ListGroup>
            {person.rewards.map((reward) => (
              <Row
                key={reward.rewardId}
                icon="gift"
                title={reward.title}
                detail={
                  reward.state === "used" && reward.usedOn
                    ? `Given ${loyaltyDay(reward.usedOn, today)}`
                    : reward.state === "ready"
                      ? waitingWords(reward, today, until)
                      : REWARD_STATE[reward.state]
                }
              />
            ))}
          </ListGroup>
        </>
      ) : null}
      <SectionLabel>Visits here</SectionLabel>
      {person.history.length === 0 ? (
        <Note>No visits yet.</Note>
      ) : (
        <ListGroup>
          {person.history.map((visit, index) => {
            const earned = [visit.stamp ? "1 stamp" : null, visit.points > 0 ? count(visit.points, "point", "points") : null]
              .filter(Boolean)
              .join(" and ");
            const by = visit.by ? `${howWords(visit.how)} by ${visit.by}` : howWords(visit.how);
            return (
              <Row
                key={`${visit.on}-${index}`}
                title={`${loyaltyDay(visit.on, today)} · ${visit.title}`}
                detail={`${by}${visit.reason ? ` · “${visit.reason}”` : ""}${earned ? ` · ${earned}` : " · nothing earned"}`}
                onPress={onRemove && earned && visit.how !== "head_start" ? () => onRemove(visit.on) : undefined}
                hint="Lets you take this visit off"
                testID={`loyalty-visit-${visit.on}`}
              />
            );
          })}
        </ListGroup>
      )}
    </>
  );
}

function VisitSheet({
  brandId,
  person,
  fixing,
  onClose,
}: {
  brandId: string;
  person: LoyaltyPersonDetail;
  fixing: { action: "add" | "remove"; on: string } | null;
  onClose: () => void;
}): React.ReactElement {
  const today = localToday();
  const change = useChangeLoyaltyVisit(brandId, person.holderId);
  const { reset } = change;
  const [action, setAction] = useState<"add" | "remove">("add");
  const [on, setOn] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!fixing) return;
    setAction(fixing.action);
    setOn(fixing.on);
    setReason("");
    setTried(false);
    reset();
  }, [fixing, reset]);
  const adding = action === "add";
  const send = (): void => {
    setTried(true);
    if (on === "" || reason.trim() === "") return;
    change.mutate(
      { action, on, reason: reason.trim().slice(0, 200) },
      {
        onSuccess: () => {
          sayDone(adding ? "Visit added." : "Visit taken off.");
          onClose();
        },
      },
    );
  };
  return (
    <LoyaltySheet
      visible={fixing !== null}
      onClose={onClose}
      title={adding ? "Add a visit" : "Take a visit off"}
      typing
      testID="loyalty-visit-sheet"
      footer={
        <>
          {/* Another day or reason can fix an add, but not while the host is paused. A visit that can't come off, can't. */}
          {(!adding || isPaused(change.error)) && change.error && !canTryAgain(change.error) ? null : (
            <Button
              wrapLabel
              label={adding ? "Add the visit" : "Take it off"}
              variant={adding ? "primary" : "destructive"}
              size="lg"
              fullWidth
              loading={change.isPending}
              disabled={change.isPending}
              onPress={send}
              testID="loyalty-visit-save"
            />
          )}
          <Button wrapLabel label="Go back" variant="secondary" size="lg" fullWidth disabled={change.isPending} onPress={onClose} />
        </>
      }
    >
      {change.error ? (
        <Note tone="stop" testID="loyalty-visit-problem">
          {loyaltyProblemWords(change.error)}
        </Note>
      ) : null}
      {adding ? (
        <View style={styles.field}>
          <DateField
            label="The day they came"
            value={on}
            max={today}
            placeholder="Choose a day"
            accessibilityLabel="The day they came"
            onChangeValue={setOn}
            hasError={tried && on === ""}
            testID="loyalty-visit-day"
          />
          <FieldError message={tried && on === "" ? "Choose the day they came." : null} />
        </View>
      ) : (
        <Text style={loyaltyText.body}>
          {wholeEnding(`${person.name}’s visit on ${on ? loyaltyDay(on, today) : ""} and what it earned come off their card.`)}
        </Text>
      )}
      <WordsField
        label="Why?"
        value={reason}
        onChange={setReason}
        placeholder={adding ? "Scanner was down" : "Checked in by mistake"}
        help="Your name and this reason stay with it."
        error={tried && reason.trim() === "" ? "Add a reason first." : null}
        testID="loyalty-visit-reason"
      />
    </LoyaltySheet>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: "center", gap: space[1], paddingVertical: space[3] },
  name: { ...type.h1, color: color.text1, textAlign: "center", paddingTop: space[2] },
  middle: { textAlign: "center" },
  field: { gap: space[1] },
  stamps: { flexDirection: "row", flexWrap: "wrap", gap: space[2], paddingTop: space[1] },
  stamp: {
    minWidth: 36,
    minHeight: 36,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: color.controlOutline,
    alignItems: "center",
    justifyContent: "center",
  },
  stampOn: { backgroundColor: color.accent, borderColor: color.accent, borderStyle: "solid" },
  stampText: { ...type.caption, color: color.text2 },
  stampTextOn: { color: color.onAccent },
});
