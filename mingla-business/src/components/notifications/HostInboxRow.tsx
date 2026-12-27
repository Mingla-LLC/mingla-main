/**
 * #4931 — one row of the Host notifications list, closed and open.
 *
 * Text here is never cut: no line limits, and nothing with words has a fixed
 * height. The buttons are beside the row's own press area, never inside it, so
 * each is a real button for a finger, a keyboard and a screen reader.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
  type PointerEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { resolveNotificationVisual, type NotificationFamily } from "../../constants/businessNotificationTemplates";
import { color, space, type } from "../../constants/designSystem";
import type { BusinessNotification } from "../../hooks/useBusinessNotifications";
import { Icon } from "../ui/Icon";
import { balancedProps, balancedStyle, prettyStyle } from "../ui/balancedText";
import { formatRelativeSpoken } from "./formatRelativeSpoken";
import { buttonFor, fullText, stackTarget, todoOf } from "./hostActions";
import { timeAgo, type HostItem } from "./hostItems";

type Row = BusinessNotification;

const isWeb = Platform.OS === "web";
const PICTURE = 40;
const GAP = space[3];
const SIDE = space[4];
const TEXT_START = SIDE + PICTURE + GAP;
const GROW_MS = 340;

const TINT: Record<NotificationFamily, { accent: string; fill: string }> = {
  money: { accent: color.text1, fill: color.fill.tabOn },
  risk: { accent: color.warning, fill: color.warningTint },
  audience: { accent: color.warning, fill: color.warningTint },
  team: { accent: color.info, fill: color.infoTint },
};

export interface HostInboxRowProps {
  item: HostItem;
  now: Date;
  open: boolean;
  /** A hairline above, between two rows of a pane. */
  divided: boolean;
  /** Large text: the time goes under the title and buttons take a full line. */
  large: boolean;
  /** No movement: Reduce Motion, or web. */
  still: boolean;
  canRemove: boolean;
  onPress: (item: HostItem) => void;
  onGo: (row: Row) => void;
  onFold: () => void;
  onRemove: (item: HostItem) => void;
  onOpenTeam: () => void;
  onOpenSettings: () => void;
  /** The message an old link asked for, and where it was drawn. */
  wantedId?: string | null;
  onWanted?: (view: View | null) => void;
}

/** Grows and shrinks with its content when `open` changes; otherwise it just fits. */
function Grow({ open, children }: { open: boolean; children: React.ReactNode }): React.ReactElement {
  const height = useSharedValue(-1);
  const wasOpen = useRef(open);
  const moving = useRef(false);
  if (wasOpen.current !== open) {
    wasOpen.current = open;
    moving.current = true;
  }
  const measure = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.height;
    const animate = moving.current && height.value >= 0;
    moving.current = false;
    height.value = animate
      ? withTiming(next, { duration: GROW_MS, easing: Easing.bezier(0.22, 1, 0.36, 1) })
      : next;
  }, [height]);
  const style = useAnimatedStyle(() => (height.value < 0 ? {} : { height: height.value }));
  return (
    <Animated.View style={[styles.clip, style]}>
      <View onLayout={measure}>{children}</View>
    </Animated.View>
  );
}

function Picture({ item }: { item: HostItem }): React.ReactElement {
  const { row, kind } = item;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const visual = resolveNotificationVisual(row.type);
  const tint = TINT[visual.family];
  const behind = kind === "row" || item.rows.length < 2 ? null : <View style={styles.behind} />;
  if (kind === "news" || kind === "team") {
    return (
      <View style={styles.picture}>
        {behind}
        <View style={[styles.pictureFill, styles.square, styles.mingla]}>
          <Text style={styles.minglaMark} allowFontScaling={false}>M</Text>
        </View>
      </View>
    );
  }
  if (row.picture_url !== null && row.picture_url !== failedUrl) {
    return (
      <View style={styles.picture}>
        {behind}
        <Image
          source={{ uri: row.picture_url }}
          style={[styles.pictureFill, isPerson(row) ? styles.round : styles.square]}
          resizeMode="cover"
          onError={() => setFailedUrl(row.picture_url ?? null)}
          accessibilityIgnoresInvertColors
        />
        <View style={styles.badge}>
          <Icon name={visual.icon} size={10} color={color.text1} />
        </View>
      </View>
    );
  }
  return (
    <View style={styles.picture}>
      {behind}
      <View style={[styles.pictureFill, styles.square, { backgroundColor: tint.fill }]}>
        <Icon name={visual.icon} size={19} color={tint.accent} />
      </View>
    </View>
  );
}

/** Only keyboard focus shows the remove button: a tap also focuses, and it would slide under the finger. */
const byKeyboard = (target: unknown): boolean =>
  isWeb && (target as { matches?: (selector: string) => boolean }).matches?.(":focus-visible") === true;

/** Guests' own pictures are round; events and brands have square ones. */
function isPerson(row: Row): boolean {
  return /^business\.brand_(guest_message|enquiry_)/.test(row.type);
}

export function InboxButton({ label, quiet, onPress, testID }: {
  label: string;
  quiet?: boolean;
  onPress: () => void;
  testID?: string;
}): React.ReactElement {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: 2, bottom: 2 }}
      testID={testID}
      style={({ pressed }) => [styles.button, quiet && styles.buttonQuiet, pressed && styles.dimmed]}
    >
      <Text {...balancedProps} style={[styles.buttonText, balancedStyle, quiet && styles.buttonTextQuiet]}>{label}</Text>
    </Pressable>
  );
}

function Todo({ row }: { row: Row }): React.ReactElement | null {
  const todo = todoOf(row);
  return todo === null ? null : (
    <View style={styles.todo}>
      <Text style={styles.todoHead}>What you need to do</Text>
      <Text {...balancedProps} style={[styles.text, prettyStyle]}>{todo}</Text>
    </View>
  );
}

function HostInboxRowView({
  item, now, open, divided, large, still, canRemove, wantedId, onWanted,
  onPress, onGo, onFold, onRemove, onOpenTeam, onOpenSettings,
}: HostInboxRowProps): React.ReactElement {
  const { row, kind } = item;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const reached = hovered || focused;
  const reach = isWeb
    ? {
        // A finger does not hover: on a touch screen the button is in the opened row.
        onPointerEnter: (e: PointerEvent) => setHovered(e.nativeEvent.pointerType === "mouse"),
        onPointerLeave: () => setHovered(false),
      }
    : null;
  const [heroGone, setHeroGone] = useState(false);
  useEffect(() => setHeroGone(false), [row.picture_url]);

  // One button for a row, or for the page a stack is about.
  const target = kind === "row" ? { row, button: buttonFor(row) } : kind === "stack" ? stackTarget(item) : null;
  const action: { label: string; go: () => void } | null =
    kind === "news"
      ? { label: "What Mingla sends you", go: onOpenSettings }
      : kind === "team"
        ? { label: "Open in Mingla team", go: onOpenTeam }
        : target?.button
          ? { label: target.button, go: () => onGo(target.row) }
          : null;
  const askNow = item.kind === "row" && item.needsYou === true && !open && action !== null;

  const text = kind === "row" ? fullText(row) : "";
  const line = open && kind === "row" ? text : item.line;
  const many = item.rows.length > 1 && kind !== "row";
  const label = [
    item.title,
    line,
    item.unread ? "Unread" : null,
    formatRelativeSpoken(row.created_at, now.getTime()),
  ]
    .filter((part): part is string => part !== null && part !== "")
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(" ");
  const actions = [
    { name: "activate" },
    ...(action ? [{ name: "go", label: action.label }] : []),
    ...(open ? [{ name: "fold", label: "Close" }] : []),
    ...(canRemove ? [{ name: "remove", label: "Remove" }] : []),
  ];
  const onAction = (event: AccessibilityActionEvent): void => {
    const { actionName } = event.nativeEvent;
    if (actionName === "activate") onPress(item);
    else if (actionName === "go") action?.go();
    else if (actionName === "fold") onFold();
    else if (actionName === "remove") onRemove(item);
  };

  const webRemove = isWeb && canRemove;
  const removeButton = (style: StyleProp<ViewStyle>): React.ReactElement => (
    <Pressable
      onPress={() => onRemove(item)}
      onFocus={(e) => setFocused(byKeyboard(e.target))}
      onBlur={() => setFocused(false)}
      accessibilityRole="button"
      accessibilityLabel={`Remove ${item.title}`}
      testID={`notification-remove-${item.id}`}
      style={style}
    >
      <Icon name="trash" size={18} color={color.text2} />
    </Pressable>
  );
  // On a closed row it takes the place of the time, so no row keeps an empty edge for it.
  const overTime = webRemove && !open;

  const when = (
    <View style={[styles.when, large && styles.whenBelow, overTime && reached && !large && styles.unseen]}>
      <Text style={styles.time}>{timeAgo(row.created_at, now)}</Text>
      {item.unread ? <View style={styles.dot} testID={`notification-unread-${item.id}`} /> : null}
    </View>
  );

  const content = (
    <View style={open ? styles.open : null}>
      <View style={styles.top}>
        <Pressable
          onPress={() => onPress(item)}
          accessible
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ expanded: open }}
          accessibilityActions={actions}
          onAccessibilityAction={onAction}
          onFocus={(e) => setFocused(byKeyboard(e.target))}
          onBlur={() => setFocused(false)}
          testID={`notification-main-${item.id}`}
          style={({ pressed }) => [styles.main, pressed && styles.pressed]}
        >
          <Picture item={item} />
          <View style={styles.words}>
            <View style={large ? null : styles.titleLine}>
              <Text {...balancedProps} style={[styles.title, balancedStyle, !item.unread && styles.soft, !large && styles.beside]}>{item.title}</Text>
              {when}
            </View>
            {line ? <Text {...balancedProps} style={[styles.text, open ? prettyStyle : balancedStyle]}>{line}</Text> : null}
          </View>
        </Pressable>
        {overTime ? removeButton([styles.webRemove, styles.overTime, !reached && styles.untouchable]) : null}
      </View>

      {askNow && action ? (
        <View style={[styles.block, large ? styles.blockLarge : styles.start]}>
          <InboxButton label={action.label} onPress={action.go} testID={`notification-go-${item.id}`} />
        </View>
      ) : null}

      {open ? (
        <View style={[styles.block, large && styles.blockLarge]} testID={`notification-opened-${item.id}`}>
          {kind === "row" && row.picture_url !== null && !isPerson(row) && !heroGone ? (
            <Image
              source={{ uri: row.picture_url }}
              style={styles.hero}
              resizeMode="cover"
              onError={() => setHeroGone(true)}
              accessibilityIgnoresInvertColors
            />
          ) : null}
          {kind === "row" ? <Todo row={row} /> : null}
          {many || kind === "news" || kind === "team" ? (
            <View style={styles.kids}>
              {item.rows.map((kid) => {
                const kidButton = kind === "news" ? buttonFor(kid) : null;
                return (
                  <View
                    key={kid.id}
                    ref={kid.id === wantedId ? onWanted : undefined}
                    collapsable={false}
                    style={styles.kid}
                    testID={`notification-kid-${kid.id}`}
                  >
                    <Text {...balancedProps} style={[styles.kidTitle, balancedStyle]}>{kid.title}</Text>
                    {fullText(kid) ? <Text {...balancedProps} style={[styles.text, prettyStyle]}>{fullText(kid)}</Text> : null}
                    <Text style={styles.time}>{timeAgo(kid.created_at, now)}</Text>
                    <Todo row={kid} />
                    {kidButton ? (
                      <View style={[styles.kidButton, large ? null : styles.start]}>
                        <InboxButton quiet label={kidButton} onPress={() => onGo(kid)} testID={`notification-go-${kid.id}`} />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}
          <View style={styles.foot}>
            <View style={[styles.footButton, large ? null : styles.start]}>
              {action ? (
                <InboxButton label={action.label} onPress={action.go} testID={`notification-go-${item.id}`} />
              ) : null}
            </View>
            <View style={styles.footIcons}>
              {webRemove ? removeButton(styles.webRemove) : null}
              <Pressable
                onPress={onFold}
                accessibilityRole="button"
                accessibilityLabel="Close this notification"
                testID={`notification-fold-${item.id}`}
                style={({ pressed }) => [styles.fold, pressed && styles.dimmed]}
              >
                <Icon name="chevU" size={20} color={color.text2} />
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );

  return (
    <View testID={`notification-row-${item.id}`} {...reach}>
      {divided ? <View style={styles.hairline} /> : null}
      {still ? content : <Grow open={open}>{content}</Grow>}
    </View>
  );
}

export const HostInboxRow = React.memo(HostInboxRowView);

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  open: { backgroundColor: color.fill.inset },
  hairline: { height: StyleSheet.hairlineWidth, marginLeft: TEXT_START, backgroundColor: color.line },
  top: { flexDirection: "row", alignItems: "flex-start" },
  main: {
    flex: 1,
    minWidth: 0,
    minHeight: 60,
    flexDirection: "row",
    gap: GAP,
    paddingVertical: 10,
    paddingHorizontal: SIDE,
  },
  pressed: { backgroundColor: color.fill.pressed },
  picture: { width: PICTURE, height: PICTURE },
  pictureFill: { width: PICTURE, height: PICTURE, alignItems: "center", justifyContent: "center" },
  square: { borderRadius: 10 },
  round: { borderRadius: PICTURE / 2 },
  behind: {
    position: "absolute",
    top: -4,
    left: 5,
    right: 5,
    height: 10,
    borderRadius: 6,
    backgroundColor: color.lineStrong,
  },
  mingla: { backgroundColor: color.card3 },
  minglaMark: { fontSize: 20, lineHeight: 26, fontWeight: "700", color: color.accentText },
  badge: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 19,
    height: 19,
    borderRadius: 9.5,
    borderWidth: 2,
    borderColor: color.card,
    backgroundColor: color.card3,
    alignItems: "center",
    justifyContent: "center",
  },
  words: { flex: 1, minWidth: 0, justifyContent: "center" },
  titleLine: { flexDirection: "row", alignItems: "flex-start", gap: space[2] },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: color.textStrong },
  beside: { flex: 1, minWidth: 0 },
  soft: { color: color.text2 },
  when: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 },
  whenBelow: { marginTop: 2 },
  time: { fontSize: 13, lineHeight: 18, color: color.text3 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.accent },
  text: { marginTop: 1, fontSize: 14, lineHeight: 19, color: color.text2 },
  webRemove: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  overTime: { position: "absolute", top: 0, right: space[1] },
  unseen: { opacity: 0 },
  // Nothing seen, nothing tapped; the keyboard still reaches it, which shows it.
  untouchable: { opacity: 0, pointerEvents: "none" },
  block: { paddingTop: 2, paddingBottom: 14, paddingLeft: TEXT_START, paddingRight: SIDE },
  // Large text: the whole width, so words do not break.
  blockLarge: { paddingLeft: space[4] },
  start: { alignItems: "flex-start" },
  hero: { width: "100%", height: 112, borderRadius: 14, marginBottom: 10 },
  todo: { marginTop: space[2], marginBottom: space[2] },
  todoHead: { ...type.caption, fontWeight: "700", color: color.textStrong },
  kids: { borderLeftWidth: 2, borderLeftColor: color.line, paddingLeft: 12, gap: 12, marginBottom: space[2] },
  kid: { gap: 1 },
  kidTitle: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: color.textStrong },
  kidButton: { marginTop: space[2] },
  // The button keeps its own width; when the icons do not fit beside it, they go under it.
  // No flexShrink on it: the layout engine then counts it as 0 wide and never moves them.
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space[2] },
  footButton: { flexGrow: 1, maxWidth: "100%" },
  footIcons: { flexDirection: "row", alignItems: "center", marginLeft: "auto" },
  fold: { width: 44, height: 44, alignItems: "center", justifyContent: "center", marginRight: -12 },
  button: {
    minHeight: isWeb ? 44 : 40,
    maxWidth: "100%",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.paperEnd,
  },
  buttonQuiet: { backgroundColor: color.card3 },
  buttonText: { fontSize: 14, lineHeight: 19, fontWeight: "600", textAlign: "center", color: color.ink },
  buttonTextQuiet: { color: color.textStrong },
  dimmed: { opacity: 0.6 },
});
