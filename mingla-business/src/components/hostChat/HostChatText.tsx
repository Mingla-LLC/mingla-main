/**
 * #4734 — the message text every Host chat draws: plain words, @mentions and
 * links. A link is a real accessibility link; tapping it calls `onOpenLink`
 * (the screen decides how a failure is told, SC-7). Pressing a link never also
 * triggers the bubble's own press.
 */
import React, { useMemo } from "react";
import { StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";

import { brandGroupChat } from "../../constants/brandGroupChatTokens";
import { segmentChatText } from "./hostChatSegments";

export interface HostChatTextProps {
  text: string;
  mentionNames?: readonly string[];
  onOpenLink: (url: string) => void;
  /** Words for the link's accessibility label; "{url}" is replaced. */
  linkLabel?: string;
  style?: StyleProp<TextStyle>;
  selectable?: boolean;
  testID?: string;
}

export function HostChatText({
  text,
  mentionNames,
  onOpenLink,
  linkLabel = "Open link {url}",
  style,
  selectable = false,
  testID,
}: HostChatTextProps): React.ReactElement {
  const tokens = useMemo(() => segmentChatText(text, mentionNames ?? []), [text, mentionNames]);
  return (
    <Text style={[styles.text, style]} selectable={selectable} testID={testID}>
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
              accessibilityLabel={linkLabel.replace("{url}", token.text)}
              onPress={() => onOpenLink(token.url)}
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
    color: brandGroupChat.textPrimary,
    fontSize: 16,
    lineHeight: 21,
  },
  mention: {
    color: brandGroupChat.mentionText,
    backgroundColor: brandGroupChat.mentionBg,
    fontWeight: "600",
  },
  link: {
    color: brandGroupChat.link,
    textDecorationLine: "underline",
  },
});
