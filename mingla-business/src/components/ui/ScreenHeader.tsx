/**
 * ScreenHeader (#4931) — the one-line header for dense host screens.
 *
 * Composes `TopBar` (`back` variant, left-aligned): a leading back/close
 * button, a one-line title (17 semibold) over a one-line subtitle (13 text2),
 * at most TWO icon actions, and everything else behind a "..." button that
 * opens a sheet of 52pt rows. The action tuple type makes a third icon a
 * compile error.
 */

import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space } from "../../constants/designSystem";
import { deferAfterDismiss } from "../../utils/deferAfterDismiss";

import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { IconChrome } from "./IconChrome";
import { Sheet } from "./Sheet";
import { TopBar } from "./TopBar";

export interface ScreenHeaderAction {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID?: string;
}

export interface ScreenHeaderMenuItem {
  key: string;
  label: string;
  icon?: IconName;
  onPress: () => void;
  testID?: string;
}

/** At most two icon actions: the type itself rejects a third. */
export type ScreenHeaderActions =
  | readonly []
  | readonly [ScreenHeaderAction]
  | readonly [ScreenHeaderAction, ScreenHeaderAction];

export interface ScreenHeaderProps {
  title: string;
  subtitle?: string;
  /** 6pt success dot before the subtitle. */
  live?: boolean;
  leading: "back" | "close";
  onLeadingPress: () => void;
  actions?: ScreenHeaderActions;
  /** Items behind the "..." button. Empty or omitted: no button. */
  menu?: readonly ScreenHeaderMenuItem[];
  testID?: string;
}

export const ScreenHeader: React.FC<ScreenHeaderProps> = ({
  title,
  subtitle,
  live = false,
  leading,
  onLeadingPress,
  actions = [],
  menu = [],
  testID,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const hasMenu = menu.length > 0;

  const titleSlot = (
    <View style={styles.titleBlock}>
      <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail" accessibilityRole="header" testID={testID !== undefined ? `${testID}-title` : undefined}>
        {title}
      </Text>
      {subtitle !== undefined ? (
        <View style={styles.subRow}>
          {live ? <View style={styles.liveDot} /> : null}
          <Text style={styles.subtitle} numberOfLines={1} ellipsizeMode="tail" testID={testID !== undefined ? `${testID}-subtitle` : undefined}>
            {subtitle}
          </Text>
        </View>
      ) : null}
    </View>
  );

  const rightSlot = (
    <View style={styles.actions}>
      {actions.map((a) => (
        <IconChrome key={a.label} icon={a.icon} size={40} onPress={a.onPress} accessibilityLabel={a.label} testID={a.testID} />
      ))}
      {hasMenu ? (
        <IconChrome icon="moreH" size={40} onPress={() => setMenuOpen(true)} accessibilityLabel="More" testID={testID !== undefined ? `${testID}-more` : "screen-header-more"} />
      ) : null}
    </View>
  );

  return (
    <>
      {/* #4931 retest P3: the same 16pt side inset as the other Host screens'
          top bars (Event, Home); the capsule never runs edge to edge. */}
      <View style={styles.inset}>
        <TopBar
          leftKind="back"
          backIcon={leading === "close" ? "close" : "chevL"}
          onBack={onLeadingPress}
          titleAlign="left"
          titleSlot={titleSlot}
          rightSlot={rightSlot}
          testID={testID}
        />
      </View>
      {hasMenu ? (
        <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)} snapPoint="half" testID="screen-header-menu">
          <View style={styles.menu}>
            {menu.map((item) => (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                testID={item.testID ?? `screen-header-menu-${item.key}`}
                style={styles.menuRow}
                onPress={() => {
                  setMenuOpen(false);
                  // #4931 P1-1: iOS cannot present a second sheet/modal while this one is still dismissing
                  // (it leaves an invisible layer that eats touches), so run the item once the menu is gone.
                  deferAfterDismiss(item.onPress);
                }}
              >
                {item.icon !== undefined ? <Icon name={item.icon} size={20} color={color.text2} /> : null}
                <Text style={styles.menuLabel} numberOfLines={1}>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </Sheet>
      ) : null}
    </>
  );
};

const styles = StyleSheet.create({
  inset: { paddingHorizontal: space[4] },
  titleBlock: { flexShrink: 1, flexGrow: 1, minWidth: 0 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: "600", color: color.textStrong },
  subRow: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  subtitle: { flexShrink: 1, fontSize: 13, lineHeight: 17, color: color.text2 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.success },
  actions: { flexDirection: "row", alignItems: "center", gap: space[1] },
  menu: { paddingHorizontal: space[2], paddingBottom: space[4] },
  menuRow: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[3], borderRadius: radius.md },
  menuLabel: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: color.text1 },
});

export default ScreenHeader;
