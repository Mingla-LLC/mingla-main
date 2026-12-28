/**
 * #5022 — start, head start, stop, start again, close, keep going, delete. Each
 * says what it does to the people collecting, from the server, before it's done.
 */
import React, { useEffect, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { LoyaltyHostCard, LoyaltyHostProgram, LoyaltyStageAction, LoyaltyStaged } from "@mingla/loyalty-contract";

import { color, space, type } from "../../constants/designSystem";
import { useLoyaltyStagePreview, useStageLoyaltyProgram } from "../../hooks/useLoyaltyHost";
import { canTryAgain, LoyaltyRefusedError, loyaltyProblemWords } from "../../services/loyaltyHostService";
import { programMoney } from "../../utils/creatorProgramFormat";
import { ListGroup, ProgramButton, ProgramLoading, SectionLabel } from "../programs/ProgramKit";
import { Button } from "../ui/Button";
import { wholeEnding } from "../ui/Words";
import { LoyaltySheet, loyaltyText, Note, Row, sayDone } from "./LoyaltyPieces";
import { count, kindName, localToday, loyaltyDay, people, stageRefusal } from "./loyaltyWords";

type Preview = LoyaltyStaged["preview"];

interface StageWords {
  title: (name: string) => string;
  confirm: string;
  cancel: string;
  done: (name: string, preview: Preview) => string;
}

export const STAGE_WORDS: Record<LoyaltyStageAction, StageWords> = {
  start: {
    title: (name) => `Start ${name}`,
    confirm: "Start it",
    cancel: "Not yet",
    done: (name) => `${name} is live.`,
  },
  head_start: {
    title: () => "Give past guests a head start",
    confirm: "Give the head start",
    cancel: "Not now",
    done: () => "On its way. It takes a few minutes for everyone.",
  },
  stop: {
    title: () => "Stop new people",
    confirm: "Stop new people",
    cancel: "Go back",
    done: (name) => `${name} isn’t taking new people.`,
  },
  resume: {
    title: () => "Take new people again",
    confirm: "Take new people",
    cancel: "Go back",
    done: (name) => `${name} is taking new people again.`,
  },
  close: {
    title: (name) => `Close ${name}`,
    confirm: "Close and tell them",
    cancel: "Keep it going",
    done: (name) => `${name} is closing.`,
  },
  cancel_close: {
    title: (name) => `Keep ${name} going`,
    confirm: "Keep it going",
    cancel: "Go back",
    done: (name) => `${name} is carrying on.`,
  },
  delete: {
    title: (name) => `Delete ${name}`,
    confirm: "Delete it",
    cancel: "Go back",
    done: (name) => `${name} is deleted.`,
  },
};

/** What happens to people, in sentences. Closing has its own layout below. */
export function stageLines(action: LoyaltyStageAction, preview: Preview): string[] {
  switch (action) {
    case "start":
      return [
        "Guests collect from now on, each time they’re checked in.",
        "Once people are collecting it can’t be deleted, only closed.",
        ...(preview.headStartPeople > 0
          ? [
              `${count(preview.headStartPeople, "person", "people")} came in the last 6 months. After it starts, you can give each of them a head start of one visit.`,
            ]
          : []),
      ];
    case "head_start":
      return [
        `${count(preview.headStartPeople, "person who came", "people who came")} in the last 6 months will get one visit on their card.`,
        "Each person can only get this once, ever.",
      ];
    case "stop":
      return [
        preview.people > 0
          ? `${preview.people === 1 ? "The 1 person" : `All ${people(preview.people)}`} already collecting ${preview.people === 1 ? "carries" : "carry"} on as before.`
          : "Nobody is collecting yet.",
        "Nobody new can join until you take new people again.",
      ];
    case "resume":
      return ["New guests can join again from their next check-in.", "People already collecting won’t notice a change."];
    case "cancel_close":
      return [
        `${preview.people === 1 ? "The 1 person" : `All ${people(preview.people)}`} collecting will hear it’s carrying on.`,
        "Their stamps and points are exactly where they were.",
      ];
    case "delete":
      return ["Nobody is collecting on this, so nobody loses anything."];
    case "close":
      return [];
    default: {
      const never: never = action;
      return never;
    }
  }
}

export function LoyaltyStageSheet({
  brandId,
  card,
  program,
  action,
  onClose,
  onDone,
  onEdit,
}: {
  brandId: string;
  card: LoyaltyHostCard;
  /** Null: closed. */
  program: LoyaltyHostProgram | null;
  action: LoyaltyStageAction;
  onClose: () => void;
  onDone?: (answer: LoyaltyStaged) => void;
  /** Opens the program's form, for a refusal that a change there can fix. */
  onEdit?: () => void;
}): React.ReactElement {
  // The last program stays drawn while the sheet slides away.
  const last = useRef(program);
  if (program) last.current = program;
  const shown = program ?? last.current;
  const preview = useLoyaltyStagePreview(
    brandId,
    program ? { programId: program.programId, action, expected: program.lockVersion } : null,
  );
  const change = useStageLoyaltyProgram(brandId);
  const { reset } = change;
  useEffect(() => {
    if (program === null) reset();
  }, [program, reset]);

  // A second tap can land before this sheet closes: one visit to the form is enough.
  const leaving = useRef(false);
  useEffect(() => {
    if (program !== null) leaving.current = false;
  }, [program]);

  const words = STAGE_WORDS[action];
  const name = shown ? kindName(shown.kind) : "";
  const problem = change.error ?? (preview.data ? null : preview.error);
  const stale = problem instanceof LoyaltyRefusedError && problem.code === "changed_elsewhere";
  const answer = preview.data?.preview;
  // Refused for good: there's nothing to confirm. Only a passing problem, or
  // someone else's change, leaves the button there.
  const over = problem !== null && !canTryAgain(problem) && !stale;
  const fix = problem instanceof LoyaltyRefusedError ? stageRefusal(action, problem.code, card) : null;
  const askAgain = !answer && problem !== null && canTryAgain(problem);

  const confirm = (): void => {
    if (!program) return;
    change.mutate(
      { programId: program.programId, action, expected: program.lockVersion },
      {
        onSuccess: (done) => {
          sayDone(words.done(name, done.preview));
          onClose();
          onDone?.(done);
        },
      },
    );
  };

  return (
    <LoyaltySheet
      visible={program !== null}
      onClose={onClose}
      title={words.title(name)}
      tall={action === "close"}
      short={action !== "close"}
      testID={`loyalty-stage-${action}`}
      footer={
        <>
          {over ? (
            fix?.edit && onEdit ? (
              <Button
                wrapLabel
                label="Edit it"
                size="lg"
                fullWidth
                onPress={() => {
                  if (leaving.current) return;
                  leaving.current = true;
                  onClose();
                  onEdit();
                }}
                testID="loyalty-stage-edit"
              />
            ) : null
          ) : (
            <Button
              wrapLabel
              label={askAgain ? "Try again" : words.confirm}
              variant={!askAgain && (action === "delete" || action === "close") ? "destructive" : "primary"}
              size="lg"
              fullWidth
              loading={change.isPending || (askAgain && preview.isFetching)}
              disabled={askAgain ? preview.isFetching : !answer || change.isPending || stale}
              onPress={askAgain ? () => void preview.refetch() : confirm}
              testID="loyalty-stage-confirm"
            />
          )}
          <Button
            wrapLabel
            label={over || askAgain ? "Go back" : words.cancel}
            variant="secondary"
            size="lg"
            fullWidth
            disabled={change.isPending}
            onPress={onClose}
            testID="loyalty-stage-cancel"
          />
        </>
      }
    >
      {problem ? (
        <Note
          tone="stop"
          testID="loyalty-stage-problem"
          action={
            stale ? (
              <ProgramButton wrapLabel label="See the latest" onPress={onClose} />
            ) : undefined
          }
        >
          {fix?.words ?? loyaltyProblemWords(problem)}
        </Note>
      ) : null}
      {answer && shown && !over ? (
        action === "close" ? (
          <ClosePlan preview={answer} currency={card.currency} />
        ) : (
          stageLines(action, answer).map((line) => (
            <Text key={line} style={loyaltyText.body}>
              {wholeEnding(line)}
            </Text>
          ))
        )
      ) : problem ? null : (
        <ProgramLoading label="Checking what this does" />
      )}
    </LoyaltySheet>
  );
}

function ClosePlan({ preview, currency }: { preview: Preview; currency: string }): React.ReactElement {
  const today = localToday();
  const steps = [
    {
      when: "Today",
      what:
        preview.people === 0
          ? "No new people."
          : `No new people. ${preview.people === 1 ? "The 1 person collecting is" : `All ${preview.people.toLocaleString("en-US")} are`} told.`,
    },
    ...(preview.lastEarnOn ? [{ when: loyaltyDay(preview.lastEarnOn, today), what: "Last day to earn" }] : []),
    ...(preview.lastUseOn ? [{ when: loyaltyDay(preview.lastUseOn, today), what: "Last day to use a reward" }] : []),
  ];
  return (
    <>
      <View style={styles.steps}>
        {steps.map((step) => (
          <View key={step.what} style={styles.step} accessible accessibilityLabel={`${step.when}: ${step.what}`}>
            <Text style={styles.when}>{step.when}</Text>
            <Text style={styles.what}>{wholeEnding(step.what)}</Text>
          </View>
        ))}
      </View>
      <SectionLabel>What closing could cost you</SectionLabel>
      <ListGroup>
        <Row title="Rewards ready now" value={preview.rewardsReady.toLocaleString("en-US")} />
        <Row title="Could still fill up" value={preview.couldFill.toLocaleString("en-US")} />
        <Row title="If they all did" value={programMoney(preview.mostCostMinor, currency)} />
      </ListGroup>
      <Note>The rest of your card carries on.</Note>
    </>
  );
}

const styles = StyleSheet.create({
  steps: { gap: space[4], paddingVertical: space[2] },
  step: { gap: 2, paddingLeft: space[4], borderLeftWidth: 2, borderLeftColor: color.lineStrong },
  when: { ...type.row, color: color.text1 },
  what: { ...type.small, color: color.text2 },
});
