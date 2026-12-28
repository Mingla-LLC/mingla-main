/**
 * #5022 — set up or change one program. Every number on this page comes from the
 * server's sums; this page only asks the questions.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import type { LoyaltyHostCard, LoyaltyProgramKind, LoyaltyQuote, LoyaltySaved } from "@mingla/loyalty-contract";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";

import { space } from "../../../constants/designSystem";
import { latestOf, useLoyaltyHostCard, useLoyaltyQuote, useSaveLoyaltyProgram } from "../../../hooks/useLoyaltyHost";
import { useResponsiveLayout } from "../../../hooks/useResponsiveLayout";
import { useUnsavedChangesGuard } from "../../../hooks/useUnsavedChangesGuard";
import { canTryAgain, LoyaltyRefusedError, loyaltyProblemWords } from "../../../services/loyaltyHostService";
import { programMoney } from "../../../utils/creatorProgramFormat";
import {
  Card,
  ListGroup,
  ProgramButton,
  ProgramColumns,
  ProgramLoading,
  ProgramScreen,
  SectionLabel,
  SummaryLine,
} from "../../programs/ProgramKit";
import { Button } from "../../ui/Button";
import { NumberStepper } from "../../ui/NumberStepper";
import { Switch } from "../../ui/Switch";
import { wholeEnding } from "../../ui/Words";
import { ChangeSheet, CountsSheet, DaysOffSheet, LOAD_LATEST, rewardNeeds, RewardSheet, SAVED_FIRST } from "../LoyaltyEditSheets";
import { AmountField, Choices } from "../LoyaltyFields";
import { LoyaltySheet, loyaltyText, Note, PinnedNote, Problem, Row, sayDone } from "../LoyaltyPieces";
import {
  askAgainFrom,
  draftOf,
  formGap,
  formOf,
  GIVE_BACK_CHOICES,
  MAX_REWARDS,
  newForm,
  REWARD_DAY_CHOICES,
  sameForm,
  setFreeEvents,
  spendIsZero,
  VISITS_MAX,
  VISITS_MIN,
  type ProgramForm,
} from "../loyaltyDraft";
import { loyaltyHref, oneParam } from "../loyaltyRoutes";
import { aboutPercent, count, countsLine, kindName, localToday, MOST_BPS, overThirtyWords, percent } from "../loyaltyWords";

/** Sums are asked for a moment after the last change, not on every key. */
const ASK_AFTER_MS = 400;

function useSettled<T>(value: T, wait: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

export default function LoyaltyEditScreen(): React.ReactElement {
  const params = useLocalSearchParams<{
    id: string | string[];
    kind?: string | string[];
    program?: string | string[];
  }>();
  const brandId = oneParam(params.id);
  const programId = oneParam(params.program);
  const kind: LoyaltyProgramKind = oneParam(params.kind) === "points" ? "points" : "visits";
  const query = useLoyaltyHostCard(brandId);
  const card = latestOf(query);
  const program = programId ? (card?.programs.find((row) => row.programId === programId) ?? null) : null;
  // Someone else may have set this kind up since the link was made.
  const already = !programId && card?.programs.find((row) => row.kind === kind && row.stage !== "closed");

  const ended = program?.stage === "closing" || program?.stage === "closed";

  // What was just saved is on the card before this page has gone: keep the form up till then.
  const saving = useRef(false);

  if (card && brandId && (saving.current || (card.can.edit && card.on && !already && !ended && (program || !programId)))) {
    return (
      <EditForm
        key={program?.programId ?? kind}
        card={card}
        programId={programId}
        kind={program?.kind ?? kind}
        readCard={async () => {
          const { data, error } = await query.refetch();
          if (error || !data) throw error ?? new Error("no card");
          return data;
        }}
        saving={saving}
      />
    );
  }
  return (
    <ProgramScreen title="Loyalty" fallback={brandId ? loyaltyHref.card(brandId) : "/(tabs)/marketing"}>
      {!card ? (
        query.isError ? (
          <Problem error={query.error} retry={() => void query.refetch()} />
        ) : (
          <ProgramLoading label="Loading your loyalty card" />
        )
      ) : (
        <Note testID="loyalty-edit-closed">
          {!card.can.edit
            ? "Only owners and admins can change the programs."
            : !card.on
              ? "Loyalty is switched off for this brand, so programs can’t be changed."
              : already
                ? `${kindName(kind)} is already on your card. Open it from there to change it.`
                : ended
                  ? "This program is closing, so it can’t be changed."
                  : "This program isn’t on your card anymore."}
        </Note>
      )}
    </ProgramScreen>
  );
}

function EditForm({
  card,
  programId,
  kind,
  readCard,
  saving,
}: {
  card: LoyaltyHostCard;
  programId: string | null;
  kind: LoyaltyProgramKind;
  /** What people spend may have changed since the card was read. */
  readCard: () => Promise<LoyaltyHostCard>;
  /** Set while a save is on its way. */
  saving: React.MutableRefObject<boolean>;
}): React.ReactElement {
  const { fontScale } = useWindowDimensions();
  const router = useRouter();
  const { isWideDesktop } = useResponsiveLayout();
  const program = programId ? (card.programs.find((row) => row.programId === programId) ?? null) : null;
  // The form starts from one version of the program and is saved against that
  // version, however often the card refreshes underneath it.
  const [start, setStart] = useState(() => ({
    form: program ? formOf(program, card, localToday()) : newForm(kind, card),
    version: program?.lockVersion ?? null,
  }));
  const [form, setForm] = useState<ProgramForm>(start.form);
  const [rewardAt, setRewardAt] = useState<number | null>(null);
  const [sheet, setSheet] = useState<"counts" | "days" | null>(null);
  const [change, setChange] = useState<LoyaltySaved | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [loading, setLoading] = useState(false);
  /** Their version didn't come. */
  const [notLoaded, setNotLoaded] = useState<unknown>(null);
  const save = useSaveLoyaltyProgram(card.brandId);

  const gap = formGap(form, card);
  const asked = useSettled(form, ASK_AFTER_MS);
  const draft = useMemo(() => (formGap(asked, card) === null ? draftOf(asked) : null), [asked, card]);
  const quote = useLoyaltyQuote(card.brandId, draft);
  const refusal = quote.error instanceof LoyaltyRefusedError ? quote.error : null;
  const sums = gap ? null : (quote.error ? (refusal?.quote ?? null) : (quote.data ?? null));
  const settling = gap === null && (asked !== form || quote.isFetching);
  const mine = sums?.programs.find((row) => row.kind === form.kind);

  const dirty = !sameForm(form, start.form);
  const running = program !== null && program.stage !== "draft";
  const stale = save.error instanceof LoyaltyRefusedError && save.error.code === "changed_elsewhere";
  const ready = gap === null && !settling && !quote.error && quote.data !== undefined && (dirty || !program) && !stale;
  /** The sums didn’t arrive for a passing reason: the button asks for them again. */
  const askAgain = gap === null && !settling && quote.error !== null && canTryAgain(quote.error);
  const back = programId ? loyaltyHref.program(card.brandId, programId) : loyaltyHref.card(card.brandId);
  const leave = (): void => (router.canGoBack() ? router.back() : router.replace(back as never));
  const askToLeave = (): void => (dirty ? setLeaving(true) : leave());
  // Android back, a browser reload and a switch of brand ask too. An iPhone's
  // edge swipe can't be asked, so it waits until there's nothing to lose.
  useUnsavedChangesGuard({ dirty, onRequestLeave: askToLeave });
  const navigation = useNavigation();
  useEffect(() => {
    if (!dirty) return undefined;
    navigation.setOptions({ gestureEnabled: false });
    return () => navigation.setOptions({ gestureEnabled: true });
  }, [navigation, dirty]);

  const put = (next: Partial<ProgramForm>): void => {
    if (save.error) save.reset();
    setForm((now) => ({ ...now, ...next }));
  };
  /** A change to what the sums start from lets them work everything out again. */
  const putAndAsk = (next: Partial<ProgramForm>): void => {
    if (save.error) save.reset();
    setForm((now) => askAgainFrom(start.form, { ...now, ...next }));
  };

  const finish = (answer: LoyaltySaved): void => {
    setChange(null);
    sayDone("Saved.");
    if (programId) leave();
    else router.replace(loyaltyHref.program(card.brandId, answer.program.programId) as never);
  };
  const send = (preview: boolean): void => {
    saving.current = !preview;
    setNotLoaded(null);
    save.mutate(
      { draft: draftOf(form), expected: start.version, preview },
      {
        onSuccess: (answer) => {
          if (answer.saved) finish(answer);
          else if (answer.better.length + answer.worse.length === 0) send(false);
          else setChange(answer);
        },
        onError: () => {
          saving.current = false;
        },
      },
    );
  };
  /** Read again first: the card on this page can still be the one from before their save. */
  const loadLatest = async (): Promise<void> => {
    const toCard = (): void => router.replace(loyaltyHref.card(card.brandId) as never);
    if (!program) return toCard();
    setLoading(true);
    setNotLoaded(null);
    let now: LoyaltyHostCard;
    try {
      now = await readCard();
    } catch (error) {
      setNotLoaded(error);
      setChange(null);
      return;
    } finally {
      setLoading(false);
    }
    const theirs = now.programs.find((row) => row.programId === programId);
    if (!theirs) return toCard();
    const fresh = { form: formOf(theirs, now, localToday()), version: theirs.lockVersion };
    setStart(fresh);
    setForm(fresh.form);
    setChange(null);
    save.reset();
  };

  const reward = rewardAt === null ? null : (form.rewards[rewardAt] ?? null);
  const pickedGiveBack = (GIVE_BACK_CHOICES as readonly number[]).includes(form.givebackBps);
  const dayChoices = [...new Set<number>([...REWARD_DAY_CHOICES, form.rewardDays])].sort((a, b) => a - b);

  const problem =
    save.error && change === null ? (
      <Note
        tone="stop"
        testID="loyalty-save-problem"
        action={stale ? <ProgramButton wrapLabel label="Load the latest version" disabled={loading} onPress={() => void loadLatest()} testID="loyalty-see-latest" /> : undefined}
      >
        {stale ? (notLoaded ? loyaltyProblemWords(notLoaded) : `${SAVED_FIRST}. ${LOAD_LATEST}`) : sayWhy(save.error, form.kind, running, card)}
      </Note>
    ) : null;

  const rewards = (
    <>
      <SectionLabel>{form.kind === "visits" ? "The reward" : "The rewards"}</SectionLabel>
      <ListGroup>
        {form.rewards.map((row, index) => (
          <Row
            key={row.key ?? `new-${index}`}
            icon="gift"
            title={row.title}
            detail={`Worth ${programMoney(row.worthMinor, card.currency)}${row.checkId ? ". Check their age" : ""}`}
            value={settling ? undefined : rewardNeeds(form.kind, mine, index)}
            onPress={() => setRewardAt(index)}
            testID={`loyalty-reward-${index}`}
          />
        ))}
        {form.rewards.length < MAX_REWARDS[form.kind] ? (
          <Row
            icon="plus"
            title={form.rewards.length === 0 ? "Add a reward" : "Add another reward"}
            detail={form.rewards.length === 0 ? "A drink, money off, a free ticket" : null}
            onPress={() => setRewardAt(form.rewards.length)}
            testID="loyalty-reward-add"
          />
        ) : null}
      </ListGroup>
    </>
  );

  const spend = (
    <>
      <SectionLabel>What people usually spend</SectionLabel>
      {card.usualSpend.enough && card.usualSpend.minor > 0 ? (
        <Note testID="loyalty-spend-measured">
          {`${programMoney(card.usualSpend.minor, card.currency)} each time they come, from ${count(card.usualSpend.checkIns, "check-in", "check-ins")} in the last 90 days. Mingla keeps this up to date for you.`}
        </Note>
      ) : spendIsZero(card) ? (
        <Note testID="loyalty-spend-zero">Your recent events were free, so there’s no spend to work from.</Note>
      ) : (
        <>
          {form.kind === "visits" ? (
            <WordRow style={styles.switchRow}>
              <View style={styles.grow}>
                <RowText style={loyaltyText.strong}>{wholeEnding("My events are free")}</RowText>
                <RowText style={loyaltyText.soft}>{wholeEnding("You choose how many visits it takes.")}</RowText>
              </View>
              <Switch
                value={form.freeEvents}
                onValueChange={(free) => {
                  if (save.error) save.reset();
                  const spent = free === start.form.freeEvents ? start.form.usualSpendMinor : null;
                  setForm((now) => askAgainFrom(start.form, { ...setFreeEvents(now, free), usualSpendMinor: spent }));
                }}
                accessibilityLabel="My events are free"
                testID="loyalty-free-events"
              />
            </WordRow>
          ) : null}
          {!form.freeEvents ? (
            <AmountField
              label="Usual spend each time"
              minor={form.usualSpendMinor}
              currency={card.currency}
              onChange={(usualSpendMinor) => putAndAsk({ usualSpendMinor })}
              help="Your best guess. Once 20 people have been checked in, Mingla uses what they really spend."
              testID="loyalty-usual-spend"
            />
          ) : null}
        </>
      )}
    </>
  );

  const giveBack = form.freeEvents ? null : (
    <>
      <SectionLabel>How much to give back</SectionLabel>
      <Choices
        label="How much to give back"
        options={GIVE_BACK_CHOICES.map((bps) => ({
          value: bps as number,
          label: percent(bps),
        }))}
        value={pickedGiveBack ? form.givebackBps : -1}
        onChange={(givebackBps) => putAndAsk({ givebackBps })}
        testID="loyalty-giveback"
      />
      <NumberStepper
        stacked={fontScale > 1.3 || undefined}
        label="Percent of sales"
        value={Math.round(form.givebackBps / 100)}
        min={1}
        max={30}
        onChange={(whole) => putAndAsk({ givebackBps: whole * 100 })}
        testID="loyalty-giveback-exact"
      />
      <Text style={loyaltyText.soft}>
        {wholeEnding("10% suits most hosts. It’s for your whole card, so with Visits and Points both on, each gets half.")}
      </Text>
    </>
  );

  // Only a number of visits the host can pick.
  const wanted = mine?.visitsWanted ?? null;
  const suggested = wanted === null || wanted > VISITS_MAX ? null : Math.max(VISITS_MIN, wanted);
  const visits =
    form.kind === "visits" && (form.freeEvents || (mine?.visitsNeeded ?? form.visitsNeeded) !== null) ? (
      <>
        <SectionLabel>Visits to fill it</SectionLabel>
        <NumberStepper
          label="Visits"
          value={form.visitsNeeded ?? mine?.visitsNeeded ?? VISITS_MIN}
          min={VISITS_MIN}
          max={VISITS_MAX}
          onChange={(visitsNeeded) => put({ visitsNeeded })}
          testID="loyalty-visits"
        />
        {!form.freeEvents && form.visitsNeeded !== null && suggested !== null && suggested !== form.visitsNeeded && !settling ? (
          <Note
            testID="loyalty-visits-suggested"
            action={<ProgramButton wrapLabel label="Use the suggestion" onPress={() => put({ visitsNeeded: null })} />}
          >
            {`At ${percent(form.givebackBps)}, the sums say ${count(suggested, "visit", "visits")}.`}
          </Note>
        ) : null}
      </>
    ) : null;

  const rules = (
    <>
      <SectionLabel>The rules</SectionLabel>
      <ListGroup>
        <Row title="What counts" value={countsLine(form.counts)} onPress={() => setSheet("counts")} testID="loyalty-counts" />
        <Row
          title="Days off"
          detail="When rewards can’t be used"
          value={form.blackoutDays.length === 0 ? "None" : count(form.blackoutDays.length, "day", "days")}
          onPress={() => setSheet("days")}
          testID="loyalty-days"
        />
      </ListGroup>
      <Text style={loyaltyText.label}>Days to use a reward</Text>
      <Choices
        label="Days to use a reward"
        options={dayChoices.map((days) => ({ value: days, label: String(days) }))}
        value={form.rewardDays}
        onChange={(rewardDays) => put({ rewardDays })}
        testID="loyalty-reward-days"
      />
    </>
  );

  const answer = (
    <Sums
      gap={gap}
      settling={settling}
      quote={sums}
      kind={form.kind}
      error={gap ? null : quote.error}
      retry={() => void quote.refetch()}
      card={card}
      running={running}
      notFree={() => {
        if (save.error) save.reset();
        setForm((now) => setFreeEvents(now, false));
        readCard().catch(() => undefined);
      }}
      currency={card.currency}
    />
  );

  return (
    <ProgramScreen
      title={programId ? `Edit ${kindName(form.kind)}` : `Add ${kindName(form.kind)}`}
      fallback={back}
      desktopWidth="detail"
      onBack={askToLeave}
      testID="loyalty-edit-screen"
      footer={
        <>
          {problem ? <PinnedNote>{problem}</PinnedNote> : null}
          <Button
            wrapLabel
            label={askAgain ? "Try again" : running ? "See what changes" : "Save"}
            size="lg"
            fullWidth
            disabled={askAgain ? false : !ready || save.isPending}
            loading={save.isPending && change === null}
            onPress={askAgain ? () => void quote.refetch() : () => send(running)}
            testID="loyalty-save"
          />
        </>
      }
      overlay={
        <>
          <RewardSheet
            open={rewardAt !== null}
            reward={reward}
            kind={form.kind}
            currency={card.currency}
            onClose={() => setRewardAt(null)}
            onSave={(next) => {
              const rows = [...form.rewards];
              const was = start.form.rewards.find((row) => row.key !== null && row.key === next.key);
              const worthAsBefore = next.worthMinor !== reward?.worthMinor && next.worthMinor === was?.worthMinor;
              rows[rewardAt ?? rows.length] =
                was && worthAsBefore && next.price === null ? { ...next, price: was.price } : next;
              // A new worth on a visits program changes how many visits it takes.
              if (form.kind === "visits" && next.worthMinor !== reward?.worthMinor) putAndAsk({ rewards: rows });
              else put({ rewards: rows });
              setRewardAt(null);
            }}
            onRemove={
              reward && form.rewards.length > 1
                ? () => {
                    put({ rewards: form.rewards.filter((_, index) => index !== rewardAt) });
                    setRewardAt(null);
                  }
                : null
            }
          />
          <CountsSheet
            open={sheet === "counts"}
            brandId={card.brandId}
            counts={form.counts}
            onClose={() => setSheet(null)}
            onSave={(counts) => {
              put({ counts });
              setSheet(null);
            }}
          />
          <DaysOffSheet
            open={sheet === "days"}
            days={form.blackoutDays}
            onClose={() => setSheet(null)}
            onSave={(blackoutDays) => {
              put({ blackoutDays });
              setSheet(null);
            }}
          />
          <ChangeSheet
            change={change}
            kind={form.kind}
            saving={save.isPending}
            error={save.error}
            onSave={() => send(false)}
            loading={loading}
            onLatest={() => void loadLatest()}
            onClose={() => setChange(null)}
          />
          <LoyaltySheet
            short
            visible={leaving}
            onClose={() => setLeaving(false)}
            title="Leave without saving?"
            testID="loyalty-leave"
            footer={
              <>
                <Button
                  wrapLabel
                  label="Leave"
                  variant="danger"
                  size="lg"
                  fullWidth
                  onPress={() => {
                    setLeaving(false);
                    leave();
                  }}
                  testID="loyalty-leave-confirm"
                />
                <Button wrapLabel label="Stay" variant="secondary" size="lg" fullWidth onPress={() => setLeaving(false)} testID="loyalty-leave-stay" />
              </>
            }
          >
            <Text style={loyaltyText.body}>{wholeEnding("What you changed here will be lost.")}</Text>
          </LoyaltySheet>
        </>
      }
    >
      {isWideDesktop ? (
        <ProgramColumns
          primary={
            <>
              {rewards}
              {spend}
              {giveBack}
              {visits}
              {rules}
            </>
          }
          support={answer}
        />
      ) : (
        <>
          {rewards}
          {spend}
          {giveBack}
          {visits}
          {answer}
          {rules}
        </>
      )}
    </ProgramScreen>
  );
}

/** Why it can't be saved, and what to change. */
function sayWhy(error: unknown, kind: LoyaltyProgramKind, running: boolean, card: LoyaltyHostCard): string {
  const code = error instanceof LoyaltyRefusedError ? error.code : null;
  if (code === "not_free") {
    return "People have paid for your recent events, so these can’t count as free. Say what people usually spend instead.";
  }
  const over = code === "over_thirty" ? overThirtyWords((error as LoyaltyRefusedError).quote, kind, running, card) : null;
  return over ?? loyaltyProblemWords(error);
}

/** The answer: what this costs, and whether it's a good deal for guests. */
function Sums({
  gap,
  settling,
  quote,
  kind,
  error,
  retry,
  card,
  running,
  notFree,
  currency,
}: {
  gap: string | null;
  settling: boolean;
  quote: LoyaltyQuote | null;
  kind: LoyaltyProgramKind;
  error: Error | null;
  retry: () => void;
  card: LoyaltyHostCard;
  /** Guests can already be collecting on this program. */
  running: boolean;
  notFree: () => void;
  currency: string;
}): React.ReactElement {
  const mine = quote?.programs.find((row) => row.kind === kind);
  const free = quote?.usualSpendFrom === "free";
  const refused = error instanceof LoyaltyRefusedError ? error.code : null;
  const over = quote !== null && quote.totalBps > MOST_BPS;
  const closing = card.programs.some((program) => program.stage === "closing");
  const held = closing || card.programs.some((program) => program.stage === "live" || program.stage === "stopped");
  const split = quote !== null && quote.shareBps !== quote.givebackBps;
  return (
    <>
      <SectionLabel>What it comes to</SectionLabel>
      {gap ? (
        <Note testID="loyalty-sums-gap">{gap}</Note>
      ) : settling ? (
        <ProgramLoading label="Working it out" />
      ) : (
        <>
          {error ? (
            <Note
              tone="stop"
              testID="loyalty-sums-stop"
              action={
                canTryAgain(error) ? (
                  <ProgramButton wrapLabel label="Try again" onPress={retry} />
                ) : refused === "not_free" ? (
                  <ProgramButton wrapLabel label="My events aren’t free" onPress={notFree} testID="loyalty-not-free" />
                ) : undefined
              }
            >
              {sayWhy(error, kind, running, card)}
            </Note>
          ) : null}
          {quote && mine ? (
            <Card>
              {kind === "visits" && mine.visitsNeeded !== null ? (
                <Text style={loyaltyText.strong}>
                  {wholeEnding(
                    mine.tooFar && mine.visitsWanted !== null
                      ? `This would take ${count(mine.visitsWanted, "visit", "visits")}. The most is ${VISITS_MAX}.`
                      : `${mine.rewards[0]?.title ?? "The reward"} after ${count(mine.visitsNeeded, "visit", "visits")}`,
                  )}
                </Text>
              ) : null}
              {kind === "points"
                ? mine.rewards.map((row, index) => (
                    <SummaryLine
                      wrapValue
                      key={`${row.title}-${index}`}
                      label={row.title}
                      value={`${count(row.price ?? 0, "point", "points")}${row.visits !== null ? `, about ${count(row.visits, "visit", "visits")}` : ""}`}
                    />
                  ))
                : null}
              {mine.months !== null && !mine.tooFar ? (
                <SummaryLine wrapValue label="A regular gets there in" value={`About ${count(mine.months, "month", "months")}`} />
              ) : null}
              <SummaryLine
                wrapValue
                label={kind === "visits" ? "A full card costs you" : "Your top reward costs you"}
                value={programMoney(mine.costMinor, currency)}
              />
              {mine.freeVisitPoints !== null ? (
                <SummaryLine wrapValue label="A free visit earns" value={count(mine.freeVisitPoints, "point", "points")} />
              ) : null}
              {mine.dayCapPoints !== null ? (
                <SummaryLine wrapValue label="Most points in one day" value={mine.dayCapPoints.toLocaleString("en-US")} />
              ) : null}
              {!free ? (
                <>
                  <SummaryLine wrapValue label={`${kindName(kind)} gives back`} value={`About ${percent(mine.backBps)}`} />
                  {split || quote.totalBps !== mine.backBps ? (
                    <SummaryLine wrapValue label="Whole card gives back" value={`About ${percent(quote.totalBps)}`} strong />
                  ) : null}
                  {held ? (
                    <Text style={loyaltyText.soft} testID="loyalty-sums-held">
                      {wholeEnding(
                        `The whole card counts the best deal any guest still has${closing ? ", and programs that are closing" : ""}.`,
                      )}
                    </Text>
                  ) : null}
                </>
              ) : null}
              {mine.freeVisitCostMinor > 0 ? (
                <Text style={loyaltyText.soft}>
                  {wholeEnding(
                    `Each free visit can add up to ${programMoney(mine.freeVisitCostMinor, currency)} on top.`,
                  )}
                </Text>
              ) : null}
            </Card>
          ) : null}
          {quote && !error && quote.warn ? (
            <Note tone="warn" testID="loyalty-sums-warn">
              {over
                ? `Your whole card gives back ${aboutPercent(quote.totalBps)}. A change can still be saved, as long as it doesn’t add to that.`
                : `Your whole card would give back about ${percent(quote.totalBps)}. That’s a lot. Under 15% is safer.`}
            </Note>
          ) : null}
          {quote && !error && free ? (
            <Note testID="loyalty-sums-free">Nobody pays at your events, so the cost is just the reward itself.</Note>
          ) : null}
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  switchRow: { flexDirection: "row", alignItems: "center", gap: space[4], paddingVertical: space[2] },
  grow: { flex: 1, minWidth: 0, gap: 2 },
});
