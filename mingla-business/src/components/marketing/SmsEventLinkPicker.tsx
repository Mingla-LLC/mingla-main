/**
 * #4656 — the SMS card's "+ Event" picker. The host picks one of the brand's
 * events and its public link is added to the text, where it becomes a
 * trackable Mingla link like any other link in a text blast.
 *
 * Only events a guest can actually open are offered: scheduled, and either
 * public or link-only (hidden). Drafts, cancelled and private events have no
 * page a guest can reach, so they never appear. Trips and experiences use
 * their own public paths.
 *
 * Loaded lazily from the composer (one lazy hop), so the Host web boot bundle
 * does not grow.
 */

import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";

import { color, radius, space, type } from "../../constants/designSystem";
import {
  LINKABLE_VISIBILITY,
  toLinkableEvents,
  type LinkableEvent,
  type LinkableEventRow,
} from "../../services/marketing/smsEventLinks";
import { supabase } from "../../services/supabase";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";

async function listLinkableEvents(brandId: string, brandSlug: string | null): Promise<LinkableEvent[]> {
  const { data, error } = await supabase
    .from("events_with_master_date_view")
    .select("id, title, slug, event_type, status, visibility, master_start_at")
    .eq("brand_id", brandId)
    .is("deleted_at", null)
    .eq("status", "scheduled")
    .in("visibility", [...LINKABLE_VISIBILITY])
    .order("master_start_at", { ascending: false, nullsFirst: false })
    .limit(50);
  if (error) throw error;
  return toLinkableEvents((data ?? []) as LinkableEventRow[], brandSlug);
}

export interface SmsEventLinkPickerProps {
  visible: boolean;
  brandId: string | null;
  brandSlug: string | null;
  onClose: () => void;
  onPick: (event: LinkableEvent) => void;
}

export const SmsEventLinkPicker: React.FC<SmsEventLinkPickerProps> = ({
  visible,
  brandId,
  brandSlug,
  onClose,
  onPick,
}) => {
  const enabled = visible && typeof brandId === "string" && brandId.length > 0;
  const events = useQuery<LinkableEvent[]>({
    queryKey: ["marketing", "sms-linkable-events", brandId ?? null, brandSlug ?? null] as const,
    queryFn: () => listLinkableEvents(brandId as string, brandSlug),
    enabled,
    staleTime: 60 * 1000,
  });

  let body: React.ReactNode;
  if (events.isLoading || (events.data === undefined && !events.isError)) {
    body = (
      <View style={styles.center} accessibilityLabel="Loading your events">
        <ActivityIndicator size="small" color={color.text2} />
      </View>
    );
  } else if (events.isError) {
    body = (
      <View style={styles.block} accessibilityRole="alert">
        <Text style={styles.muted}>Your events didn't load. Check your connection and try again.</Text>
        <Button label="Try again" variant="secondary" size="sm" onPress={() => void events.refetch()} />
      </View>
    );
  } else if ((events.data ?? []).length === 0) {
    body = (
      <Text style={styles.muted} testID="sms-event-picker-empty">
        No published events yet. Publish one from Hub and it shows here.
      </Text>
    );
  } else {
    body = (
      <View style={styles.list}>
        {(events.data ?? []).map((event) => (
          <Pressable
            key={event.id}
            onPress={() => onPick(event)}
            accessibilityRole="button"
            accessibilityLabel={`Add a link to ${event.title}`}
            style={({ pressed }) => [styles.row, pressed ? styles.pressed : null]}
            testID={`sms-event-picker-${event.id}`}
          >
            <Text style={styles.name} numberOfLines={2}>{event.title}</Text>
            {event.dateLabel !== null ? <Text style={styles.muted}>{event.dateLabel}</Text> : null}
          </Pressable>
        ))}
      </View>
    );
  }

  return (
    <Sheet visible={visible} onClose={onClose} snapPoint="half">
      <SheetScrollLayout
        testID="sms-event-picker"
        footer={
          <Button
            label="Cancel"
            variant="secondary"
            size="md"
            fullWidth
            onPress={onClose}
            testID="sms-event-picker-cancel"
          />
        }
      >
        <Text style={styles.title} accessibilityRole="header">Add an event link</Text>
        <Text style={styles.muted}>
          The link goes into your text and becomes a trackable Mingla link, so you see who taps it.
        </Text>
        <View style={styles.block}>{body}</View>
      </SheetScrollLayout>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  title: { ...type.title, color: color.text1, marginBottom: space[1] },
  block: { gap: space[2], marginTop: space[4] },
  center: { paddingVertical: space[6], alignItems: "center" },
  list: { gap: space[2] },
  row: {
    minHeight: 56,
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: space[3],
    paddingVertical: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
  },
  pressed: { opacity: 0.72 },
  name: { ...type.row, color: color.text1 },
  muted: { ...type.small, color: color.text3 },
});

export default SmsEventLinkPicker;
