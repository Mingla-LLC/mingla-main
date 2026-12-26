/**
 * #5022 — a reward in use: what to show staff, how long is left on the server's
 * clock, the ID check and what to give instead. When the time is up, or on
 * "Check now", the card is read again and says what happened.
 */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { LoyaltyGuestReward } from "@mingla/loyalty-contract";

import { clockText, holdLeftMs } from "../../utils/loyaltyModel";
import { LoyaltyButton, useLoyaltyWords } from "./loyaltyParts";
import { LoyaltyText as Text } from "./loyaltyText";
import { useLoyaltyColors } from "./loyaltyTheme";

export function LoyaltyHeldPanel({
  reward,
  brandName,
  serverNow,
  answeredAt,
  checking,
  onCheck,
}: {
  reward: LoyaltyGuestReward & { heldUntil: string };
  brandName: string;
  serverNow: string;
  answeredAt: number;
  checking: boolean;
  onCheck: () => void;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const { t } = useLoyaltyWords();
  const [phoneNow, setPhoneNow] = useState(() => Date.now());
  const left = holdLeftMs(reward.heldUntil, serverNow, answeredAt, phoneNow);
  const over = left === 0;

  useEffect(() => {
    if (over) return undefined;
    const tick = setInterval(() => setPhoneNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [over]);

  const latestCheck = useRef(onCheck);
  latestCheck.current = onCheck;
  useEffect(() => {
    if (over) latestCheck.current();
  }, [over]);

  return (
    <View
      style={[styles.panel, { backgroundColor: c.card, borderColor: c.accent }]}
      testID="loyalty-held"
    >
      <Text accessibilityRole="header" style={[styles.show, { color: c.accentText }]}>
        {over ? t("checking") : t("showStaff")}
      </Text>
      <Text style={[styles.reward, { color: c.text }]}>{reward.title}</Text>
      <Text style={[styles.brand, { color: c.textSoft }]}>{brandName}</Text>
      {over ? null : (
        <>
          <View
            accessible
            accessibilityLabel={`${t("timeLeft")}: ${clockText(left)}`}
            style={styles.clock}
          >
            <Text style={[styles.clockLabel, { color: c.textSoft }]}>{t("timeLeft")}</Text>
            <Text style={[styles.clockText, { color: c.text }]}>{clockText(left)}</Text>
          </View>
          {reward.checkId ? (
            <View style={[styles.id, { backgroundColor: c.accentTint }]}>
              <Text style={[styles.idTitle, { color: c.text }]}>{t("checkId")}</Text>
              {reward.swapTitle !== null ? (
                <Text style={[styles.body, { color: c.text }]}>
                  {t("swap", { swap: reward.swapTitle })}
                </Text>
              ) : null}
            </View>
          ) : null}
          <Text style={[styles.body, styles.gap, { color: c.textSoft }]}>{t("showStaffBody")}</Text>
          <Text style={[styles.body, { color: c.textSoft }]}>{t("canLeave")}</Text>
          {reward.pointsPrice !== null ? (
            <Text style={[styles.body, { color: c.textSoft }]}>{t("confirmPoints", { n: reward.pointsPrice })}</Text>
          ) : null}
        </>
      )}
      <LoyaltyButton
        quiet
        busy={checking}
        label={t("checkNow")}
        onPress={onCheck}
        style={styles.check}
        testID="loyalty-check-now"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { borderRadius: 22, borderWidth: 2, marginBottom: 14, padding: 18 },
  show: { fontSize: 16, fontWeight: "700", lineHeight: 22 },
  reward: { fontSize: 28, fontWeight: "800", letterSpacing: -0.4, lineHeight: 34, marginTop: 4 },
  brand: { fontSize: 16, lineHeight: 22, marginTop: 2 },
  clock: { marginTop: 14 },
  clockLabel: { fontSize: 14, fontWeight: "600", lineHeight: 20 },
  clockText: { fontSize: 44, fontVariant: ["tabular-nums"], fontWeight: "800", lineHeight: 52 },
  id: { borderRadius: 14, marginTop: 14, paddingHorizontal: 14, paddingVertical: 12 },
  idTitle: { fontSize: 17, fontWeight: "800", lineHeight: 23 },
  body: { fontSize: 15, lineHeight: 21 },
  gap: { marginTop: 14 },
  check: { marginTop: 16 },
});
