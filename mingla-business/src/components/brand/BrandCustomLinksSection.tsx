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
 * Reorder: every row has Move up / Move down buttons (44x44) and the same two
 * `accessibilityActions` for VoiceOver, TalkBack and keyboard. Drag and drop
 * is not built here (see the #4737 implementation report).
 *
 * The Add / Edit sheet loads on demand (React.lazy) so the edit screen's boot
 * chunk stays flat.
 */
import React, { Suspense, useCallback, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
} from "react-native";
import type { ThemeInput } from "@mingla/offering-rendering";
import {
  CUSTOM_LINK_MAX,
  type CustomLinkSocialPlatform,
} from "@mingla/brand-rendering/customLinks";

import { color, radius, space, type } from "../../constants/designSystem";
import type { BrandCustomLink } from "../../types/brand";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";

const loadBrandCustomLinkSheet = () => {
  // Jest's Node VM does not enable native dynamic imports (the same split as
  // the shared brand page's bio disclosure). Expo replaces NODE_ENV on export
  // and drops this branch, so the app keeps the lazy chunk.
  if (process.env.NODE_ENV === "test") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("./BrandCustomLinkSheet") as typeof import("./BrandCustomLinkSheet");
    return Promise.resolve({ default: mod.BrandCustomLinkSheet });
  }
  return import("./BrandCustomLinkSheet").then((m) => ({ default: m.BrandCustomLinkSheet }));
};
const LazyBrandCustomLinkSheet = React.lazy(loadBrandCustomLinkSheet);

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
}

export const BrandCustomLinksSection: React.FC<BrandCustomLinksSectionProps> = ({
  links,
  onChange,
  onMoveToSocial,
  theme = null,
}) => {
  const [sheet, setSheet] = useState<SheetState>({ mode: "closed" });
  const [removed, setRemoved] = useState<{ link: BrandCustomLink; index: number } | null>(
    null,
  );
  const count = links.length;
  const atLimit = count >= CUSTOM_LINK_MAX;
  const overLimit = count > CUSTOM_LINK_MAX;

  const move = useCallback(
    (from: number, to: number): void => {
      setRemoved(null);
      onChange(moveCustomLink(links, from, to));
    },
    [links, onChange],
  );

  const handleSubmit = useCallback(
    (link: BrandCustomLink): void => {
      setRemoved(null);
      if (sheet.mode === "edit") {
        onChange(links.map((item, i) => (i === sheet.index ? link : item)));
      } else if (sheet.mode === "add") {
        onChange([...links, link]);
      }
      setSheet({ mode: "closed" });
    },
    [links, onChange, sheet],
  );

  const handleRemove = useCallback((): void => {
    if (sheet.mode !== "edit") return;
    const target = links[sheet.index];
    if (target !== undefined) {
      setRemoved({ link: target, index: sheet.index });
      onChange(links.filter((_, i) => i !== sheet.index));
    }
    setSheet({ mode: "closed" });
  }, [links, onChange, sheet]);

  const handleUndo = useCallback((): void => {
    if (removed === null) return;
    const next = links.slice();
    next.splice(Math.min(removed.index, next.length), 0, removed.link);
    onChange(next);
    setRemoved(null);
  }, [links, onChange, removed]);

  const handleMoveToSocial = useCallback(
    (platform: CustomLinkSocialPlatform, url: string): void => {
      onMoveToSocial(platform, url);
      setSheet({ mode: "closed" });
    },
    [onMoveToSocial],
  );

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
        <View key="divider" style={styles.divider} testID="issue-4737-links-see-more-divider">
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>Under "See more"</Text>
          <View style={styles.dividerLine} />
        </View>,
      );
    }
    rows.push(
      <LinkRow
        key={`${index}:${link.url}`}
        link={link}
        index={index}
        count={count}
        onEdit={() => {
          setRemoved(null);
          setSheet({ mode: "edit", index });
        }}
        onMove={move}
      />,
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
}

const LinkRow: React.FC<LinkRowProps> = ({ link, index, count, onEdit, onMove }) => {
  const canUp = index > 0;
  const canDown = index < count - 1;
  const actions = [
    ...(canUp ? [{ name: "moveUp", label: "Move up" }] : []),
    ...(canDown ? [{ name: "moveDown", label: "Move down" }] : []),
    { name: "activate", label: `Edit ${link.label}` },
  ];
  const onAction = (event: AccessibilityActionEvent): void => {
    const name = event.nativeEvent.actionName;
    if (name === "moveUp" && canUp) onMove(index, index - 1);
    else if (name === "moveDown" && canDown) onMove(index, index + 1);
    else if (name === "activate") onEdit();
  };
  const host = hostOf(link.url);
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${link.label}, ${host}`}
      accessibilityActions={actions}
      onAccessibilityAction={onAction}
      testID={`issue-4737-links-row-${index + 1}`}
    >
      <View style={styles.moveCol}>
        <Pressable
          onPress={() => onMove(index, index - 1)}
          disabled={!canUp}
          accessibilityRole="button"
          accessibilityLabel={`Move ${link.label} up`}
          accessibilityState={{ disabled: !canUp }}
          style={[styles.moveBtn, !canUp && styles.moveBtnOff]}
          testID={`issue-4737-links-up-${index + 1}`}
        >
          <Icon name="chevU" size={16} color={color.text2} />
        </Pressable>
        <Pressable
          onPress={() => onMove(index, index + 1)}
          disabled={!canDown}
          accessibilityRole="button"
          accessibilityLabel={`Move ${link.label} down`}
          accessibilityState={{ disabled: !canDown }}
          style={[styles.moveBtn, !canDown && styles.moveBtnOff]}
          testID={`issue-4737-links-down-${index + 1}`}
        >
          <Icon name="chevD" size={16} color={color.text2} />
        </Pressable>
      </View>
      <View style={styles.rowCopy}>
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
  moveCol: {
    flexDirection: "row",
  },
  moveBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.xs,
  },
  moveBtnOff: {
    opacity: 0.3,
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
