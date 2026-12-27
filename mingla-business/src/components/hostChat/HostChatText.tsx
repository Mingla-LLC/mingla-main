/**
 * #4734 — the message text every Host chat draws: plain words, @mentions and
 * links. A link is a real accessibility link; tapping it calls `onOpenLink`
 * (the screen decides how a failure is told, SC-7). Pressing a link never also
 * triggers the bubble's own press.
 */
import React, { useMemo } from "react";
import { StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";

import { balancedProps, prettyStyle } from "../ui/balancedText";
import { hostChatTokens } from "./hostChatTokens";
import { segmentChatText } from "./hostChatSegments";

export interface HostChatTextProps {
  text: string;
  mentionNames?: readonly string[];
  onOpenLink: (url: string) => void;
  /** The link's accessibility label, in the reader's language (#4734 retest: no English default). */
  linkLabel: (url: string) => string;
  style?: StyleProp<TextStyle>;
  selectable?: boolean;
  /** A long-press anywhere in the text, links included (a thread's message menu). */
  onLongPress?: () => void;
  testID?: string;
}

export function HostChatText({
  text,
  mentionNames,
  onOpenLink,
  linkLabel,
  style,
  selectable = false,
  onLongPress,
  testID,
}: HostChatTextProps): React.ReactElement {
  const tokens = useMemo(() => segmentChatText(text, mentionNames ?? []), [text, mentionNames]);
  return (
    <Text lineBreakStrategyIOS={balancedProps.lineBreakStrategyIOS} style={[styles.text, prettyStyle, style]} selectable={selectable} onLongPress={onLongPress} testID={testID}>
      {tokens.map((token, index) => {
        if (token.type === "mention") {
          return (
            <Text key={index} style={styles.mention}>
              {token.text}
            </Text>
          );
        }
        if (token.type === "link") {
          return (
            <Text
              key={index}
              accessibilityRole="link"
              accessibilityLabel={linkLabel(token.text)}
              onPress={() => onOpenLink(token.url)}
              onLongPress={onLongPress}
              style={styles.link}
              testID="host-chat-link"
            >
              {token.text}
            </Text>
          );
        }
        return token.text;
      })}
    </Text>
  );
}

const styles = StyleSheet.create({
  text: {
    color: hostChatTokens.textPrimary,
    fontSize: 16,
    lineHeight: 21,
  },
  mention: {
    color: hostChatTokens.mentionText,
    backgroundColor: hostChatTokens.mentionBg,
    fontWeight: "600",
  },
  link: {
    color: hostChatTokens.link,
    textDecorationLine: "underline",
  },
});
