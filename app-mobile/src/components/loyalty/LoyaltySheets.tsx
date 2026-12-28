/**
 * #5022 — the three things a guest does on a card: use a reward, ask about a
 * missing stamp, and say a reward never came. A refusal stays in the sheet, in
 * the reader's language, by its code.
 */
import React, { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { LoyaltyGuestCard, LoyaltyGuestReward } from "@mingla/loyalty-contract";

import { useAskAboutStamp, useHoldReward, useLoyaltyCard, useRewardMissing } from "../../hooks/useLoyalty";
import { LoyaltyRefusedError, LoyaltyUnsureError, type LoyaltyUseTarget } from "../../services/loyaltyService";
import { daysToAskAbout, loyaltyDay, refusalKey } from "../../utils/loyaltyModel";
import { BottomSheetTextInput } from "../ui/BaseBottomSheet";
import { LoyaltyButton, LoyaltySheet, LoyaltySheetField, useLoyaltyWords } from "./loyaltyParts";
import { LoyaltyText as Text } from "./loyaltyText";
import { useLoyaltyColors } from "./loyaltyTheme";

export interface UseChoice {
  target: LoyaltyUseTarget;
  title: string;
  points: number | null;
  checkId: boolean;
  swapTitle: string | null;
}

function useRefusal(error: Error | null): string | null {
  const { t } = useLoyaltyWords();
  if (error === null) return null;
  if (error instanceof LoyaltyUnsureError) return t("useUnsure");
  return t(refusalKey(error instanceof LoyaltyRefusedError ? error.code : null));
}

function SheetWords({
  title,
  lines,
  problem,
}: {
  title: string;
  lines: (string | null)[];
  problem: string | null;
}): React.ReactElement {
  const c = useLoyaltyColors();
  return (
    <>
      <Text accessibilityRole="header" style={[styles.title, { color: c.text }]}>
        {title}
      </Text>
      {lines
        .filter((line): line is string => line !== null)
        .map((line) => (
          <Text key={line} style={[styles.body, { color: c.textSoft }]}>
            {line}
          </Text>
        ))}
      {problem !== null ? <SheetProblem words={problem} /> : null}
    </>
  );
}

export function UseRewardSheet({
  userId,
  cardId,
  choice,
  onClose,
}: {
  userId: string;
  cardId: string;
  choice: UseChoice | null;
  onClose: () => void;
}): React.ReactElement {
  const { t } = useLoyaltyWords();
  const hold = useHoldReward(userId, cardId);
  const problem = useRefusal(hold.error);
  const close = (): void => {
    hold.reset();
    onClose();
  };
  const reward = choice?.title ?? "";
  const unsure = hold.error instanceof LoyaltyUnsureError;
  const card = useLoyaltyCard(userId, cardId);
  /** Is it running? The card behind this sheet shows it, so the sheet steps aside. */
  const check = async (): Promise<void> => {
    const { data, isSuccess } = await card.refetch();
    if (!isSuccess) return;
    if (data.rewards.some((row) => row.state === "held")) close();
    else hold.reset();
  };
  return (
    <LoyaltySheet visible={choice !== null} label={t("useSpoken", { reward })} onClose={close}>
      {choice !== null ? (
        <View testID="loyalty-use-sheet">
          <SheetWords
            title={reward}
            lines={[
              t("confirmBody"),
              choice.points !== null ? t("confirmPoints", { n: choice.points }) : null,
              choice.checkId && choice.swapTitle !== null
                ? t("confirmId", { swap: choice.swapTitle })
                : null,
            ]}
            problem={problem}
          />
          {unsure ? (
            <LoyaltyButton
              busy={card.isFetching}
              label={t("checkNow")}
              onPress={() => void check()}
              style={styles.action}
              testID="loyalty-check-use"
            />
          ) : (
            <LoyaltyButton
              busy={hold.isPending}
              label={t("startUse")}
              onPress={() => hold.mutate(choice.target, { onSuccess: close })}
              style={styles.action}
              testID="loyalty-start-use"
            />
          )}
          <LoyaltyButton quiet label={t("notYet")} onPress={close} style={styles.second} />
        </View>
      ) : null}
    </LoyaltySheet>
  );
}

export function NotGivenSheet({
  userId,
  cardId,
  reward,
  onClose,
}: {
  userId: string;
  cardId: string;
  reward: LoyaltyGuestReward | null;
  onClose: (sent: boolean) => void;
}): React.ReactElement {
  const { t } = useLoyaltyWords();
  const say = useRewardMissing(userId, cardId);
  const problem = useRefusal(say.error);
  const close = (sent: boolean): void => {
    say.reset();
    onClose(sent);
  };
  return (
    <LoyaltySheet visible={reward !== null} label={t("notGivenTitle")} onClose={() => close(false)}>
      {reward !== null ? (
        <View testID="loyalty-not-given-sheet">
          <SheetWords
            title={t("notGivenTitle")}
            lines={[t("notGivenBody", { reward: reward.title })]}
            problem={problem}
          />
          <LoyaltyButton
            busy={say.isPending}
            label={t("tellMingla")}
            onPress={() => say.mutate(reward.rewardId, { onSuccess: () => close(true) })}
            style={styles.action}
            testID="loyalty-tell-mingla"
          />
          <LoyaltyButton quiet label={t("close")} onPress={() => close(false)} style={styles.second} />
        </View>
      ) : null}
    </LoyaltySheet>
  );
}

const FIRST_DAYS = 9;

export function MissingStampSheet({
  userId,
  card,
  visible,
  onClose,
}: {
  userId: string;
  card: LoyaltyGuestCard;
  visible: boolean;
  onClose: () => void;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const { t, locale } = useLoyaltyWords();
  const ask = useAskAboutStamp(userId, card.cardId);
  const problem = useRefusal(ask.error);
  const [day, setDay] = useState<string | null>(null);
  const [words, setWords] = useState("");
  const [all, setAll] = useState(false);
  const days = daysToAskAbout(card, new Date());
  const close = (): void => {
    ask.reset();
    setDay(null);
    setWords("");
    setAll(false);
    onClose();
  };
  return (
    <LoyaltySheet visible={visible} label={t("missingTitle")} onClose={close}>
      <View testID="loyalty-missing-sheet">
        <SheetWords title={t("missingTitle")} lines={[t("missingBody")]} problem={null} />
        <Text style={[styles.label, { color: c.text }]}>{t("whichDay")}</Text>
        <View accessibilityRole="radiogroup" style={styles.days}>
          {(all ? days : days.slice(0, FIRST_DAYS)).map((value) => {
            const picked = value === day;
            return (
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: picked }}
                accessibilityLabel={loyaltyDay(value, locale)}
                key={value}
                onPress={() => {
                  ask.reset();
                  setDay(value);
                }}
                style={({ pressed }) => [
                  styles.day,
                  { backgroundColor: picked ? c.accent : c.fill },
                  pressed && styles.pressed,
                ]}
                testID={`loyalty-day-${value}`}
              >
                <Text style={[styles.dayText, { color: picked ? c.onAccent : c.text }]}>
                  {loyaltyDay(value, locale)}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {!all && days.length > FIRST_DAYS ? (
          <LoyaltyButton
            quiet
            label={t("showAll")}
            onPress={() => setAll(true)}
            style={styles.second}
          />
        ) : null}
        <Text style={[styles.label, { color: c.text }]}>{t("words")}</Text>
        <LoyaltySheetField>
          {(watch) => (
            <BottomSheetTextInput
              {...watch}
              accessibilityLabel={t("words")}
              maxLength={200}
              multiline
              onChangeText={setWords}
              placeholder={t("wordsHint")}
              placeholderTextColor={c.textSoft}
              // It grows with what's typed; the sheet does the scrolling.
              scrollEnabled={false}
              style={[styles.input, { backgroundColor: c.fill, borderColor: c.border, color: c.text }]}
              value={words}
            />
          )}
        </LoyaltySheetField>
        {problem !== null ? <SheetProblem words={problem} /> : null}
        <LoyaltyButton
          busy={ask.isPending}
          disabled={day === null}
          label={t("askHost")}
          onPress={() => {
            if (day === null) return;
            ask.mutate(
              { on: day, words: words.trim().length > 0 ? words.trim() : null },
              { onSuccess: close },
            );
          }}
          style={styles.action}
          testID="loyalty-ask-host"
        />
      </View>
    </LoyaltySheet>
  );
}

function SheetProblem({ words }: { words: string }): React.ReactElement {
  const c = useLoyaltyColors();
  return (
    <View
      accessibilityLiveRegion="assertive"
      accessibilityRole="alert"
      style={[styles.problem, { backgroundColor: c.accentTint }]}
    >
      <Text style={[styles.problemText, { color: c.text }]}>{words}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 24, fontWeight: "800", letterSpacing: -0.3, lineHeight: 30, marginBottom: 6 },
  body: { fontSize: 16, lineHeight: 23, marginTop: 4 },
  problem: { borderRadius: 14, marginTop: 14, paddingHorizontal: 14, paddingVertical: 12 },
  problemText: { fontSize: 16, fontWeight: "600", lineHeight: 22 },
  action: { marginTop: 20 },
  second: { marginTop: 10 },
  label: { fontSize: 16, fontWeight: "700", lineHeight: 22, marginBottom: 8, marginTop: 18 },
  days: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  day: {
    alignItems: "center",
    borderRadius: 12,
    flexGrow: 1,
    justifyContent: "center",
    minHeight: 46,
    minWidth: "30%",
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  dayText: { fontSize: 16, fontWeight: "600", lineHeight: 21, textAlign: "center" },
  input: {
    borderRadius: 14,
    borderWidth: 1,
    fontSize: 16,
    lineHeight: 22,
    minHeight: 76,
    paddingHorizontal: 14,
    paddingVertical: 12,
    textAlign: "left",
    textAlignVertical: "top",
  },
  pressed: { opacity: 0.72 },
});
