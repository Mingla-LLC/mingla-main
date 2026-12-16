/**
 * #4928 S2 — the "Checkout reminders" entry row on an event's edit screen and on the brand edit
 * screen (brand default). It shows the state ("On · 1 h and 24 h" or "Off") and opens the
 * Checkout reminders settings (`?section=checkout-reminders`). Same row look as the "Guest questions"
 * row (GlassCard row, title + one caption line, chevron). Loaded on demand by both screens.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { color, space, type } from "../../constants/designSystem";
import { useCheckoutReminderSettings } from "../../hooks/useCheckoutReminderSettings";
import type {
  CheckoutReminderSettings,
  ReminderTimings,
} from "../../services/unfinishedCheckoutService";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";

const hoursLabel = (minutes: number): string => `${Math.round(minutes / 60)} h`;

/** "On · 1 h and 24 h" or "Off"; an event with no row of its own follows the brand default. */
export const checkoutRemindersSubtitle = (
  settings: CheckoutReminderSettings,
  scope: "event" | "brand",
): string => {
  const t: ReminderTimings =
    scope === "event" && settings.event !== null ? settings.event : settings.brand;
  return t.enabled
    ? `On · ${hoursLabel(t.firstAfterMin)} and ${hoursLabel(t.secondAfterMin)}`
    : "Off";
};

export interface CheckoutRemindersEntryRowProps {
  brandId: string;
  /** The event (server id) for an event edit screen; null for the brand default. */
  eventId: string | null;
  /** Event edit route id (`/event/{id}/edit`); only used when `eventId` is set. */
  eventRouteId?: string;
  /**
   * Called with the real "open" step. A screen with unsaved edits holds it behind its own leave
   * confirm; absent or clean means it runs at once.
   */
  guard?: (proceed: () => void) => void;
  testID?: string;
}

export const CheckoutRemindersEntryRow: React.FC<CheckoutRemindersEntryRowProps> = ({
  brandId,
  eventId,
  eventRouteId,
  guard,
  testID = "checkout-reminders-row",
}) => {
  const router = useRouter();
  const query = useCheckoutReminderSettings(brandId, eventId);
  const scope = eventId === null ? "brand" : "event";
  const subtitle =
    query.data !== undefined
      ? checkoutRemindersSubtitle(query.data, scope)
      : query.isError
        ? "Couldn't load. Tap to open."
        : " ";

  const open = (): void => {
    const href =
      eventId === null
        ? `/brand/${brandId}/edit?section=checkout-reminders`
        : `/event/${eventRouteId ?? eventId}/edit?mode=edit-published&section=checkout-reminders`;
    router.push(href as never);
  };

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => (guard !== undefined ? guard(open) : open())}
        accessibilityRole="button"
        accessibilityLabel={`Checkout reminders. ${subtitle.trim()}`}
        style={({ pressed }) => [pressed && styles.pressed]}
        testID={testID}
      >
        <GlassCard variant="base" radius="lg" padding={space[4]}>
          <View style={styles.inner}>
            <View style={styles.text}>
              <Text style={styles.title} numberOfLines={1}>
                Checkout reminders
              </Text>
              <Text style={styles.line} numberOfLines={1} testID={`${testID}-state`}>
                {subtitle}
              </Text>
            </View>
            <Icon name="chevR" size={16} color={color.text3} />
          </View>
        </GlassCard>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { marginTop: space[3] },
  pressed: { opacity: 0.8 },
  inner: { flexDirection: "row", alignItems: "center", gap: space[3] },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...type.row, color: color.text1 },
  line: { ...type.caption, color: color.text3 },
});

export default CheckoutRemindersEntryRow;
