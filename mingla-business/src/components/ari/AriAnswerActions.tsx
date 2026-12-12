/**
 * #4599 — the answer action row and next prompts (design contract §1.1 slots
 * D + E, §5.8, §5.9, A1.1).
 *
 * Row: Copy · Share · Good · Not good · Try again, on the LATEST finished
 * answer only. Icon buttons 36 visible / 44 hit, one line, never wrapping.
 * Good / Not good reuse the existing `ari-message-feedback` path (the old
 * "Was this useful?" block is gone); Not good opens reason chips in one row
 * that scrolls sideways. Next prompts render only what the server sends in
 * `suggested_prompts`, as one sideways-scrolling chip row.
 */

import React, { useEffect, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Check, RotateCw } from "lucide-react-native";

import { ariThread, color, radius, space } from "../../constants/designSystem";
import type { AriFeedbackReason } from "../../services/ariFeedbackService";
import { copyAddressText as copyTextToClipboard } from "../../utils/copyAddressText";
import { ARI_TURN_COPY, type AriSuggestedPrompt } from "./ariTurnModel";
import { useAriTheme } from "./ariTheme";
// #4599 — kept out of the eager web icon shim (bundle-movement gate).
import { Copy, Share2, ThumbsDown, ThumbsUp } from "./ariAnswerIcons";

const ICON = 17;
const COPIED_MS = 1_200;
const HIT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 } as const;

/** §5.8 reason chips, mapped onto the reasons the server already accepts. */
export const ARI_FEEDBACK_REASONS: readonly (readonly [
  AriFeedbackReason,
  string,
])[] = [
  ["inaccurate", "Wrong numbers"],
  ["missed_request", "Didn't do it"],
  ["hard_to_use", "Too long"],
  ["other", "Something else"],
];

type Rating = "positive" | "negative" | "choose_reason";

export interface AriAnswerActionsProps {
  messageId: string;
  /** The whole answer, as Markdown text, for Copy and Share. */
  text: string;
  /** Hidden after a confirmed write (§5.8). */
  canTryAgain: boolean;
  onTryAgain?: () => void;
  onFeedback?: (
    messageId: string,
    sentiment: "positive" | "negative",
    reasonCode?: AriFeedbackReason,
  ) => Promise<void>;
  onError?: (message: string) => void;
}

async function shareAnswer(text: string): Promise<"shared" | "copied"> {
  if (Platform.OS === "web") {
    const nav = (
      globalThis as unknown as {
        navigator?: { share?: (data: { text: string }) => Promise<void> };
      }
    ).navigator;
    if (typeof nav?.share === "function") {
      await nav.share({ text });
      return "shared";
    }
    await copyTextToClipboard(text);
    return "copied";
  }
  // The answer is plain generated text, not a Mingla content link: no canonical
  // URL, no attribution. It exports like the guest CSV does (text as message).
  // SHARE-NON-CONTENT:file-export
  await Share.share({ message: text });
  return "shared";
}

export const AriAnswerActions: React.FC<AriAnswerActionsProps> = ({
  messageId,
  text,
  canTryAgain,
  onTryAgain,
  onFeedback,
  onError,
}) => {
  const theme = useAriTheme();
  const [copied, setCopied] = useState(false);
  const [rating, setRating] = useState<Rating | null>(null);
  const [thanked, setThanked] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const copy = (): void => {
    void copyTextToClipboard(text)
      .then(() => {
        setCopied(true);
        if (copiedTimer.current) clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
        if (Platform.OS !== "web") {
          void import("expo-haptics")
            .then((Haptics) =>
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
            )
            .catch(() => undefined);
        }
      })
      .catch(() =>
        onError?.("That answer could not be copied. Select it and copy it."),
      );
  };

  const share = (): void => {
    void shareAnswer(text)
      .then((outcome) => {
        if (outcome === "copied") setCopied(true);
      })
      .catch((error: unknown) => {
        // Dismissing the system share sheet is not a failure.
        if (error instanceof Error && error.name === "AbortError") return;
        onError?.("That answer could not be shared. Copy it instead.");
      });
  };

  const rate = (
    sentiment: "positive" | "negative",
    reason?: AriFeedbackReason,
  ): void => {
    if (!onFeedback) return;
    const previous = rating;
    setRating(sentiment);
    if (sentiment === "negative") setThanked(true);
    void onFeedback(messageId, sentiment, reason).catch(() => {
      setRating(previous);
      setThanked(false);
    });
  };

  const goodSelected = rating === "positive";
  const notGoodSelected = rating === "negative" || rating === "choose_reason";

  return (
    <View style={styles.wrap}>
      <View style={styles.row} accessibilityRole="toolbar">
        <Pressable
          onPress={copy}
          hitSlop={HIT_SLOP}
          style={({ pressed }) => [
            styles.iconButton,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={copied ? "Copied" : "Copy answer"}
        >
          {copied ? (
            <Check size={ICON} color={theme.text1} strokeWidth={2} />
          ) : (
            <Copy size={ICON} color={theme.text2} strokeWidth={2} />
          )}
        </Pressable>
        <Pressable
          onPress={share}
          hitSlop={HIT_SLOP}
          style={({ pressed }) => [
            styles.iconButton,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Share answer"
        >
          <Share2 size={ICON} color={theme.text2} strokeWidth={2} />
        </Pressable>
        {onFeedback ? (
          <>
            <Pressable
              onPress={() => rate("positive")}
              hitSlop={HIT_SLOP}
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Good answer"
              accessibilityState={{ selected: goodSelected }}
            >
              <ThumbsUp
                size={ICON}
                color={goodSelected ? theme.text1 : theme.text2}
                strokeWidth={2}
              />
            </Pressable>
            <Pressable
              onPress={() => {
                setThanked(false);
                setRating(rating === "choose_reason" ? null : "choose_reason");
              }}
              hitSlop={HIT_SLOP}
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Not a good answer"
              accessibilityState={{ selected: notGoodSelected }}
            >
              <ThumbsDown
                size={ICON}
                color={notGoodSelected ? theme.text1 : theme.text2}
                strokeWidth={2}
              />
            </Pressable>
          </>
        ) : null}
        {canTryAgain && onTryAgain ? (
          <Pressable
            onPress={onTryAgain}
            hitSlop={HIT_SLOP}
            style={({ pressed }) => [
              styles.iconButton,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={ARI_TURN_COPY.tryAgain}
          >
            <RotateCw size={ICON} color={theme.text2} strokeWidth={2} />
          </Pressable>
        ) : null}
      </View>
      {rating === "choose_reason" ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.reasonRow}
        >
          {ARI_FEEDBACK_REASONS.map(([reason, label]) => (
            <Pressable
              key={reason}
              onPress={() => rate("negative", reason)}
              hitSlop={HIT_SLOP}
              style={({ pressed }) => [
                styles.reason,
                { borderColor: theme.line },
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Ari feedback: ${label}`}
            >
              <Text
                style={[styles.reasonText, { color: theme.text1 }]}
                numberOfLines={1}
              >
                {label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {thanked ? (
        <Text
          style={[styles.thanks, { color: theme.text3 }]}
          accessibilityLiveRegion="polite"
        >
          {ARI_TURN_COPY.feedbackThanks}
        </Text>
      ) : null}
    </View>
  );
};

export const AriNextPrompts: React.FC<{
  prompts: readonly AriSuggestedPrompt[];
  disabled?: boolean;
  onSend?: (prompt: string) => void;
  onFill?: (prompt: string) => void;
}> = ({ prompts, disabled = false, onSend, onFill }) => {
  const theme = useAriTheme();
  if (prompts.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.promptScroller}
      contentContainerStyle={styles.promptRow}
    >
      {prompts.map((prompt) => (
        <Pressable
          key={`${prompt.label}:${prompt.prompt}`}
          disabled={disabled}
          onPress={() =>
            prompt.fillOnly ? onFill?.(prompt.prompt) : onSend?.(prompt.prompt)
          }
          hitSlop={HIT_SLOP}
          style={({ pressed }) => [
            styles.prompt,
            { borderColor: theme.line },
            pressed && styles.pressed,
            disabled && styles.disabled,
          ]}
          accessibilityRole="button"
          accessibilityLabel={prompt.label}
          accessibilityState={{ disabled }}
        >
          <Text
            style={[styles.promptText, { color: theme.text1 }]}
            numberOfLines={1}
          >
            {prompt.label}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  wrap: {
    marginTop: ariThread.answerToActions,
    gap: space[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    marginLeft: ariThread.actionsOffset,
  },
  iconButton: {
    width: ariThread.actionBtn,
    height: ariThread.actionBtn,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.4,
  },
  reasonRow: {
    flexDirection: "row",
    gap: space[2],
  },
  reason: {
    height: ariThread.chipH,
    justifyContent: "center",
    paddingHorizontal: ariThread.chipPadH,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
  },
  reasonText: {
    color: color.text1,
    fontSize: ariThread.chipFont,
    lineHeight: ariThread.chipLine,
    fontWeight: "500",
  },
  thanks: {
    color: color.text3,
    fontSize: ariThread.chipFont,
    lineHeight: ariThread.chipLine,
  },
  // §2 — the chip row bleeds to the screen edges and keeps a 16 px inset.
  promptScroller: {
    marginTop: ariThread.actionsToChips,
    marginHorizontal: -ariThread.chipEdgeInset,
  },
  promptRow: {
    flexDirection: "row",
    gap: space[2],
    paddingHorizontal: ariThread.chipEdgeInset,
  },
  prompt: {
    height: ariThread.chipH,
    justifyContent: "center",
    paddingHorizontal: ariThread.chipPadH,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
  },
  promptText: {
    color: color.text1,
    fontSize: ariThread.chipFont,
    lineHeight: ariThread.chipLine,
    fontWeight: "500",
  },
});

export default AriAnswerActions;
