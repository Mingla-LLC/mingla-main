/** #5022 — the set-up form's sheets: a reward, what counts, days off, and what a change does. */
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { LoyaltyCounts, LoyaltyProgramKind, LoyaltyQuoteProgram, LoyaltySaved } from "@mingla/loyalty-contract";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";

import { color, space } from "../../constants/designSystem";
import { useLoyaltyCountables } from "../../hooks/useLoyaltyHost";
import { canTryAgain, LoyaltyRefusedError, loyaltyProblemWords, type LoyaltyCountable } from "../../services/loyaltyHostService";
import { ListGroup, ProgramButton, ProgramLoading, SectionLabel } from "../programs/ProgramKit";
import { Button } from "../ui/Button";
import { DateField } from "../ui/DateField";
import { Icon } from "../ui/Icon";
import { Switch } from "../ui/Switch";
import { wholeEnding } from "../ui/Words";
import { AmountField, Choices, WordsField } from "./LoyaltyFields";
import { LoyaltySheet, loyaltyText, Note, Row } from "./LoyaltyPieces";
import { rewardProblems, type RewardForm } from "./loyaltyDraft";
import { count, localToday, loyaltyDay, people, REWARD_KINDS, rewardKindOf } from "./loyaltyWords";

const BLANK_REWARD: RewardForm = {
  key: null,
  kind: "item",
  title: "",
  worthMinor: null,
  price: null,
  checkId: false,
  swapTitle: "",
};

export function RewardSheet({
  open,
  reward,
  kind,
  currency,
  onClose,
  onSave,
  onRemove,
}: {
  open: boolean;
  /** Null: a new one. */
  reward: RewardForm | null;
  kind: LoyaltyProgramKind;
  currency: string;
  onClose: () => void;
  onSave: (reward: RewardForm) => void;
  onRemove: (() => void) | null;
}): React.ReactElement {
  const [form, setForm] = useState<RewardForm>(reward ?? BLANK_REWARD);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!open) return;
    setForm(reward ?? BLANK_REWARD);
    setTried(false);
    // Only when it opens: typing must not be undone by a render outside.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const set = (next: Partial<RewardForm>): void => setForm((now) => ({ ...now, ...next }));
  const problems = tried ? rewardProblems(form, kind) : {};
  const words = rewardKindOf(form.kind);

  return (
    <LoyaltySheet
      visible={open}
      onClose={onClose}
      title={reward ? "Change the reward" : "Add a reward"}
      typing
      tall
      testID="loyalty-reward-sheet"
      footer={
        <>
          <Button
            wrapLabel
            label="Use this reward"
            size="lg"
            fullWidth
            onPress={() => {
              setTried(true);
              if (Object.keys(rewardProblems(form, kind)).length === 0) onSave(form);
            }}
            testID="loyalty-reward-save"
          />
          {onRemove ? (
            <Button
              wrapLabel
              label="Remove it"
              variant="destructiveOutline"
              size="lg"
              fullWidth
              onPress={onRemove}
              testID="loyalty-reward-remove"
            />
          ) : null}
        </>
      }
    >
      <Text style={loyaltyText.label}>What kind of reward?</Text>
      <Choices
        label="What kind of reward?"
        options={REWARD_KINDS.map((row) => ({ value: row.kind, label: row.label }))}
        value={form.kind}
        onChange={(next) => set({ kind: next })}
        testID="loyalty-reward-kind"
      />
      <WordsField
        label="What they get"
        value={form.title}
        onChange={(title) => set({ title })}
        placeholder={words.example}
        help="Guests see it just like this."
        error={problems.title}
        testID="loyalty-reward-title"
      />
      <AmountField
        label={words.worth}
        minor={form.worthMinor}
        currency={currency}
        onChange={(worthMinor) => set({ worthMinor, price: null })}
        error={problems.worth}
        testID="loyalty-reward-worth"
      />
      {kind === "points" ? (
        <WordsField
          label="Points needed"
          value={form.price === null ? "" : String(form.price)}
          onChange={(text) => {
            const digits = text.replace(/\D/g, "").slice(0, 9);
            set({ price: digits === "" ? null : Number(digits) });
          }}
          variant="integer"
          placeholder="Worked out for you"
          help="Leave this empty to use what the sums suggest."
          error={problems.price}
          testID="loyalty-reward-price"
        />
      ) : null}
      <WordRow style={styles.switchRow}>
        <View style={styles.switchWords}>
          <RowText style={loyaltyText.strong}>{wholeEnding("It has alcohol in it")}</RowText>
          <RowText style={loyaltyText.soft}>{wholeEnding("Staff are asked to check their age before giving it.")}</RowText>
        </View>
        <Switch
          value={form.checkId}
          onValueChange={(checkId) => set({ checkId })}
          accessibilityLabel="It has alcohol in it"
          testID="loyalty-reward-age"
        />
      </WordRow>
      {form.checkId ? (
        <WordsField
          label="What under-age guests get instead"
          value={form.swapTitle}
          onChange={(swapTitle) => set({ swapTitle })}
          placeholder="A free soft drink"
          error={problems.swap}
          testID="loyalty-reward-swap"
        />
      ) : null}
    </LoyaltySheet>
  );
}

export function CountsSheet({
  open,
  brandId,
  counts,
  onClose,
  onSave,
}: {
  open: boolean;
  brandId: string;
  counts: LoyaltyCounts;
  onClose: () => void;
  onSave: (counts: LoyaltyCounts) => void;
}): React.ReactElement {
  const [form, setForm] = useState(counts);
  useEffect(() => {
    if (open) setForm(counts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const list = useLoyaltyCountables(brandId, open && !form.all);
  const nothing = !form.all && form.eventIds.length + form.ticketTypeIds.length === 0;
  const flip = (ids: string[], id: string): string[] =>
    ids.includes(id) ? ids.filter((row) => row !== id) : [...ids, id];

  const group = (
    title: string,
    rows: LoyaltyCountable[],
    picked: string[],
    put: (ids: string[]) => void,
  ): React.ReactElement | null =>
    rows.length === 0 ? null : (
      <>
        <SectionLabel>{title}</SectionLabel>
        <ListGroup>
          {rows.map((row) => (
            <Row
              key={row.id}
              title={row.title}
              detail={row.detail}
              selected={picked.includes(row.id)}
              onPress={() => put(flip(picked, row.id))}
              testID={`loyalty-counts-${row.id}`}
            />
          ))}
        </ListGroup>
      </>
    );

  return (
    <LoyaltySheet
      visible={open}
      onClose={onClose}
      title="What counts"
      tall
      testID="loyalty-counts-sheet"
      footer={
        <Button
          wrapLabel
          label="Done"
          size="lg"
          fullWidth
          disabled={nothing}
          onPress={() => onSave(form.all ? { all: true, eventIds: [], ticketTypeIds: [] } : form)}
          testID="loyalty-counts-save"
        />
      }
    >
      <Choices
        label="What counts"
        options={[
          { value: "all", label: "Everything" },
          { value: "some", label: "Only some of these" },
        ]}
        value={form.all ? "all" : "some"}
        onChange={(next) => setForm((now) => ({ ...now, all: next === "all" }))}
        testID="loyalty-counts-choice"
      />
      {form.all ? (
        <Note>Every event, RSVP and experience counts, and new ones count as you add them.</Note>
      ) : list.isError ? (
        <Note tone="stop" action={<ProgramButton wrapLabel label="Try again" onPress={() => void list.refetch()} />}>
          Your events didn’t load.
        </Note>
      ) : !list.data ? (
        <ProgramLoading label="Loading your events" />
      ) : list.data.events.length + list.data.tickets.length === 0 ? (
        <Note>You have no events to pick from yet.</Note>
      ) : (
        <>
          <Note>Only what you tick counts. New events won’t count until you add them here.</Note>
          {group("Events and experiences", list.data.events, form.eventIds, (eventIds) =>
            setForm((now) => ({ ...now, eventIds })),
          )}
          {group("Or just some tickets", list.data.tickets, form.ticketTypeIds, (ticketTypeIds) =>
            setForm((now) => ({ ...now, ticketTypeIds })),
          )}
        </>
      )}
    </LoyaltySheet>
  );
}

export function DaysOffSheet({
  open,
  days,
  onClose,
  onSave,
}: {
  open: boolean;
  days: string[];
  onClose: () => void;
  onSave: (days: string[]) => void;
}): React.ReactElement {
  const [form, setForm] = useState(days);
  useEffect(() => {
    if (open) setForm(days);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const today = localToday();
  return (
    <LoyaltySheet
      visible={open}
      onClose={onClose}
      title="Days off"
      tall
      testID="loyalty-days-sheet"
      footer={<Button wrapLabel label="Done" size="lg" fullWidth onPress={() => onSave(form)} testID="loyalty-days-save" />}
    >
      <Text style={loyaltyText.body}>
        {wholeEnding("Rewards can’t be used on these days. Guests see them on the card before their first stamp.")}
      </Text>
      <DateField
        label="Add a day"
        value=""
        min={today}
        placeholder="Choose a day"
        accessibilityLabel="Add a day off"
        onChangeValue={(day) => {
          if (day) setForm((now) => (now.includes(day) ? now : [...now, day].sort()));
        }}
        testID="loyalty-days-add"
      />
      {form.length > 0 ? (
        <ListGroup>
          {form.map((day) => (
            <Row
              key={day}
              title={loyaltyDay(day, today)}
              leading={<Icon name="calendar" size={18} color={color.text2} />}
              onPress={() => setForm((now) => now.filter((row) => row !== day))}
              hint="Takes this day off the list"
              value="Remove"
              testID={`loyalty-day-${day}`}
            />
          ))}
        </ListGroup>
      ) : null}
      <Note>You can block up to 60 days a year, but not the same weekday every week.</Note>
    </LoyaltySheet>
  );
}

/** "Check your change": the server sorts every change into better and worse. */
export function ChangeSheet({
  change,
  kind,
  saving,
  error,
  loading,
  onSave,
  onLatest,
  onClose,
}: {
  /** Null: closed. */
  change: LoyaltySaved | null;
  kind: LoyaltyProgramKind;
  saving: boolean;
  error: unknown;
  /** Their version is on its way. */
  loading: boolean;
  onSave: () => void;
  onLatest: () => void;
  onClose: () => void;
}): React.ReactElement {
  const [last, setLast] = useState(change);
  useEffect(() => {
    if (change) setLast(change);
  }, [change]);
  const shown = change ?? last;
  const today = localToday();
  const stale = error instanceof LoyaltyRefusedError && error.code === "changed_elsewhere";
  const both = shown !== null && shown.better.length > 0 && shown.worse.length > 0;
  return (
    <LoyaltySheet
      visible={change !== null}
      onClose={onClose}
      title={stale ? SAVED_FIRST : "Check your change"}
      topWhen={error}
      testID="loyalty-change-sheet"
      footer={
        <>
          {stale ? (
            <Button
              wrapLabel
              label="Load the latest version"
              size="lg"
              fullWidth
              loading={loading}
              disabled={loading}
              onPress={onLatest}
              testID="loyalty-change-latest"
            />
          ) : error && !canTryAgain(error) ? null : (
            <Button
              wrapLabel
              label={both ? "Save both" : "Save it"}
              size="lg"
              fullWidth
              loading={saving}
              disabled={saving}
              onPress={onSave}
              testID="loyalty-change-save"
            />
          )}
          <Button wrapLabel label="Go back" variant="secondary" size="lg" fullWidth disabled={saving} onPress={onClose} />
        </>
      }
    >
      {error ? <Note tone="stop">{stale ? LOAD_LATEST : loyaltyProblemWords(error)}</Note> : null}
      {!stale && shown && shown.better.length > 0 ? (
        <>
          <SectionLabel>Better, so it starts today</SectionLabel>
          <ListGroup>
            {shown.better.map((line) => (
              <Row key={line} icon="trending" title={line} />
            ))}
            {shown.people > 0 ? <Row title="People collecting" value={people(shown.people)} /> : null}
          </ListGroup>
        </>
      ) : null}
      {!stale && shown && shown.worse.length > 0 ? (
        <>
          <SectionLabel>
            {kind === "visits"
              ? "Worse, so only new rounds get it"
              : `Worse, so it waits until ${shown.worseStartsOn ? loyaltyDay(shown.worseStartsOn, today) : "later"}`}
          </SectionLabel>
          <ListGroup>
            {shown.worse.map((line) => (
              <Row key={line} icon="clock" title={line} />
            ))}
          </ListGroup>
          <Note>
            {kind === "visits"
              ? "Anyone partway through finishes on the deal they started with."
              : `${count(shown.people, "person is", "people are")} told now, and keep today’s deal until then.`}
          </Note>
        </>
      ) : null}
    </LoyaltySheet>
  );
}

/** Someone else's save came first: theirs has to be loaded before this one can be saved. */
export const SAVED_FIRST = "Someone else saved first";
export const LOAD_LATEST = "Load the latest version to see their change. What you changed here will be lost.";

/** What each reward on the form needs, from the sums. */
export function rewardNeeds(kind: LoyaltyProgramKind, sums: LoyaltyQuoteProgram | undefined, index: number): string | undefined {
  const row = sums?.rewards[index];
  if (!row) return undefined;
  if (kind === "points") return row.price === null ? undefined : count(row.price, "point", "points");
  return row.visits === null ? undefined : count(row.visits, "visit", "visits");
}

const styles = StyleSheet.create({
  switchRow: { flexDirection: "row", alignItems: "center", gap: space[4], paddingVertical: space[2] },
  switchWords: { flex: 1, minWidth: 0, gap: 2 },
});
