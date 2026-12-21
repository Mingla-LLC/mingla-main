/**
 * #4969 — a GIF in a chat bubble (design D), shared by Explorer and Host.
 *
 * Draws the GIPHY reference with expo-image (animates on iOS, Android and web;
 * React Native's Image does not animate on Android): the small WebP, the still
 * as placeholder, the GIF's own shape up to `maxWidth`, radius 18, a "GIF"
 * badge and "via GIPHY". With Reduce Motion on, the still shows with a play
 * badge and a tap plays it. Long-press keeps the app's own message menu.
 * No lightbox for GIFs. Props only (I-MOR-0827-PACKAGE-ISOLATION).
 */
// React comes from the package bridge (see offeringRenderingReact.ts), never a bare "react" import.
import { OfferingRenderingReact as React } from "../offeringRenderingReact";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";

import type { ChatMediaPalette } from "./chatMediaPalette.ts";
import type { GifRef } from "./gifRef.ts";

export interface GifMessageProps {
  gif: GifRef;
  palette: ChatMediaPalette;
  maxWidth?: number;
  onLongPress?: () => void;
  testID?: string;
}

export function gifBubbleSize(gif: Pick<GifRef, "w" | "h">, maxWidth: number): { width: number; height: number } {
  const width = Math.min(maxWidth, Math.max(80, gif.w));
  const ratio = gif.w > 0 && gif.h > 0 ? gif.h / gif.w : 1;
  // A very tall GIF never fills the thread.
  return { width, height: Math.round(Math.min(width * ratio, maxWidth * 1.4)) };
}

export function GifMessage({ gif, palette, maxWidth = 240, onLongPress, testID = "gif-message" }: GifMessageProps) {
  const [reduceMotion, setReduceMotion] = React.useState(false);
  const [playing, setPlaying] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (live) setReduceMotion(value);
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  const still = reduceMotion && !playing;
  const size = gifBubbleSize(gif, maxWidth);
  return (
    <View testID={testID}>
      <Pressable
        accessibilityRole={reduceMotion ? "button" : "image"}
        accessibilityLabel={gif.title ? `GIF: ${gif.title}` : "GIF"}
        accessibilityHint={reduceMotion ? (playing ? "Tap to pause" : "Tap to play") : undefined}
        onPress={reduceMotion ? () => setPlaying((value) => !value) : undefined}
        onLongPress={onLongPress}
        // Nothing to handle: let the chat row's own tap and long-press through.
        disabled={!reduceMotion && onLongPress === undefined}
        delayLongPress={350}
        style={[styles.frame, size, { backgroundColor: palette.control }]}
      >
        <Image
          source={{ uri: still ? gif.still : gif.webp }}
          placeholder={{ uri: gif.still }}
          autoplay={!still}
          contentFit="cover"
          recyclingKey={gif.id}
          style={StyleSheet.absoluteFill}
          accessibilityIgnoresInvertColors
          testID={`${testID}-image`}
        />
        <View style={styles.badge} pointerEvents="none">
          <Text style={styles.badgeText}>GIF</Text>
        </View>
        {still ? (
          <View style={styles.play} pointerEvents="none" testID={`${testID}-play`}>
            <Text style={styles.playText}>▶</Text>
          </View>
        ) : null}
      </Pressable>
      <Text style={[styles.credit, { color: palette.textSoft }]}>via GIPHY</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: 18, overflow: "hidden" },
  badge: {
    position: "absolute",
    left: 8,
    bottom: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(0, 0, 0, 0.55)",
  },
  badgeText: { color: "#ffffff", fontSize: 11, fontWeight: "700" },
  play: {
    position: "absolute",
    alignSelf: "center",
    top: "50%",
    marginTop: -20,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0, 0, 0, 0.55)",
  },
  playText: { color: "#ffffff", fontSize: 16 },
  credit: { fontSize: 11, marginTop: 4 },
});
