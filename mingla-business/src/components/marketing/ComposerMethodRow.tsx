/**
 * ComposerMethodRow — #4656 design. On a phone, ONE row replaces the "Send by"
 * chips and the edit tabs, which said the same thing twice.
 *
 * - Every method that is on is a tab with an orange dot; tap it to edit its
 *   message. The tab being edited carries a small ✕ to take that method off
 *   (press and hold a tab does the same). At least one method stays on.
 * - A method that is off but allowed shows as a dashed "+ SMS" / "+ Push" chip:
 *   tap it to add the method and edit it.
 * - A method this audience cannot use is not offered; the reason is said under
 *   the row, as the "Send by" row did.
 *
 * Web keeps `ChannelTabs` (its composer is an in-flow stack, not tabs).
 *
 * Accessibility (I-39): every Pressable has accessibilityLabel and a state.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import { CHANNEL_LABEL, type MarketingChannelKind } from "./ChannelTabs";

const ORDER: readonly MarketingChannelKind[] = ["email", "sms", "push"];
const ADD_LABEL: Record<MarketingChannelKind, string> = {
  email: "+ Email",
  sms: "+ SMS",
  push: "+ Push · free",
};

export interface ComposerMethodRowProps {
  selected: ReadonlySet<MarketingChannelKind>;
  active: MarketingChannelKind;
  onSelect: (kind: MarketingChannelKind) => void;
  /** Adds or removes a method (the composer's Send by toggle). */
  onToggle: (kind: MarketingChannelKind) => void;
  unavailable?: Partial<Record<MarketingChannelKind, string>>;
  fallbackSentence?: string | null;
  /** Typing mode: tabs only, compact, no add chips or notes. */
  slim?: boolean;
  /**
   * #4928 S4: a tab's visible words when they differ from the method's name (the Message
   * composer's "Push · free"). Screen readers still hear the method's name.
   */
  labels?: Partial<Record<MarketingChannelKind, string>>;
}

/** The methods shown as tabs and as add chips, in display order. Pure; for tests. */
export function methodRowModel(
  selected: ReadonlySet<MarketingChannelKind>,
  unavailable: Partial<Record<MarketingChannelKind, string>>,
): { on: MarketingChannelKind[]; addable: MarketingChannelKind[] } {
  const usable = ORDER.filter((kind) => unavailable[kind] === undefined);
  return {
    on: usable.filter((kind) => selected.has(kind)),
    addable: usable.filter((kind) => !selected.has(kind)),
  };
}

export const ComposerMethodRow: React.FC<ComposerMethodRowProps> = ({
  selected,
  active,
  onSelect,
  onToggle,
  unavailable = {},
  fallbackSentence = null,
  slim = false,
  labels = {},
}) => {
  const { on, addable } = methodRowModel(selected, unavailable);
  const canRemove = on.length > 1;
  const notes = ORDER.flatMap((kind) =>
    unavailable[kind] ? [`${CHANNEL_LABEL[kind]}: ${unavailable[kind]}`] : [],
  );
  return (
    <View style={[styles.host, slim ? styles.hostSlim : null]} testID="composer-method-row">
      <View style={styles.line}>
        <View
          style={[styles.tabs, slim ? styles.tabsSlim : null]}
          accessibilityRole="tablist"
          accessibilityLabel="Methods this Blast sends by"
          testID="composer-edit-tabs"
        >
          {on.map((kind) => {
            const isActive = kind === active;
            return (
              <Pressable
                key={kind}
                onPress={() => onSelect(kind)}
                onLongPress={canRemove ? () => onToggle(kind) : undefined}
                accessibilityRole="tab"
                accessibilityLabel={`Edit the ${CHANNEL_LABEL[kind]} message`}
                accessibilityHint={canRemove ? "Press and hold to stop sending by this method" : undefined}
                accessibilityState={{ selected: isActive }}
                accessibilityActions={canRemove ? [{ name: "remove", label: `Stop sending by ${CHANNEL_LABEL[kind]}` }] : undefined}
                onAccessibilityAction={(event) => {
                  if (event.nativeEvent.actionName === "remove" && canRemove) onToggle(kind);
                }}
                testID={`composer-edit-tab-${kind}`}
                style={({ pressed }) => [
                  styles.tab,
                  slim ? styles.tabSlim : null,
                  isActive ? styles.tabActive : null,
                  pressed ? styles.pressed : null,
                ]}
              >
                <View style={styles.dot} />
                <Text style={[styles.tabLabel, isActive ? styles.tabLabelActive : null]} numberOfLines={1}>
                  {labels[kind] ?? CHANNEL_LABEL[kind]}
                </Text>
                {isActive && canRemove && !slim ? (
                  <Pressable
                    onPress={() => onToggle(kind)}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={`Stop sending by ${CHANNEL_LABEL[kind]}`}
                    testID={`composer-remove-method-${kind}`}
                    style={({ pressed }) => [styles.remove, pressed ? styles.pressed : null]}
                  >
                    <Text style={styles.removeGlyph}>✕</Text>
                  </Pressable>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        {!slim
          ? addable.map((kind) => (
            <Pressable
              key={kind}
              onPress={() => {
                onToggle(kind);
                onSelect(kind);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Also send by ${CHANNEL_LABEL[kind]}`}
              testID={`composer-add-method-${kind}`}
              style={({ pressed }) => [styles.add, pressed ? styles.pressed : null]}
            >
              <Text style={styles.addLabel} numberOfLines={1}>{ADD_LABEL[kind]}</Text>
            </Pressable>
          ))
          : null}
      </View>
      {!slim && fallbackSentence !== null ? (
        <Text accessibilityRole="alert" style={styles.fallback} testID="composer-send-by-fallback">
          {fallbackSentence}
        </Text>
      ) : null}
      {!slim ? notes.map((note) => <Text key={note} style={styles.note}>{note}</Text>) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  host: { marginHorizontal: space[4], marginTop: space[3], gap: space[1], flexShrink: 0 },
  hostSlim: { marginTop: space[1] },
  line: { flexDirection: "row", alignItems: "center", gap: space[2] },
  tabs: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    gap: space[1],
    padding: space[1],
    borderRadius: radius.lg,
    backgroundColor: color.card,
  },
  tabsSlim: { padding: 3, borderRadius: radius.md },
  tab: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: space[2],
    borderRadius: radius.md,
  },
  tabSlim: { minHeight: 36 },
  tabActive: { backgroundColor: color.fill.tabOn },
  tabLabel: { flexShrink: 1, color: color.text2, fontSize: 15, fontWeight: "700" },
  tabLabelActive: { color: color.text1 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.accent },
  remove: { marginLeft: 2, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.tile },
  removeGlyph: { color: color.text2, fontSize: 11, fontWeight: "700" },
  add: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[3],
    borderRadius: radius.full,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.lineStrong,
  },
  addLabel: { ...type.btnSm, color: color.text2 },
  pressed: { opacity: 0.8 },
  note: { color: color.text3, fontSize: 12 },
  fallback: { color: color.text1, fontSize: 13, fontWeight: "600" },
});
