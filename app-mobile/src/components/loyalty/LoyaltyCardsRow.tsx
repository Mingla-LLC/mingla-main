/**
 * #5022 — "Loyalty cards" on Profile, under Purchases. Drawn only for someone
 * who has a card: no card, no switch, no answer yet and an error all look the
 * same here, which is nothing at all.
 */
import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { WordRow } from "@mingla/offering-rendering/WordRow";

import { useLoyaltyCards } from "../../hooks/useLoyalty";
import { rewardsReadyWords } from "../../utils/loyaltyModel";
import { PROFILE_SERVER_DRIVEN_STALE_MS } from "../profile/profileFreshness";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { useLoyaltyWords } from "./loyaltyParts";
import { LoyaltyText as Text } from "./loyaltyText";

export function LoyaltyCardsRow({
  userId,
  onOpen,
}: {
  userId: string | null | undefined;
  onOpen: () => void;
}): React.ReactElement | null {
  const { t, say } = useLoyaltyWords();
  const { data } = useLoyaltyCards(userId, { staleTime: PROFILE_SERVER_DRIVEN_STALE_MS });
  if (!userId || data === undefined || data.cards.length === 0) return null;
  const ready = rewardsReadyWords(data.rewardsReady);
  const value = ready === null ? null : say(ready);
  return (
    <GlassCard variant="base">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={value === null ? t("title") : `${t("title")}. ${value}`}
        onPress={onOpen}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        testID="profile-loyalty-row"
      >
        <WordRow style={styles.words}>
          <Text style={styles.title}>{t("title")}</Text>
          {value !== null ? <Text style={styles.value}>{value}</Text> : null}
        </WordRow>
        <Icon name="chevron-forward" size={18} color="rgba(255,255,255,0.72)" />
      </Pressable>
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 44 },
  words: {
    alignItems: "center",
    columnGap: 12,
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  title: { color: "#ffffff", flexShrink: 1, fontSize: 19, fontWeight: "700", lineHeight: 25 },
  value: { color: "#eb7825", flexShrink: 1, fontSize: 14, fontWeight: "700", lineHeight: 20 },
  pressed: { opacity: 0.72 },
});
