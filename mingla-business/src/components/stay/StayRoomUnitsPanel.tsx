/**
 * #4691 — each named room of a room type gets its own actions (design
 * "Remove a room"): Out of service / Back in service, Rename and Remove, with
 * a search over the rooms. Every action is ONE room on the server
 * (`room_action`), so every other room keeps its QR code. A booked room is
 * refused by the server and the screen says why.
 *
 * `StayRemoveRoomTypeCard` removes a whole room type (status archived), which
 * the server refuses while it has upcoming bookings.
 *
 * Rendered inside the room type editor (StayInventoryManager, lazily loaded),
 * so its dialogs sit inside the editor's sheet.
 */
import React, { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  compareRoomNames,
  rankRoomMatches,
  stayRoomDisplayName,
} from "@mingla/brand-rendering/stayRoomSearch";

import { color, radius, space, type } from "../../constants/designSystem";
import { stayInventoryKeys } from "../../hooks/useStayInventory";
import { useStayRoomAction } from "../../hooks/useStayRoomAction";
import {
  changeStayOfferingStatus,
  stayRoomErrorCopy,
  type StayRoomActionOp,
} from "../../services/stayInventoryService";
import type {
  StayInventorySnapshot,
  StayOfferingRecord,
  StayUnitRecord,
} from "../../types/stayInventory";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Input } from "../ui/Input";

/** What changed in the room names, so the editor's own list follows the server. */
export interface StayRoomNameChange {
  from: string;
  /** The new name, or null when the room was removed. */
  to: string | null;
}

type Notice = { tone: "ok" | "warning"; title: string; body?: string } | null;

/** Splits "<first sentence>. <rest>" so a banner gets a short title. */
export function splitNotice(copy: string): { title: string; body?: string } {
  const at = copy.indexOf(". ");
  if (at < 0) return { title: copy };
  return { title: copy.slice(0, at + 1), body: copy.slice(at + 2) };
}

/** The rooms that still exist (not removed), in natural order. */
export function liveUnits(offering: StayOfferingRecord): StayUnitRecord[] {
  return (offering.units ?? [])
    .filter((u) => u.status !== "archived")
    .sort((a, b) => compareRoomNames(a.name, b.name));
}

/** Rename check: 1 to 60 characters, not the name of another room of this type. */
export function renameProblem(offering: StayOfferingRecord, unitId: string, draft: string): string | null {
  const name = draft.trim();
  if (name.length === 0) return "Give the room a name.";
  if (name.length > 60) return "Keep the name to 60 characters or fewer.";
  const taken = liveUnits(offering).some(
    (u) => u.id !== unitId && u.name.trim().toLowerCase() === name.toLowerCase(),
  );
  return taken ? "Another room of this type already has that name. Pick a different name." : null;
}

/** "Remove Room 120?" body (design copy), with the count when it is known. */
export function removeRoomDescription(roomCount: number): string {
  const base = "It stops being sold and its QR code switches off. The other rooms and their QR codes stay as they are.";
  return roomCount > 1 ? `${base} The room count goes from ${roomCount} to ${roomCount - 1}.` : base;
}

function statusLine(unit: StayUnitRecord): string {
  if (unit.status === "out_of_service") return "Out of service · QR code kept";
  if (unit.status === "paused") return "Paused";
  return "In service";
}

function successCopy(op: StayRoomActionOp, room: string, renamedTo: string | null): string {
  switch (op) {
    case "out_of_service":
      return `${room} is out of service. Its QR code is kept.`;
    case "back_in_service":
      return `${room} is back in service.`;
    case "remove":
      return `Removed ${room}. Every other QR code still works.`;
    case "rename":
      return `Renamed to ${renamedTo ?? room}. Its QR code still works.`;
    default:
      return "Saved.";
  }
}

export function StayRoomUnitsPanel({
  venueId,
  offering,
  canManage,
  initialQuery = "",
  onChanged,
}: {
  venueId: string;
  /** The room type as the editor knows it now (its version is the one sent). */
  offering: StayOfferingRecord;
  canManage: boolean;
  /** Opened from the Rooms list with one matching room: that room is found. */
  initialQuery?: string;
  onChanged: (change: StayRoomNameChange, latest: StayOfferingRecord | null) => void;
}): React.ReactElement | null {
  const action = useStayRoomAction(venueId);
  const [query, setQuery] = useState(initialQuery);
  const [notice, setNotice] = useState<Notice>(null);
  const [confirmRemove, setConfirmRemove] = useState<StayUnitRecord | null>(null);
  const [renaming, setRenaming] = useState<{ unitId: string; draft: string; error: string | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const units = useMemo(() => liveUnits(offering), [offering]);
  const shown = useMemo(
    () => rankRoomMatches(units, query, (u) => stayRoomDisplayName(u.name)),
    [units, query],
  );
  if (units.length === 0) return null;

  const run = (unit: StayUnitRecord, op: StayRoomActionOp, name?: string): void => {
    if (busyId !== null) return;
    const room = stayRoomDisplayName(unit.name);
    setBusyId(unit.id);
    setNotice(null);
    action.mutate(
      { unitId: unit.id, op, expectedVersion: offering.version, ...(name !== undefined ? { name } : {}) },
      {
        onSuccess: ({ inventory }) => {
          const latest = inventory.offerings.find((o) => o.id === offering.id) ?? null;
          setNotice({ tone: "ok", title: successCopy(op, room, name ?? null) });
          if (op === "remove") onChanged({ from: unit.name, to: null }, latest);
          else if (op === "rename" && name !== undefined) onChanged({ from: unit.name, to: name.trim() }, latest);
          else onChanged({ from: unit.name, to: unit.name }, latest);
          setRenaming(null);
        },
        onError: (error) => {
          setNotice({ tone: "warning", ...splitNotice(stayRoomErrorCopy(error, op, room)) });
        },
        onSettled: () => setBusyId(null),
      },
    );
  };

  return (
    <View style={styles.panel} testID="stay-room-units-panel">
      <Text style={styles.label}>Each room</Text>
      <Text style={styles.helper}>
        {units.length === 1 ? "1 room" : `${units.length} rooms`} · each keeps its own QR code
      </Text>
      {units.length > 6 || query.length > 0 ? (
        <Input
          value={query}
          onChangeText={setQuery}
          variant="search"
          placeholder="Find a room"
          accessibilityLabel="Find a room to change"
          clearable
          testID="stay-room-units-search"
        />
      ) : null}
      {notice !== null ? (
        <Banner tone={notice.tone} title={notice.title} body={notice.body} testID="stay-room-units-notice" />
      ) : null}
      {shown.length === 0 ? (
        <View style={styles.empty} testID="stay-room-units-empty">
          <Text style={styles.rowTitle}>No room matches "{query.trim()}"</Text>
          <Text style={styles.helper}>Clear the search to see all rooms.</Text>
        </View>
      ) : (
        <View style={styles.list}>
          {shown.map((unit, index) => {
            const room = stayRoomDisplayName(unit.name);
            const rowBusy = busyId === unit.id;
            const isRenaming = renaming?.unitId === unit.id;
            return (
              <View
                key={unit.id}
                style={[styles.row, index > 0 ? styles.rowBorder : null]}
                testID={`stay-room-unit-${unit.id}`}
              >
                {isRenaming && renaming !== null ? (
                  <View style={styles.renameBox}>
                    <Input
                      value={renaming.draft}
                      onChangeText={(draft) => setRenaming({ unitId: unit.id, draft, error: null })}
                      placeholder={room}
                      accessibilityLabel={`New name for ${room}`}
                      error={renaming.error}
                      testID={`stay-room-rename-input-${unit.id}`}
                    />
                    <View style={styles.actions}>
                      <Button
                        label="Save name"
                        size="sm"
                        loading={rowBusy}
                        disabled={busyId !== null && !rowBusy}
                        onPress={() => {
                          const problem = renameProblem(offering, unit.id, renaming.draft);
                          if (problem !== null) {
                            setRenaming({ ...renaming, error: problem });
                            return;
                          }
                          if (renaming.draft.trim() === unit.name.trim()) {
                            setRenaming(null);
                            return;
                          }
                          run(unit, "rename", renaming.draft.trim());
                        }}
                        testID={`stay-room-rename-save-${unit.id}`}
                      />
                      <Button
                        label="Cancel"
                        size="sm"
                        variant="ghost"
                        onPress={() => setRenaming(null)}
                        testID={`stay-room-rename-cancel-${unit.id}`}
                      />
                    </View>
                    <Text style={styles.helper}>The QR code stays the same.</Text>
                  </View>
                ) : (
                  <>
                    <View style={styles.rowText}>
                      <Text style={styles.rowTitle} numberOfLines={1}>{room}</Text>
                      <Text style={styles.helper}>{statusLine(unit)}</Text>
                    </View>
                    {canManage ? (
                      <View style={styles.actions}>
                        <Button
                          label="Rename"
                          size="sm"
                          variant="ghost"
                          disabled={busyId !== null}
                          onPress={() => setRenaming({ unitId: unit.id, draft: unit.name, error: null })}
                          accessibilityLabel={`Rename ${room}`}
                          testID={`stay-room-rename-${unit.id}`}
                        />
                        <Button
                          label={unit.status === "out_of_service" ? "Back in service" : "Out of service"}
                          size="sm"
                          variant="secondary"
                          loading={rowBusy}
                          disabled={busyId !== null && !rowBusy}
                          onPress={() => run(unit, unit.status === "out_of_service" ? "back_in_service" : "out_of_service")}
                          accessibilityLabel={
                            unit.status === "out_of_service" ? `Put ${room} back in service` : `Take ${room} out of service`
                          }
                          testID={`stay-room-service-${unit.id}`}
                        />
                        <Button
                          label="Remove"
                          size="sm"
                          variant="destructiveOutline"
                          disabled={busyId !== null}
                          onPress={() => setConfirmRemove(unit)}
                          accessibilityLabel={`Remove ${room}`}
                          testID={`stay-room-remove-${unit.id}`}
                        />
                      </View>
                    ) : null}
                  </>
                )}
              </View>
            );
          })}
        </View>
      )}
      <ConfirmDialog
        visible={confirmRemove !== null}
        onClose={() => setConfirmRemove(null)}
        onConfirm={() => {
          const unit = confirmRemove;
          setConfirmRemove(null);
          if (unit !== null) run(unit, "remove");
        }}
        title={confirmRemove === null ? "" : `Remove ${stayRoomDisplayName(confirmRemove.name)}?`}
        description={removeRoomDescription(units.length)}
        confirmLabel={confirmRemove === null ? "Remove" : `Remove ${stayRoomDisplayName(confirmRemove.name)}`}
        cancelLabel="Keep it"
        destructive
        confirmTestID="stay-room-remove-confirm"
        cancelTestID="stay-room-remove-cancel"
        testID="stay-room-remove-dialog"
      />
    </View>
  );
}

/** Remove a whole room type (D3): allowed when nobody is booked from today on. */
export function StayRemoveRoomTypeCard({
  venueId,
  offering,
  onRemoved,
}: {
  venueId: string;
  offering: StayOfferingRecord;
  onRemoved: () => void;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (version: number) =>
      changeStayOfferingStatus({ venueId, offeringId: offering.id, expectedVersion: version, status: "archived" }),
    onSuccess: ({ inventory }: { inventory: StayInventorySnapshot }) => {
      queryClient.setQueryData(stayInventoryKeys.detail(venueId), inventory);
      void queryClient.invalidateQueries({ queryKey: ["venueFrontDesk"] });
      onRemoved();
    },
    onError: (error: unknown) => setProblem(stayRoomErrorCopy(error, "remove_type", null)),
  });
  return (
    <View style={styles.typeCard} testID="stay-remove-room-type">
      <Text style={styles.rowTitle}>Remove this room type</Text>
      <Text style={styles.helper}>
        Allowed when no guest is booked from today on. Past bookings stay in history.
      </Text>
      {problem !== null ? (
        <Banner tone="warning" {...splitNotice(problem)} testID="stay-remove-room-type-problem" />
      ) : null}
      <View style={styles.actions}>
        <Button
          label="Remove room type"
          size="sm"
          variant="destructiveOutline"
          loading={remove.isPending}
          onPress={() => {
            setProblem(null);
            setConfirming(true);
          }}
          testID="stay-remove-room-type-button"
        />
      </View>
      <ConfirmDialog
        visible={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          remove.mutate(offering.version);
        }}
        title={`Remove ${offering.name}?`}
        description="It stops being sold and its rooms' QR codes switch off. Past bookings stay in history."
        confirmLabel="Remove room type"
        cancelLabel="Keep it"
        destructive
        confirmTestID="stay-remove-room-type-confirm"
        cancelTestID="stay-remove-room-type-cancel"
        testID="stay-remove-room-type-dialog"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: space[3] },
  label: { ...type.label, color: color.text3 },
  helper: { ...type.small, color: color.text2 },
  list: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    minHeight: 56,
  },
  rowBorder: { borderTopWidth: 1, borderTopColor: color.line },
  rowText: { flex: 1, minWidth: 120, gap: 2 },
  rowTitle: { ...type.row, color: color.text1 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  renameBox: { flex: 1, gap: space[2] },
  empty: { gap: space[1], paddingVertical: space[2] },
  typeCard: {
    gap: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    padding: space[4],
  },
});
