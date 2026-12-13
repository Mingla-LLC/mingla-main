/**
 * #4557 — "who can see it" on the event and RSVP screens: a row under the date
 * naming Public, Unlisted or Private with one line on what it means, and the
 * existing visibility picker as a sheet ("Who can see this event") that saves
 * in place through the same server path Edit uses (offeringVisibilitySave).
 *
 * Loaded on demand (LazyOfferingVisibilityControl), so the two screens that
 * show it add nothing to the web boot chunk.
 */

import React, { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";

import { color, radius as radiusTokens, space, type } from "../../constants/designSystem";
import { businessEventKeys } from "../../hooks/useBusinessEvents";
import { publicEventKeys } from "../../hooks/usePublicEvents";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import {
  PRIVATE_NOT_READY_HELPER,
  canSelectPrivateVisibility,
  RSVP_PRIVATE_HELPER,
  TICKETED_PRIVATE_LOCKED_HELPER,
} from "../../services/privateEventAccessService";
import {
  saveOfferingVisibility,
  type OfferingVisibilityKind,
} from "../../services/offeringVisibilitySave";
import type { DraftEventVisibility } from "../../store/draftEventStore";
import type { LiveEvent } from "../../store/liveEventStore";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { PickerSheetHead } from "../ui/PickerSheetHead";
import { Sheet } from "../ui/Sheet";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";
import {
  RSVP_DISCOVERY_UNAVAILABLE,
  VISIBILITY_HELPERS,
  VISIBILITY_OPTIONS,
} from "./visibilityChoices";
import {
  VISIBILITY_ROW,
  VISIBILITY_SHEET_TITLE,
  visibilityRowAccessibilityLabel,
  visibilityRowMode,
} from "./visibilityRowCopy";

export interface OfferingVisibilityControlProps {
  kind: OfferingVisibilityKind;
  event: LiveEvent;
  /** The screen's phase: past (cancelled included) shows the row read-only. */
  phase: "live" | "upcoming" | "past";
  /** EDIT_EVENT for this brand; without it the row is read-only. */
  canEdit: boolean;
  /** The screen's own toast, raised once the sheet has gone. */
  onToast: (message: string) => void;
  /** #4764: a screen raises this counter to open the sheet (the share refusal's "Who can see it"). */
  openRequest?: number;
  testID?: string;
}

/** The picker's helper line for a choice (RSVP Private keeps its RSVP words). */
export function visibilitySheetHelper(
  kind: OfferingVisibilityKind,
  choice: DraftEventVisibility,
): string {
  // #4764 C3 — an RSVP's Guest list only opens only from a guest's own invite link.
  if (kind === "rsvp" && choice === "private") return RSVP_PRIVATE_HELPER;
  return kind === "rsvp" && choice !== "public"
    ? RSVP_DISCOVERY_UNAVAILABLE[choice]
    : VISIBILITY_HELPERS[choice];
}

export function OfferingVisibilityControl({
  kind,
  event,
  phase,
  canEdit,
  onToast,
  openRequest = 0,
  testID = "offering-visibility",
}: OfferingVisibilityControlProps): React.ReactElement | null {
  const queryClient = useQueryClient();
  const { isWideDesktop } = useResponsiveLayout();
  const current = event.visibility;
  const mode = visibilityRowMode({
    published: typeof event.publishedAt === "string" && event.publishedAt.length > 0,
    phase,
    canEdit,
  });
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<DraftEventVisibility>(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingToast, setPendingToast] = useState<string | null>(null);

  // Every opening starts on the event's current choice.
  useEffect(() => {
    if (open) {
      setChoice(current);
      setError(null);
    }
  }, [open, current]);

  // #1931 — a ticketed event cannot be made Private yet: the choice stays shown
  // but locked, exactly as in Edit. #4764 C3 — an RSVP's Guest list only is
  // selectable behind its own ready flag (the guest's own invite link opens it).
  const privateLocked = !canSelectPrivateVisibility(kind);

  const handleOpen = useCallback((): void => setOpen(true), []);
  useEffect(() => {
    if (openRequest > 0 && mode === "tappable") setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opens only when the counter moves
  }, [openRequest]);
  const handleClose = useCallback((): void => {
    if (!saving) setOpen(false);
  }, [saving]);

  const handleSave = useCallback(async (): Promise<void> => {
    if (saving || choice === current) return;
    setSaving(true);
    setError(null);
    const outcome = await saveOfferingVisibility({ kind, event, next: choice }).catch(
      (): { ok: false; message: string } => ({
        ok: false,
        message: "Couldn't save who can see it. Check your connection and try again.",
      }),
    );
    if (!outcome.ok) {
      setSaving(false);
      setError(outcome.message);
      return;
    }
    // The same caches Edit refreshes; waiting for them means the row already
    // shows the new choice when the sheet closes.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: businessEventKeys.detail(event.id) }),
      event.serverEventId !== null && event.serverEventId !== event.id
        ? queryClient.invalidateQueries({ queryKey: businessEventKeys.detail(event.serverEventId) })
        : Promise.resolve(),
      queryClient.invalidateQueries({ queryKey: businessEventKeys.list(event.brandId) }),
      queryClient.invalidateQueries({ queryKey: publicEventKeys.detailById(event.id) }),
      queryClient.invalidateQueries({
        queryKey: publicEventKeys.detailBySlug(event.brandSlug, event.eventSlug),
      }),
      queryClient.invalidateQueries({ queryKey: publicEventKeys.brandBySlug(event.brandSlug) }),
    ]).catch(() => undefined);
    setSaving(false);
    setPendingToast(outcome.toast);
    setOpen(false);
  }, [choice, current, event, kind, queryClient, saving]);

  const handleDismissed = useCallback((): void => {
    if (pendingToast !== null) {
      onToast(pendingToast);
      setPendingToast(null);
    }
  }, [onToast, pendingToast]);

  if (mode === "hidden") return null;
  const words = VISIBILITY_ROW[current];
  const tappable = mode === "tappable";
  const rowBody = (
    <>
      <Icon name={words.icon} size={16} color={color.text2} />
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{words.label}</Text>
        <Text style={styles.rowLine} numberOfLines={2}>
          {words.line}
        </Text>
      </View>
      {tappable ? <Icon name="chevR" size={16} color={color.text3} /> : null}
    </>
  );

  return (
    <>
      {tappable ? (
        <Pressable
          onPress={handleOpen}
          accessibilityRole="button"
          accessibilityLabel={visibilityRowAccessibilityLabel(current, true)}
          style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
          testID={testID}
        >
          {rowBody}
        </Pressable>
      ) : (
        <View
          accessible
          accessibilityLabel={visibilityRowAccessibilityLabel(current, false)}
          style={styles.row}
          testID={testID}
        >
          {rowBody}
        </View>
      )}
      {tappable ? (
        <Sheet
          visible={open}
          onClose={handleClose}
          onDismissed={handleDismissed}
          snapPoint="half"
          presentation={isWideDesktop ? "modal" : undefined}
          testID={`${testID}-sheet`}
        >
          <SheetScrollLayout
            contentStyle={styles.sheetBody}
            footer={
              <Button
                label="Save"
                onPress={handleSave}
                loading={saving}
                disabled={saving || choice === current}
                fullWidth
                accessibilityLabel={`Save who can see it: ${VISIBILITY_ROW[choice].label}`}
                testID={`${testID}-save`}
              />
            }
          >
            <PickerSheetHead
              title={VISIBILITY_SHEET_TITLE}
              onClose={handleClose}
              testID={`${testID}-head`}
            />
            <View style={styles.pills} accessibilityRole="radiogroup">
              {VISIBILITY_OPTIONS.map((opt) => {
                const active = choice === opt.id;
                const disabled = saving || (opt.id === "private" && privateLocked);
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setChoice(opt.id)}
                    disabled={disabled}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active, disabled }}
                    accessibilityLabel={opt.label}
                    style={[styles.pill, active && styles.pillActive, disabled && styles.pillDisabled]}
                    testID={`${testID}-option-${opt.id}`}
                  >
                    <Text style={[styles.pillLabel, active && styles.pillLabelActive]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.helper} testID={`${testID}-helper`}>
              {choice === "private" && privateLocked
                ? PRIVATE_NOT_READY_HELPER
                : visibilitySheetHelper(kind, choice)}
            </Text>
            {privateLocked && choice !== "private" ? (
              <Text style={styles.helper} testID={`${testID}-guest-list-only-locked`}>
                {TICKETED_PRIVATE_LOCKED_HELPER}
              </Text>
            ) : null}
            {error !== null ? (
              <Text style={styles.error} accessibilityRole="alert" testID={`${testID}-error`}>
                {error}
              </Text>
            ) : null}
          </SheetScrollLayout>
        </Sheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    marginTop: space[2],
    paddingTop: space[2],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  rowPressed: { opacity: 0.6 },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...type.small, fontWeight: "600", color: color.text1 },
  rowLine: { ...type.caption, color: color.text3 },
  sheetBody: { paddingHorizontal: space[4], paddingTop: space[2], gap: space[3] },
  // The Settings step's pill group, so the picker reads the same as in Edit.
  pills: {
    flexDirection: "column",
    padding: 4,
    backgroundColor: color.fill.inset,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    gap: 4,
  },
  pill: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: radiusTokens.md - 2,
  },
  pillActive: { backgroundColor: color.fill.tabOn },
  pillDisabled: { opacity: 0.45 },
  pillLabel: { fontSize: type.small.fontSize, fontWeight: "600", color: color.text2 },
  pillLabelActive: { color: color.text1 },
  helper: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight * 1.4,
    color: color.text3,
    paddingHorizontal: space[1],
  },
  error: { ...type.small, color: color.danger },
});

export default OfferingVisibilityControl;
