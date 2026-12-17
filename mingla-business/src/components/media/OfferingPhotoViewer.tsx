// OfferingPhotoViewer — issue #4921 (delta 2).
//
// The full-screen photo viewer for an offering's stop or trip-day photos on Host
// (iOS, Android, web preview) and on the buyer web pages /exp/ and /t/. It is a
// thin chrome on Host's generic MediaViewerShell (Modal, Escape, Android Back,
// arrow keys on web, fade). The brand-group MediaViewer is NOT reused: it is bound
// to chat media rows, auth headers and "Show in chat".
//
// What it shows: one stop's (or day's) images only, opened at the tapped one, with
// a top bar "2 of 4" plus the stop name and a close button, a bottom bar with
// previous / next arrows (disabled at the ends, no wrap), and each photo fitted
// whole inside the stage (fitContain, never cropped). On web, ← and → page and
// Esc closes (the shell owns the keys); pinch is the browser's own.
//
// Every control is one line and at least 44 pt. The photo has an accessibility
// label "Photo <i> of <n>, <title>".

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { PhotoViewerRequest } from "@mingla/offering-rendering/offeringPhotoViewer";

import { color, space } from "../../constants/designSystem";
import { Icon } from "../ui/Icon";
import { MediaViewerShell, type MediaViewerStage } from "./MediaViewerShell";

export interface OfferingPhotoViewerProps {
  /** null = closed. */
  request: PhotoViewerRequest | null;
  onClose: () => void;
}

const clamp = (index: number, length: number): number =>
  index < 0 ? 0 : index > length - 1 ? length - 1 : index;

export function OfferingPhotoViewer({ request, onClose }: OfferingPhotoViewerProps): React.ReactElement | null {
  const images = request?.images ?? [];
  const title = request?.title ?? null;
  const [index, setIndex] = useState<number>(request?.index ?? 0);

  // A new request opens at its own photo.
  useEffect(() => {
    if (request !== null) setIndex(clamp(request.index, request.images.length));
  }, [request]);

  const total = images.length;
  const current = clamp(index, total);
  const label = useMemo(() => {
    const base = `Photo ${current + 1} of ${total}`;
    return title !== null && title.length > 0 ? `${base}, ${title}` : base;
  }, [current, title, total]);

  const move = useCallback(
    (delta: 1 | -1): void => {
      setIndex((from) => {
        const next = clamp(from + delta, total);
        if (next !== from && Platform.OS !== "web") {
          // Native readers: the pager is not a ScrollView here, so say the new photo.
          const message = `Photo ${next + 1} of ${total}${title !== null && title.length > 0 ? `, ${title}` : ""}`;
          AccessibilityInfo.announceForAccessibility(message);
        }
        return next;
      });
    },
    [title, total],
  );

  if (request === null || total === 0) return null;

  const hasPrevious = current > 0;
  const hasNext = current < total - 1;

  const topBar = (
    <View style={styles.topRow}>
      <View style={styles.topCopy}>
        <Text style={styles.count} numberOfLines={1}>
          {`${current + 1} of ${total}`}
        </Text>
        {title !== null && title.length > 0 ? (
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close photo viewer"
        onPress={onClose}
        style={styles.circle}
        hitSlop={8}
      >
        <Icon name="close" size={22} color={color.textStrong} />
      </Pressable>
    </View>
  );

  const bottomBar = total > 1 ? (
    <View style={styles.bottomRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Previous photo"
        accessibilityState={{ disabled: !hasPrevious }}
        disabled={!hasPrevious}
        onPress={() => move(-1)}
        style={[styles.circle, !hasPrevious && styles.disabled]}
      >
        <Icon name="chevL" size={20} color={color.textStrong} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Next photo"
        accessibilityState={{ disabled: !hasNext }}
        disabled={!hasNext}
        onPress={() => move(1)}
        style={[styles.circle, !hasNext && styles.disabled]}
      >
        <Icon name="chevR" size={20} color={color.textStrong} />
      </Pressable>
    </View>
  ) : null;

  return (
    <MediaViewerShell
      visible
      onClose={onClose}
      closeAccessibilityLabel="Close photo viewer"
      topBar={topBar}
      bottomBar={bottomBar}
      hasBottomArea={bottomBar !== null}
      onPrevious={hasPrevious ? () => move(-1) : undefined}
      onNext={hasNext ? () => move(1) : undefined}
      testID="issue-4921-offering-photo-viewer"
    >
      {(stage: MediaViewerStage) => (
        <View style={[styles.stage, stage.style]}>
          <Image
            source={{ uri: images[current] }}
            // fitContain: the whole photo, never cropped.
            resizeMode="contain"
            style={{ width: stage.width, height: stage.height }}
            accessible
            accessibilityRole="image"
            accessibilityLabel={label}
          />
        </View>
      )}
    </MediaViewerShell>
  );
}

const styles = StyleSheet.create({
  stage: { alignItems: "center", justifyContent: "center" },
  topRow: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: 6,
  },
  topCopy: { flex: 1, minWidth: 0 },
  count: { color: color.textStrong, fontSize: 14, fontWeight: "800" },
  title: { color: color.textOnPhoto2, fontSize: 13, fontWeight: "600", marginTop: 2 },
  bottomRow: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 24,
  },
  circle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.step,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  disabled: { opacity: 0.35 },
});
