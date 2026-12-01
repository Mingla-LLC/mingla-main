/**
 * ComposerEditTabs — #4656. On a phone, when Email and SMS or Push are both
 * ticked, the composer shows ONE message editor at a time under these tabs.
 *
 * Why: the email editor (a WebView) and the SMS/Push cards used to share one
 * fixed-height region. The editor's slot shrank but its WebView did not clip,
 * so the SMS card painted over the email body and the host could not type the
 * email at all. One editor at a time cannot overlap.
 *
 * On native, with Email ticked and SMS or Push also ticked, exactly one
 * method's editor is visible; the email WebView stays mounted (hidden) so its
 * content and undo state survive a tab switch.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space } from "../../constants/designSystem";
import { CHANNEL_LABEL, type MarketingChannelKind } from "./ChannelTabs";

export interface ComposerEditTabsProps {
  channels: readonly MarketingChannelKind[];
  active: MarketingChannelKind;
  onSelect: (kind: MarketingChannelKind) => void;
  /** People who can get this method, when known. Shown under the label. */
  reachFor?: (kind: MarketingChannelKind) => number | null;
  /** #4656 — typing mode: one compact row while the keyboard is up. */
  slim?: boolean;
}

export function editTabMeta(count: number | null): string | null {
  if (count === null || !Number.isFinite(count) || count < 0) return null;
  return `${count} ${count === 1 ? "person" : "people"}`;
}

export const ComposerEditTabs: React.FC<ComposerEditTabsProps> = ({
  channels,
  active,
  onSelect,
  reachFor,
  slim = false,
}) => {
  if (channels.length < 2) return null;
  return (
    <View
      style={[styles.row, slim ? styles.rowSlim : null]}
      accessibilityRole="tablist"
      accessibilityLabel="Which message you are editing"
      testID="composer-edit-tabs"
    >
      {channels.map((kind) => {
        const isActive = kind === active;
        const meta = editTabMeta(reachFor?.(kind) ?? null);
        return (
          <Pressable
            key={kind}
            onPress={() => onSelect(kind)}
            accessibilityRole="tab"
            accessibilityLabel={`Edit the ${CHANNEL_LABEL[kind]} message`}
            accessibilityState={{ selected: isActive }}
            testID={`composer-edit-tab-${kind}`}
            style={({ pressed }) => [
              styles.tab,
              slim ? styles.tabSlim : null,
              isActive ? styles.tabActive : null,
              pressed ? styles.tabPressed : null,
            ]}
          >
            <Text
              style={[styles.label, isActive ? styles.labelActive : null]}
              numberOfLines={1}
            >
              {CHANNEL_LABEL[kind]}
            </Text>
            {meta !== null && !slim ? (
              <Text style={styles.meta} numberOfLines={1}>
                {meta}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: space[1],
    marginHorizontal: space[4],
    marginTop: space[2],
    padding: space[1],
    borderRadius: radius.lg,
    backgroundColor: color.card,
    flexShrink: 0,
  },
  tab: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  rowSlim: { marginTop: space[1], padding: 3, borderRadius: radius.md },
  tabSlim: { minHeight: 36 },
  tabActive: { backgroundColor: color.fill.tabOn },
  tabPressed: { opacity: 0.8 },
  label: { color: color.text2, fontSize: 15, fontWeight: "700" },
  labelActive: { color: color.text1 },
  meta: { color: color.text2, fontSize: 12, fontWeight: "500", marginTop: 1 },
});
