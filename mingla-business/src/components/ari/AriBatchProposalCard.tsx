// Issue #4637 — the approved compact batch-confirm card.

import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import {
  ariThread,
  color,
  materials,
  radius,
  space,
} from "../../constants/designSystem";
import type { AriBatchPresentation } from "../../services/agentChatService";
import type { ConfirmOutcome } from "./toolProposalTypes";

interface Props {
  batch: AriBatchPresentation;
  toolName: string;
  isExecuting: boolean;
  onConfirm: (
    editedArgs?: Record<string, unknown>,
    keepPending?: boolean,
    batchIndexes?: number[],
  ) => Promise<ConfirmOutcome>;
  onCancel: () => void;
}

function rowIdentity(
  fields: AriBatchPresentation["items"][number]["args_summary"],
  fallback: string,
): { chip: string; detail: string } {
  const identity = fields.find((field) =>
    /^(code|name|title)$/i.test(field.label),
  );
  const detail = fields.find((field) => field !== identity);
  return {
    chip: identity?.value ?? fallback,
    detail: detail ? `${detail.label}: ${detail.value}` : "Discount code",
  };
}

function Toggle({
  value,
  label,
  disabled,
  onPress,
}: {
  value: boolean;
  label: string;
  disabled: boolean;
  onPress: () => void;
}): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={[styles.toggle, value && styles.toggleOn]}
    >
      <View style={[styles.thumb, value && styles.thumbOn]} />
    </Pressable>
  );
}

export function AriBatchProposalCard({
  batch,
  toolName,
  isExecuting,
  onConfirm,
  onCancel,
}: Props): React.ReactElement {
  const indexes = React.useMemo(
    () => batch.items.map((item) => item.index),
    [batch.items],
  );
  const [selected, setSelected] = React.useState(() => new Set(indexes));
  const [expanded, setExpanded] = React.useState(false);

  React.useEffect(() => {
    setSelected(new Set(indexes));
    setExpanded(false);
  }, [indexes]);

  const selectedCount = selected.size;
  const allOn = selectedCount === batch.items.length;
  const rows = expanded ? batch.items : batch.items.slice(0, 5);
  const noun = toolName === "create_discount" ? "codes" : "items";
  const primary =
    selectedCount === 0
      ? "Pick at least one"
      : toolName === "create_discount"
        ? `Create ${selectedCount} codes`
        : `Confirm ${selectedCount} items`;
  const shared = batch.shared
    .map((field) => `${field.label}: ${field.value}`)
    .join(" · ");

  const toggle = (index: number): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  return (
    <View
      testID="ari-batch-proposal"
      style={styles.card}
      accessibilityLabel={`${batch.items.length} ${noun} to review`}
    >
      <View style={styles.eyebrowRow}>
        <Text style={styles.eyebrow}>CHECK BEFORE ARI CREATES THEM</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Edit batch selection"
          onPress={() => setExpanded(true)}
          disabled={isExecuting}
          style={styles.editButton}
        >
          <Text numberOfLines={1} style={styles.edit}>
            Edit
          </Text>
        </Pressable>
      </View>

      <View style={styles.titleRow}>
        <Text numberOfLines={1} style={styles.title}>
          {`${batch.items.length} promoter ${noun}`}
        </Text>
        <Text numberOfLines={1} style={styles.meta}>
          {`${selectedCount} on`}
        </Text>
      </View>
      {shared ? (
        <Text style={styles.shared} numberOfLines={3}>
          {shared}
        </Text>
      ) : null}

      <View style={styles.selectRow}>
        <Text style={styles.selectLabel}>Select all</Text>
        <Toggle
          value={allOn}
          label={`Select all ${noun}`}
          disabled={isExecuting}
          onPress={() => setSelected(allOn ? new Set() : new Set(indexes))}
        />
      </View>

      {rows.map((item) => {
        const on = selected.has(item.index);
        const identity = rowIdentity(
          item.args_summary,
          `Item ${item.index + 1}`,
        );
        return (
          <View
            key={item.index}
            style={[styles.itemRow, !on && styles.itemRowOff]}
          >
            <View style={styles.itemCopy}>
              <View style={styles.codeChip}>
                <Text
                  numberOfLines={1}
                  style={[styles.code, !on && styles.struck]}
                >
                  {identity.chip}
                </Text>
              </View>
              <Text
                numberOfLines={1}
                style={[styles.detail, !on && styles.struck]}
              >
                {identity.detail}
              </Text>
            </View>
            <Toggle
              value={on}
              label={`Include ${identity.chip}`}
              disabled={isExecuting}
              onPress={() => toggle(item.index)}
            />
          </View>
        );
      })}

      {!expanded && batch.items.length > 5 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Show all ${batch.items.length}`}
          onPress={() => setExpanded(true)}
          style={styles.showAll}
        >
          <Text numberOfLines={1} style={styles.showAllText}>
            {`Show all ${batch.items.length}`}
          </Text>
        </Pressable>
      ) : null}

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel batch"
          disabled={isExecuting}
          onPress={onCancel}
          style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
        >
          <Text numberOfLines={1} style={styles.secondaryText}>
            Cancel
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={primary}
          accessibilityState={{ disabled: selectedCount === 0 || isExecuting }}
          disabled={selectedCount === 0 || isExecuting}
          onPress={() =>
            void onConfirm(
              undefined,
              false,
              [...selected].sort((a, b) => a - b),
            )
          }
          style={({ pressed }) => [
            styles.primary,
            (selectedCount === 0 || isExecuting) && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <Text numberOfLines={1} style={styles.primaryText}>
            {primary}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor:
      Platform.OS === "android"
        ? materials.pane.solidFill
        : materials.pane.glassFill,
    borderColor: materials.pane.rim.edge,
    borderTopColor: materials.pane.rim.top ?? undefined,
    borderWidth: materials.pane.rim.edgeWidth,
    borderRadius: radius.lg,
    padding: ariThread.cardPad,
    gap: space[2],
    overflow: "hidden",
  },
  eyebrowRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  eyebrow: {
    color: color.text3,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.1,
    flexShrink: 1,
  },
  editButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  edit: { color: color.accentText, fontSize: 13, fontWeight: "600" },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: color.text1,
    fontSize: ariThread.cardTitleFont,
    lineHeight: ariThread.cardTitleLine,
    fontWeight: "700",
  },
  meta: { color: color.text3, fontSize: 12, fontVariant: ["tabular-nums"] },
  shared: { color: color.text2, fontSize: 13, lineHeight: 18 },
  selectRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopColor: color.line,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  selectLabel: { color: color.text1, fontSize: 13, fontWeight: "600" },
  itemRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  itemRowOff: { opacity: 0.45 },
  itemCopy: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  codeChip: {
    maxWidth: "45%",
    paddingHorizontal: space[2],
    height: 28,
    justifyContent: "center",
    borderRadius: radius.full,
    backgroundColor: color.card3,
  },
  code: { color: color.text1, fontSize: 12, fontWeight: "700" },
  detail: { flex: 1, minWidth: 0, color: color.text2, fontSize: 12 },
  struck: { textDecorationLine: "line-through" },
  toggle: {
    width: 44,
    height: 28,
    borderRadius: radius.full,
    padding: 3,
    backgroundColor: color.card3,
    justifyContent: "center",
  },
  toggleOn: { backgroundColor: color.accent },
  thumb: {
    width: 22,
    height: 22,
    borderRadius: radius.full,
    backgroundColor: color.text2,
  },
  thumbOn: { alignSelf: "flex-end", backgroundColor: color.paper },
  showAll: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  showAllText: { color: color.accentText, fontSize: 13, fontWeight: "600" },
  actions: { flexDirection: "row", gap: space[2], marginTop: space[1] },
  secondary: {
    height: ariThread.btnHeight,
    minWidth: 88,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.controlOutline,
    paddingHorizontal: space[3],
  },
  secondaryText: { color: color.text1, fontSize: 13, fontWeight: "600" },
  primary: {
    flex: 1,
    minWidth: 0,
    height: ariThread.btnHeight,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
    backgroundColor: color.paper,
    paddingHorizontal: space[3],
  },
  primaryText: { color: color.ink, fontSize: 13, fontWeight: "700" },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.78 },
});
