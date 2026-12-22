/**
 * PacedSendReviewBlock — #4962. "Big send, sent gradually" on the Ready to send
 * sheet: shown once, before the host confirms, only when the server's estimate
 * says this send will not fit today's room. Same shape as the SMS timing info
 * block (radius lg, hairline, quiet fill). The three-step strip is decorative
 * (hidden from screen readers) and never shows who is in which group.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { radius, space, type } from "../../../constants/designSystem";
import type { PacedReviewBlock } from "../../../features/marketing/deliverabilityComposerCopy";
import type { HostScheme } from "../../../hooks/useHostTheme";
import { useDeliverabilityPalette } from "./deliverabilityPalette";

export const PacedSendReviewBlock: React.FC<{ block: PacedReviewBlock; scheme?: HostScheme }> = ({ block, scheme }) => {
  const palette = useDeliverabilityPalette(scheme);
  const alphas = [1, 0.55, 0.25];
  return (
    <View
      style={[styles.host, { backgroundColor: palette.cellFill, borderColor: palette.line }]}
      testID="paced-review-block"
    >
      <Text style={[styles.title, { color: palette.text1 }]}>{block.title}</Text>
      <Text style={[styles.body, { color: palette.text2 }]}>{block.body}</Text>
      <View
        style={styles.strip}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        testID="paced-review-strip"
      >
        {alphas.map((alpha) => (
          <View key={alpha} style={[styles.segment, { backgroundColor: palette.text1, opacity: alpha }]} />
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  host: {
    gap: space[2],
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  title: { ...type.small, fontWeight: "700" },
  body: { ...type.small },
  strip: { flexDirection: "row", gap: 4, marginTop: space[1] },
  segment: { flex: 1, height: 6, borderRadius: 999 },
});
