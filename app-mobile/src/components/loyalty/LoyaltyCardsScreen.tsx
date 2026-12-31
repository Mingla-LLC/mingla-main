/** #5022 — every loyalty card you have, in the order the server sends them. */
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import type { LoyaltyCardRow } from "@mingla/loyalty-contract";

import { useIsOnline, useLoyaltyCards } from "../../hooks/useLoyalty";
import { useReturnToStartOnSignOut } from "../../hooks/useReturnToStartOnSignOut";
import { useAppStore } from "../../store/appStore";
import { cardRowWords } from "../../utils/loyaltyModel";
import { HostBackdrop, StampDots } from "./LoyaltyHero";
import {
  LoyaltyFreshness,
  LoyaltyLoading,
  LoyaltyMessage,
  LoyaltyPage,
  LoyaltySignIn,
  useLoyaltyWords,
} from "./loyaltyParts";
import { LoyaltyText as Text } from "./loyaltyText";

function CardTile({
  row,
  onOpen,
}: {
  row: LoyaltyCardRow;
  onOpen: () => void;
}): React.ReactElement {
  const { say } = useLoyaltyWords();
  const line = say(cardRowWords(row));
  /** Why it can't be used now: a sentence of its own, never the label of something to tap. */
  const wait = row.reason != null;
  const loud = !wait && (row.state === "ready" || row.state === "held");
  const collecting = row.state === "collecting" || row.state === "closing";
  const under = [row.rewardTitle, loud || wait ? null : line].filter(Boolean).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.brandName, row.rewardTitle, line].filter(Boolean).join(". ")}
      onPress={onOpen}
      style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
      testID={`loyalty-card-${row.cardId}`}
    >
      <HostBackdrop look={row.look}>
        <Text style={styles.name}>{row.brandName}</Text>
        {under !== "" ? <Text style={styles.reward}>{under}</Text> : null}
        {wait ? <Text style={styles.reward}>{line}</Text> : null}
        {loud ? (
          <View style={styles.pill}>
            <Text style={styles.pillText}>{line}</Text>
          </View>
        ) : collecting && row.kind === "visits" && row.have != null && row.need != null ? (
          <StampDots have={row.have} need={row.need} />
        ) : null}
      </HostBackdrop>
    </Pressable>
  );
}

export function LoyaltyCardsScreen(): React.ReactElement {
  useReturnToStartOnSignOut();
  const { t } = useLoyaltyWords();
  const router = useRouter();
  const userId = useAppStore((state) => state.user?.id ?? null);
  const online = useIsOnline();
  const query = useLoyaltyCards(userId);
  const retry = { label: t("retry"), onPress: () => void query.refetch() };

  let body: React.ReactNode;
  if (userId === null) {
    body = <LoyaltySignIn path="/loyalty" />;
  } else if (query.data !== undefined) {
    body = (
      <>
        <LoyaltyFreshness online={online} failed={query.isError} updatedAt={query.dataUpdatedAt} />
        {query.data.cards.length === 0 && query.data.on === false ? (
          <LoyaltyMessage
            title={t("offTitle")}
            action={{ label: t("offAction"), onPress: () => router.replace("/" as never) }}
          />
        ) : query.data.cards.length === 0 ? (
          <LoyaltyMessage title={t("emptyTitle")} body={t("emptyBody")} />
        ) : (
          query.data.cards.map((row) => (
            <CardTile
              key={row.cardId}
              row={row}
              onOpen={() => router.push(`/loyalty/${encodeURIComponent(row.cardId)}` as never)}
            />
          ))
        )}
      </>
    );
  } else if (!online) {
    body = <LoyaltyMessage title={t("offlineTitle")} body={t("offlineBody")} action={retry} />;
  } else if (query.isError) {
    body = <LoyaltyMessage title={t("errorTitle")} body={t("errorBody")} action={retry} />;
  } else {
    body = <LoyaltyLoading label={t("loading")} />;
  }

  return (
    <LoyaltyPage
      big
      title={t("title")}
      backTo="/"
      onRefresh={userId === null ? undefined : () => query.refetch()}
    >
      {body}
    </LoyaltyPage>
  );
}

const styles = StyleSheet.create({
  tile: { marginBottom: 12 },
  pressed: { opacity: 0.8 },
  name: { color: "#ffffff", fontSize: 20, fontWeight: "800", lineHeight: 26 },
  reward: { color: "#ffffff", fontSize: 16, lineHeight: 22, marginTop: 2 },
  pill: {
    alignSelf: "flex-start",
    backgroundColor: "#eb7825",
    borderRadius: 9,
    marginTop: 8,
    maxWidth: "100%",
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  pillText: { color: "#1a0f06", fontSize: 15, fontWeight: "700", lineHeight: 20 },
});
