/**
 * #4764 — the empty-Book tile on People and Home.
 *
 * Phone (with the contacts module): "Bring in your phone contacts" with
 * "Add from my contacts". Web / an older binary: People shows the file version
 * ("Import a file"); Home shows nothing. Hidden once the Book has people, and
 * after the host closes it (remembered per account in homeSetupPromptStore).
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, space, type } from "../../constants/designSystem";
import { useHomeSetupPromptStore } from "../../store/homeSetupPromptStore";
import { useCanUsePhoneContacts } from "../../features/phone-contacts/canUsePhoneContacts";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { nextToastEntryId, useToastStore } from "../ui/toastStore";

export const TILE_PHONE_TITLE = "Bring in your phone contacts";
export const TILE_PHONE_BODY = "Invite people you already know to your events.";
export const TILE_PHONE_ACTION = "Add from my contacts";
export const TILE_FILE_TITLE = "Bring in your contacts";
export const TILE_FILE_BODY = "Upload a CSV of people you know.";
export const TILE_FILE_ACTION = "Import a file";
export const TILE_HIDDEN_TOAST = "Hidden. Import contacts stays on People.";

export type EmptyBookTileVariant = "phone" | "file" | null;

/** Pure: which tile (if any) shows. */
export function emptyBookTileVariant(input: {
  surface: "home" | "people";
  bookCount: number | null | undefined;
  hidden: boolean;
  hydrated: boolean;
  phoneContacts: boolean;
}): EmptyBookTileVariant {
  if (!input.hydrated || input.hidden || input.bookCount !== 0) return null;
  if (input.phoneContacts) return "phone";
  return input.surface === "people" ? "file" : null;
}

export function EmptyBookContactsTile(props: {
  surface: "home" | "people";
  userId: string | null;
  bookCount: number | null | undefined;
  onAddFromContacts: () => void;
  onImportFile?: () => void;
}): React.ReactElement | null {
  const hidden = useHomeSetupPromptStore((s) => props.userId !== null && s.contactsTileHidden[props.userId] === true);
  const hydrated = useHomeSetupPromptStore((s) => s.hasHydrated);
  const hide = useHomeSetupPromptStore((s) => s.hideContactsTile);
  const phoneContactsOn = useCanUsePhoneContacts();
  const variant = emptyBookTileVariant({
    surface: props.surface,
    bookCount: props.bookCount,
    hidden,
    hydrated,
    phoneContacts: phoneContactsOn,
  });
  if (variant === null || (variant === "file" && props.onImportFile === undefined)) return null;
  const close = () => {
    if (props.userId !== null) hide(props.userId);
    const id = nextToastEntryId();
    useToastStore.getState().upsert({
      id,
      kind: "info",
      message: TILE_HIDDEN_TOAST,
      onDismiss: () => useToastStore.getState().remove(id),
    });
  };
  const phone = variant === "phone";
  return (
    <GlassCard variant="base" radius="lg" contentStyle={styles.card} testID={`empty-book-tile-${props.surface}`}>
      <View style={styles.header}>
        <View style={styles.copy}>
          <Text style={styles.title}>{phone ? TILE_PHONE_TITLE : TILE_FILE_TITLE}</Text>
          <Text style={styles.body}>{phone ? TILE_PHONE_BODY : TILE_FILE_BODY}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={4} onPress={close}
          style={styles.close} testID="empty-book-tile-close">
          <Text style={styles.closeText} accessibilityElementsHidden>✕</Text>
        </Pressable>
      </View>
      <Button label={phone ? TILE_PHONE_ACTION : TILE_FILE_ACTION} accentColor={color.accent}
        leadingIcon={phone ? "plus" : "upload"} variant={phone ? "primary" : "secondary"}
        onPress={phone ? props.onAddFromContacts : (props.onImportFile ?? (() => undefined))}
        testID="empty-book-tile-action" />
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  card: { gap: space[3] },
  header: { flexDirection: "row", alignItems: "flex-start", gap: space[2] },
  copy: { flex: 1, gap: space[1] },
  title: { ...type.h2, color: color.text1 },
  body: { ...type.body, color: color.text2 },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  closeText: { ...type.body, color: color.text2 },
});
