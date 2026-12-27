/**
 * #5022 — "Counts toward your loyalty card" on an event, brand or ticket page.
 * Asked for after the page has settled, and drawn only on a yes: a host with no
 * loyalty, an event that doesn't count, a failed read and a slow one all show
 * nothing. Someone with a reward already is told about that one instead, even
 * where the event adds nothing. Whoever has the card opens it from here.
 */
import React, { useEffect, useState } from "react";
import { InteractionManager, LayoutAnimation, Pressable, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import type { LoyaltyOffer } from "@mingla/loyalty-contract";
import type { ThemePalette } from "@mingla/offering-rendering";

import { useLoyaltyCards, useLoyaltyOffer } from "../../hooks/useLoyalty";
import { useAppStore } from "../../store/appStore";
import { cardRowWords, dealWords, hasReward, insideSentence, progressWords, visitsWords } from "../../utils/loyaltyModel";
import { PROFILE_SERVER_DRIVEN_STALE_MS } from "../profile/profileFreshness";
import { useLoyaltyWords } from "./loyaltyParts";
import { LoyaltyText as Text } from "./loyaltyText";

export interface LoyaltyLineColors {
  card: string;
  border: string;
  text: string;
  textSoft: string;
}

/** The page's own light or dark theme. */
export function loyaltyLineColors(palette: ThemePalette): LoyaltyLineColors {
  return {
    card: palette.panel,
    border: palette.panelBorder,
    text: palette.primaryText,
    textSoft: palette.secondaryText,
  };
}

/**
 * What the line would say, once the page has settled. Null: there is no line, so
 * a page that keeps space for it knows not to. `eventId` is null on a brand
 * page: anything of theirs may count.
 */
export function useOfferLine(brandId: string | null, eventId: string | null): LoyaltyOffer | null {
  const userId = useAppStore((state) => state.user?.id ?? null);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => setSettled(true));
    return () => task.cancel();
  }, []);
  const { data } = useLoyaltyOffer(userId, brandId, eventId, settled);
  const [offer, setOffer] = useState<LoyaltyOffer | null>(null);
  useEffect(() => {
    if (!data) {
      setOffer(null);
      return;
    }
    // What's below slides down gently instead of jumping.
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOffer(data);
  }, [data]);
  return offer;
}

export function LoyaltyOfferLine({
  brandId,
  eventId,
  colors,
}: {
  brandId: string | null;
  eventId: string | null;
  colors: LoyaltyLineColors;
}): React.ReactElement | null {
  return <LoyaltyOfferBox offer={useOfferLine(brandId, eventId)} colors={colors} />;
}

export function LoyaltyOfferBox({
  offer,
  colors,
}: {
  offer: LoyaltyOffer | null;
  colors: LoyaltyLineColors;
}): React.ReactElement | null {
  const { t, say, language } = useLoyaltyWords();
  const router = useRouter();
  const userId = useAppStore((state) => state.user?.id ?? null);
  const mine = offer?.mine ?? null;
  const counted = progressWords(mine);
  // Only for a server that sends neither the numbers nor the state with the offer.
  const cards = useLoyaltyCards(
    mine === null || counted !== null || mine.state !== undefined ? null : userId,
    { staleTime: PROFILE_SERVER_DRIVEN_STALE_MS },
  );
  if (offer === null) return null;

  const row = mine === null ? null : cards.data?.cards.find((card) => card.cardId === mine.cardId);
  const deal = offer.programs[0] ? dealWords(offer.programs[0], language) : null;
  // The server names the reward on the person's own deal, which can be older than
  // today's. Without it only a points reward is named: those are the same for everyone.
  const nearest =
    mine?.kind === "points"
      ? offer.programs
          .find((program) => program.kind === "points")
          ?.rewards.find((reward) => reward.price === mine.need)?.title
      : undefined;
  const progress =
    counted ??
    (row?.state === "ready" || row?.state === "held"
      ? cardRowWords(row)
      : row?.toGo != null && row.toGoUnit === "visits"
        ? visitsWords(row.toGo)
        : row?.toGo != null && row.toGoUnit === "points"
          ? { key: "pointsToGo", params: { n: row.toGo } }
          : null);
  const toward = counted !== null ? mine?.rewardTitle || null : null;
  const waiting = progress?.key === "inUse";
  const title = offer.counts ? t("countsLine") : t("haveReward", { brand: offer.brandName });
  let second: string | null = null;
  // The one being handed over isn't always the nearest reward, so it isn't named.
  if (waiting) {
    second = t("inUse");
  } else if (progress && mine?.state === "not_today") {
    second = toward;
  } else if (progress && toward !== null && progress.key !== "ready") {
    second = t("toGoFor", { left: say(progress), reward: insideSentence(toward, language) });
  } else if (progress) {
    second = [toward ?? nearest ?? row?.rewardTitle, say(progress)].filter(Boolean).join(" · ");
  } else if (deal && !hasReward(mine)) {
    second = say(deal);
  }
  // The same words as on the card while staff hand it over.
  const third =
    waiting && mine?.held
      ? t("confirmPoints", { n: mine.held })
      : progress && mine?.state === "not_today"
        ? say(progress)
        : null;
  const words = (
    <>
      <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
      {second !== null ? (
        <Text style={[styles.body, { color: colors.textSoft }]}>{second}</Text>
      ) : null}
      {third !== null ? (
        <Text style={[styles.body, { color: colors.textSoft }]}>{third}</Text>
      ) : null}
    </>
  );
  const box = [styles.box, { backgroundColor: colors.card, borderColor: colors.border }];
  const spoken = [title, second, third].filter(Boolean).join(". ");
  if (mine === null) {
    return (
      <View accessible accessibilityLabel={spoken} style={box} testID="loyalty-line">
        {words}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      onPress={() => router.push(`/loyalty/${encodeURIComponent(mine.cardId)}` as never)}
      style={({ pressed }) => [...box, pressed && styles.pressed]}
      testID="loyalty-line"
    >
      {words}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 14, borderWidth: 1, marginTop: 12, paddingHorizontal: 14, paddingVertical: 12 },
  title: { fontSize: 15, fontWeight: "700", lineHeight: 21 },
  body: { fontSize: 14, lineHeight: 20, marginTop: 1 },
  pressed: { opacity: 0.72 },
});
