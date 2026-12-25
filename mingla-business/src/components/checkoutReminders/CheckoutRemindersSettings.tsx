/**
 * #4928 S2 — "Checkout reminders" (design §3, Event settings; spec §4.5, SC-E5, SC-E6).
 *
 * One self-contained screen body for two places:
 *  - mode "event": one event's reminders, timings and the second reminder's code;
 *  - mode "brand": the brand default every new event follows (no code: codes are per event).
 *
 * Colours follow `useHostShellTheme` (dark, like the Edit brand sections around it).
 * Every change saves at once; a refused save puts the last stored value back with a toast.
 * Preview the emails is not offered in this slice (it needs a render endpoint).
 */
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { radius, space, type } from "../../constants/designSystem";
import { useHostShellTheme, type HostTheme } from "../../hooks/useHostTheme";
import {
  useCheckoutReminderSettings,
  useSaveCheckoutReminderSettings,
} from "../../hooks/useCheckoutReminderSettings";
import {
  FIRST_REMINDER_MINUTES,
  SECOND_REMINDER_MINUTES,
} from "../../constants/checkoutReminderTimings";
import type {
  CheckoutReminderSettings,
  ReminderCode,
  SetReminderSettingsInput,
} from "../../services/unfinishedHostService";
import { formatCurrency } from "../../utils/currency";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Icon } from "../ui/Icon";
import { PickerSheetHead } from "../ui/PickerSheetHead";
import { FitSheet } from "../ui/FitSheet";
import { Spinner } from "../ui/Spinner";
import { Switch } from "../ui/Switch";
import { Toast } from "../ui/Toast";

export interface CheckoutRemindersSettingsProps {
  mode: "event" | "brand";
  brandId: string;
  /** The server event id (mode "event"). */
  eventId?: string | null;
  brandName: string;
  onBack: () => void;
}

export const hoursLabel = (minutes: number): string => {
  const hours = minutes / 60;
  return `${hours} ${hours === 1 ? "hour" : "hours"} after`;
};

export const codeLabel = (code: ReminderCode): string => {
  if (code.valueBps !== null) return `${code.code} · ${code.valueBps / 100}% off`;
  if (code.valueMinor !== null && code.currency !== null) {
    return `${code.code} · ${formatCurrency(code.valueMinor / 100, code.currency)} off`;
  }
  return code.code;
};

type Picker = "first" | "second" | "code" | null;
const NONE = "none";

export const CheckoutRemindersSettings: React.FC<CheckoutRemindersSettingsProps> = ({
  mode,
  brandId,
  eventId = null,
  brandName,
  onBack,
}) => {
  const theme = useHostShellTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const scopeEventId = mode === "event" ? eventId : null;
  const query = useCheckoutReminderSettings(brandId, scopeEventId);
  const [toast, setToast] = useState<string | null>(null);
  const save = useSaveCheckoutReminderSettings(() =>
    setToast("Couldn't save your reminder settings. Try again."),
  );
  const [picker, setPicker] = useState<Picker>(null);

  const stored: CheckoutReminderSettings | undefined = query.data;
  const current = (() => {
    if (stored === undefined) return null;
    const base =
      mode === "event" && stored.event !== null
        ? stored.event
        : { ...stored.brand, reminder2DiscountId: null };
    // While a save is in flight the screen shows what was asked for.
    if (save.isPending && save.variables !== undefined) {
      const v = save.variables;
      return {
        enabled: v.enabled,
        firstAfterMin: v.firstAfterMin,
        secondAfterMin: v.secondAfterMin,
        reminder2DiscountId: v.reminder2DiscountId,
      };
    }
    return base;
  })();

  const commit = useCallback(
    (patch: Partial<Omit<SetReminderSettingsInput, "brandId" | "eventId">>): void => {
      if (current === null) return;
      save.mutate({
        brandId,
        eventId: scopeEventId,
        enabled: current.enabled,
        firstAfterMin: current.firstAfterMin,
        secondAfterMin: current.secondAfterMin,
        reminder2DiscountId: mode === "event" ? current.reminder2DiscountId : null,
        ...patch,
      });
    },
    [brandId, current, mode, save, scopeEventId],
  );

  const codes = stored?.codes ?? [];
  const chosenCode = codes.find((c) => c.id === current?.reminder2DiscountId) ?? null;

  const header = (
    <View style={styles.header}>
      <Pressable
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel="Back"
        hitSlop={8}
        style={styles.back}
        testID="checkout-reminders-back"
      >
        <Icon name="chevL" size={20} color={theme.text1} />
      </Pressable>
      <Text style={styles.title} numberOfLines={1}>
        {mode === "event" ? "Checkout reminders" : "Checkout reminders for new events"}
      </Text>
    </View>
  );

  if (query.isLoading) {
    return (
      <View style={styles.host} testID="checkout-reminders-loading">
        {header}
        <View style={styles.center}>
          <Spinner size={36} />
        </View>
      </View>
    );
  }

  if (query.isError || current === null) {
    return (
      <View style={styles.host} testID="checkout-reminders-error">
        {header}
        <View style={styles.center}>
          <Text style={styles.body}>We couldn't load your reminder settings.</Text>
          <Pressable
            onPress={() => void query.refetch()}
            accessibilityRole="button"
            accessibilityLabel="Try again"
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText} numberOfLines={1}>
              Try again
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const options =
    picker === "first"
      ? FIRST_REMINDER_MINUTES.map((m) => ({ key: String(m), label: hoursLabel(m) }))
      : picker === "second"
        ? SECOND_REMINDER_MINUTES.map((m) => ({ key: String(m), label: hoursLabel(m) }))
        : picker === "code"
          ? [{ key: NONE, label: "None" }, ...codes.map((c) => ({ key: c.id, label: codeLabel(c) }))]
          : [];
  const selectedKey =
    picker === "first"
      ? String(current.firstAfterMin)
      : picker === "second"
        ? String(current.secondAfterMin)
        : (current.reminder2DiscountId ?? NONE);
  const pickerTitle =
    picker === "first" ? "First reminder" : picker === "second" ? "Second reminder" : "Discount in second reminder";

  const choose = (key: string): void => {
    if (picker === "first") commit({ firstAfterMin: Number(key) as SetReminderSettingsInput["firstAfterMin"] });
    if (picker === "second") commit({ secondAfterMin: Number(key) as SetReminderSettingsInput["secondAfterMin"] });
    if (picker === "code") commit({ reminder2DiscountId: key === NONE ? null : key });
    setPicker(null);
  };

  const row = (input: {
    title: string;
    value: string;
    onPress: () => void;
    testID: string;
    divider: boolean;
  }): React.ReactElement => (
    <Pressable
      onPress={input.onPress}
      disabled={save.isPending}
      accessibilityRole="button"
      accessibilityLabel={`${input.title}, ${input.value}. Change`}
      style={({ pressed }) => [styles.row, input.divider && styles.divider, pressed && styles.pressed]}
      testID={input.testID}
    >
      <Text style={styles.rowTitle} numberOfLines={1}>
        {input.title}
      </Text>
      <Text style={styles.rowValue} numberOfLines={1}>
        {input.value}
      </Text>
      <Icon name="chevR" size={16} color={theme.text3} />
    </Pressable>
  );

  return (
    <View style={styles.host} testID={`checkout-reminders-${mode}`}>
      {header}
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.sectionLabel}>CHECKOUT REMINDERS</Text>
        <View style={styles.group}>
          <View style={[styles.row, current.enabled && styles.divider]}>
            <View style={styles.rowCopy}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                Remind people who don't finish
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {`Up to 2 emails from ${brandName}`}
              </Text>
            </View>
            <Switch
              value={current.enabled}
              onValueChange={(next) => commit({ enabled: next })}
              disabled={save.isPending}
              accessibilityLabel="Remind people who don't finish"
              testID="checkout-reminders-switch"
              scheme={theme.scheme}
            />
          </View>
          {current.enabled ? (
            <>
              {row({
                title: "First reminder",
                value: hoursLabel(current.firstAfterMin),
                onPress: () => setPicker("first"),
                testID: "checkout-reminders-first",
                divider: true,
              })}
              {row({
                title: "Second reminder",
                value: hoursLabel(current.secondAfterMin),
                onPress: () => setPicker("second"),
                testID: "checkout-reminders-second",
                divider: mode === "event",
              })}
              {mode === "event"
                ? row({
                    title: "Discount in second reminder",
                    value: chosenCode === null ? "None" : chosenCode.code,
                    onPress: () => setPicker("code"),
                    testID: "checkout-reminders-code",
                    divider: false,
                  })
                : null}
            </>
          ) : null}
        </View>

        {!current.enabled && mode === "event" ? (
          <View style={styles.offNotice} testID="checkout-reminders-off">
            <Text style={styles.offText}>Reminders are off for this event</Text>
            <Pressable
              onPress={() => commit({ enabled: true })}
              disabled={save.isPending}
              accessibilityRole="button"
              accessibilityLabel="Turn on"
              style={styles.secondaryButton}
              testID="checkout-reminders-turn-on"
            >
              <Text style={styles.secondaryButtonText} numberOfLines={1}>
                Turn on
              </Text>
            </Pressable>
          </View>
        ) : null}

        <Text style={styles.hint}>
          {mode === "event"
            ? "Reminders stop when they buy, the event sells out, sales close or it starts. Set the default for new events in Brand settings."
            : "New events start with these settings. Reminders stop when they buy, the event sells out, sales close or it starts."}
        </Text>
      </ScrollView>

      <FitSheet
        visible={picker !== null}
        onClose={() => setPicker(null)}
        panelBackground={theme.field}
        testID="checkout-reminders-sheet"
        header={
          <View style={styles.sheetHead}>
            <PickerSheetHead
              title={pickerTitle}
              onClose={() => setPicker(null)}
              palette={{ primaryText: theme.text1, card: theme.field }}
            />
          </View>
        }
      >
        <View style={styles.sheetBody}>
          {options.map((option) => {
            const on = option.key === selectedKey;
            return (
              <Pressable
                key={option.key}
                onPress={() => choose(option.key)}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={option.label}
                style={[styles.option, on && styles.optionOn]}
                testID={`checkout-reminders-option-${option.key}`}
              >
                <Text style={[styles.optionText, on && styles.optionTextOn]} numberOfLines={1}>
                  {option.label}
                </Text>
                {on ? <Icon name="check" size={16} color={theme.text1} /> : null}
              </Pressable>
            );
          })}
        </View>
      </FitSheet>

      <Toast
        visible={toast !== null}
        kind="error"
        message={toast ?? ""}
        onDismiss={() => setToast(null)}
      />
    </View>
  );
};

const makeStyles = (theme: HostTheme) =>
  StyleSheet.create({
    host: { flex: 1, backgroundColor: theme.canvas },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: space[2],
      paddingHorizontal: space[4],
      paddingVertical: space[3],
    },
    back: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    title: { ...type.h2, color: theme.text1, flexShrink: 1 },
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], padding: space[6] },
    body: { ...type.body, color: theme.text2, textAlign: "center" },
    content: { paddingHorizontal: space[4], paddingBottom: space[8], gap: space[3] },
    sectionLabel: { ...type.label, color: theme.text3, marginTop: space[2] },
    group: {
      backgroundColor: theme.field,
      borderColor: theme.line,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radius.lg,
      overflow: "hidden",
    },
    row: {
      minHeight: 56,
      flexDirection: "row",
      alignItems: "center",
      gap: space[3],
      paddingHorizontal: space[4],
      paddingVertical: space[2],
    },
    divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.line },
    pressed: { opacity: 0.7 },
    rowCopy: { flex: 1, minWidth: 0, gap: 2 },
    rowTitle: { ...type.body, color: theme.text1, flexShrink: 1 },
    rowSub: { ...type.caption, color: theme.text3 },
    rowValue: { ...type.small, color: theme.text2, marginLeft: "auto" },
    offNotice: {
      backgroundColor: theme.neutralFill,
      borderColor: theme.line,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radius.lg,
      padding: space[4],
      gap: space[3],
    },
    offText: { ...type.body, color: theme.text1 },
    secondaryButton: {
      height: 44,
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: theme.secondaryBorder,
      backgroundColor: theme.secondaryFill,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: space[5],
      alignSelf: "stretch",
    },
    secondaryButtonText: { ...type.body, fontWeight: "600", color: theme.secondaryText },
    hint: { ...type.caption, color: theme.text3 },
    sheetHead: { paddingHorizontal: space[4], paddingVertical: space[2] },
    sheetBody: { paddingHorizontal: space[4], paddingBottom: space[8], gap: space[2] },
    option: {
      minHeight: 52,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: space[4],
      borderRadius: radius.md,
    },
    optionOn: { backgroundColor: theme.neutralFill, borderWidth: 1, borderColor: theme.line },
    optionText: { ...type.body, color: theme.text2 },
    optionTextOn: { color: theme.text1, fontWeight: "600" },
  });
