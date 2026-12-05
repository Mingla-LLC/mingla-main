/**
 * issue #3281 3e (design §9, Seth 5 Dec 2026) — the last step of "Message
 * {brand}" when the brand has no way to be reached: a drawn sheet (not a
 * system dialog) that hands the booking to Mingla support.
 *
 * Dark, like the ticket screen it opens over: the grabber, "Get help with this
 * booking", why, the booking in its own box, and one "Contact Mingla support"
 * button. Closes by the grabber, a pull down or a tap above it.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

import { BaseBottomSheet } from "../ui/BaseBottomSheet";
import { Icon } from "../ui/Icon";
import {
  PURCHASE_SHEET_BACKGROUND,
  PURCHASE_SHEET_COLORS,
  PURCHASE_SHEET_HANDLE,
} from "./purchaseSheetTheme";

export interface MeetingPointSupportSheetProps {
  visible: boolean;
  brandName: string;
  /** "Island Day Out, Sat 14 Dec, 11:00 · ORD-…" */
  bookingLine: string;
  onClose: () => void;
  onContactSupport: () => void;
}

export function MeetingPointSupportSheet({
  visible,
  brandName,
  bookingLine,
  onClose,
  onContactSupport,
}: MeetingPointSupportSheetProps): React.ReactElement {
  const { t } = useTranslation("purchases");
  return (
    <BaseBottomSheet
      accessibilityLabel={t("ticket.stops.supportTitle")}
      backgroundStyle={PURCHASE_SHEET_BACKGROUND}
      enablePanDownToClose
      handleStyle={PURCHASE_SHEET_HANDLE}
      onClose={onClose}
      scrollMode="view"
      snapPoints={["40%"]}
      theme="dark"
      visible={visible}
      wrapInRNModal
    >
      <View style={styles.body} testID="meeting-point-support-sheet">
        <Text accessibilityRole="header" style={styles.title}>
          {t("ticket.stops.supportTitle")}
        </Text>
        <Text style={styles.why}>{t("ticket.stops.supportWhy", { brand: brandName })}</Text>
        {bookingLine.trim().length > 0 ? (
          <View style={styles.booking}>
            <Text style={styles.bookingText} selectable>
              {t("ticket.stops.supportBooking", { booking: bookingLine })}
            </Text>
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("ticket.stops.supportAction")}
          onPress={onContactSupport}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          testID="meeting-point-support-contact"
        >
          <Icon name="help-circle-outline" size={16} color={PURCHASE_SHEET_COLORS.text} />
          <Text style={styles.actionText}>{t("ticket.stops.supportAction")}</Text>
        </Pressable>
      </View>
    </BaseBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 18, paddingBottom: 30, paddingTop: 4 },
  title: {
    color: PURCHASE_SHEET_COLORS.text,
    fontSize: 19,
    fontWeight: "700",
    marginBottom: 4,
  },
  why: {
    color: PURCHASE_SHEET_COLORS.textSecondary,
    fontSize: 13.5,
    lineHeight: 19,
    marginBottom: 6,
  },
  booking: {
    backgroundColor: "rgba(255,255,255,0.06)",
    borderColor: PURCHASE_SHEET_COLORS.border,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  bookingText: { color: PURCHASE_SHEET_COLORS.text, fontSize: 14.5, lineHeight: 21 },
  action: {
    alignItems: "center",
    backgroundColor: PURCHASE_SHEET_COLORS.accent,
    borderRadius: 999,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    marginTop: 16,
    minHeight: 46,
  },
  actionText: { color: PURCHASE_SHEET_COLORS.text, fontSize: 14.5, fontWeight: "800" },
  pressed: { opacity: 0.72 },
});

export default MeetingPointSupportSheet;
