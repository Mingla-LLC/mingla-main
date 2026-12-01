/**
 * MenuItemPhotoField — #4685 the dish photo control in the menu item sheet.
 *
 * A 104 square beside "Replace photo" / "Remove photo" (the layout Seth
 * approved on #4685). With no photo, the square IS the add button, the only
 * place an empty square is ever shown: it is the host's control, never a
 * guest's view. Picking uploads straight away (so Save stays instant) through
 * the venue-gallery road in `menuItemPhotoService`; the URL is only written to
 * the dish when the sheet's Save runs.
 *
 * SET-A (orch-1186c-menu-display-only): an authoring control only. No basket,
 * order or payment control here.
 */

import React, { useCallback, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import { Button } from "../ui/Button";
import {
  pickMenuItemPhoto,
  uploadMenuItemPhoto,
} from "../../services/menuItemPhotoService";
import { VenueGalleryError } from "../../services/venueGalleryService";

export const MENU_ITEM_PHOTO_FIELD_SIZE = 104;

export interface MenuItemPhotoFieldProps {
  brandId: string;
  /** The photo the dish will save with; null = none. */
  value: string | null;
  /** A new uploaded URL, or null to remove. */
  onChange: (next: string | null) => void;
  /** True while a pick/upload runs, so the sheet can hold Save. */
  onBusyChange: (busy: boolean) => void;
  /** Every URL this field uploaded, so the sheet can tidy unsaved ones. */
  onUploaded: (url: string) => void;
  disabled?: boolean;
}

export function MenuItemPhotoField({
  brandId,
  value,
  onChange,
  onBusyChange,
  onUploaded,
  disabled = false,
}: MenuItemPhotoFieldProps): React.ReactElement {
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const choose = useCallback(async (): Promise<void> => {
    if (busy || disabled) return;
    setError(null);
    let asset;
    try {
      asset = await pickMenuItemPhoto();
    } catch (cause) {
      setError(
        cause instanceof VenueGalleryError
          ? cause.message
          : "Couldn't open photos. Try again.",
      );
      return;
    }
    if (asset === null) return;
    setBusy(true);
    onBusyChange(true);
    try {
      const url = await uploadMenuItemPhoto(brandId, asset);
      onUploaded(url);
      onChange(url);
    } catch (cause) {
      setError(
        cause instanceof VenueGalleryError
          ? cause.message
          : "Couldn't upload photo. Try again.",
      );
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }, [brandId, busy, disabled, onBusyChange, onChange, onUploaded]);

  const remove = useCallback((): void => {
    setError(null);
    onChange(null);
  }, [onChange]);

  const hasPhoto = value !== null;

  return (
    <View style={styles.wrap} testID="menu-item-photo-field">
      <Text style={styles.label}>Photo (optional)</Text>
      <View style={styles.row}>
        {hasPhoto ? (
          <View style={styles.square}>
            <Image
              source={{ uri: value }}
              style={[styles.photo, busy && styles.photoBusy]}
              resizeMode="cover"
              accessibilityIgnoresInvertColors
              accessibilityLabel="Dish photo"
              testID="menu-item-photo-preview"
            />
            {busy ? (
              <View style={styles.busyOverlay}>
                <ActivityIndicator color={color.text1} />
              </View>
            ) : null}
          </View>
        ) : (
          <Pressable
            onPress={() => void choose()}
            disabled={busy || disabled}
            accessibilityRole="button"
            accessibilityLabel="Add photo"
            accessibilityState={{ disabled: busy || disabled, busy }}
            style={({ pressed }) => [styles.square, styles.empty, pressed && styles.emptyPressed]}
            testID="menu-item-photo-add"
          >
            {busy ? (
              <ActivityIndicator color={color.text2} />
            ) : (
              <>
                <Text style={styles.plus}>+</Text>
                <Text style={styles.emptyText}>Add photo</Text>
              </>
            )}
          </Pressable>
        )}
        {hasPhoto ? (
          <View style={styles.actions}>
            <Button
              label="Replace photo"
              onPress={() => void choose()}
              variant="secondary"
              size="sm"
              disabled={busy || disabled}
              testID="menu-item-photo-replace"
            />
            <Button
              label="Remove photo"
              onPress={remove}
              variant="destructiveOutline"
              size="sm"
              disabled={busy || disabled}
              testID="menu-item-photo-remove"
            />
          </View>
        ) : (
          <Text style={styles.helper}>
            Square photos look best. JPG, PNG or HEIC, up to 8 MB.
          </Text>
        )}
      </View>
      {error !== null ? (
        <Text style={styles.error} accessibilityRole="alert" testID="menu-item-photo-error">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space[1], marginBottom: space[1] },
  label: { ...type.small, color: color.text2 },
  row: { flexDirection: "row", alignItems: "center", gap: space[3] },
  square: {
    width: MENU_ITEM_PHOTO_FIELD_SIZE,
    height: MENU_ITEM_PHOTO_FIELD_SIZE,
    borderRadius: radius.md,
    overflow: "hidden",
    flexShrink: 0,
  },
  photo: { width: "100%", height: "100%" },
  photoBusy: { opacity: 0.45 },
  busyOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  empty: {
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: color.controlOutline,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  emptyPressed: { backgroundColor: color.card2 },
  plus: { fontSize: 22, lineHeight: 26, color: color.text2 },
  emptyText: { ...type.small, color: color.text2 },
  actions: { gap: space[2], flexShrink: 1 },
  helper: { ...type.caption, color: color.text3, flex: 1 },
  error: { ...type.small, color: color.errorText, fontWeight: "600" },
});
