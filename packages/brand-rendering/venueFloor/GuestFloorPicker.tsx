/**
 * #3729 — "Pick your table" for guests, shared by the public venue page and
 * the Explorer booking sheet: area tabs (with how many tables are chosen in
 * each), the floor (VenueFloorCanvas), a legend, the group bar (count line,
 * progress, one chip per chosen table, Clear), refusals in words, the host's
 * joined pairs as one-tap suggestions, and the list under the map.
 *
 * Multi-select rules come from guestTables.ts (`tapTable`): seats must cover
 * the party and every table must be needed. The parent owns the choice
 * (ordered table ids) so a refused booking can keep it.
 */
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ThemePalette } from "@mingla/offering-rendering/themePalette";

import { guestFloorColors } from "./floorColors";
import { defaultTableSize, parseRoom } from "./floorRoom";
import { chosenSingles, groupSummary, optionKey, type GuestTableOption } from "./guestTables";
import { groupLine, neededLine, tableA11y, tableWord, tapTable } from "./guestTablePick";
import { VenueFloorCanvas, VenueFloorLegend, type FloorCanvasTable, type FloorTableState } from "./VenueFloorCanvas";
import { VenueFloorList } from "./VenueFloorList";

export interface GuestFloorPickerProps {
  palette: ThemePalette;
  options: readonly GuestTableOption[];
  /** spaceId → the space's raw `planShape` (its room lives in `.room`). */
  spacePlans: Readonly<Record<string, unknown>>;
  /** Chosen single-table ids, in the order chosen. */
  chosenIds: readonly string[];
  onChange: (ids: string[]) => void;
  party: number;
  money: (minor: number) => string;
  /** A message from the parent (the race prompt) shown above the map. */
  notice?: string | null;
  /** Open on this area (the lost table's area after a race). */
  initialSpaceId?: string | null;
  testID?: string;
}

function stateOf(o: GuestTableOption, chosen: boolean): FloorTableState {
  if (chosen) return "yours";
  switch (o.status) {
    case "free":
      return "free";
    case "combine":
      return "combine";
    case "taken":
      return "taken";
    case "not_pickable":
      return "staff";
    case "not_fit":
    default:
      return "wrong_size";
  }
}

export function GuestFloorPicker({
  palette,
  options,
  spacePlans,
  chosenIds,
  onChange,
  party,
  money,
  notice = null,
  initialSpaceId = null,
  testID = "guest-floor-picker",
}: GuestFloorPickerProps): React.ReactElement {
  const colors = useMemo(() => guestFloorColors(palette), [palette]);
  const [refusal, setRefusal] = useState<string | null>(null);
  const spaces = useMemo(() => {
    const seen = new Map<string, string>();
    for (const o of options) if (o.spaceId !== null && !seen.has(o.spaceId)) seen.set(o.spaceId, o.spaceName ?? "Tables");
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [options]);
  const [spaceId, setSpaceId] = useState<string | null>(initialSpaceId);
  const placedCount = (id: string): number => options.filter((o) => o.spaceId === id && o.planX !== null && o.planY !== null).length;
  const current = spaces.find((s) => s.id === spaceId) ?? [...spaces].sort((a, b) => placedCount(b.id) - placedCount(a.id))[0] ?? null;
  const room = parseRoom(current !== null ? spacePlans[current.id] : null);
  const inSpace = options.filter((o) => current === null || o.spaceId === current.id);
  const singles = inSpace.filter((o) => o.kind === "table");
  const joins = options.filter((o) => o.kind === "join" && o.status === "free");
  const chosen = chosenSingles(chosenIds, options);
  const summary = groupSummary(chosen, party);
  const multi = chosenIds.length > 1 || options.some((o) => o.status === "combine");

  const tap = (o: GuestTableOption): void => {
    const r = tapTable(o, chosenIds, options, party);
    if (r.kind === "select") {
      setRefusal(null);
      onChange(r.ids);
    } else if (r.kind === "refuse") {
      setRefusal(r.message);
    }
  };

  const canvasTables: FloorCanvasTable[] = singles
    .filter((o) => o.planX !== null && o.planY !== null)
    .map((o) => {
      const id = o.tableIds[0] ?? optionKey(o);
      const idx = chosenIds.indexOf(id);
      const isChosen = idx >= 0;
      const size = defaultTableSize(o.shape, o.capacity);
      const state = stateOf(o, isChosen);
      const order = isChosen && chosenIds.length > 1 ? idx + 1 : null;
      // Label style A: a word only when it matters (Free tables say it with the ring and badge).
      const word = state === "free" ? null : !isChosen && summary.covered && o.status === "combine" ? "Not needed" : tableWord(o, isChosen, order);
      return {
        id,
        name: o.names[0] ?? "",
        shape: o.shape,
        box: { x: o.planX ?? 0, y: o.planY ?? 0, w: o.planW ?? size.w, h: o.planH ?? size.h, rotation: o.rotation },
        seats: o.capacity,
        state,
        word,
        order,
        accessibilityLabel: tableA11y(o, isChosen, money),
        disabled: !(isChosen || o.status === "free" || o.status === "combine"),
      };
    });
  const links: Array<readonly [string, string]> = [];
  const chosenHere = chosenIds.filter((id) => canvasTables.some((t) => t.id === id));
  for (let i = 1; i < chosenHere.length; i += 1) links.push([chosenHere[i - 1] as string, chosenHere[i] as string]);

  return (
    <View style={styles.host} testID={testID}>
      {notice !== null ? (
        <Text style={[styles.notice, { color: colors.ink, borderColor: colors.accent }]} accessibilityRole="alert" testID={`${testID}-notice`}>
          {notice}
        </Text>
      ) : null}
      {spaces.length > 1 ? (
        <View style={styles.tabs} accessibilityRole="tablist" accessibilityLabel="Seating areas">
          {spaces.map((s) => {
            const on = s.id === current?.id;
            const n = chosen.filter((o) => o.spaceId === s.id).length;
            return (
              <Pressable
                key={s.id}
                onPress={() => setSpaceId(s.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                accessibilityLabel={n > 0 ? `${s.name}, ${n} chosen` : s.name}
                style={[styles.tab, { borderColor: on ? colors.accent : colors.plateBorder, backgroundColor: on ? colors.plate : "transparent" }]}
                testID={`${testID}-tab-${s.id}`}
              >
                <Text style={[styles.tabText, { color: colors.ink }]}>{n > 0 ? `${s.name} · ${n}` : s.name}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {canvasTables.length > 0 ? (
        <View style={[styles.card, { backgroundColor: colors.page, borderColor: colors.plateBorder }]}>
          <Text style={[styles.roomTitle, { color: colors.ink }]}>{current?.name ?? "The floor"}</Text>
          <Text style={[styles.roomLine, { color: colors.inkMuted }]}>
            {`${singles.length} ${singles.length === 1 ? "table" : "tables"} · ${singles.reduce((s, o) => s + o.capacity, 0)} seats`}
          </Text>
          <VenueFloorCanvas
            room={room}
            tables={canvasTables}
            colors={colors}
            onPressTable={(id) => {
              const o = singles.find((x) => x.tableIds[0] === id);
              if (o !== undefined) tap(o);
            }}
            links={links}
            accessibilityLabel={`Floor plan of ${current?.name ?? "the venue"}`}
            testID={`${testID}-map`}
          />
          <VenueFloorLegend
            colors={colors}
            items={[
              { state: "free", label: "Fits your party" },
              ...(options.some((o) => o.status === "combine") ? [{ state: "combine" as const, label: "Add to group" }] : []),
              { state: "yours", label: "Yours" },
              { state: "taken", label: "Taken" },
              { state: "wrong_size", label: "Wrong size" },
            ]}
          />
        </View>
      ) : null}
      {refusal !== null ? (
        <Text style={[styles.refusal, { color: colors.ink }]} accessibilityRole="alert" testID={`${testID}-refusal`}>
          {refusal}
        </Text>
      ) : null}
      {multi && chosen.length > 0 ? (
        <View style={[styles.groupBar, { borderColor: colors.plateBorder, backgroundColor: colors.plate }]} testID={`${testID}-group`}>
          <View style={styles.groupHead}>
            <Text style={[styles.groupLine, { color: colors.ink }]}>{groupLine(summary, party)}</Text>
            <Pressable
              onPress={() => {
                setRefusal(null);
                onChange([]);
              }}
              accessibilityRole="button"
              accessibilityLabel="Clear the chosen tables"
              style={styles.clear}
              testID={`${testID}-clear`}
            >
              <Text style={[styles.clearText, { color: colors.accentText }]}>Clear</Text>
            </Pressable>
          </View>
          <View style={[styles.track, { backgroundColor: colors.muted }]}>
            <View style={[styles.fill, { backgroundColor: colors.accent, width: `${Math.min(100, Math.round((summary.seats / Math.max(1, party)) * 100))}%` as `${number}%` }]} />
          </View>
          <View style={styles.chips}>
            {chosen.map((o) => (
              <Pressable
                key={optionKey(o)}
                onPress={() => tap(o)}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${o.names[0] ?? "table"}`}
                style={[styles.chip, { borderColor: colors.accent }]}
                testID={`${testID}-chip-${optionKey(o)}`}
              >
                <Text style={[styles.chipText, { color: colors.ink }]}>{`${o.names[0] ?? "Table"}${o.spaceName !== null ? ` · ${o.spaceName}` : ""}  ×`}</Text>
              </Pressable>
            ))}
          </View>
          {neededLine(summary) !== null ? <Text style={[styles.needed, { color: colors.inkMuted }]}>{neededLine(summary)}</Text> : null}
        </View>
      ) : null}
      {joins.length > 0 ? (
        <View style={styles.chips}>
          <Text style={[styles.sub, { color: colors.inkMuted }]}>Joined tables for your group</Text>
          {joins.map((j) => (
            <Pressable
              key={optionKey(j)}
              onPress={() => {
                setRefusal(null);
                onChange([...j.tableIds]);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Choose ${j.names.join(" and ")} together, seats ${j.capacity}`}
              style={[styles.chip, { borderColor: colors.plateBorder }]}
              testID={`${testID}-join-${optionKey(j)}`}
            >
              <Text style={[styles.chipText, { color: colors.ink }]}>{`${j.names.join(" + ")} · seats ${j.capacity}`}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <VenueFloorList options={singles} chosenIds={chosenIds} onTap={tap} money={money} colors={colors} covered={summary.covered} testID={`${testID}-list`} />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { gap: 12 },
  notice: { fontSize: 15, lineHeight: 21, fontWeight: "600", borderLeftWidth: 3, paddingLeft: 10 },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tab: { minHeight: 44, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1, justifyContent: "center" },
  tabText: { fontSize: 14, fontWeight: "600" },
  card: { gap: 8, padding: 12, borderRadius: 14, borderWidth: 1 },
  roomTitle: { fontSize: 15, lineHeight: 20, fontWeight: "700" },
  roomLine: { fontSize: 13, lineHeight: 18 },
  refusal: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  groupBar: { gap: 8, padding: 12, borderRadius: 12, borderWidth: 1 },
  groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  groupLine: { fontSize: 15, fontWeight: "700", flexShrink: 1 },
  clear: { minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  clearText: { fontSize: 14, fontWeight: "700" },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  fill: { height: 6, borderRadius: 3 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  chip: { minHeight: 44, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, justifyContent: "center" },
  chipText: { fontSize: 14, fontWeight: "600" },
  needed: { fontSize: 13, lineHeight: 18 },
  sub: { fontSize: 13, fontWeight: "600", width: "100%" },
});
