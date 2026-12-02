/**
 * #4691 — the hotel front desk (design "IA and flow" and "States"): who is
 * arriving, in house and leaving today, and the one-tap actions that move a
 * room along (give a room, check in, undo, check out).
 *
 *  - `StayFrontDeskToday`: the "Rooms" block at the top of Today (four tiles,
 *    Arriving today, Leaving today, In house).
 *  - `StayFrontDeskCheckIn`: the "Rooms" section above the door scanner
 *    (search by name or booking code, room picker, check in, check out).
 *  - `StayFrontDeskOverviewTiles`: the four room tiles on Overview.
 *
 * Every block reads `issue_4691_front_desk_day` through `useStayFrontDesk`
 * (one cache entry), hides itself for staff the desk refuses, and writes the
 * day each action answers with straight into that cache. White paper pill
 * for the primary action; orange only for a room that still needs one.
 * Loaded inside the Host venue owner chunk (venueHostScreens.ts).
 */
import React, { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { stayRoomBusyLine } from "@mingla/brand-rendering/stayRoomSearch";

import { color, radius, space, type } from "../../../../constants/designSystem";
import { useResponsiveLayout } from "../../../../hooks/useResponsiveLayout";
import { useStayFreeUnits, useStayFrontDesk, useStayFrontDeskAction } from "../../../../hooks/useStayFrontDesk";
import {
  frontDeskErrorCopy,
  type FrontDeskActionInput,
  type FrontDeskFreeUnit,
  type FrontDeskGuest,
  type StayFrontDeskDay,
} from "../../../../services/stayFrontDeskService";
import { shortBookingReference } from "../../../../utils/venueBookingReference";
import { Banner } from "../../../ui/Banner";
import { dayDateLabel } from "../../../ui/fieldModels";
import { Button } from "../../../ui/Button";
import { GlassCard } from "../../../ui/GlassCard";
import { Icon } from "../../../ui/Icon";
import { Input } from "../../../ui/Input";
import { KpiTile } from "../../../ui/KpiTile";
import { PickerSheetHead } from "../../../ui/PickerSheetHead";
import { Pill } from "../../../ui/Pill";
import { Sheet } from "../../../ui/Sheet";
import { Skeleton } from "../../../ui/Skeleton";
import {
  arrivalsToday,
  freeUnitsFor,
  frontDeskGuestName,
  giveRoomCountLine,
  frontDeskKey,
  frontDeskRowMeta,
  frontDeskTiles,
  NO_SHOW_CONFIRM,
  noShowInput,
  noShowSuccess,
  roomLabel,
  searchFrontDesk,
  searchGiveRoom,
} from "./stayFrontDeskModel";

const LazyToast = React.lazy(async () => {
  const mod = await import("../../../ui/Toast");
  return { default: mod.Toast };
});

/** Lazy, like the toast: a static import pulls reanimated into this chunk. */
const LazyConfirmDialog = React.lazy(async () => {
  const mod = await import("../../../ui/ConfirmDialog");
  return { default: mod.ConfirmDialog };
});

interface DeskProps {
  brandId: string | null;
  venueId: string | null;
}

type ToastState = { kind: "success" | "error"; message: string } | null;

/** One action at a time, with its row busy, a toast either way. */
function useDeskActions(brandId: string | null, venueId: string | null): {
  run: (input: FrontDeskActionInput, success: string, onDone?: () => void) => void;
  busyKey: string | null;
  toast: ToastState;
  clearToast: () => void;
} {
  const action = useStayFrontDeskAction(brandId, venueId);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState>(null);
  const busyRef = useRef(false);
  const run = useCallback(
    (input: FrontDeskActionInput, success: string, onDone?: () => void): void => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusyKey(frontDeskKey(input));
      action.mutate(input, {
        onSuccess: () => {
          setToast({ kind: "success", message: success });
          onDone?.();
        },
        onError: (error) => setToast({ kind: "error", message: frontDeskErrorCopy(error.code) }),
        onSettled: () => {
          busyRef.current = false;
          setBusyKey(null);
        },
      });
    },
    [action],
  );
  return { run, busyKey, toast, clearToast: () => setToast(null) };
}

function DeskToast({ toast, onDismiss, testID }: { toast: ToastState; onDismiss: () => void; testID: string }): React.ReactElement | null {
  if (toast === null) return null;
  return (
    <React.Suspense fallback={null}>
      <LazyToast visible kind={toast.kind} message={toast.message} onDismiss={onDismiss} testID={testID} />
    </React.Suspense>
  );
}

/** Confirm before marking an arrival as a no-show (it frees the room). */
function NoShowDialog({
  guest,
  onCancel,
  onConfirm,
  testID,
}: {
  guest: FrontDeskGuest | null;
  onCancel: () => void;
  onConfirm: (g: FrontDeskGuest) => void;
  testID: string;
}): React.ReactElement | null {
  if (guest === null) return null;
  return (
    <React.Suspense fallback={null}>
      <LazyConfirmDialog
        visible
        title={`${frontDeskGuestName(guest)}: no-show`}
        description={NO_SHOW_CONFIRM}
        confirmLabel="Mark no-show"
        cancelLabel="Keep booking"
        destructive
        onClose={onCancel}
        onConfirm={() => onConfirm(guest)}
        confirmTestID={`${testID}-confirm`}
        cancelTestID={`${testID}-cancel`}
        testID={testID}
      />
    </React.Suspense>
  );
}

/** An arrival's two actions: No-show (secondary) and Check in (primary). */
function ArrivalActions({
  guest,
  checkIn,
  size,
  isWideDesktop,
  busy,
  rowBusy,
  onNoShow,
  testID,
}: {
  guest: FrontDeskGuest;
  checkIn: React.ReactElement;
  size: "sm" | "md";
  isWideDesktop: boolean;
  busy: boolean;
  rowBusy: boolean;
  onNoShow: () => void;
  testID: string;
}): React.ReactElement {
  return (
    <View style={isWideDesktop ? styles.arrivalActionsWide : styles.arrivalActions}>
      <Button
        label="No-show"
        variant="secondary"
        size={size}
        disabled={busy || rowBusy}
        onPress={onNoShow}
        accessibilityLabel={`Mark ${frontDeskGuestName(guest)} as a no-show`}
        testID={`${testID}-no-show`}
      />
      <View style={isWideDesktop ? null : styles.grow}>{checkIn}</View>
    </View>
  );
}

// ------------------------------------------------------------------ pieces

function RoomTiles({ day, testID }: { day: StayFrontDeskDay; testID: string }): React.ReactElement {
  return (
    <View style={styles.tiles} testID={testID}>
      {frontDeskTiles(day).map((t) => (
        <KpiTile key={t.key} label={t.label} value={t.value} sub={t.sub} style={styles.tile} testID={`${testID}-${t.key}`} />
      ))}
    </View>
  );
}

function TilesSkeleton(): React.ReactElement {
  return (
    <View style={styles.tiles}>
      {[0, 1, 2, 3].map((i) => (
        <View key={i} style={styles.tile}>
          <Skeleton height={84} radius="md" />
        </View>
      ))}
    </View>
  );
}

function RowsSkeleton({ testID }: { testID: string }): React.ReactElement {
  return (
    <View style={styles.skeletonRows} testID={testID} accessibilityLabel="Loading rooms">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} height={56} radius="md" />
      ))}
    </View>
  );
}

/**
 * The room chip: the room's name (tap to change while the guest is still
 * expected), or the orange "Give a room" when the guest has none.
 */
function RoomChip({
  guest,
  canChange,
  onPick,
  disabled,
  testID,
}: {
  guest: FrontDeskGuest;
  canChange: boolean;
  onPick: () => void;
  disabled: boolean;
  testID: string;
}): React.ReactElement {
  const name = roomLabel(guest.unitName);
  if (name === null && !canChange) {
    return (
      <View style={styles.chip} testID={`${testID}-room`}>
        <Text style={styles.chipMuted} numberOfLines={1}>No room yet</Text>
      </View>
    );
  }
  if (name === null) {
    return (
      <Pressable
        onPress={onPick}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={`Give ${frontDeskGuestName(guest)} a room`}
        style={({ pressed }) => [styles.chip, styles.chipNeeds, pressed ? styles.chipPressed : null]}
        testID={`${testID}-give`}
      >
        <Icon name="plus" size={14} color={color.accentText} />
        <Text style={styles.chipNeedsText}>Give a room</Text>
      </Pressable>
    );
  }
  if (!canChange) {
    return (
      <View style={styles.chip} testID={`${testID}-room`}>
        <Text style={styles.chipText} numberOfLines={1}>{name}</Text>
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPick}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={`${name}. Change room`}
      style={({ pressed }) => [styles.chip, pressed ? styles.chipPressed : null]}
      testID={`${testID}-room`}
    >
      <Text style={styles.chipText} numberOfLines={1}>{name}</Text>
      <Icon name="chevD" size={14} color={color.text3} />
    </Pressable>
  );
}

/** One guest row: phone stacks (text, then chip + 44pt button); desktop aligns a grid. */
function GuestRow({
  guest,
  first,
  chip,
  action,
  why,
  testID,
}: {
  guest: FrontDeskGuest;
  first: boolean;
  chip: React.ReactNode;
  action: React.ReactNode;
  /** #4691 — why this row matched the search (Name, Code or Room). */
  why?: string;
  testID: string;
}): React.ReactElement {
  const { isWideDesktop } = useResponsiveLayout();
  const text = (
    <View style={styles.cellText}>
      <View style={styles.titleLine}>
        <Text style={[styles.rowTitle, styles.shrink]} numberOfLines={1}>{frontDeskGuestName(guest)}</Text>
        {why !== undefined ? (
          <Pill variant="muted" testID={`${testID}-why`}>{why}</Pill>
        ) : null}
      </View>
      <Text style={styles.meta} numberOfLines={1}>
        {guest.reference.length > 0 ? `${shortBookingReference(guest.reference)} · ` : ""}
        {frontDeskRowMeta(guest)}
        {guest.guests > 0 ? ` · ${guest.guests} ${guest.guests === 1 ? "guest" : "guests"}` : ""}
      </Text>
    </View>
  );
  if (isWideDesktop) {
    return (
      <View style={[styles.row, first ? null : styles.rowBorder]} testID={testID}>
        {text}
        <View style={styles.chipCell}>{chip}</View>
        <View style={styles.actionCell}>{action}</View>
      </View>
    );
  }
  return (
    <View style={[styles.rowStacked, first ? null : styles.rowBorder]} testID={testID}>
      {text}
      <View style={styles.rowActions}>
        {chip}
        <View style={styles.grow}>{action}</View>
      </View>
    </View>
  );
}

/** A room this guest can't have for these nights, and why (the taken-room hint). */
interface BusyRoom {
  unitId: string;
  name: string;
  line: string;
}

/**
 * The rooms of this guest's room type that are NOT free for the guest's
 * nights: from `free_units` when staff may read it, else from today's desk.
 */
function useBusyRooms(
  venueId: string | null,
  day: StayFrontDeskDay | null,
  guest: FrontDeskGuest | null,
): BusyRoom[] {
  const from = guest === null || day === null ? null : guest.checkIn > day.localDate ? guest.checkIn : day.localDate;
  const freeUnits = useStayFreeUnits(
    venueId,
    guest === null || from === null ? null : { checkIn: from, checkOut: guest.checkOut },
    { offeringId: guest?.offeringId ?? null, enabled: guest !== null },
  );
  return useMemo(() => {
    if (guest === null || day === null) return [];
    if (freeUnits.data !== undefined) {
      return freeUnits.data
        .filter((u) => !u.free && u.offeringId === guest.offeringId)
        .map((u) => ({
          unitId: u.unitId,
          name: u.name,
          line: stayRoomBusyLine({ ...u, reason: u.reason }),
        }));
    }
    // Fallback: the rooms today's guests already have.
    return [...day.arriving, ...day.inHouse]
      .filter((g) => g.unitId !== null && g.offeringId === guest.offeringId && frontDeskKey(g) !== frontDeskKey(guest))
      .map((g) => {
        const room = roomLabel(g.unitName) ?? "This room";
        return {
          unitId: g.unitId as string,
          name: g.unitName ?? room,
          line: `${frontDeskGuestName(g)} ${g.status === "in_house" ? "is in" : "has"} ${room} until ${dayDateLabel(g.checkOut)}.`,
        };
      });
  }, [day, freeUnits.data, guest]);
}

/** Pick a free room of the guest's room type; picking it gives it. Searchable (#4691). */
function GiveRoomSheet({
  guest,
  units,
  busyRooms,
  busy,
  onPick,
  onClose,
  title,
}: {
  guest: FrontDeskGuest | null;
  units: FrontDeskFreeUnit[];
  busyRooms: BusyRoom[];
  busy: boolean;
  onPick: (unit: FrontDeskFreeUnit) => void;
  onClose: () => void;
  title: string;
}): React.ReactElement {
  const { isWideDesktop } = useResponsiveLayout();
  const [query, setQuery] = useState("");
  const guestKey = guest === null ? null : frontDeskKey(guest);
  // A new guest starts a new search.
  const [searchFor, setSearchFor] = useState<string | null>(guestKey);
  if (searchFor !== guestKey) {
    setSearchFor(guestKey);
    setQuery("");
  }
  const searching = query.trim().length > 0;
  const found = useMemo(() => searchGiveRoom(units, query, busyRooms), [units, query, busyRooms]);
  return (
    <Sheet
      visible={guest !== null}
      onClose={onClose}
      snapPoint={0.6}
      presentation={isWideDesktop ? "panel" : undefined}
      testID="front-desk-room-sheet"
    >
      <View style={styles.sheetBody}>
        <PickerSheetHead title={title} onClose={onClose} plain={isWideDesktop} testID="front-desk-room-sheet-head" />
        {guest !== null ? (
          <Text style={styles.meta}>
            {frontDeskGuestName(guest)} · {frontDeskRowMeta(guest)}
          </Text>
        ) : null}
        {units.length === 0 ? (
          <View style={styles.empty} testID="front-desk-room-sheet-empty">
            <Text style={styles.emptyTitle}>No free {guest?.offeringName ?? "rooms"} for this stay</Text>
            <Text style={styles.meta}>Free a room by checking a guest out, or change the room type in Requests.</Text>
          </View>
        ) : (
          <>
            <Input
              value={query}
              onChangeText={setQuery}
              variant="search"
              placeholder="Room number or name"
              accessibilityLabel="Find a free room"
              clearable
              testID="front-desk-room-search"
            />
            <Text style={styles.meta} testID="front-desk-room-count">
              {giveRoomCountLine(found.units.length, units.length, searching)}
            </Text>
            {found.taken !== null ? (
              <Banner
                tone="warning"
                title={found.taken.line}
                body="It can't be given for these nights."
                testID="front-desk-room-taken"
              />
            ) : null}
            {found.units.length === 0 && found.taken === null ? (
              <View style={styles.empty} testID="front-desk-room-search-empty">
                <Text style={styles.emptyTitle}>No free room matches "{query.trim()}"</Text>
                <Text style={styles.meta}>Check the number, or clear the search.</Text>
              </View>
            ) : found.units.length > 0 ? (
              <ScrollView style={styles.unitScroll} keyboardShouldPersistTaps="handled">
                <View style={styles.unitList}>
                  {found.units.map((u, index) => (
                    <Pressable
                      key={u.unitId}
                      onPress={() => onPick(u)}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`Give ${roomLabel(u.name) ?? u.name}`}
                      style={({ pressed }) => [styles.unitRow, index > 0 ? styles.rowBorder : null, pressed ? styles.pressed : null]}
                      testID={`front-desk-room-option-${u.unitId}`}
                    >
                      <Text style={styles.rowTitle}>{roomLabel(u.name) ?? u.name}</Text>
                      <Text style={styles.meta}>Free for this stay</Text>
                    </Pressable>
                  ))}
                </View>
              </ScrollView>
            ) : null}
          </>
        )}
      </View>
    </Sheet>
  );
}

function sizeFor(isWideDesktop: boolean): "sm" | "md" {
  // Phone: 44pt targets (md); desktop rows: the compact size.
  return isWideDesktop ? "sm" : "md";
}

// ------------------------------------------------------------------ Today

export function StayFrontDeskToday({ brandId, venueId }: DeskProps): React.ReactElement | null {
  const { isWideDesktop } = useResponsiveLayout();
  const query = useStayFrontDesk(brandId, venueId, null, { live: true });
  const desk = useDeskActions(brandId, venueId);
  const [picking, setPicking] = useState<FrontDeskGuest | null>(null);
  const [noShow, setNoShow] = useState<FrontDeskGuest | null>(null);
  const [inHouseOpen, setInHouseOpen] = useState(false);
  const size = sizeFor(isWideDesktop);
  const busyRooms = useBusyRooms(venueId, query.data ?? null, picking);

  if (query.error?.code === "front_desk_forbidden") return null;

  const heading = (
    <Text style={styles.blockTitle} accessibilityRole="header">Rooms</Text>
  );

  if (query.isLoading) {
    return (
      <View style={styles.block} testID="front-desk-today-loading">
        {heading}
        <TilesSkeleton />
        <RowsSkeleton testID="front-desk-today-rows-loading" />
      </View>
    );
  }
  if (query.isError || query.data === undefined) {
    return (
      <View style={styles.block} testID="front-desk-today-error">
        {heading}
        <Banner
          tone="danger"
          title="Couldn't load rooms"
          body={query.error !== null ? frontDeskErrorCopy(query.error.code) : "Check your connection and try again."}
          action={{ label: "Try again", onPress: () => void query.refetch() }}
        />
      </View>
    );
  }

  const day = query.data;
  const arrivals = arrivalsToday(day);
  const busy = desk.busyKey !== null;

  return (
    <View style={styles.block} testID="front-desk-today">
      {heading}
      <RoomTiles day={day} testID="front-desk-today-tiles" />

      <GlassCard variant="base" padding={0} contentStyle={styles.listCard} testID="front-desk-arriving">
        <Text style={styles.sectionLabel}>Arriving today</Text>
        {arrivals.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Nobody arriving today</Text>
            <Text style={styles.meta}>Room bookings that start today show here.</Text>
          </View>
        ) : (
          arrivals.map((g, index) => {
            const key = frontDeskKey(g);
            const rowBusy = desk.busyKey === key;
            const room = roomLabel(g.unitName);
            const checkedIn = g.status === "in_house";
            return (
              <GuestRow
                key={key}
                guest={g}
                first={index === 0}
                testID={`front-desk-arriving-${key}`}
                chip={
                  <RoomChip
                    guest={g}
                    canChange={!checkedIn}
                    disabled={busy}
                    onPick={() => setPicking(g)}
                    testID={`front-desk-arriving-${key}`}
                  />
                }
                action={
                  checkedIn ? (
                    <View style={styles.doneCell}>
                      <View style={styles.checkedIn}>
                        <Icon name="check" size={14} color={color.successText} />
                        <Text style={styles.checkedInText}>Checked in</Text>
                      </View>
                      <Button
                        label="Undo"
                        variant="ghost"
                        size="sm"
                        loading={rowBusy}
                        disabled={busy && !rowBusy}
                        onPress={() =>
                          desk.run(
                            { action: "undo_check_in", lineId: g.lineId, ordinal: g.ordinal, expectedVersion: g.version },
                            `Check-in undone for ${frontDeskGuestName(g)}`,
                          )
                        }
                        accessibilityLabel={`Undo check-in for ${frontDeskGuestName(g)}`}
                        testID={`front-desk-undo-${key}`}
                      />
                    </View>
                  ) : (
                    <ArrivalActions
                      guest={g}
                      size={size}
                      isWideDesktop={isWideDesktop}
                      busy={busy}
                      rowBusy={rowBusy}
                      onNoShow={() => setNoShow(g)}
                      testID={`front-desk-arriving-${key}`}
                      checkIn={
                        <Button
                          label="Check in"
                          variant="primary"
                          size={size}
                          fullWidth={!isWideDesktop}
                          loading={rowBusy}
                          disabled={busy && !rowBusy}
                          onPress={() =>
                            desk.run(
                              { action: "check_in", lineId: g.lineId, ordinal: g.ordinal, expectedVersion: g.version },
                              room !== null ? `${frontDeskGuestName(g)} checked in to ${room}` : `${frontDeskGuestName(g)} checked in`,
                            )
                          }
                          accessibilityLabel={`Check in ${frontDeskGuestName(g)}${room !== null ? ` to ${room}` : ""}`}
                          testID={`front-desk-check-in-${key}`}
                        />
                      }
                    />
                  )
                }
              />
            );
          })
        )}
      </GlassCard>

      <GlassCard variant="base" padding={0} contentStyle={styles.listCard} testID="front-desk-leaving">
        <Text style={styles.sectionLabel}>Leaving today</Text>
        {day.leaving.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Nobody leaving today</Text>
            <Text style={styles.meta}>Guests due to check out show here.</Text>
          </View>
        ) : (
          day.leaving.map((g, index) => {
            const key = frontDeskKey(g);
            const rowBusy = desk.busyKey === key;
            const room = roomLabel(g.unitName);
            return (
              <GuestRow
                key={key}
                guest={g}
                first={index === 0}
                testID={`front-desk-leaving-${key}`}
                chip={<RoomChip guest={g} canChange={false} disabled onPick={() => undefined} testID={`front-desk-leaving-${key}`} />}
                action={
                  <Button
                    label="Check out"
                    variant="primary"
                    size={size}
                    fullWidth={!isWideDesktop}
                    loading={rowBusy}
                    disabled={busy && !rowBusy}
                    onPress={() =>
                      desk.run(
                        { action: "check_out", lineId: g.lineId, ordinal: g.ordinal, expectedVersion: g.version },
                        room !== null ? `${frontDeskGuestName(g)} checked out. ${room} is free.` : `${frontDeskGuestName(g)} checked out`,
                      )
                    }
                    accessibilityLabel={`Check out ${frontDeskGuestName(g)}`}
                    testID={`front-desk-check-out-${key}`}
                  />
                }
              />
            );
          })
        )}
      </GlassCard>

      <GlassCard variant="base" padding={0} contentStyle={styles.listCard} testID="front-desk-in-house">
        <Pressable
          onPress={() => setInHouseOpen((open) => !open)}
          accessibilityRole="button"
          accessibilityState={{ expanded: inHouseOpen }}
          accessibilityLabel={`In house, ${day.inHouse.length} ${day.inHouse.length === 1 ? "room" : "rooms"}`}
          style={({ pressed }) => [styles.collapseHead, pressed ? styles.pressed : null]}
          testID="front-desk-in-house-toggle"
        >
          <Text style={styles.sectionLabelInline}>In house</Text>
          <Pill variant="muted">{String(day.inHouse.length)}</Pill>
          <View style={styles.grow} />
          <Icon name={inHouseOpen ? "chevU" : "chevD"} size={16} color={color.text3} />
        </Pressable>
        {inHouseOpen ? (
          day.inHouse.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.meta}>Nobody is staying tonight yet.</Text>
            </View>
          ) : (
            day.inHouse.map((g, index) => (
              <View key={frontDeskKey(g)} style={[styles.row, styles.rowBorder]} testID={`front-desk-in-house-${frontDeskKey(g)}`}>
                <View style={styles.cellText}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{frontDeskGuestName(g)}</Text>
                  <Text style={styles.meta} numberOfLines={1}>
                    {frontDeskRowMeta(g)} · leaves {dayDateLabel(g.checkOut)}
                  </Text>
                </View>
                <RoomChip guest={g} canChange={false} disabled onPick={() => undefined} testID={`front-desk-in-house-${index}`} />
              </View>
            ))
          )
        ) : null}
      </GlassCard>

      <GiveRoomSheet
        guest={picking}
        units={picking === null ? [] : freeUnitsFor(day, picking)}
        busyRooms={busyRooms}
        busy={busy}
        title="Give a room"
        onClose={() => setPicking(null)}
        onPick={(unit) => {
          if (picking === null) return;
          const g = picking;
          desk.run(
            { action: "assign", lineId: g.lineId, ordinal: g.ordinal, unitId: unit.unitId, expectedVersion: g.version },
            `${roomLabel(unit.name) ?? unit.name} given to ${frontDeskGuestName(g)}`,
            () => setPicking(null),
          );
        }}
      />
      <NoShowDialog
        guest={noShow}
        onCancel={() => setNoShow(null)}
        onConfirm={(g) => {
          setNoShow(null);
          desk.run(noShowInput(g), noShowSuccess(g));
        }}
        testID="front-desk-today-no-show"
      />
      <DeskToast toast={desk.toast} onDismiss={desk.clearToast} testID="front-desk-today-toast" />
    </View>
  );
}

// ---------------------------------------------------------------- Check-in

export function StayFrontDeskCheckIn({ brandId, venueId }: DeskProps): React.ReactElement | null {
  const { isWideDesktop } = useResponsiveLayout();
  const query = useStayFrontDesk(brandId, venueId, null, { live: true });
  const desk = useDeskActions(brandId, venueId);
  const [search, setSearch] = useState("");
  const [picking, setPicking] = useState<FrontDeskGuest | null>(null);
  const [noShow, setNoShow] = useState<FrontDeskGuest | null>(null);
  const size = sizeFor(isWideDesktop);
  const found = useMemo(
    () => (query.data === undefined ? null : searchFrontDesk(query.data, search)),
    [query.data, search],
  );
  const busyRooms = useBusyRooms(venueId, query.data ?? null, picking);

  if (query.error?.code === "front_desk_forbidden") return null;

  const heading = (
    <Text style={styles.blockTitle} accessibilityRole="header">Rooms</Text>
  );
  if (query.isLoading) {
    return (
      <View style={styles.block} testID="front-desk-checkin-loading">
        {heading}
        <RowsSkeleton testID="front-desk-checkin-rows-loading" />
      </View>
    );
  }
  if (query.isError || query.data === undefined || found === null) {
    return (
      <View style={styles.block} testID="front-desk-checkin-error">
        {heading}
        <Banner
          tone="danger"
          title="Couldn't load rooms"
          body={query.error !== null ? frontDeskErrorCopy(query.error.code) : "Check your connection and try again."}
          action={{ label: "Try again", onPress: () => void query.refetch() }}
        />
      </View>
    );
  }

  const day = query.data;
  const busy = desk.busyKey !== null;
  const searching = search.trim().length > 0;

  return (
    <View style={styles.block} testID="front-desk-checkin">
      {heading}
      <Input
        value={search}
        onChangeText={setSearch}
        variant="search"
        placeholder="Guest, booking code or room"
        accessibilityLabel="Find a booking"
        clearable
        testID="front-desk-checkin-search"
      />
      <GlassCard variant="base" padding={0} contentStyle={styles.listCard} testID="front-desk-checkin-arriving">
        <Text style={styles.sectionLabel}>Arriving</Text>
        {found.arriving.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{searching ? "No arrival matches" : "Nobody arriving today"}</Text>
            {searching ? (
              <Text style={styles.meta}>Try the surname, the last 4 of the booking code, or the room number.</Text>
            ) : null}
          </View>
        ) : (
          found.arriving.map((g, index) => {
            const key = frontDeskKey(g);
            const rowBusy = desk.busyKey === key;
            const room = roomLabel(g.unitName);
            return (
              <GuestRow
                key={key}
                guest={g}
                first={index === 0}
                why={found.why[key]}
                testID={`front-desk-checkin-arriving-${key}`}
                chip={
                  <RoomChip guest={g} canChange disabled={busy} onPick={() => setPicking(g)} testID={`front-desk-checkin-arriving-${key}`} />
                }
                action={
                  <ArrivalActions
                    guest={g}
                    size={size}
                    isWideDesktop={isWideDesktop}
                    busy={busy}
                    rowBusy={rowBusy}
                    onNoShow={() => setNoShow(g)}
                    testID={`front-desk-checkin-arriving-${key}`}
                    checkIn={
                      <Button
                        label={room !== null ? `Check in to ${room}` : "Check in"}
                        variant="primary"
                        size={size}
                        fullWidth={!isWideDesktop}
                        loading={rowBusy}
                        disabled={busy && !rowBusy}
                        onPress={() =>
                          desk.run(
                            { action: "check_in", lineId: g.lineId, ordinal: g.ordinal, expectedVersion: g.version },
                            room !== null ? `${frontDeskGuestName(g)} checked in to ${room}` : `${frontDeskGuestName(g)} checked in`,
                          )
                        }
                        accessibilityLabel={`Check in ${frontDeskGuestName(g)}${room !== null ? ` to ${room}` : ""}`}
                        testID={`front-desk-checkin-check-in-${key}`}
                      />
                    }
                  />
                }
              />
            );
          })
        )}
      </GlassCard>

      <GlassCard variant="base" padding={0} contentStyle={styles.listCard} testID="front-desk-checkin-in-house">
        <Text style={styles.sectionLabel}>In house</Text>
        {found.inHouse.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.meta}>{searching ? "No guest in house matches." : "Nobody is staying tonight yet."}</Text>
          </View>
        ) : (
          found.inHouse.map((g, index) => {
            const key = frontDeskKey(g);
            const rowBusy = desk.busyKey === key;
            const room = roomLabel(g.unitName);
            return (
              <GuestRow
                key={key}
                guest={g}
                first={index === 0}
                why={found.why[key]}
                testID={`front-desk-checkin-in-house-${key}`}
                chip={<RoomChip guest={g} canChange={false} disabled onPick={() => undefined} testID={`front-desk-checkin-in-house-${key}`} />}
                action={
                  <Button
                    label="Check out"
                    variant="secondary"
                    size={size}
                    fullWidth={!isWideDesktop}
                    loading={rowBusy}
                    disabled={busy && !rowBusy}
                    onPress={() =>
                      desk.run(
                        { action: "check_out", lineId: g.lineId, ordinal: g.ordinal, expectedVersion: g.version },
                        room !== null ? `${frontDeskGuestName(g)} checked out. ${room} is free.` : `${frontDeskGuestName(g)} checked out`,
                      )
                    }
                    accessibilityLabel={`Check out ${frontDeskGuestName(g)}`}
                    testID={`front-desk-checkin-check-out-${key}`}
                  />
                }
              />
            );
          })
        )}
      </GlassCard>

      <GiveRoomSheet
        guest={picking}
        units={picking === null ? [] : freeUnitsFor(day, picking)}
        busyRooms={busyRooms}
        busy={busy}
        title={picking !== null && picking.unitId !== null ? "Change room" : "Give a room"}
        onClose={() => setPicking(null)}
        onPick={(unit) => {
          if (picking === null) return;
          const g = picking;
          desk.run(
            { action: "assign", lineId: g.lineId, ordinal: g.ordinal, unitId: unit.unitId, expectedVersion: g.version },
            `${roomLabel(unit.name) ?? unit.name} given to ${frontDeskGuestName(g)}`,
            () => setPicking(null),
          );
        }}
      />
      <NoShowDialog
        guest={noShow}
        onCancel={() => setNoShow(null)}
        onConfirm={(g) => {
          setNoShow(null);
          desk.run(noShowInput(g), noShowSuccess(g));
        }}
        testID="front-desk-checkin-no-show"
      />
      <DeskToast toast={desk.toast} onDismiss={desk.clearToast} testID="front-desk-checkin-toast" />
    </View>
  );
}

// ---------------------------------------------------------------- Overview

export function StayFrontDeskOverviewTiles({
  brandId,
  venueId,
  onOpenToday,
}: DeskProps & { onOpenToday?: () => void }): React.ReactElement | null {
  const query = useStayFrontDesk(brandId, venueId, null, { live: true });
  if (query.error?.code === "front_desk_forbidden") return null;
  if (query.isLoading) {
    return (
      <View style={styles.overview} testID="front-desk-overview-loading">
        <TilesSkeleton />
      </View>
    );
  }
  if (query.isError || query.data === undefined) {
    return (
      <View style={styles.overview} testID="front-desk-overview-error">
        <Banner
          tone="danger"
          title="Couldn't load rooms"
          body="Check your connection and try again."
          action={{ label: "Try again", onPress: () => void query.refetch() }}
        />
      </View>
    );
  }
  return (
    <View style={styles.overview} testID="front-desk-overview">
      <RoomTiles day={query.data} testID="front-desk-overview-tiles" />
      {onOpenToday !== undefined ? (
        <View style={styles.links}>
          <Button label="Open Today" variant="secondary" size="sm" onPress={onOpenToday} testID="front-desk-overview-open-today" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: space[3] },
  overview: { gap: space[3], marginBottom: space[4] },
  blockTitle: { ...type.h2, color: color.text1 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
  tile: { flexGrow: 1, flexBasis: 140, minWidth: 140 },
  links: { flexDirection: "row", gap: space[2], flexWrap: "wrap" },
  skeletonRows: { gap: space[2] },
  listCard: { overflow: "hidden" },
  sectionLabel: { ...type.label, color: color.text3, paddingHorizontal: space[4], paddingTop: space[3], paddingBottom: space[2] },
  sectionLabelInline: { ...type.label, color: color.text3 },
  collapseHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    minHeight: 48,
  },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[4], paddingVertical: space[3], minHeight: 60 },
  rowStacked: { gap: space[2], paddingHorizontal: space[4], paddingVertical: space[3] },
  rowActions: { flexDirection: "row", alignItems: "center", gap: space[2] },
  rowBorder: { borderTopWidth: 1, borderTopColor: color.line },
  cellText: { flex: 1, minWidth: 0, gap: 2 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: space[2] },
  shrink: { flexShrink: 1 },
  chipCell: { width: 150, alignItems: "flex-start" },
  actionCell: { width: 280, alignItems: "flex-end" },
  arrivalActions: { flexDirection: "row", alignItems: "center", gap: space[2] },
  arrivalActionsWide: { flexDirection: "row", alignItems: "center", gap: space[2], justifyContent: "flex-end" },
  doneCell: { flexDirection: "row", alignItems: "center", gap: space[2], justifyContent: "flex-end" },
  grow: { flex: 1, minWidth: 0 },
  rowTitle: { ...type.row, color: color.text1 },
  meta: { ...type.small, color: color.text2 },
  empty: { gap: space[1], paddingHorizontal: space[4], paddingBottom: space[4] },
  emptyTitle: { ...type.row, color: color.text1 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    minHeight: 44,
    paddingHorizontal: space[3],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tile,
    maxWidth: 160,
  },
  chipNeeds: { borderColor: color.accentLine, backgroundColor: color.accentTint },
  chipPressed: { opacity: 0.8 },
  chipText: { ...type.caption, color: color.text1, flexShrink: 1 },
  chipMuted: { ...type.caption, color: color.text3, flexShrink: 1 },
  chipNeedsText: { ...type.caption, color: color.accentText },
  checkedIn: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    minHeight: 36,
    paddingHorizontal: space[3],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.success,
  },
  checkedInText: { ...type.caption, color: color.successText },
  sheetBody: { flex: 1, gap: space[3], paddingHorizontal: space[4], paddingTop: space[2], paddingBottom: space[6] },
  unitList: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    overflow: "hidden",
  },
  unitScroll: { flexGrow: 0, flexShrink: 1 },
  unitRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 48, paddingHorizontal: space[4] },
  pressed: { backgroundColor: color.fill.pressed },
});
