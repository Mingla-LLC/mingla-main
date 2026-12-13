/** Issue #3429 — bounded entrance for an already-complete Ari response. */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Animated as CoreAnimated, Easing as CoreEasing, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

import { ariThread, color } from "../../constants/designSystem";
import { captureAriRevealOutcome } from "../../services/ariPolishAnalytics";
import {
  type AriBubbleSegment,
  parseInlineRuns,
  toAccessibleText,
  toSegments,
} from "./ariBubbleSegments";
import { useAriTheme } from "./ariTheme";

export interface SemanticRevealTextProps {
  text: string;
  textStyle: object;
  skipSignal?: number;
  surface?: "main" | "website";
  /** #4599 one card — called once the text is shown settled. */
  onSettled?: () => void;
}

type Chunk = AriBubbleSegment;

export function semanticRevealDuration(chunkCount: number): number {
  return Math.max(300, Math.min(1200, 300 + Math.max(0, chunkCount - 1) * 55));
}

/** P2-4: exactly the settled bubble's segments (one segmenter, ChatBubble). */
export function splitSemanticChunks(text: string): Chunk[] {
  const chunks = toSegments(text);
  return chunks.length ? chunks : [{ kind: "paragraph", text }];
}

const ChunkInline: React.FC<{ text: string; textStyle: object | object[] }> = ({
  text,
  textStyle,
}) => {
  const runs = parseInlineRuns(text);
  if (runs.length === 1 && runs[0].kind === "plain") {
    return <Text selectable style={textStyle}>{runs[0].text}</Text>;
  }
  return (
    <Text selectable style={textStyle}>
      {runs.map((run, i) => {
        if (run.kind === "strong") {
          return <Text key={i} style={[textStyle, { fontWeight: "700" }]}>{run.text}</Text>;
        }
        if (run.kind === "em") {
          return <Text key={i} style={[textStyle, { fontStyle: "italic" }]}>{run.text}</Text>;
        }
        if (run.kind === "code") {
          return <Text key={i} style={textStyle}>{run.text}</Text>;
        }
        return <Text key={i}>{run.text}</Text>;
      })}
    </Text>
  );
};

const ChunkBody: React.FC<{ chunk: Chunk; textStyle: object }> = ({ chunk, textStyle }) => {
  const theme = useAriTheme();
  if (chunk.kind === "section_label") {
    return (
      <View accessibilityRole="header">
        <ChunkInline
          text={chunk.text}
          textStyle={[textStyle, { fontWeight: "600", color: theme.text2 }]}
        />
      </View>
    );
  }
  if (chunk.kind === "bullet") {
    return (
      <View style={styles.listRow}>
        <Text style={[textStyle, styles.bulletGlyph, { color: theme.text3 }]}>•</Text>
        <View style={styles.listText}>
          <ChunkInline text={chunk.text} textStyle={textStyle} />
        </View>
      </View>
    );
  }
  if (chunk.kind === "numbered") {
    return (
      <View style={styles.listRow}>
        <Text style={[textStyle, styles.numberGlyph, { color: theme.text3 }]}>{chunk.n ?? 1}.</Text>
        <View style={styles.listText}>
          <ChunkInline text={chunk.text} textStyle={textStyle} />
        </View>
      </View>
    );
  }
  return <ChunkInline text={chunk.text} textStyle={textStyle} />;
};

function revealDelay(index: number, count: number): number {
  const total = semanticRevealDuration(count);
  return count <= 1 ? 0 : Math.round((Math.max(0, total - 200) * index) / (count - 1));
}

/**
 * P2-3 (web): Reanimated's web style path inserted chunks already settled, so
 * nothing animated on Business web. The core Animated driver writes the
 * starting opacity/offset on mount and steps them on animation frames.
 */
const WebRevealChunk: React.FC<{
  chunk: Chunk;
  index: number;
  count: number;
  skipped: boolean;
  reduced: boolean;
  textStyle: object;
}> = ({ chunk, index, count, skipped, reduced, textStyle }) => {
  const opacity = useRef(new CoreAnimated.Value(reduced ? 1 : 0.22)).current;
  const translateY = useRef(new CoreAnimated.Value(reduced ? 0 : 4)).current;
  const delay = revealDelay(index, count);

  useEffect(() => {
    const step = (value: CoreAnimated.Value, toValue: number, duration: number, after: number) =>
      CoreAnimated.timing(value, {
        toValue,
        duration,
        delay: after,
        easing: CoreEasing.out(CoreEasing.quad),
        useNativeDriver: false,
      });
    const animation = reduced || skipped
      ? CoreAnimated.parallel([step(opacity, 1, reduced ? 0 : 80, 0), step(translateY, 0, reduced ? 0 : 80, 0)])
      : CoreAnimated.parallel([step(opacity, 1, 200, delay), step(translateY, 0, 200, delay)]);
    animation.start();
    return () => animation.stop();
  }, [delay, opacity, reduced, skipped, translateY]);

  return (
    <CoreAnimated.View
      style={[index > 0 ? styles.gap : null, { opacity, transform: [{ translateY }] }]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <ChunkBody chunk={chunk} textStyle={textStyle} />
    </CoreAnimated.View>
  );
};

const RevealChunk: React.FC<{
  chunk: Chunk;
  index: number;
  count: number;
  skipped: boolean;
  reduced: boolean;
  textStyle: object;
}> = ({ chunk, index, count, skipped, reduced, textStyle }) => {
  const opacity = useSharedValue(reduced ? 1 : 0.22);
  const translateY = useSharedValue(reduced ? 0 : 4);
  const delay = revealDelay(index, count);

  useEffect(() => {
    if (reduced || skipped) {
      opacity.value = withTiming(1, { duration: reduced ? 0 : 80, easing: Easing.out(Easing.quad) });
      translateY.value = withTiming(0, { duration: reduced ? 0 : 80, easing: Easing.out(Easing.quad) });
      return;
    }
    opacity.value = withDelay(delay, withTiming(1, { duration: 200, easing: Easing.out(Easing.quad) }));
    translateY.value = withDelay(delay, withTiming(0, { duration: 200, easing: Easing.out(Easing.quad) }));
  }, [delay, opacity, reduced, skipped, translateY]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ translateY: translateY.value }] }));
  return (
    <Animated.View
      style={[index > 0 && styles.gap, style]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <ChunkBody chunk={chunk} textStyle={textStyle} />
    </Animated.View>
  );
};

/**
 * P2-3 (web): Business web aliases `react-native-reanimated` to a static shim
 * whose `useReducedMotion()` always returns true, so the reveal never animated
 * there. On web the browser's own media query is the source of truth.
 */
function webPrefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === "function"
    ? globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * #2830 P4 — a page the browser isn't painting (a background tab, a hidden
 * pane) runs no animation frames, so a fade that starts at 0.22 opacity
 * stays there: the newest Ari reply looked greyed out, as if disabled.
 */
function webDocumentHidden(): boolean {
  const doc = (globalThis as { document?: { hidden?: unknown } }).document;
  return Platform.OS === "web" && doc?.hidden === true;
}

/** Past this, the text is shown settled whatever the animation did. */
export const SEMANTIC_REVEAL_SETTLE_GRACE_MS = 400;

export const SemanticRevealText: React.FC<SemanticRevealTextProps> = ({
  text,
  textStyle,
  skipSignal = 0,
  surface = "main",
  onSettled,
}) => {
  const nativeReduced = useReducedMotion();
  const reduced = Platform.OS === "web" ? webPrefersReducedMotion() : nativeReduced;
  const chunks = useMemo(() => splitSemanticChunks(text), [text]);
  const ChunkComponent = Platform.OS === "web" ? WebRevealChunk : RevealChunk;
  const [skipped, setSkipped] = useState(false);
  // #2830 P4 — settled text is plain, full-opacity text. A timer (not an
  // animation frame) guarantees it, so a reveal that cannot run never
  // leaves a reply looking disabled.
  const [settled, setSettled] = useState(() => webDocumentHidden());
  const captured = useRef(false);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  useEffect(() => {
    if (settled) onSettledRef.current?.();
  }, [settled]);

  useEffect(() => {
    if (settled) return undefined;
    const timer = setTimeout(
      () => setSettled(true),
      semanticRevealDuration(chunks.length) + SEMANTIC_REVEAL_SETTLE_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [chunks.length, settled]);

  useEffect(() => {
    setSkipped(false);
    captured.current = false;
    if (reduced) {
      captured.current = true;
      captureAriRevealOutcome({ surface, outcome: "completed", reducedMotion: true, durationMs: 0 });
      return;
    }
    const duration = semanticRevealDuration(chunks.length);
    const timer = setTimeout(() => {
      if (captured.current) return;
      captured.current = true;
      captureAriRevealOutcome({ surface, outcome: "completed", reducedMotion: false, durationMs: duration });
    }, duration);
    return () => clearTimeout(timer);
  }, [chunks.length, reduced, surface, text]);

  useEffect(() => {
    if (skipSignal > 0) setSkipped(true);
  }, [skipSignal]);

  const skip = (): void => {
    if (reduced || skipped) return;
    setSkipped(true);
    if (!captured.current) {
      captured.current = true;
      captureAriRevealOutcome({ surface, outcome: "skipped", reducedMotion: false, durationMs: 80 });
    }
  };

  return (
    <Pressable
      onPress={skip}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`Ari said: ${toAccessibleText(text)}`}
    >
      {settled
        ? chunks.map((chunk, index) => (
          <View
            key={`${index}-${chunk.text.slice(0, 16)}`}
            style={index > 0 ? styles.gap : null}
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            testID="ari-reveal-settled"
          >
            <ChunkBody chunk={chunk} textStyle={textStyle} />
          </View>
        ))
        : chunks.map((chunk, index) => (
        <ChunkComponent
          key={`${index}-${chunk.text.slice(0, 16)}`}
          chunk={chunk}
          index={index}
          count={chunks.length}
          skipped={skipped}
          reduced={reduced}
          textStyle={textStyle}
        />
      ))}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  gap: { marginTop: ariThread.gapGroup },
  listRow: { flexDirection: "row" },
  // Identical to ChatBubble's hanging bullet so reveal and settled rows match.
  bulletGlyph: { color: color.text3, width: 6, marginRight: 6 },
  numberGlyph: { color: color.text3, width: 18, marginRight: 6 },
  listText: { flex: 1 },
});

export default SemanticRevealText;
