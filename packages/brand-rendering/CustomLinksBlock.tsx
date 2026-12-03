// #4737 — a brand's own links in the About tab.
//
//   0 links  → nothing (no label, no box).
//   1-3      → a small "Links" label, then the rows.
//   4+       → the first 3 rows, then a ghost pill "See more (n)" that shows
//              the rest in place and becomes "See less". Local state only,
//              reset when the brand changes, never persisted.
//   Columns  → one below 600 of measured pane width, two (gap 12) at 600+.
//
// `CustomLinkRow` is exported so the Host editor's sheet previews the exact
// public row. Palette tokens only: every brand theme, dark or light, works.
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ArrowUp, ChevronDown, ChevronUp } from "lucide-react-native";
import type { ThemePalette } from "@mingla/offering-rendering";
import { themeTextAccent } from "@mingla/offering-rendering/themePalette";

import { readCustomLinks, type CustomLink } from "./customLinks";
import { CustomLinkIcon } from "./customLinkIcons";

// #4737 rework — this module is the links feature's lazy chunk (loaded only
// through customLinksLoader.ts). The rules ride along so the Host editor and
// tap handler reach them through the same chunk instead of a second import.
export * from "./customLinks";

/** Rows shown before "See more". */
export const CUSTOM_LINKS_VISIBLE = 3;
/** Measured pane width at which the rows sit in two columns. */
export const CUSTOM_LINKS_TWO_COLUMN_MIN = 600;

type WebPressState = PressableStateCallbackType & {
  hovered?: boolean;
  focused?: boolean;
};

// react-native-web renders a View/Pressable with `href` as an <a>; the RN
// types do not know these props, so they are passed through this shape.
type WebAnchorProps = {
  href?: string;
  hrefAttrs?: { target?: string; rel?: string };
};

export interface CustomLinkRowProps {
  link: CustomLink;
  palette: ThemePalette;
  /** Native: opens the link. Web: analytics only (the anchor opens it). */
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const CustomLinkRow = React.forwardRef<View, CustomLinkRowProps>(
  function CustomLinkRow(
    { link, palette, onPress, style, testID }: CustomLinkRowProps,
    ref: React.ForwardedRef<View>,
  ) {
    const anchor: WebAnchorProps =
      Platform.OS === "web"
        ? {
            href: link.url,
            hrefAttrs: { target: "_blank", rel: "noopener noreferrer" },
          }
        : {};
    return (
      <Pressable
        ref={ref}
        {...anchor}
        onPress={onPress}
        accessibilityRole="link"
        accessibilityLabel={link.label}
        accessibilityHint="Opens an outside website"
        testID={testID}
        style={(state: WebPressState) => [
          styles.row,
          {
            // Web hover: one step brighter than the glass fill.
            backgroundColor:
              state.hovered === true
                ? palette.glassTint === "dark"
                  ? palette.cutoutBorder
                  : palette.panelStrong
                : palette.glass,
            borderColor: palette.panelBorder,
          },
          state.pressed && styles.rowPressed,
          state.focused === true && Platform.OS === "web"
            ? [styles.rowFocused, { outlineColor: themeTextAccent(palette) } as ViewStyle]
            : null,
          style,
        ]}
      >
        <View style={[styles.iconTile, { backgroundColor: palette.accentWash }]}>
          <CustomLinkIcon url={link.url} color={themeTextAccent(palette)} size={18} />
        </View>
        <Text
          numberOfLines={2}
          style={[styles.label, { color: palette.primaryText }]}
        >
          {link.label}
        </Text>
        {/* An up-right arrow: the shim's ArrowUp turned 45 degrees (no new
            boot glyph, #4737 P1-1). */}
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={styles.arrowUpRight}
        >
          <ArrowUp size={16} color={palette.tertiaryText} strokeWidth={2} />
        </View>
      </Pressable>
    );
  },
);

export interface CustomLinksBlockProps {
  /** `brands.custom_links` as stored; read defensively here. */
  raw: unknown;
  palette: ThemePalette;
  /** Called with the link and its 1-based position. */
  onOpen: (link: CustomLink, position: number) => void;
  /** Resets the See more state when the brand changes. */
  resetKey?: string;
}

const focusRow = (node: View | null): void => {
  if (node === null) return;
  if (Platform.OS === "web") {
    const el = node as unknown as { focus?: () => void };
    el.focus?.();
    return;
  }
  AccessibilityInfo.sendAccessibilityEvent(node, "focus");
};

export const CustomLinksBlock: React.FC<CustomLinksBlockProps> = ({
  raw,
  palette,
  onOpen,
  resetKey,
}: CustomLinksBlockProps) => {
  const links = useMemo<CustomLink[]>(() => readCustomLinks(raw), [raw]);
  const [expanded, setExpanded] = useState(false);
  const [paneWidth, setPaneWidth] = useState(0);
  const firstHiddenRef = useRef<View | null>(null);
  const focusAfterExpand = useRef(false);

  useEffect(() => {
    setExpanded(false);
  }, [resetKey]);

  useEffect(() => {
    if (expanded && focusAfterExpand.current) {
      focusAfterExpand.current = false;
      focusRow(firstHiddenRef.current);
    }
  }, [expanded]);

  if (links.length === 0) return null;

  const hiddenCount = Math.max(0, links.length - CUSTOM_LINKS_VISIBLE);
  const shown = expanded ? links : links.slice(0, CUSTOM_LINKS_VISIBLE);
  const twoColumns = paneWidth >= CUSTOM_LINKS_TWO_COLUMN_MIN;

  const toggle = (): void => {
    const next = !expanded;
    const apply = (): void => {
      focusAfterExpand.current = next;
      setExpanded(next);
    };
    if (Platform.OS === "web") {
      apply();
      return;
    }
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((reduce) => {
        if (!reduce) {
          LayoutAnimation.configureNext({
            duration: 220,
            update: { type: LayoutAnimation.Types.spring, springDamping: 0.85 },
            create: {
              type: LayoutAnimation.Types.spring,
              property: LayoutAnimation.Properties.opacity,
              springDamping: 0.85,
            },
          });
        }
        apply();
      })
      .catch((error: unknown) => {
        console.warn("[#4737] reduce-motion check failed; toggling without animation", error);
        apply();
      });
  };

  return (
    <View
      style={styles.block}
      testID="issue-4737-custom-links"
      onLayout={(e: LayoutChangeEvent) => {
        const width = Math.round(e.nativeEvent.layout.width);
        if (width !== paneWidth) setPaneWidth(width);
      }}
    >
      <Text
        accessibilityRole="header"
        style={[styles.sectionLabel, { color: palette.tertiaryText }]}
      >
        Links
      </Text>
      <View
        style={twoColumns ? styles.gridTwo : styles.gridOne}
        testID={twoColumns ? "issue-4737-custom-links-two-columns" : "issue-4737-custom-links-one-column"}
      >
        {shown.map((link: CustomLink, index: number) => (
          <CustomLinkRow
            key={`${index}:${link.url}`}
            ref={index === CUSTOM_LINKS_VISIBLE ? firstHiddenRef : undefined}
            link={link}
            palette={palette}
            onPress={() => onOpen(link, index + 1)}
            style={twoColumns ? styles.cellTwo : null}
            testID={`issue-4737-custom-link-${index + 1}`}
          />
        ))}
      </View>
      {hiddenCount > 0 ? (
        <Pressable
          onPress={toggle}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={
            expanded ? "See fewer links" : `See ${hiddenCount} more links`
          }
          testID="issue-4737-custom-links-toggle"
          style={({ pressed }) => [
            styles.togglePill,
            { borderColor: palette.panelBorder },
            pressed && styles.rowPressed,
          ]}
        >
          <Text style={[styles.toggleLabel, { color: palette.primaryText }]}>
            {expanded ? "See less" : `See more (${hiddenCount})`}
          </Text>
          {expanded ? (
            <ChevronUp size={16} color={palette.secondaryText} strokeWidth={2} />
          ) : (
            <ChevronDown size={16} color={palette.secondaryText} strokeWidth={2} />
          )}
        </Pressable>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  block: {
    marginTop: 18,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.2,
    textTransform: "uppercase",
    marginBottom: 10,
  },
  gridOne: {
    gap: 10,
  },
  gridTwo: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  cellTwo: {
    flexBasis: "45%",
    flexGrow: 1,
    minWidth: 0,
  },
  row: {
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
    paddingTop: 8,
    paddingRight: 14,
    paddingBottom: 8,
    paddingLeft: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  rowPressed: {
    transform: [{ scale: 0.98 }],
  },
  rowFocused: {
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineOffset: 3,
  } as ViewStyle,
  arrowUpRight: {
    transform: [{ rotate: "45deg" }],
  },
  iconTile: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  label: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontWeight: "600",
  },
  togglePill: {
    marginTop: 12,
    minHeight: 44,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 18,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  toggleLabel: {
    fontSize: 14,
    fontWeight: "600",
  },
});
