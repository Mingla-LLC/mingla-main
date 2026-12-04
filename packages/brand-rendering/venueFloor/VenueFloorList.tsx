/**
 * #3729 — the guest's table list under the map (always present, so nothing is
 * map-only on a phone): one 56 px checkbox row per table, numbered when the
 * guest has chosen several. Taken, staff-choose and wrong-size rows say why
 * and can't be tapped.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { FloorColors } from "./floorColors";
import { optionKey, optionTitle, type GuestTableOption } from "./guestTables";
import { tableA11y, tableWord } from "./guestTablePick";

export interface VenueFloorListProps {
  options: readonly GuestTableOption[];
  /** Chosen single-table ids, in the order chosen. */
  chosenIds: readonly string[];
  onTap: (option: GuestTableOption) => void;
  money: (minor: number) => string;
  colors: FloorColors;
  /** The party is covered: other "Add to group" rows read "Not needed". */
  covered?: boolean;
  testID?: string;
}

export function VenueFloorList({ options, chosenIds, onTap, money, colors: c, covered = false, testID = "venue-floor-list" }: VenueFloorListProps): React.ReactElement {
  return (
    <View style={styles.list} accessibilityLabel="Tables" testID={testID}>
      {options.map((o) => {
        const id = o.tableIds[0] ?? "";
        const idx = o.kind === "table" ? chosenIds.indexOf(id) : -1;
        const chosen = idx >= 0;
        const tappable = chosen || o.status === "free" || o.status === "combine";
        const order = chosen && chosenIds.length > 1 ? idx + 1 : null;
        const word = !chosen && covered && o.status === "combine" ? "Not needed" : tableWord(o, chosen, order);
        const meta = [
          word,
          o.spaceName,
          o.minSpendMinor > 0 ? `spend at least ${money(o.minSpendMinor)}` : null,
          o.holdPerGuestMinor !== null && o.holdPerGuestMinor > 0
            ? `${money(o.holdPerGuestMinor)} a guest to hold`
            : o.holdMinor !== null && o.holdMinor > 0
              ? `${money(o.holdMinor)} to hold this table`
              : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <Pressable
            key={optionKey(o)}
            onPress={tappable ? () => onTap(o) : undefined}
            disabled={!tappable}
            accessibilityRole="checkbox"
            accessibilityLabel={tableA11y(o, chosen, money)}
            accessibilityState={{ checked: chosen, disabled: !tappable }}
            style={[
              styles.row,
              { borderColor: chosen ? c.accent : c.plateBorder, backgroundColor: c.plate },
              !tappable ? styles.rowOff : null,
            ]}
            testID={`${testID}-row-${optionKey(o)}`}
          >
            <View style={[styles.box, { borderColor: chosen ? c.accent : c.plateBorder, backgroundColor: chosen ? c.accent : "transparent" }]}>
              <Text style={[styles.boxText, { color: c.accentInk }]}>{chosen ? (order !== null ? String(order) : "✓") : ""}</Text>
            </View>
            <View style={styles.rowText}>
              <Text style={[styles.rowTitle, { color: c.ink }]}>{optionTitle(o)}</Text>
              <Text style={[styles.rowMeta, { color: c.inkMuted }]}>{meta}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1 },
  rowOff: { opacity: 0.7 },
  box: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  boxText: { fontSize: 13, lineHeight: 16, fontWeight: "700" },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15, fontWeight: "600" },
  rowMeta: { fontSize: 13, lineHeight: 18 },
});
