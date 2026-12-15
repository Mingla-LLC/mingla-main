/**
 * OfferingManageSheet — META-ORCH-1059 Pass 1 shared 3-dot manage sheet.
 *
 * The single, kind-configurable action sheet opened from a Hub list-card's
 * 3-dot trigger AND from a kind's dashboard "more" menu. Generalized from the
 * event manage menu's row-rendering (the best-of-breed version) into a
 * config-driven primitive: the caller passes an ordered `OfferingManageAction[]`
 * and the sheet renders it.
 *
 * The canonical action set for trips + experiences (META-ORCH-1059 Pass 1) is:
 *   Edit · View public page · Orders · Share · Cancel · Duplicate
 * built per-kind by `buildOfferingManageActions` below (routes resolved from
 * the OfferingKind config). Each action is hidden when its handler isn't
 * available for the row (e.g. drafts have no public page / Orders; published
 * offerings hide Cancel when already ended).
 *
 * Events keep their richer EventManageMenu (11 status-aware actions) — it is the
 * "best version" and forcing it onto this 6-action shape would regress events.
 * This sheet is the shared surface for trip + experience and exposes the same
 * row primitive so all three read identically.
 */

import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  radius as radiusTokens,
  color as colorToken,
  space,
} from "../../constants/designSystem";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { sheetFitHeight } from "../ui/sheetFitHeight";
import { offeringKindConfig, type OfferingKind } from "./offeringKind";
// Pure (no-JSX) action-config layer — kept separate so callers + tests can
// build the per-kind action list without importing React Native.
import {
  buildOfferingManageActions,
  type OfferingActionTone,
  type OfferingManageAction,
  type OfferingManageHandlers,
} from "./offeringManageActions";

export {
  buildOfferingManageActions,
  type OfferingActionTone,
  type OfferingManageAction,
  type OfferingManageHandlers,
};

export interface OfferingManageSheetProps {
  visible: boolean;
  onClose: () => void;
  kind: OfferingKind;
  actions: OfferingManageAction[];
  testID?: string;
}

const TONE_COLOR: Record<OfferingActionTone, string> = {
  default: colorToken.text1,
  accent: colorToken.accent,
  danger: colorToken.danger,
};

export const OfferingManageSheet: React.FC<OfferingManageSheetProps> = ({
  visible,
  onClose,
  kind,
  actions,
  testID,
}) => {
  const cfg = offeringKindConfig(kind);

  // #4764 — sized to the MEASURED body plus the kit sheet's chrome and the
  // bottom safe area (sheetFitHeight). The old hand sum (44 + N×52 + 24) left
  // out the handle band, the body's own padding and the Android navigation
  // bar, so on a Samsung A72 only "Edit trip" showed and Orders, Share,
  // Cancel and Delete sat behind the nav bar.
  const insets = useSafeAreaInsets();
  const [bodyHeight, setBodyHeight] = useState<number | null>(null);

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      snapPoint={sheetFitHeight(bodyHeight, insets.bottom)}
      testID={testID ?? "offering-manage-sheet"}
    >
      <View
        style={styles.body}
        onLayout={(event) => setBodyHeight(event.nativeEvent.layout.height)}
      >
        <Text style={styles.heading}>{cfg.manageSheetTitle}</Text>
        <View style={styles.actionsList}>
          {actions.map((action) => (
            <ActionRow key={action.key} action={action} />
          ))}
        </View>
      </View>
    </Sheet>
  );
};

interface ActionRowProps {
  action: OfferingManageAction;
}

const ActionRow: React.FC<ActionRowProps> = ({ action }) => {
  const color = TONE_COLOR[action.tone];
  return (
    <Pressable
      onPress={action.onPress}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      testID={action.testID}
      style={({ pressed }) => [
        styles.actionRow,
        pressed && styles.actionRowPressed,
      ]}
    >
      <Icon name={action.icon} size={18} color={color} />
      <Text style={[styles.actionLabel, { color }]}>{action.label}</Text>
      {/* ORCH-1150 — pending-RSVP count pill on the Guests row. */}
      {action.badgeCount !== undefined && action.badgeCount > 0 ? (
        <View style={styles.badge} testID={`${action.testID ?? action.key}-badge`}>
          <Text style={styles.badgeText}>{action.badgeCount}</Text>
        </View>
      ) : null}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: space[6],
    paddingTop: space[4],
    paddingBottom: space[6],
  },
  heading: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: colorToken.text3,
    marginBottom: space[2],
  },
  actionsList: {
    gap: 4,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[2] + 4,
    paddingHorizontal: space[2],
    borderRadius: radiusTokens.md,
    minHeight: 48,
  },
  actionRowPressed: {
    backgroundColor: colorToken.fill.inset,
  },
  actionLabel: {
    fontSize: 15,
    fontWeight: "500",
    flex: 1,
  },
  // ORCH-1150 — pending-RSVP count pill.
  badge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colorToken.accent,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: "700",
    color: colorToken.text1,
    fontVariant: ["tabular-nums"],
  },
});

export default OfferingManageSheet;
