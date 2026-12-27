/**
 * EventManageMenu — Sheet-based context-aware action menu for an event.
 *
 * Per Cycle 9 spec §3.A.2 + investigation §3 OBS-4 — 11 actions, gated
 * by event status.
 *
 * Action wiring in 9a:
 *   - Edit details / View public page / Copy share link / Publish event
 *     wire to REAL navigation or callback.
 *   - Open scanner / Orders / End ticket sales / Duplicate /
 *     Delete event / Issue refunds / Duplicate as new fire TRANSITIONAL
 *     toasts pointing at the right next sub-cycle (9b / 9c / Cycle 11
 *     / future polish).
 *
 * Toast rendering is delegated to the parent — this component fires
 * `onTransitionalToast(message)` for stub actions, and the parent
 * displays via its absolute-positioned Toast wrapper (per memory rule
 * `feedback_toast_needs_absolute_wrap.md`).
 */

import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  radius as radiusTokens,
  color as colorToken,
  space,
  color,
} from "../../constants/designSystem";
import type { LiveEvent } from "../../store/liveEventStore";
import type { DraftEvent } from "../../store/draftEventStore";
import type { Brand } from "../../store/currentBrandStore";

import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { sheetFitHeight } from "../ui/sheetFitHeight";

import { deriveEventPhase } from "../../utils/eventLifecycle";
import type { EventCardStatus } from "./EventListCard";
import { isRsvpManageTarget } from "./rsvpManageTarget";

export { isRsvpManageTarget } from "./rsvpManageTarget";

export interface EventManageMenuProps {
  visible: boolean;
  onClose: () => void;
  event: LiveEvent | DraftEvent;
  status: EventCardStatus;
  brand: Brand;
  /** Open Cycle 7 ShareModal (parent owns share state). */
  onShare: () => void;
  /** Edit details — router.push to /event/{id}/edit. Drafts only in 9b-1. */
  onEdit: () => void;
  /** View public page — router.push to /b/{brand.slug}/{event.eventSlug}. */
  onViewPublic: () => void;
  /**
   * End ticket sales — parent opens EndSalesSheet. Cycle 9b-1.
   * Live events only (gated by status).
   */
  onEndSales: () => void;
  /**
   * Cancel event — parent opens ConfirmDialog (typeToConfirm).
   * Cycle 9b-1 +fix. Live + upcoming events (gated by status). For drafts,
   * the menu shows Delete event instead (drafts have no public footprint).
   */
  onCancelEvent: () => void;
  /**
   * Delete event (drafts only) — parent opens ConfirmDialog. Cycle 9b-1.
   * Drafts only — live/upcoming events show Cancel event instead.
   */
  onDeleteDraft: () => void;
  /** Create one complete editable draft graph from this event. */
  onDuplicate: () => void;
  /** Guarded scheduled/live → draft transition; server rejects unsafe events. */
  onUnpublish: () => void;
  /**
   * Open Orders ledger — Cycle 9c. Wired by parent to
   * `router.push('/event/${eventId}/orders')`. Used by both the "Orders"
   * action (non-draft) and the "Issue refunds" action (past — refunds
   * happen via the Orders ledger, not a separate screen).
   */
  onOpenOrders: () => void;
  /**
   * TRANSITIONAL toast — parent wraps in absolute-positioned Toast and
   * fires the message after closing the sheet.
   */
  onTransitionalToast: (message: string) => void;
  /**
   * Cycle 13a (J-T6 G1): when false, the Edit details, End ticket sales,
   * Cancel event, and Delete event rows are hidden. Defaults to true so
   * existing call sites remain backward compatible.
   */
  canEditEvent?: boolean;
  /**
   * #4420 (TILE_MATRIX) — the event home carries Edit as a tile, so its
   * Manage menu leaves Edit out. Other callers keep it. Default `true`.
   */
  showEdit?: boolean;
  canUseLifecycleActions?: boolean;
  /**
   * #3872 — opens this listing's Promote hub (creators, referrals, tracking
   * links). Parent passes it only when the brand has the program rollout.
   */
  onPromote?: () => void;
}

type ActionTone = "default" | "accent" | "warn" | "danger";

interface MenuAction {
  key: string;
  icon: IconName;
  label: string;
  tone: ActionTone;
  onPress: () => void;
}

export const EventManageMenu: React.FC<EventManageMenuProps> = ({
  visible,
  onClose,
  event,
  status,
  brand,
  onShare,
  onEdit,
  onViewPublic,
  onEndSales,
  onCancelEvent,
  onDeleteDraft,
  onDuplicate,
  onUnpublish,
  onOpenOrders,
  onTransitionalToast,
  canEditEvent = true,
  showEdit = true,
  canUseLifecycleActions = true,
  onPromote,
}) => {
  const isRsvp = isRsvpManageTarget(event);

  const actions = useMemo<MenuAction[]>((): MenuAction[] => {
    const list: MenuAction[] = [];

    // Edit details — drafts go to the wizard (existing Cycle 3 route);
    // non-drafts (live / upcoming / past) route to the focused
    // EditPublishedScreen via ?mode=edit-published. The route handler
    // (edit.tsx) branches on the mode query param. Cycle 9b-2.
    // Cycle 13a J-T6 G1: gated on EDIT_EVENT — hidden for sub-rank users.
    if (canEditEvent && showEdit) {
      list.push({
        key: "edit",
        icon: "edit",
        label: status === "past" ? "View details" : "Edit details",
        tone: "default",
        onPress: () => {
          onClose();
          onEdit();
        },
      });
    }

    // View public page — non-draft only (drafts have no public)
    if (status !== "draft") {
      list.push({
        key: "view-public",
        icon: "eye",
        label: "View public page",
        tone: "default",
        onPress: () => {
          onClose();
          onViewPublic();
        },
      });
    }

    // Open scanner — live only
    if (status === "live") {
      list.push({
        key: "scanner",
        icon: "qr",
        label: "Open scanner",
        tone: "default",
        onPress: () => {
          onClose();
          onTransitionalToast("Scanner lands Cycle 11.");
        },
      });
    }

    // Orders — non-draft (live + upcoming + past) — Cycle 9c live wire
    if (status !== "draft") {
      list.push({
        key: "orders",
        icon: "ticket",
        label: "Orders",
        tone: "default",
        onPress: () => {
          onClose();
          onOpenOrders();
        },
      });
    }

    // #3872 — Promote hub (creators, referrals, tracking links), non-draft.
    if (status !== "draft" && onPromote !== undefined) {
      list.push({
        key: "promote",
        icon: "rocket",
        label: "Promote",
        tone: "default",
        onPress: () => {
          onClose();
          onPromote();
        },
      });
    }

    // Share link — non-draft. Separate branches keep ticketed
    // `label: "Share event"` intact for append-only source contracts.
    if (status !== "draft") {
      if (isRsvp) {
        list.push({
          key: "share",
          icon: "share",
          label: "Share RSVP",
          tone: "default",
          onPress: () => {
            onClose();
            onShare();
          },
        });
      } else {
        list.push({
          key: "share",
          icon: "share",
          label: "Share event",
          tone: "default",
          onPress: () => {
            onClose();
            onShare();
          },
        });
      }
    }

    // Status-specific actions ---------------------------------------

    if (status === "draft") {
      if (isRsvp) {
        list.push({
          key: "publish",
          icon: "check",
          label: "Publish RSVP",
          tone: "accent",
          onPress: () => {
            onClose();
            onEdit();
          },
        });
      } else {
        list.push({
          key: "publish",
          icon: "check",
          label: "Publish event",
          tone: "accent",
          onPress: () => {
            onClose();
            onEdit(); // Routes to wizard; final step has Publish CTA
          },
        });
      }
    }

    // Cycle 13a J-T6 G1: end sales + cancel + delete are part of EDIT_EVENT
    // gate. Hidden for sub-rank users.
    if (status === "live" && canEditEvent && canUseLifecycleActions) {
      list.push({
        key: "end-sales",
        icon: "close",
        label: "End ticket sales",
        tone: "warn",
        onPress: () => {
          onClose();
          onEndSales();
        },
      });
    }

    // Cancel event — live + upcoming. For live, it's a stronger action than End
    // sales (cancel notifies buyers + refunds). For upcoming, it replaces
    // "Delete event" since live/upcoming rows have public footprints and
    // shouldn't be hard-deleted. #3645: RSVP copy matches the RSVP dashboard.
    // issue #3281 (bundle 7e): every date cancelled reads as past, but the
    // event is still on; cancelling it is what refunds everyone.
    if (
      (status === "live" ||
        status === "upcoming" ||
        (status === "past" && deriveEventPhase(event as LiveEvent).noLiveDates)) &&
      canEditEvent &&
      canUseLifecycleActions
    ) {
      if (isRsvp) {
        list.push({
          key: "cancel-event",
          icon: "trash",
          label: "Cancel RSVP",
          tone: "danger",
          onPress: () => {
            onClose();
            onCancelEvent();
          },
        });
      } else {
        list.push({
          key: "cancel-event",
          icon: "trash",
          label: "Cancel event",
          tone: "danger",
          onPress: () => {
            onClose();
            onCancelEvent();
          },
        });
      }
    }

    if (status === "upcoming") {
      list.push({
        key: "duplicate",
        // #4420: its own glyph; "ticket" is the Orders row's.
        icon: "copy",
        label: "Duplicate",
        tone: "default",
        onPress: () => {
          onClose();
          onDuplicate();
        },
      });
      if (isRsvp) {
        list.push({
          key: "unpublish",
          icon: "close",
          label: "Return RSVP to draft",
          tone: "warn",
          onPress: () => {
            onClose();
            onUnpublish();
          },
        });
      } else {
        list.push({
          key: "unpublish",
          icon: "close",
          label: "Unpublish to draft",
          tone: "warn",
          onPress: () => {
            onClose();
            onUnpublish();
          },
        });
      }
    }

    // Delete event — drafts ONLY. Upcoming/live events use "Cancel event"
    // above (they have public footprints, shouldn't be hard-deleted).
    // Cycle 13a J-T6 G1: gated on EDIT_EVENT.
    if (status === "draft" && canEditEvent) {
      list.push({
        key: "delete",
        icon: "trash",
        label: "Delete draft",
        tone: "danger",
        onPress: () => {
          onClose();
          onDeleteDraft();
        },
      });
    }

    if (status === "past") {
      list.push({
        key: "issue-refunds",
        icon: "refund",
        label: "Issue refunds",
        tone: "default",
        onPress: () => {
          onClose();
          // Cycle 9c — past-event refunds happen via the Orders ledger
          // (no separate "issue refunds" screen). Same destination as the
          // Orders action above — operator picks the order and refunds.
          onOpenOrders();
        },
      });
      list.push({
        key: "duplicate-as-new",
        icon: "copy",
        label: "Duplicate as new",
        tone: "default",
        onPress: () => {
          onClose();
          onDuplicate();
        },
      });
    }

    return list;
  }, [
    isRsvp,
    event,
    status,
    onClose,
    onEdit,
    onViewPublic,
    onShare,
    onEndSales,
    onCancelEvent,
    onDeleteDraft,
    onDuplicate,
    onUnpublish,
    onOpenOrders,
    onTransitionalToast,
    canEditEvent,
    showEdit,
    canUseLifecycleActions,
    onPromote,
  ]);

  // #4764 — sized to the MEASURED body plus the kit sheet's chrome and the
  // bottom safe area (sheetFitHeight). The old hand sum (32 + 28 + N×52 + 16)
  // left out the handle band and the Android navigation bar, so the last row
  // (Delete draft) sat behind the nav bar on a Samsung A72.
  const insets = useSafeAreaInsets();
  const [bodyHeight, setBodyHeight] = useState<number | null>(null);

  // Avoid noisy "unused brand var" lint if we don't read it directly:
  void brand;

  return (
    <Sheet visible={visible} onClose={onClose} snapPoint={sheetFitHeight(bodyHeight, insets.bottom)}>
      <View style={styles.body} onLayout={(event) => setBodyHeight(event.nativeEvent.layout.height)}>
        <Text style={styles.heading}>
          {isRsvp ? "Manage RSVP" : "Manage event"}
        </Text>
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
  action: MenuAction;
}

const TONE_COLOR: Record<ActionTone, string> = {
  default: colorToken.text2,
  accent: colorToken.accent,
  warn: colorToken.warning,
  danger: colorToken.danger,
};

const ActionRow: React.FC<ActionRowProps> = ({ action }) => {
  const color = TONE_COLOR[action.tone];
  return (
    <Pressable
      onPress={action.onPress}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      style={({ pressed }) => [
        styles.actionRow,
        pressed && styles.actionRowPressed,
      ]}
    >
      <Icon name={action.icon} size={18} color={color} />
      <Text style={[styles.actionLabel, { color }]}>{action.label}</Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  body: {
    // #4420: the Sheet owns the 20 side padding.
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
    backgroundColor: color.fill.inset,
  },
  actionLabel: {
    fontSize: 15,
    fontWeight: "500",
  },
});

export default EventManageMenu;
