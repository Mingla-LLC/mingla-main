/**
 * #5022 — the card itself: the host's photo or colour, their name, and how far
 * along each program is. One visits program draws big stamps with their dates;
 * several programs share the card as rows of dots and bars.
 */
import React, { useState } from "react";
import { LinearGradient } from "expo-linear-gradient";
import { Image, StyleSheet, useWindowDimensions, View } from "react-native";
import type {
  LoyaltyGuestCard,
  LoyaltyGuestProgram,
  LoyaltyGuestVisit,
  LoyaltyLook as HostLook,
} from "@mingla/loyalty-contract";
import { WordRow } from "@mingla/offering-rendering/WordRow";

import { dealWords, heroShade, loyaltyDay } from "../../utils/loyaltyModel";
import { Icon } from "../ui/Icon";
import { useLoyaltyWords } from "./loyaltyParts";
import { LoyaltyText as Text } from "./loyaltyText";

/** The page's margins, the card's border and padding. Three stamps share the rest. */
const AROUND_STAMPS = 74;
const FALLBACK = "#12100E";
const ACCENT = "#eb7825";
/** Dark enough that the host's photo is a mood behind the words, never a shape under them. */
const PHOTO_SHADE = ["rgba(16,9,4,0.66)", "rgba(16,9,4,0.9)"] as const;

/** Photo or colour behind white words, dark enough to read whatever the host picked. */
export function HostBackdrop({
  look,
  children,
}: {
  look: HostLook;
  children: React.ReactNode;
}): React.ReactElement {
  const [broken, setBroken] = useState(false);
  const photo = look.photoUrl !== null && !broken ? look.photoUrl : null;
  return (
    <View style={[styles.hero, { backgroundColor: look.color ?? FALLBACK }]}>
      {photo !== null ? (
        <Image
          accessible={false}
          onError={() => setBroken(true)}
          resizeMode="cover"
          source={{ uri: photo }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {photo !== null ? (
        <LinearGradient colors={PHOTO_SHADE} locations={[0, 0.55]} style={StyleSheet.absoluteFill} />
      ) : (
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: `rgba(0,0,0,${heroShade(look.color ?? FALLBACK)})` },
          ]}
        />
      )}
      <View style={styles.heroBody}>{children}</View>
    </View>
  );
}

export function StampDots({ have, need }: { have: number; need: number }): React.ReactElement {
  return (
    <View style={styles.dots}>
      {Array.from({ length: need }, (_, index) => (
        <View key={index} style={[styles.dot, index < have && styles.dotFull]} />
      ))}
    </View>
  );
}

const HOW_ICON: Record<LoyaltyGuestVisit["how"], string> = {
  ticket: "ticket-outline",
  rsvp: "list-outline",
  guest: "person-outline",
  hand: "create-outline",
  head_start: "flash-outline",
};

function BigStamps({
  program,
  visits,
}: {
  program: LoyaltyGuestProgram;
  visits: LoyaltyGuestVisit[];
}): React.ReactElement {
  const { locale } = useLoyaltyWords();
  const room = (useWindowDimensions().width - AROUND_STAMPS) / 3;
  return (
    <View style={styles.stamps}>
      {Array.from({ length: program.need }, (_, index) => {
        const full = index < program.have;
        const last = index === program.need - 1;
        const day = full ? (program.stampDays[index] ?? null) : null;
        const how = visits.find((visit) => visit.stamp && visit.on === day)?.how;
        return (
          <View key={index} style={styles.stampCell}>
            <View style={[styles.stamp, full ? styles.stampFull : last ? styles.stampGift : styles.stampOpen]}>
              {full ? (
                <Icon name={how ? HOW_ICON[how] : "checkmark"} size={24} color="#1a0f06" />
              ) : last ? (
                <Icon name="gift-outline" size={24} color="#ffffff" />
              ) : (
                <Text allowFontScaling={false} style={styles.stampNumber}>
                  {index + 1}
                </Text>
              )}
            </View>
            {day !== null ? <Text style={styles.stampDay} room={room}>{loyaltyDay(day, locale)}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}

export function LoyaltyHero({ card }: { card: LoyaltyGuestCard }): React.ReactElement {
  const { t, say, language } = useLoyaltyWords();
  // `have` is everything they have, with what's set aside for a held reward in it.
  const programs = card.programs
    .filter((program) => program.stage !== "closed")
    .map((program) => ({ ...program, have: Math.max(0, program.have) }));
  const only = programs.length === 1 && programs[0].kind === "visits" ? programs[0] : null;
  const spoken = (program: LoyaltyGuestProgram): string => {
    const nearest = program.deal.rewards.find((reward) => reward.price === program.need);
    const reward = (program.kind === "visits" ? program.deal.rewards[0] : nearest)?.title ?? "";
    return t(program.kind === "visits" ? "stampsSpoken" : "pointsSpoken", {
      have: program.have,
      need: program.need,
      reward,
    });
  };
  return (
    <HostBackdrop look={card.look}>
      <Text accessibilityRole="header" style={styles.name}>
        {card.brandName}
      </Text>
      {only !== null ? (
        <View accessible accessibilityLabel={spoken(only)}>
          <Text style={styles.sub}>{say(dealWords(only.deal, language) ?? { key: "visits" })}</Text>
          <BigStamps program={only} visits={card.visits} />
        </View>
      ) : (
        programs.map((program, index) => (
          <View
            accessible
            accessibilityLabel={spoken(program)}
            key={program.programId}
            style={[styles.program, index > 0 && styles.programNext]}
          >
            <WordRow style={styles.programHead}>
              <Text style={styles.programName}>
                {program.kind === "visits" ? t("visits") : t("pointsCount", { n: program.have })}
              </Text>
              <Text style={styles.sub}>
                {t(program.kind === "visits" ? "atVisits" : "atPoints", {
                  reward:
                    (program.kind === "visits"
                      ? program.deal.rewards[0]
                      : program.deal.rewards.find((reward) => reward.price === program.need))
                      ?.title ?? "",
                  n: program.need,
                })}
              </Text>
            </WordRow>
            {program.kind === "visits" ? (
              <StampDots have={program.have} need={program.need} />
            ) : (
              <View style={styles.bar}>
                <View
                  style={[
                    styles.barFull,
                    { width: `${Math.min(100, Math.round((100 * program.have) / Math.max(1, program.need)))}%` },
                  ]}
                />
              </View>
            )}
          </View>
        ))
      )}
    </HostBackdrop>
  );
}

const styles = StyleSheet.create({
  hero: {
    borderColor: "rgba(255,255,255,0.12)",
    borderRadius: 22,
    borderWidth: 1,
    overflow: "hidden",
  },
  heroBody: { padding: 18 },
  name: { color: "#ffffff", fontSize: 22, fontWeight: "800", lineHeight: 28 },
  sub: { color: "rgba(255,255,255,0.86)", flexShrink: 1, fontSize: 15, lineHeight: 21 },
  dots: { flexDirection: "row", flexWrap: "wrap", gap: 7, marginTop: 10 },
  dot: {
    borderColor: "rgba(255,255,255,0.62)",
    borderRadius: 8,
    borderWidth: 1.5,
    height: 16,
    width: 16,
  },
  dotFull: { backgroundColor: ACCENT, borderColor: ACCENT },
  stamps: { flexDirection: "row", flexWrap: "wrap", marginTop: 16, rowGap: 14 },
  stampCell: { alignItems: "center", width: "33.33%" },
  stamp: {
    alignItems: "center",
    aspectRatio: 1,
    borderRadius: 27,
    justifyContent: "center",
    maxWidth: 54,
    width: "86%",
  },
  stampFull: { backgroundColor: ACCENT },
  stampOpen: { borderColor: "rgba(255,255,255,0.6)", borderStyle: "dashed", borderWidth: 1.5 },
  stampGift: { borderColor: "#ffffff", borderWidth: 1.5 },
  stampNumber: { color: "rgba(255,255,255,0.86)", fontSize: 18, fontWeight: "700" },
  stampDay: { color: "#ffffff", fontSize: 13, lineHeight: 18, marginTop: 5, textAlign: "center" },
  program: { marginTop: 14 },
  programNext: {
    borderTopColor: "rgba(255,255,255,0.22)",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 14,
  },
  programHead: {
    columnGap: 12,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  programName: { color: "#ffffff", flexShrink: 1, fontSize: 17, fontWeight: "700", lineHeight: 23 },
  bar: {
    backgroundColor: "rgba(255,255,255,0.26)",
    borderRadius: 5,
    height: 10,
    marginTop: 10,
    overflow: "hidden",
  },
  barFull: { backgroundColor: ACCENT, borderRadius: 5, height: 10 },
});
