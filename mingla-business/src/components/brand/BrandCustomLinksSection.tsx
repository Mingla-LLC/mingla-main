/**
 * #4737 — "Your links" in Edit brand (Host iOS, Android and web).
 *
 * A host adds up to 8 links of their own (a name and an https address); they
 * show in the brand page's About tab: the first 3 as rows, the rest under
 * "See more". The links are part of the Edit brand `draft`, so the existing
 * dirty check, Save, "Saved" toast and unsaved-changes guard all apply.
 *
 * Rules come from the ONE rules module (@mingla/brand-rendering/customLinks);
 * the server check `brands_custom_links_valid` is the final guard, and a save
 * it refuses is worded by `customLinksSaveErrorCopy` below.
 *
 * Reorder (Seth, 3 Dec 2026: "Need drag reorder"): every row has a grip. A
 * drag (PanResponder, so the same code runs on iOS, Android and
 * react-native-web) lifts the row, the other rows slide out of its way, the
 * page stops scrolling while the finger or mouse is down, and the drop
 * commits the new order. Without a pointer the grip is the same control:
 * ArrowUp / ArrowDown when it has keyboard focus (web), and its increment /
 * decrement accessibility actions (VoiceOver / TalkBack swipe up / down).
 * The pattern is #4522's TripDayDragHandle; it is re-stated here instead of
 * imported because a static import from the trip editor would make both
 * lazy chunks share it and Metro would hoist it into the web boot chunk.
 *
 * The Add / Edit sheet loads on demand (React.lazy) so the edit screen's boot
 * chunk stays flat.
 */
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
} from "react-native";
import type { ThemeInput } from "@mingla/offering-rendering";
// #4737 rework (P1-1): the limits come from their own tiny module and the
// rules reach the sheet through the links feature's lazy chunk
// (customLinksLoader), so nothing here pulls the rules into the boot chunk.
import { CUSTOM_LINK_MAX } from "@mingla/brand-rendering/customLinkLimits";
import type { CustomLinkSocialPlatform } from "@mingla/brand-rendering/customLinks";
import { loadCustomLinks } from "@mingla/brand-rendering/customLinksLoader";

import { color, radius, shadow, space, type } from "../../constants/designSystem";
import type { BrandCustomLink } from "../../types/brand";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";

type SheetModule = typeof import("./BrandCustomLinkSheet");
const loadSheetModule = (): Promise<SheetModule> => {
  // Jest's Node VM does not enable native dynamic imports (the same split as
  // the shared brand page's bio disclosure). Expo replaces NODE_ENV on export
  // and drops this branch, so the app keeps the lazy chunk.
  if (process.env.NODE_ENV === "test") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return Promise.resolve(require("./BrandCustomLinkSheet") as SheetModule);
  }
  return import("./BrandCustomLinkSheet");
};
// The sheet and the links feature's chunk (rules + the public row for the
// preview) load together; the sheet takes them as its `kit`.
const LazyBrandCustomLinkSheet = React.lazy(() =>
  Promise.all([loadSheetModule(), loadCustomLinks()]).then(([sheetModule, kit]) => {
    const Sheet = sheetModule.BrandCustomLinkSheet;
    const WithKit: React.FC<
      Omit<React.ComponentProps<SheetModule["BrandCustomLinkSheet"]>, "kit">
    > = (props) => <Sheet {...props} kit={kit} />;
    return { default: WithKit };
  }),
);

/** Space between link rows (styles.list gap); the drag maths needs it. */
const ROW_GAP = space[2];

/**
 * The "Under See more" divider between two rows: the row index it sits
 * before, and the vertical space it takes (its height plus one list gap).
 */
export interface LinkDragDivider {
  before: number;
  space: number;
}

/** Extra distance between row `upper` and the row after it (the divider). */
const dividerBetween = (upper: number, divider: LinkDragDivider | undefined): number =>
  divider !== undefined && upper + 1 === divider.before ? divider.space : 0;

/**
 * Where a dragged row lands: it passes a neighbour once it has moved past
 * half of that neighbour's height (the #4522 rule). #4737 retest 1 (P3-C):
 * crossing the "See more" divider also has to cover the divider's space.
 */
export const linkDragTargetIndex = (
  heights: ReadonlyArray<number>,
  gap: number,
  from: number,
  dy: number,
  divider?: LinkDragDivider,
): number => {
  let index = from;
  let remaining = dy;
  if (dy > 0) {
    while (
      index < heights.length - 1 &&
      remaining > dividerBetween(index, divider) + (heights[index + 1] ?? 0) / 2
    ) {
      remaining -= dividerBetween(index, divider) + (heights[index + 1] ?? 0) + gap;
      index += 1;
    }
  } else if (dy < 0) {
    while (
      index > 0 &&
      -remaining > dividerBetween(index - 1, divider) + (heights[index - 1] ?? 0) / 2
    ) {
      remaining += dividerBetween(index - 1, divider) + (heights[index - 1] ?? 0) + gap;
      index -= 1;
    }
  }
  return index;
};

/**
 * How far row `i` slides while row `from` is held over `target`: one slot
 * (the dragged row's height plus a gap), plus the divider's space when the
 * row crosses it.
 */
export const linkDragShift = (
  i: number,
  from: number,
  target: number,
  draggedHeight: number,
  gap: number,
  divider?: LinkDragDivider,
): number => {
  const step = draggedHeight + gap;
  if (from < i && i <= target) return -(step + dividerBetween(i - 1, divider));
  if (target <= i && i < from) return step + dividerBetween(i, divider);
  return 0;
};

let linkKeySeed = 0;
/** A client-side id for a link row (urls can repeat in stored data). */
const newLinkKey = (): string => {
  linkKeySeed += 1;
  return `link-${linkKeySeed}`;
};

/** Rows that show before "See more" on the public page. */
const PUBLIC_VISIBLE = 3;

export const CUSTOM_LINKS_SAVE_ERROR_COPY =
  "One of your links isn't valid. Check it starts with https:// and try again.";

/**
 * #4737 error contract — a save refused by the server check (Postgres 23514 on
 * `brands_custom_links_valid`) gets plain words; anything else returns null so
 * the caller's usual wording applies.
 */
export const customLinksSaveErrorCopy = (error: unknown): string | null => {
  if (error === null || typeof error !== "object") return null;
  const e = error as { code?: unknown; message?: unknown; details?: unknown };
  const text = `${typeof e.message === "string" ? e.message : ""} ${
    typeof e.details === "string" ? e.details : ""
  }`;
  if (e.code === "23514" && text.includes("brands_custom_links_valid")) {
    return CUSTOM_LINKS_SAVE_ERROR_COPY;
  }
  return null;
};

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/** Middle ellipsis for the secondary url line. */
const middleEllipsis = (text: string, max = 44): string => {
  if (text.length <= max) return text;
  const keep = Math.floor((max - 1) / 2);
  return `${text.slice(0, keep)}…${text.slice(text.length - keep)}`;
};

export const moveCustomLink = (
  links: BrandCustomLink[],
  from: number,
  to: number,
): BrandCustomLink[] => {
  if (to < 0 || to >= links.length || from === to) return links;
  const next = links.slice();
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return links;
  next.splice(to, 0, moved);
  return next;
};

type SheetState =
  | { mode: "closed" }
  | { mode: "add" }
  | { mode: "edit"; index: number };

export interface BrandCustomLinksSectionProps {
  links: BrandCustomLink[];
  onChange: (next: BrandCustomLink[]) => void;
  /** "Add it to your Instagram icon instead": move the url into the social field. */
  onMoveToSocial: (platform: CustomLinkSocialPlatform, url: string) => void;
  /** The brand theme, so the sheet's preview is the exact public row. */
  theme?: ThemeInput | null;
  /** True while a row is being dragged: the page must not scroll. */
  onDragActiveChange?: (active: boolean) => void;
}

export const BrandCustomLinksSection: React.FC<BrandCustomLinksSectionProps> = ({
  links,
  onChange,
  onMoveToSocial,
  theme = null,
  onDragActiveChange,
}) => {
  const [sheet, setSheet] = useState<SheetState>({ mode: "closed" });
  const [removed, setRemoved] = useState<{
    link: BrandCustomLink;
    index: number;
    key: string;
  } | null>(null);
  const count = links.length;
  // #4737 retest 1 (P2-A) — each row keeps a stable client id, so a move
  // re-orders the same row elements (the focused grip keeps focus) instead
  // of remounting them. Every change this section makes moves the ids with
  // the links; a change from outside (another length) re-seeds them.
  const [keys, setKeys] = useState<string[]>(() => links.map(() => newLinkKey()));
  const rowKeys = keys.length === count ? keys : links.map((_, i) => keys[i] ?? `seed-${i}`);
  useEffect(() => {
    if (keys.length !== count) {
      setKeys((current) => links.map((_, i) => current[i] ?? newLinkKey()));
    }
  }, [count, keys.length, links]);
  const commit = useCallback(
    (nextLinks: BrandCustomLink[], nextKeys: string[]): void => {
      setKeys(nextKeys);
      onChange(nextLinks);
    },
    [onChange],
  );
  const atLimit = count >= CUSTOM_LINK_MAX;
  const overLimit = count > CUSTOM_LINK_MAX;

  const move = useCallback(
    (from: number, to: number): void => {
      setRemoved(null);
      commit(moveCustomLink(links, from, to), moveCustomLink(rowKeys, from, to));
    },
    [links, rowKeys, commit],
  );

  const handleSubmit = useCallback(
    (link: BrandCustomLink): void => {
      setRemoved(null);
      if (sheet.mode === "edit") {
        commit(links.map((item, i) => (i === sheet.index ? link : item)), rowKeys);
      } else if (sheet.mode === "add") {
        commit([...links, link], [...rowKeys, newLinkKey()]);
      }
      setSheet({ mode: "closed" });
    },
    [links, rowKeys, commit, sheet],
  );

  const handleRemove = useCallback((): void => {
    if (sheet.mode !== "edit") return;
    const target = links[sheet.index];
    if (target !== undefined) {
      setRemoved({ link: target, index: sheet.index, key: rowKeys[sheet.index] ?? newLinkKey() });
      commit(
        links.filter((_, i) => i !== sheet.index),
        rowKeys.filter((_, i) => i !== sheet.index),
      );
    }
    setSheet({ mode: "closed" });
  }, [links, rowKeys, commit, sheet]);

  const handleUndo = useCallback((): void => {
    if (removed === null) return;
    const at = Math.min(removed.index, links.length);
    const next = links.slice();
    next.splice(at, 0, removed.link);
    const nextKeys = rowKeys.slice();
    nextKeys.splice(at, 0, removed.key);
    commit(next, nextKeys);
    setRemoved(null);
  }, [links, rowKeys, commit, removed]);

  const handleMoveToSocial = useCallback(
    (platform: CustomLinkSocialPlatform, url: string): void => {
      onMoveToSocial(platform, url);
      setSheet({ mode: "closed" });
    },
    [onMoveToSocial],
  );

  // -- drag to reorder ------------------------------------------------------
  const [drag, setDrag] = useState<{ index: number; dy: number } | null>(null);
  const heightsRef = useRef<number[]>([]);
  const dividerHeightRef = useRef<number>(0);
  const dividerFor = (): LinkDragDivider | undefined =>
    count > PUBLIC_VISIBLE
      ? { before: PUBLIC_VISIBLE, space: dividerHeightRef.current + ROW_GAP }
      : undefined;
  const measuredHeights = (): number[] => heightsRef.current.slice(0, count);
  const shiftsRef = useRef<Animated.Value[]>([]);
  const shiftFor = (index: number): Animated.Value => {
    let value = shiftsRef.current[index];
    if (value === undefined) {
      value = new Animated.Value(0);
      shiftsRef.current[index] = value;
    }
    return value;
  };
  const dragTarget =
    drag === null
      ? null
      : linkDragTargetIndex(measuredHeights(), ROW_GAP, drag.index, drag.dy, dividerFor());
  // The other rows slide out of the dragged row's way (spring, JS driver so
  // react-native-web animates it too).
  useEffect(() => {
    const draggedHeight = drag === null ? 0 : (heightsRef.current[drag.index] ?? 0);
    for (let i = 0; i < count; i += 1) {
      const to =
        drag !== null && dragTarget !== null && i !== drag.index
          ? linkDragShift(i, drag.index, dragTarget, draggedHeight, ROW_GAP, dividerFor())
          : 0;
      Animated.spring(shiftFor(i), {
        toValue: to,
        useNativeDriver: false,
        speed: 24,
        bounciness: 4,
      }).start();
    }
    // shiftFor is stable over the ref; the springs follow the target only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragTarget, drag === null ? -1 : drag.index, count]);
  const startDrag = useCallback(
    (index: number): void => {
      setRemoved(null);
      setDrag({ index, dy: 0 });
      onDragActiveChange?.(true);
    },
    [onDragActiveChange],
  );
  const endDrag = useCallback(
    (index: number, dy: number): void => {
      const to = linkDragTargetIndex(measuredHeights(), ROW_GAP, index, dy, dividerFor());
      for (const value of shiftsRef.current) value?.setValue(0);
      setDrag(null);
      onDragActiveChange?.(false);
      if (to !== index) {
        commit(moveCustomLink(links, index, to), moveCustomLink(rowKeys, index, to));
      }
    },
    // dividerFor / measuredHeights read refs and `count` only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [links, rowKeys, commit, onDragActiveChange, count],
  );
  // #4737 retest 1 (P3-B) — a gesture the OS takes away (a call, a system
  // swipe) puts the row back; only a release commits.
  const cancelDrag = useCallback((): void => {
    for (const value of shiftsRef.current) value?.setValue(0);
    setDrag(null);
    onDragActiveChange?.(false);
  }, [onDragActiveChange]);

  const editing = sheet.mode === "edit" ? links[sheet.index] : undefined;
  const otherUrls = links
    .filter((_, i) => sheet.mode !== "edit" || i !== sheet.index)
    .map((l) => l.url);

  const rows: React.ReactNode[] = [];
  links.forEach((link, index) => {
    if (removed !== null && removed.index === index) {
      rows.push(<RemovedRow key="removed" label={removed.link.label} onUndo={handleUndo} />);
    }
    if (index === PUBLIC_VISIBLE && count > PUBLIC_VISIBLE) {
      rows.push(
        <View
          key="divider"
          style={styles.divider}
          testID="issue-4737-links-see-more-divider"
          onLayout={(e: LayoutChangeEvent) => {
            dividerHeightRef.current = e.nativeEvent.layout.height;
          }}
        >
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>Under "See more"</Text>
          <View style={styles.dividerLine} />
        </View>,
      );
    }
    const dragging = drag !== null && drag.index === index;
    rows.push(
      <Animated.View
        key={rowKeys[index] ?? `seed-${index}`}
        onLayout={(e: LayoutChangeEvent) => {
          heightsRef.current[index] = e.nativeEvent.layout.height;
        }}
        style={
          dragging
            ? [styles.dragging, { transform: [{ translateY: drag.dy }, { scale: 1.02 }] }]
            : { transform: [{ translateY: shiftFor(index) }] }
        }
        testID={`issue-4737-links-slot-${index + 1}`}
      >
        <LinkRow
          link={link}
          index={index}
          count={count}
          onEdit={() => {
            setRemoved(null);
            setSheet({ mode: "edit", index });
          }}
          onMove={move}
          onDragStart={startDrag}
          onDragMove={(i, dy) => setDrag({ index: i, dy })}
          onDragEnd={endDrag}
          onDragCancel={cancelDrag}
        />
      </Animated.View>,
    );
  });
  if (removed !== null && removed.index >= count) {
    rows.push(<RemovedRow key="removed" label={removed.link.label} onUndo={handleUndo} />);
  }

  return (
    <View testID="issue-4737-brand-custom-links">
      <View style={styles.headerRow}>
        <Text style={styles.sectionLabel} accessibilityRole="header">
          YOUR LINKS
        </Text>
        {count > 0 ? (
          <Text
            style={[styles.counter, overLimit && styles.counterWarn]}
            testID="issue-4737-links-counter"
          >
            {`${count} of ${CUSTOM_LINK_MAX}`}
          </Text>
        ) : null}
      </View>
      <GlassCard variant="base" padding={space[4]}>
        {count === 0 && removed === null ? (
          <View style={styles.empty} testID="issue-4737-links-empty">
            <View style={styles.emptyIcon}>
              <Icon name="link" size={20} color={color.text2} />
            </View>
            <Text style={styles.emptyTitle}>Add your own links</Text>
            <Text style={styles.help}>
              Tickets on another site, a playlist, your menu. They show in your
              About tab, the first thing people see on your page.
            </Text>
          </View>
        ) : (
          <View style={styles.list}>
            {count > 0 ? (
              <Text style={styles.help}>
                Your first 3 links show in your About tab. The rest sit under
                "See more".
              </Text>
            ) : null}
            {rows}
          </View>
        )}
        <View style={styles.addWrap}>
          <Button
            label="Add a link"
            variant={count === 0 ? "primary" : "secondary"}
            size="md"
            leadingIcon="plus"
            onPress={() => {
              setRemoved(null);
              setSheet({ mode: "add" });
            }}
            disabled={atLimit}
            accessibilityState={{ disabled: atLimit }}
            accessibilityHint={
              atLimit ? `You've added ${CUSTOM_LINK_MAX} links. Remove one to add another.` : undefined
            }
            fullWidth
            testID="issue-4737-links-add"
          />
          {atLimit ? (
            <Text style={styles.limitText} testID="issue-4737-links-limit">
              {`You've added ${CUSTOM_LINK_MAX} links. Remove one to add another.`}
            </Text>
          ) : null}
        </View>
      </GlassCard>
      {sheet.mode !== "closed" ? (
        <Suspense fallback={null}>
          <LazyBrandCustomLinkSheet
            visible
            initial={editing ?? null}
            otherUrls={otherUrls}
            theme={theme}
            onCancel={() => setSheet({ mode: "closed" })}
            onSubmit={handleSubmit}
            onRemove={sheet.mode === "edit" ? handleRemove : undefined}
            onMoveToSocial={handleMoveToSocial}
          />
        </Suspense>
      ) : null}
    </View>
  );
};

const RemovedRow: React.FC<{ label: string; onUndo: () => void }> = ({ label, onUndo }) => (
  <View style={styles.removedRow} testID="issue-4737-links-removed">
    <Text style={styles.removedText} numberOfLines={1}>
      {`${label} removed`}
    </Text>
    <Pressable
      onPress={onUndo}
      accessibilityRole="button"
      accessibilityLabel={`Undo removing ${label}`}
      hitSlop={8}
      style={styles.undoBtn}
      testID="issue-4737-links-undo"
    >
      <Text style={styles.undoText}>Undo</Text>
    </Pressable>
  </View>
);

interface LinkRowProps {
  link: BrandCustomLink;
  index: number;
  count: number;
  onEdit: () => void;
  onMove: (from: number, to: number) => void;
  onDragStart: (index: number) => void;
  onDragMove: (index: number, dy: number) => void;
  /** `dy` is the total vertical distance of the drag. */
  onDragEnd: (index: number, dy: number) => void;
  onDragCancel: () => void;
}

const LinkRow: React.FC<LinkRowProps> = ({
  link,
  index,
  count,
  onEdit,
  onMove,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
}) => {
  const host = hostOf(link.url);
  const step = (direction: -1 | 1): void => {
    const to = index + direction;
    if (to >= 0 && to < count) onMove(index, to);
  };
  return (
    <View style={styles.row} testID={`issue-4737-links-row-${index + 1}`}>
      <LinkDragGrip
        label={link.label}
        index={index}
        count={count}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
        onStep={step}
      />
      <View
        style={styles.rowCopy}
        accessible
        accessibilityLabel={`${link.label}, ${host}`}
      >
        <Text style={styles.rowLabel} numberOfLines={1}>
          {link.label}
        </Text>
        <Text style={styles.rowUrl} numberOfLines={1}>
          {middleEllipsis(link.url)}
        </Text>
      </View>
      <Pressable
        onPress={onEdit}
        accessibilityRole="button"
        accessibilityLabel={`Edit ${link.label}`}
        style={styles.editBtn}
        testID={`issue-4737-links-edit-${index + 1}`}
      >
        <Icon name="edit" size={18} color={color.text1} />
      </Pressable>
    </View>
  );
};

interface LinkDragGripProps {
  label: string;
  index: number;
  count: number;
  onDragStart: (index: number) => void;
  onDragMove: (index: number, dy: number) => void;
  onDragEnd: (index: number, dy: number) => void;
  /** The OS took the gesture away: put the row back, commit nothing. */
  onDragCancel: () => void;
  /** Keyboard / screen-reader step: -1 = up one place, +1 = down one place. */
  onStep: (direction: -1 | 1) => void;
}

/**
 * The grip (the #4522 TripDayDragHandle pattern). A drag reports how far it
 * moved; the list decides where the row lands. The same move without a
 * pointer: ArrowUp / ArrowDown on the focused grip (web), increment /
 * decrement (VoiceOver / TalkBack).
 */
const LinkDragGrip: React.FC<LinkDragGripProps> = ({
  label,
  index,
  count,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
  onStep,
}) => {
  const single = count < 2;
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !single,
        onMoveShouldSetPanResponder: () => !single,
        // The list sits in the edit page's scroll view; once a drag starts it
        // keeps the touch (and the page stops scrolling, see onDragStart).
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => onDragStart(index),
        onPanResponderMove: (_e, g) => onDragMove(index, g.dy),
        onPanResponderRelease: (_e, g) => onDragEnd(index, g.dy),
        onPanResponderTerminate: () => onDragCancel(),
      }),
    [single, index, onDragStart, onDragMove, onDragEnd, onDragCancel],
  );
  const actions = [
    ...(index > 0 ? [{ name: "decrement", label: "Move up" }] : []),
    ...(index < count - 1 ? [{ name: "increment", label: "Move down" }] : []),
  ];
  return (
    <Pressable
      {...responder.panHandlers}
      accessibilityRole="adjustable"
      accessibilityLabel={`Reorder ${label}`}
      accessibilityHint="Drag, or swipe up or down, to move this link"
      accessibilityValue={{ text: `${index + 1} of ${count}` }}
      accessibilityActions={actions}
      onAccessibilityAction={(e: AccessibilityActionEvent) => {
        if (e.nativeEvent.actionName === "increment") onStep(1);
        else if (e.nativeEvent.actionName === "decrement") onStep(-1);
      }}
      // react-native-web passes onKeyDown through; native ignores it.
      {...({
        onKeyDown: (e: { key: string; preventDefault: () => void }) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            onStep(-1);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            onStep(1);
          }
        },
      } as object)}
      disabled={single}
      hitSlop={4}
      style={[styles.grip, single ? styles.gripOff : null]}
      testID={`issue-4737-links-grip-${index + 1}`}
    >
      <View style={styles.gripDots}>
        {[0, 1, 2].map((row) => (
          <View key={row} style={styles.gripDotRow}>
            <View style={styles.gripDot} />
            <View style={styles.gripDot} />
          </View>
        ))}
      </View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingHorizontal: space[1],
    paddingTop: space[2],
    marginBottom: space[2],
  },
  sectionLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
  },
  counter: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  counterWarn: {
    color: color.warningText,
    fontWeight: "700",
  },
  empty: {
    alignItems: "flex-start",
    gap: space[2],
  },
  emptyIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.sm,
    backgroundColor: color.fill.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "700",
    color: color.text1,
  },
  help: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text2,
  },
  list: {
    gap: space[2],
  },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    borderRadius: radius.sm,
    backgroundColor: color.fill.inset,
    paddingVertical: space[1],
    paddingLeft: space[1],
    paddingRight: space[1],
  },
  grip: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.xs,
  },
  gripOff: {
    opacity: 0.3,
  },
  gripDots: {
    gap: 3,
  },
  gripDotRow: {
    flexDirection: "row",
    gap: 3,
  },
  gripDot: {
    width: 4,
    height: 4,
    borderRadius: radius.full,
    backgroundColor: color.text3,
  },
  dragging: {
    ...shadow.menu,
    zIndex: 10,
    opacity: 0.95,
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
  },
  rowLabel: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "700",
    color: color.text1,
  },
  rowUrl: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  editBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.xs,
  },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[1],
  },
  dividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.lineStrong,
  },
  dividerText: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  removedRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    borderRadius: radius.sm,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.lineStrong,
    paddingHorizontal: space[3],
  },
  removedText: {
    flex: 1,
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text2,
  },
  undoBtn: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  undoText: {
    fontSize: type.body.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
  addWrap: {
    marginTop: space[3],
    gap: space[2],
  },
  limitText: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
});
