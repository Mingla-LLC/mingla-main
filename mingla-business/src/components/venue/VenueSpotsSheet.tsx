/**
 * Issue #1789 (#1767 Phase 1) — the SPOTS inventory (SPEC #1788 P-7, P-7c,
 * P-9, P-10, P-27; DESIGN D-3 / D-3b / D-5).
 *
 * ONE list per brand, grouped by venue — rooms and tables side by side, one
 * print button covering both. The venue never manages two lists: a spot exists
 * because a table or a named room exists, and it is minted, renamed and
 * retired by the database, not by a person.
 *
 * What an operator can actually do here:
 *   · see every spot the brand has, grouped by venue, with its printing state
 *   · print the whole brand, one venue, or re-print one card
 *   · re-point a room at the kitchen that serves it (the D-3b to-do)
 *   · stop a spot printing without deleting anything
 *
 * What they can NEVER do: change a printed code. It is opaque, server-minted
 * and immutable, so a rename can never kill a laminated card
 * (I-PROPOSED-1767-PRINTED-CODE-SURVIVES-A-RENAME). No control on this screen
 * even implies otherwise.
 *
 * Sub-sheets render INSIDE this parent Sheet (the shipped RN rule), and the
 * body ScrollView is flex-bounded so the CTA clears the keyboard.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { ScrollView } from "../../wrappers/SmartScrollView";

import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { Input } from "../ui/Input";
import { Sheet } from "../ui/Sheet";
import {
  useQrSheet,
  useQrSpots,
  useQrSpotVenues,
  useUpdateQrSpot,
} from "../../hooks/useQrSpots";
import {
  bulkPrintRequest,
  groupSpotsByVenue,
  isPrintable,
  singlePrintRequest,
  SPOT_SERVING_TODO_LABEL,
  spotNeedsServingChoice,
  spotSubtitle,
  type QrSpot,
} from "./qrSpots";
import type { QrSpotKindFilter } from "./qrSpotSearch";
import { loadVenueHostScreens } from "./host/venueHostOwner";

/**
 * #4691 — the search helpers come from the Host venue owner (already loaded
 * when this sheet opens from Menu or Tables), so the room matcher they use
 * stays in that one chunk instead of being shared by two lazy chunks and
 * hoisted into the eager `__common` chunk (#3493). Until they arrive the
 * sheet shows the full list without the search row.
 */
type QrSpotSearchKit = Pick<
  Awaited<ReturnType<typeof loadVenueHostScreens>>,
  "filterQrSpots" | "qrSpotChips" | "qrSpotCountLine"
>;

function useQrSpotSearchKit(enabled: boolean): QrSpotSearchKit | null {
  const [kit, setKit] = useState<QrSpotSearchKit | null>(null);
  useEffect(() => {
    if (!enabled || kit !== null) return;
    let live = true;
    void loadVenueHostScreens()
      .then((mod) => {
        if (live) {
          setKit({
            filterQrSpots: mod.filterQrSpots,
            qrSpotChips: mod.qrSpotChips,
            qrSpotCountLine: mod.qrSpotCountLine,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [enabled, kit]);
  return kit;
}

export interface VenueSpotsSheetProps {
  visible: boolean;
  onClose: () => void;
  brandId: string | null;
  /** Manager-plus. RLS enforces the same floor server-side. */
  canMutate: boolean;
  /**
   * #4490 N72: opened from a venue, the sheet lists that venue's spots only
   * (and "Print all" counts only them). Null keeps the brand-wide list.
   */
  venueId?: string | null;
  /** #4490 fix 2 (N80): the empty state's way forward (Spaces, where tables are added). */
  onOpenSpaces?: () => void;
  /** #4490 07-D — back to Menu's "How guests get their order" card. */
  onOpenOrderingMode?: () => void;
  testID?: string;
}

export function VenueSpotsSheet({
  visible,
  onClose,
  brandId,
  canMutate,
  venueId = null,
  onOpenSpaces,
  onOpenOrderingMode,
  testID,
}: VenueSpotsSheetProps): React.ReactElement {
  const spotsQuery = useQrSpots(visible ? brandId : null);
  const venuesQuery = useQrSpotVenues(visible ? brandId : null);
  const updateSpot = useUpdateQrSpot(brandId);
  const qrSheet = useQrSheet(brandId);

  const [pendingSpotId, setPendingSpotId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [servingPickerSpot, setServingPickerSpot] = useState<QrSpot | null>(
    null,
  );

  const venues = useMemo(() => venuesQuery.data ?? [], [venuesQuery.data]);
  const venueNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const venue of venues) map.set(venue.id, venue.name);
    return map;
  }, [venues]);
  const groups = useMemo(
    () =>
      groupSpotsByVenue(spotsQuery.data ?? [], venues).filter(
        (group) => venueId === null || group.venueId === venueId,
      ),
    [spotsQuery.data, venues, venueId],
  );
  // #4691 — find one code among many: search plus Rooms / Tables chips.
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<QrSpotKindFilter>("all");
  const kit = useQrSpotSearchKit(visible);
  const allSpots = useMemo(() => groups.flatMap((group) => group.spots), [groups]);
  const chips = useMemo(() => (kit === null ? [] : kit.qrSpotChips(allSpots)), [kit, allSpots]);
  // A chip that no longer has codes falls back to All.
  const activeKind: QrSpotKindFilter = chips.some((c) => c.id === kind) ? kind : "all";
  const shownGroups = useMemo(
    () =>
      groups
        .map((group) => ({
          ...group,
          spots: kit === null ? group.spots : kit.filterQrSpots(group.spots, query, activeKind),
        }))
        .filter((group) => group.spots.length > 0),
    [groups, query, activeKind, kit],
  );
  const shownCount = useMemo(
    () => shownGroups.reduce((sum, group) => sum + group.spots.length, 0),
    [shownGroups],
  );
  const printableTotal = useMemo(
    () => groups.reduce((sum, group) => sum + group.activeCount, 0),
    [groups],
  );

  const openSheetUrl = useCallback(async (url: string): Promise<void> => {
    try {
      await Linking.openURL(url);
    } catch {
      setActionError(
        "The sheet is ready but this device couldn't open it. Try again.",
      );
    }
  }, []);

  const print = useCallback(
    (request: Parameters<typeof qrSheet.mutate>[0], spotId: string | null) => {
      setActionError(null);
      setPendingSpotId(spotId ?? "__bulk__");
      qrSheet.mutate(request, {
        onSuccess: (result) => {
          setPendingSpotId(null);
          void openSheetUrl(result.signedUrl);
        },
        onError: () => {
          setPendingSpotId(null);
          // The exact staff copy from SPEC #1788 P-29.
          setActionError("The sheet didn't render. Try again.");
        },
      });
    },
    [qrSheet, openSheetUrl],
  );

  const toggleSpotActive = useCallback(
    (spot: QrSpot): void => {
      setActionError(null);
      setPendingSpotId(spot.id);
      updateSpot.mutate(
        { id: spot.id, isActive: !spot.isActive },
        {
          onSuccess: () => setPendingSpotId(null),
          onError: () => {
            setPendingSpotId(null);
            setActionError("Couldn't save. Check your connection and try again.");
          },
        },
      );
    },
    [updateSpot],
  );

  const chooseServingVenue = useCallback(
    (spot: QrSpot, servingVenueId: string): void => {
      setActionError(null);
      setPendingSpotId(spot.id);
      updateSpot.mutate(
        // Re-pointing the kitchen also makes the room printable — that IS the
        // to-do being completed. The printed code is untouched, and is not even
        // in the update payload.
        { id: spot.id, servingVenueId, isActive: true },
        {
          onSuccess: () => {
            setPendingSpotId(null);
            setServingPickerSpot(null);
          },
          onError: () => {
            setPendingSpotId(null);
            setActionError("Couldn't save. Check your connection and try again.");
          },
        },
      );
    },
    [updateSpot],
  );

  const busy = qrSheet.isPending || updateSpot.isPending;

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      snapPoint={0.9}
      testID={testID ?? "venue-spots-sheet"}
    >
      <View style={styles.body}>
        <Text style={styles.heading}>QR spots</Text>
        <Text style={styles.sub}>
          One list for the whole brand. Tables and rooms appear here on their
          own — print the codes and put them where guests sit.
        </Text>
        {onOpenOrderingMode !== undefined ? (
          <Button
            label="How guests get their order"
            variant="secondary"
            size="sm"
            onPress={onOpenOrderingMode}
            testID="venue-spots-ordering-mode"
          />
        ) : null}

        {actionError !== null ? (
          <Text style={styles.errorNote} testID="venue-spots-error">
            {actionError}
          </Text>
        ) : null}

        {allSpots.length > 0 && kit !== null ? (
          <View style={styles.findBox}>
            <Input
              value={query}
              onChangeText={setQuery}
              variant="search"
              placeholder="Room, table or spot"
              accessibilityLabel="Find a QR code"
              clearable
              testID="venue-spots-search"
            />
            {chips.length > 1 ? (
              <View style={styles.chipRow} accessibilityRole="tablist">
                {chips.map((chip) => {
                  const selected = chip.id === activeKind;
                  return (
                    <Pressable
                      key={chip.id}
                      onPress={() => setKind(chip.id)}
                      accessibilityRole="tab"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${chip.label}, ${chip.count} codes`}
                      style={({ pressed }) => [
                        styles.chip,
                        selected && styles.chipOn,
                        pressed && styles.pressed,
                      ]}
                      testID={`venue-spots-kind-${chip.id}`}
                    >
                      <Text style={[styles.chipText, selected && styles.chipTextOn]}>
                        {chip.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            <Text style={styles.muted} testID="venue-spots-count">
              {kit.qrSpotCountLine(shownCount, allSpots.length, query)}
            </Text>
          </View>
        ) : null}

        <ScrollView
          style={styles.scrollFlex}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {spotsQuery.isLoading ? (
            <Text style={styles.muted} accessibilityLiveRegion="polite">
              Loading your spots…
            </Text>
          ) : spotsQuery.isError ? (
            <Text style={styles.errorNote}>
              Couldn&apos;t load your spots. Check your connection and try again.
            </Text>
          ) : groups.length === 0 ? (
            <GlassCard variant="base" style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>No spots yet</Text>
              <Text style={styles.emptyBody}>
                A QR spot is a code you print and put where guests sit, so they
                can open your menu and order from there. Each table you add in
                Spaces gets its spot here by itself, ready to print.
              </Text>
              {onOpenSpaces !== undefined ? (
                <Button
                  label="Add tables in Spaces"
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    onClose();
                    onOpenSpaces();
                  }}
                  testID="venue-spots-open-spaces"
                />
              ) : null}
            </GlassCard>
          ) : shownGroups.length === 0 ? (
            <GlassCard variant="base" style={styles.emptyCard} testID="venue-spots-search-empty">
              <Text style={styles.emptyTitle}>No QR code matches "{query.trim()}"</Text>
              <Text style={styles.emptyBody}>
                Rooms get a code when they are named in Rooms.
              </Text>
            </GlassCard>
          ) : (
            shownGroups.map((group) => (
              <View key={group.venueId} style={styles.group}>
                <View style={styles.groupHeader}>
                  <Text
                    style={styles.groupTitle}
                    accessibilityRole="header"
                    numberOfLines={1}
                  >
                    {group.venueName}
                  </Text>
                  <Text style={styles.groupMeta}>
                    {group.activeCount}{" "}
                    {group.activeCount === 1 ? "printing" : "printing"}
                    {group.needsAttentionCount > 0
                      ? ` · ${group.needsAttentionCount} to set up`
                      : ""}
                  </Text>
                </View>

                {canMutate && group.activeCount > 0 ? (
                  <Button
                    label={`Print ${group.venueName}`}
                    onPress={() => {
                      if (brandId === null) return;
                      print(bulkPrintRequest(brandId, group.venueId), null);
                    }}
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    style={styles.groupPrint}
                    testID={`venue-spots-print-venue-${group.venueId}`}
                  />
                ) : null}

                {group.spots.map((spot) => {
                  const needsChoice = spotNeedsServingChoice(spot);
                  const rowBusy = pendingSpotId === spot.id;
                  return (
                    <GlassCard
                      key={spot.id}
                      variant="base"
                      style={styles.spotCard}
                      testID={`venue-spot-${spot.id}`}
                    >
                      <View style={styles.spotRow}>
                        <View style={styles.spotLeft}>
                          <Text style={styles.spotLabel} numberOfLines={1}>
                            {spot.label}
                          </Text>
                          <Text style={styles.spotMeta} numberOfLines={2}>
                            {spotSubtitle(spot, {
                              servingVenueName: venueNameById.get(
                                spot.servingVenueId,
                              ),
                              servingMenuName: null,
                            })}
                          </Text>
                          {needsChoice ? (
                            <Text
                              style={styles.todo}
                              testID={`venue-spot-todo-${spot.id}`}
                            >
                              {SPOT_SERVING_TODO_LABEL}
                            </Text>
                          ) : null}
                        </View>

                        {canMutate ? (
                          <View style={styles.spotActions}>
                            {needsChoice ? (
                              <Pressable
                                onPress={() => setServingPickerSpot(spot)}
                                disabled={rowBusy}
                                accessibilityRole="button"
                                accessibilityLabel={`Choose which kitchen serves ${spot.label}`}
                                hitSlop={8}
                                style={({ pressed }) => [
                                  styles.action,
                                  pressed && styles.pressed,
                                ]}
                                testID={`venue-spot-choose-kitchen-${spot.id}`}
                              >
                                <Text style={styles.actionText}>Set up</Text>
                              </Pressable>
                            ) : (
                              <Pressable
                                onPress={() => {
                                  if (brandId === null) return;
                                  print(
                                    singlePrintRequest(brandId, spot.id),
                                    spot.id,
                                  );
                                }}
                                disabled={rowBusy || !isPrintable(spot)}
                                accessibilityRole="button"
                                accessibilityLabel={`Print the code for ${spot.label}`}
                                hitSlop={8}
                                style={({ pressed }) => [
                                  styles.action,
                                  (rowBusy || !isPrintable(spot)) &&
                                    styles.actionDisabled,
                                  pressed && styles.pressed,
                                ]}
                                testID={`venue-spot-print-${spot.id}`}
                              >
                                <Text style={styles.actionText}>Print</Text>
                              </Pressable>
                            )}
                            <Pressable
                              onPress={() => toggleSpotActive(spot)}
                              disabled={rowBusy}
                              accessibilityRole="switch"
                              accessibilityState={{ checked: spot.isActive }}
                              accessibilityLabel={
                                spot.isActive
                                  ? `${spot.label} is printing. Tap to stop printing it.`
                                  : `${spot.label} is not printing. Tap to include it.`
                              }
                              hitSlop={8}
                              style={({ pressed }) => [
                                styles.action,
                                pressed && styles.pressed,
                              ]}
                              testID={`venue-spot-active-${spot.id}`}
                            >
                              <Text
                                style={[
                                  styles.actionText,
                                  spot.isActive
                                    ? styles.actionOn
                                    : styles.actionOff,
                                ]}
                              >
                                {spot.isActive ? "On" : "Off"}
                              </Text>
                            </Pressable>
                          </View>
                        ) : null}
                      </View>

                      {/*
                        Sub-sheets render INSIDE their parent (the shipped RN
                        rule), so the kitchen picker is an inline disclosure on
                        the row rather than a second Sheet over this one.
                      */}
                      {servingPickerSpot?.id === spot.id ? (
                        <View
                          style={styles.picker}
                          testID={`venue-spot-kitchen-picker-${spot.id}`}
                        >
                          <Text style={styles.pickerTitle}>
                            Which kitchen serves {spot.label}?
                          </Text>
                          {venues
                            .filter((venue) => venue.id !== spot.venueId)
                            .map((venue) => (
                              <Pressable
                                key={venue.id}
                                onPress={() =>
                                  chooseServingVenue(spot, venue.id)
                                }
                                disabled={rowBusy}
                                accessibilityRole="button"
                                accessibilityLabel={`${venue.name} serves ${spot.label}`}
                                style={({ pressed }) => [
                                  styles.pickerRow,
                                  pressed && styles.pressed,
                                ]}
                                testID={`venue-spot-kitchen-${spot.id}-${venue.id}`}
                              >
                                <Text style={styles.pickerRowText}>
                                  {venue.name}
                                </Text>
                              </Pressable>
                            ))}
                          {venues.filter((venue) => venue.id !== spot.venueId)
                            .length === 0 ? (
                            <Text style={styles.pickerEmpty}>
                              This brand has no other venue yet. Add the
                              restaurant that serves these rooms, then come back.
                            </Text>
                          ) : null}
                          <Button
                            label="Not now"
                            onPress={() => setServingPickerSpot(null)}
                            variant="ghost"
                            size="sm"
                            testID={`venue-spot-kitchen-cancel-${spot.id}`}
                          />
                        </View>
                      ) : null}
                    </GlassCard>
                  );
                })}
              </View>
            ))
          )}
        </ScrollView>

        {canMutate && printableTotal > 0 ? (
          <Button
            label={
              qrSheet.isPending
                ? "Building your sheet…"
                : `Print all ${printableTotal}`
            }
            onPress={() => {
              if (brandId === null) return;
              // #4490 N72: from a venue, "Print all" prints that venue only.
              print(bulkPrintRequest(brandId, venueId), null);
            }}
            variant="primary"
            size="lg"
            fullWidth
            loading={qrSheet.isPending}
            disabled={busy}
            style={styles.printAll}
            testID="venue-spots-print-all"
          />
        ) : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  findBox: { gap: space[2] },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  chip: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: space[3],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tile,
  },
  chipOn: { borderColor: color.accentLine, backgroundColor: color.accentTint },
  chipText: { ...type.caption, color: color.text2 },
  chipTextOn: { color: color.accentText },
  body: {
    flex: 1,
    paddingHorizontal: space[4],
    paddingTop: space[2],
  },
  heading: {
    ...type.h1,
    color: color.text1,
  },
  sub: {
    ...type.small,
    color: color.text2,
    marginTop: 2,
    marginBottom: space[2],
  },
  // Bound the scroll viewport to the panel so the CTA never overflows past the
  // panel's overflow:hidden (the ORCH-1193 sheet-cutoff contract).
  scrollFlex: {
    flex: 1,
  },
  scroll: {
    paddingBottom: space[7],
    gap: space[2],
  },
  muted: {
    ...type.small,
    color: color.text3,
  },
  errorNote: {
    ...type.small,
    color: color.danger,
    marginBottom: space[1],
  },
  emptyCard: {
    width: "100%",
    alignSelf: "stretch",
  },
  emptyTitle: {
    ...type.row,
    color: color.text1,
  },
  emptyBody: {
    ...type.small,
    color: color.text2,
    marginTop: 2,
  },
  group: {
    gap: space[1],
  },
  groupHeader: {
    marginTop: space[2],
  },
  groupTitle: {
    ...type.row,
    color: color.text1,
  },
  groupMeta: {
    ...type.caption,
    color: color.text3,
  },
  groupPrint: {
    alignSelf: "flex-start",
  },
  // ORCH-1190 R2 — a row card needs BOTH: alignSelf stretches it regardless of
  // the ancestor's alignItems, width keeps it edge-to-edge when the parent IS
  // definite. Neither alone covers every container.
  spotCard: {
    width: "100%",
    alignSelf: "stretch",
  },
  spotRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  spotLeft: {
    flex: 1,
  },
  spotLabel: {
    ...type.body,
    color: color.text1,
  },
  spotMeta: {
    ...type.caption,
    color: color.text3,
    marginTop: 2,
  },
  todo: {
    ...type.caption,
    color: color.warning,
    marginTop: 2,
  },
  spotActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
  },
  action: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[1],
    borderRadius: radius.sm,
  },
  actionDisabled: {
    opacity: 0.4,
  },
  actionText: {
    ...type.btnSm,
    color: color.text2,
  },
  actionOn: {
    color: color.success,
  },
  actionOff: {
    color: color.text4,
  },
  pressed: {
    opacity: 0.6,
  },
  picker: {
    marginTop: space[2],
    gap: 2,
  },
  pickerTitle: {
    ...type.small,
    color: color.text2,
  },
  pickerRow: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[1],
    borderRadius: radius.sm,
  },
  pickerRowText: {
    ...type.body,
    color: color.text1,
  },
  pickerEmpty: {
    ...type.caption,
    color: color.text3,
  },
  printAll: {
    marginTop: space[2],
    marginBottom: space[4],
  },
});

export default VenueSpotsSheet;
