/**
 * #4734 design 07: Hand to a teammate. Opened from ••• Manage on a chat that
 * is mine or that nobody has. Lists the enabled rota (Available or Away);
 * picking someone makes them the holder. Loading, empty and error (with Try
 * again) states; closes on an outside tap. Loads with the support thread
 * (never in the boot chunk).
 */
import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";

import { color, radius, space } from "../../constants/designSystem";
import { useBusinessMediaTranslation } from "../../i18n";
import {
  handSupportTicket,
  listSupportTeammates,
  type SupportHandOffResult,
  type SupportTeammate,
} from "../../services/supportStaffService";
import { Button } from "../ui/Button";
import { FitSheet } from "../ui/FitSheet";
import { AvatarLetters } from "../ui/AvatarLetters";

export const supportHandOffKeys = {
  teammates: ["support", "teammates"] as const,
};

export interface SupportHandOffSheetProps {
  visible: boolean;
  /** #4969: fires once the sheet has really gone (a native alert may then be raised). */
  onDismissed?: () => void;
  ticketId: string;
  onClose: () => void;
  /** After the server answered: a hand-off went through, or someone else has the chat. */
  onSettled: (result: SupportHandOffResult) => void;
}

export function SupportHandOffSheet({ visible, onDismissed, ticketId, onClose, onSettled }: SupportHandOffSheetProps): React.ReactElement {
  const { t } = useBusinessMediaTranslation();
  const { data, isLoading, isError, refetch, isRefetching } = useQuery<SupportTeammate[]>({
    queryKey: supportHandOffKeys.teammates,
    queryFn: listSupportTeammates,
    enabled: visible,
    staleTime: 30 * 1000,
    retry: false,
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  const pick = useCallback(async (mate: SupportTeammate): Promise<void> => {
    if (busyId !== null) return;
    setBusyId(mate.userId);
    try {
      onSettled(await handSupportTicket(ticketId, mate.userId));
    } finally {
      setBusyId(null);
    }
  }, [busyId, ticketId, onSettled]);

  const teammates = data ?? [];
  let body: React.ReactElement;
  if (isLoading || isRefetching) {
    body = (
      <View style={styles.state} accessibilityRole="progressbar" accessibilityLabel={t("chat.hand_loading")} testID="support-hand-loading">
        <ActivityIndicator color={color.text1} />
        <Text style={styles.stateText}>{t("chat.hand_loading")}</Text>
      </View>
    );
  } else if (isError) {
    body = (
      <View style={styles.state} testID="support-hand-error">
        <Text style={styles.stateText}>{t("chat.hand_error")}</Text>
        <Button label={t("chat.hand_retry")} variant="secondary" onPress={() => void refetch()} testID="support-hand-retry" />
      </View>
    );
  } else if (teammates.length === 0) {
    body = (
      <View style={styles.state} testID="support-hand-empty">
        <Text style={styles.stateText}>{t("chat.hand_empty")}</Text>
      </View>
    );
  } else {
    body = (
      <View style={styles.list}>
        {teammates.map((mate) => {
          const state = mate.available ? t("chat.hand_available") : t("chat.hand_away");
          return (
            <Pressable
              key={mate.userId}
              accessibilityRole="button"
              accessibilityLabel={t("chat.hand_row_a11y", { name: mate.name, state })}
              accessibilityState={{ disabled: busyId !== null, busy: busyId === mate.userId }}
              disabled={busyId !== null}
              onPress={() => void pick(mate)}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              testID={`support-hand-mate-${mate.userId}`}
            >
              <View style={styles.avatar}>
                <AvatarLetters style={styles.avatarText}>{initials(mate.name)}</AvatarLetters>
              </View>
              <View style={styles.words}>
                <Text style={styles.name} numberOfLines={1}>{mate.name}</Text>
                <Text style={styles.sub}>{state}</Text>
              </View>
              {busyId === mate.userId
                ? <ActivityIndicator color={color.text1} />
                : <View style={[styles.dot, !mate.available && styles.dotOff]} />}
            </Pressable>
          );
        })}
      </View>
    );
  }

  return (
    <FitSheet visible={visible} onClose={onClose} onDismissed={onDismissed} testID="support-hand-sheet"
      footer={(
        <View style={styles.foot}>
          <Button label={t("chat.hand_cancel")} variant="secondary" onPress={onClose} testID="support-hand-cancel" />
        </View>
      )}>
      <View style={styles.sheet}>
        <Text style={styles.title} accessibilityRole="header">{t("chat.hand_title")}</Text>
        <Text style={styles.sub}>{t("chat.hand_sub")}</Text>
        {body}
      </View>
    </FitSheet>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter((part) => part.length > 0);
  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

const styles = StyleSheet.create({
  sheet: { gap: space[3], padding: space[5], paddingBottom: 0 },
  foot: { paddingHorizontal: space[5], paddingBottom: space[7] },
  title: { color: color.text1, fontSize: 17, fontWeight: "700" },
  sub: { color: color.text2, fontSize: 13 },
  list: { gap: space[1] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 52, paddingVertical: space[2], paddingHorizontal: space[2], borderRadius: radius.md },
  rowPressed: { backgroundColor: color.card3 },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: color.card3, alignItems: "center", justifyContent: "center" },
  avatarText: { color: color.text1, fontSize: 12, fontWeight: "700" },
  words: { flex: 1, gap: 2 },
  name: { color: color.text1, fontSize: 15, fontWeight: "600" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.success },
  dotOff: { backgroundColor: color.line },
  state: { alignItems: "center", gap: space[3], paddingVertical: space[5] },
  stateText: { color: color.text2, fontSize: 14, textAlign: "center" },
});
