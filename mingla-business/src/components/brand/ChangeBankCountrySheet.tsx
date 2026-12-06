/**
 * #4736 S4 (design §2, §5) — "Change bank country?" confirm sheet, phones
 * only. States: idle → busy ("Switching…") → done (sheet closes, toast) |
 * refused (details already submitted: the locked answer, Contact support) |
 * offline (nothing changed: Try again). The parent renders it inside its own
 * tree (sub-sheet rule) and owns what happens after `onDone`.
 *
 * Copy never names the payment partner and never says "business".
 */
import React, { useEffect, useState } from "react";
import { AccessibilityInfo, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { color, radius, space, type } from "../../constants/designSystem";
import type { PayoutCountryChangeOutcome } from "../../services/brandSetupService";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { secureSetupT } from "../stripe/secureSetupCopy";
import { flagEmoji, payoutCountryOption } from "./payoutCountryOptions";

export interface ChangeBankCountrySheetProps {
  visible: boolean;
  from: string;
  to: string;
  /** Calls brand-stripe-onboard change_country (changeBrandPayoutCountry). */
  change: (to: string) => Promise<PayoutCountryChangeOutcome>;
  onClose: () => void;
  /** The country changed; the parent refreshes and moves on. */
  onDone: (to: string) => void;
  /** The server said the country is set for good: the parent shows it locked. */
  onRefused: () => void;
  onSupport: () => void;
}

type Phase = "idle" | "busy" | "refused" | "forbidden" | "offline";

/** Best effort, loaded on use: a module-scope expo import breaks the render suites. */
const notifyHaptic = (kind: "success" | "warning"): void => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Haptics = require("expo-haptics") as typeof import("expo-haptics");
    void Promise.resolve(
      Haptics.notificationAsync(
        kind === "success" ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning,
      ),
    ).catch((error: unknown) => console.warn("[haptics] unavailable", error));
  } catch (error) {
    console.warn("[haptics] unavailable", error);
  }
};

const haptic = notifyHaptic;

const nameOf = (code: string): string => payoutCountryOption(code)?.name ?? code;

export const ChangeBankCountrySheet: React.FC<ChangeBankCountrySheetProps> = ({
  visible,
  from,
  to,
  change,
  onClose,
  onDone,
  onRefused,
  onSupport,
}) => {
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>("idle");
  useEffect(() => {
    if (visible) setPhase("idle");
  }, [visible, to]);

  const fromName = nameOf(from);
  const toName = nameOf(to);
  const currency = payoutCountryOption(to)?.currency ?? "";

  const confirm = async (): Promise<void> => {
    if (phase === "busy") return;
    setPhase("busy");
    try {
      AccessibilityInfo.announceForAccessibility(secureSetupT("countryChange.announceSwitching"));
    } catch (error) {
      console.warn("[ChangeBankCountrySheet] announcement unavailable", error);
    }
    let outcome: PayoutCountryChangeOutcome;
    try {
      outcome = await change(to);
    } catch (error) {
      console.warn("[ChangeBankCountrySheet] change failed", error);
      outcome = "offline";
    }
    if (outcome === "changed") {
      haptic("success");
      setPhase("idle");
      onDone(to);
      return;
    }
    haptic("warning");
    setPhase(outcome);
    if (outcome === "refused") onRefused();
  };

  const row = (label: string, code: string): React.ReactElement => (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{`${flagEmoji(code)} ${nameOf(code)} · ${payoutCountryOption(code)?.currency ?? ""}`}</Text>
    </View>
  );

  return (
    <Sheet visible={visible} onClose={onClose} snapPoint={0.85} testID="change-bank-country-sheet">
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom, 16) + 24 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        testID="change-bank-country-scroll"
      >
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            {secureSetupT("countryChange.sheetTitle")}
          </Text>
          <Button
            label={secureSetupT("countryChange.close")}
            onPress={onClose}
            variant="ghost"
            size="sm"
            accessibilityLabel={secureSetupT("countryChange.close")}
            testID="change-bank-country-close"
          />
        </View>
        <View style={styles.rows}>
          {row(secureSetupT("countryChange.now"), from)}
          <View style={styles.hairline} />
          {row(secureSetupT("countryChange.new"), to)}
        </View>
        <View style={styles.bullets}>
          <Text style={styles.bullet}>{`• ${secureSetupT("countryChange.bulletClose", { from: fromName })}`}</Text>
          <Text style={styles.bullet}>{`• ${secureSetupT("countryChange.bulletNext", { to: toName })}`}</Text>
          <Text style={styles.bullet}>{`• ${secureSetupT("countryChange.bulletCurrency", { currency })}`}</Text>
        </View>
        {phase === "refused" || phase === "offline" || phase === "forbidden" ? (
          <View style={styles.note} accessibilityRole="alert" testID={`change-bank-country-${phase}`}>
            <Icon name="flag" size={18} color={color.errorText} />
            <Text style={styles.noteText}>
              {secureSetupT(
                phase === "refused"
                  ? "countryChange.refused"
                  : phase === "forbidden"
                    ? "countryChange.forbidden"
                    : "countryChange.offline",
              )}
            </Text>
          </View>
        ) : null}
        <View style={styles.actions}>
          {phase === "refused" || phase === "forbidden" ? (
            <Button
              label={secureSetupT("secureSetup.contactSupport")}
              onPress={onSupport}
              variant="primary"
              size="lg"
              fullWidth
              accessibilityLabel={secureSetupT("secureSetup.contactSupportA11y")}
              testID="change-bank-country-support"
            />
          ) : (
            <Button
              label={phase === "busy" ? secureSetupT("countryChange.busy") : secureSetupT("countryChange.confirm", { to: toName })}
              onPress={(): void => void confirm()}
              variant="primary"
              size="lg"
              fullWidth
              loading={phase === "busy"}
              disabled={phase === "busy"}
              accessibilityLabel={secureSetupT("countryChange.confirmA11y", { to: toName })}
              testID="change-bank-country-confirm"
            />
          )}
          <Button
            label={secureSetupT("countryChange.keep", { from: fromName })}
            onPress={onClose}
            variant="secondary"
            size="md"
            fullWidth
            disabled={phase === "busy"}
            accessibilityLabel={secureSetupT("countryChange.keep", { from: fromName })}
            testID="change-bank-country-keep"
          />
        </View>
      </ScrollView>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  body: { paddingTop: space[2], paddingHorizontal: space[5], paddingBottom: 48, gap: space[4] },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] },
  title: {
    flex: 1,
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  rows: { backgroundColor: color.fill.inset, borderRadius: radius.md },
  row: { paddingVertical: 12, paddingHorizontal: 14, gap: 2 },
  rowLabel: { fontSize: 12, lineHeight: 16, fontWeight: "600", letterSpacing: 0.7, color: color.text2 },
  rowValue: { fontSize: type.body.fontSize, lineHeight: type.body.lineHeight, color: color.text1 },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  bullets: { gap: 6 },
  bullet: { fontSize: type.small.fontSize, lineHeight: type.small.lineHeight, color: color.text2 },
  note: {
    flexDirection: "row",
    gap: space[2],
    alignItems: "flex-start",
    padding: 12,
    borderRadius: 12,
    backgroundColor: color.solidTint.error,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.errorLine,
  },
  noteText: { flex: 1, fontSize: type.small.fontSize, lineHeight: type.small.lineHeight, color: color.text1 },
  actions: { gap: space[2] },
});

export default ChangeBankCountrySheet;
