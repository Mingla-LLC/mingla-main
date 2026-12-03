/**
 * #4691 — the room search on the Stay room list, in its own chunk.
 * StayGuestBooking is reached from business web's eager `__common` chunk
 * (#3493 boot gate), so it mounts this panel through `React.lazy`, and only
 * when it shows:
 *  - staff ("Add reservation"): room types AND named rooms (Free / Not free,
 *    pick one to hold it for the guest);
 *  - guests: only with 4 or more room types (D5). Guests never see room
 *    names; rooms too small for the party move under a divider.
 *
 * The room cards, the price control and its empty answer stay with
 * StayGuestBooking and arrive as render props, so the cart logic has one home.
 */
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import type { ThemePalette } from "@mingla/offering-rendering";

import type { PublicStayOffering } from "./stayGuest";
import {
  filterGuestRooms,
  guestRoomSuggestions,
  normalizeRoomSearch,
  rankRoomMatches,
  roomSearchTokens,
  splitRoomsByParty,
  stayRoomBusyLine,
  stayRoomDisplayName,
  type StayRoomSearchUnit,
} from "./stayRoomSearch";
import {
  BrandRenderingReact as React,
  type BrandRenderingReactElement,
  type BrandRenderingReactNode,
} from "./PublicVenueTabs";
import { accentEdgeOnFill, accentFill } from "@mingla/offering-rendering/themeAccentStyle";

export interface StayRoomSearchPanelProps {
  /** Every room type (counts and suggestion chips). */
  rooms: PublicStayOffering[];
  /** The room types after the price control. */
  shownRooms: PublicStayOffering[];
  isStaff: boolean;
  /** Adults + children. */
  party: number;
  checkIn: string;
  checkOut: string;
  query: string;
  onQueryChange: (query: string) => void;
  palette: ThemePalette;
  cardStyle: StyleProp<ViewStyle>;
  /** Staff only: the named rooms for the dates (null until read, or no permission). */
  staffUnits: StayRoomSearchUnit[] | null;
  pickedUnitId: string | null;
  onPickUnit: (unit: StayRoomSearchUnit) => void;
  onSuggestion?: () => void;
  renderOffering: (offering: PublicStayOffering) => BrandRenderingReactElement;
  renderAction: (label: string, onPress: () => void) => BrandRenderingReactElement;
  priceFilter: BrandRenderingReactNode;
  /** Non-null: the price control hid every room; shown instead of the list. */
  priceEmpty: BrandRenderingReactElement | null;
}

export default function StayRoomSearchPanel({
  rooms,
  shownRooms,
  isStaff,
  party,
  checkIn,
  checkOut,
  query,
  onQueryChange,
  palette,
  cardStyle,
  staffUnits,
  pickedUnitId,
  onPickUnit,
  onSuggestion,
  renderOffering,
  renderAction,
  priceFilter,
  priceEmpty,
}: StayRoomSearchPanelProps): BrandRenderingReactElement {
  const searching = roomSearchTokens(query).length > 0;
  const searchedRooms: PublicStayOffering[] = searching ? filterGuestRooms(shownRooms, query) : shownRooms;
  const roomIds = new Set(rooms.map((room) => room.id));
  const unitHits: StayRoomSearchUnit[] =
    isStaff && searching && staffUnits !== null
      ? rankRoomMatches(
          staffUnits.filter((unit) => roomIds.has(unit.offeringId)),
          query,
          (unit: StayRoomSearchUnit) => stayRoomDisplayName(unit.name),
        ).slice(0, 12)
      : [];
  const partySplit: { fit: PublicStayOffering[]; tooSmall: PublicStayOffering[] } = isStaff
    ? { fit: searchedRooms, tooSmall: [] }
    : splitRoomsByParty(searchedRooms, party);
  const searchHidEverything =
    searching && searchedRooms.length === 0 && unitHits.length === 0 && shownRooms.length > 0;
  const pickedUnit: StayRoomSearchUnit | null =
    !isStaff || pickedUnitId === null || staffUnits === null
      ? null
      : (staffUnits.find((unit) => unit.unitId === pickedUnitId) ?? null);
  const suggestions: string[] = isStaff ? [] : guestRoomSuggestions(rooms);
  const typeWord = (n: number): string => (n === 1 ? "room type" : "room types");
  const countLine = isStaff
    ? searching
      ? `${searchedRooms.length + unitHits.length} ${searchedRooms.length + unitHits.length === 1 ? "match" : "matches"}`
      : staffUnits !== null && staffUnits.length > 0
        ? `${rooms.length} ${typeWord(rooms.length)} · ${staffUnits.length} ${staffUnits.length === 1 ? "room" : "rooms"}`
        : `${rooms.length} ${typeWord(rooms.length)}`
    : searching
      ? `${searchedRooms.length} of ${rooms.length} room types match`
      : `${rooms.length} room types for your dates`;

  return (
    <>
      <RoomSearchBox
        value={query}
        onChange={onQueryChange}
        placeholder={isStaff ? "Room type or room number" : "Search rooms: lagoon view, king bed…"}
        label={isStaff ? "Find a room type or room" : "Search rooms"}
        palette={palette}
        suggestions={suggestions}
        onSuggestion={(word) => {
          onQueryChange(normalizeRoomSearch(query) === word ? "" : word);
          onSuggestion?.();
        }}
        countLine={countLine}
      />

      {pickedUnit !== null ? (
        <View style={[styles.okBox, { borderColor: palette.panelBorder }]}>
          <Text style={[styles.body, { color: palette.primaryText }]}>
            {stayRoomDisplayName(pickedUnit.name)} will be held for this guest for{" "}
            {shortStayDate(checkIn)} to {shortStayDate(checkOut)}.
          </Text>
        </View>
      ) : null}

      {priceFilter}

      {priceEmpty !== null ? (
        priceEmpty
      ) : searchHidEverything ? (
        <View style={[styles.state, cardStyle]}>
          <Text style={[styles.heading, { color: palette.primaryText }]}>
            {isStaff ? `No room type or room matches "${query.trim()}"` : `No room here mentions "${query.trim()}"`}
          </Text>
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            {isStaff
              ? "Clear the search to see every room type."
              : `${rooms.length} room types are open for your dates.`}
          </Text>
          {renderAction("See all rooms", () => onQueryChange(""))}
        </View>
      ) : (
        <>
          {unitHits.length > 0 ? (
            <StaffRoomHits units={unitHits} pickedUnitId={pickedUnitId} palette={palette} onPick={onPickUnit} />
          ) : null}
          {isStaff && unitHits.length > 0 && searchedRooms.length > 0 ? (
            <Text style={[styles.label, { color: palette.tertiaryText }]}>ROOM TYPES</Text>
          ) : null}
          {partySplit.fit.map((offering: PublicStayOffering) => renderOffering(offering))}
          {partySplit.tooSmall.length > 0 ? (
            <>
              <Text style={[styles.label, { color: palette.tertiaryText }]}>TOO SMALL FOR {party} GUESTS</Text>
              {partySplit.tooSmall.map((offering: PublicStayOffering) => renderOffering(offering))}
            </>
          ) : null}
        </>
      )}
    </>
  );
}

/** "12 Dec" from a venue-local "YYYY-MM-DD" (noon, so no timezone can shift the day). */
function shortStayDate(date: string): string {
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The search box (no icon: this package's icon budget), suggestion chips (guests) and the live count. */
function RoomSearchBox({
  value,
  onChange,
  placeholder,
  label,
  palette,
  suggestions,
  onSuggestion,
  countLine,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  palette: ThemePalette;
  suggestions: string[];
  onSuggestion: (word: string) => void;
  countLine: string;
}): BrandRenderingReactElement {
  const current = normalizeRoomSearch(value);
  return (
    <View style={styles.roomSearch}>
      <View style={[styles.roomSearchField, { borderColor: palette.panelBorder, backgroundColor: palette.card }]}>
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={palette.tertiaryText}
          accessibilityLabel={label}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={[styles.roomSearchInput, { color: palette.primaryText }]}
        />
        {value.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            onPress={() => onChange("")}
            hitSlop={8}
            style={styles.roomSearchClear}
          >
            <Text style={[styles.roomSearchClearText, { color: palette.secondaryText }]}>×</Text>
          </Pressable>
        ) : null}
      </View>
      {suggestions.length > 0 ? (
        <View style={styles.suggestionRow}>
          {suggestions.map((word) => {
            const selected = current === word;
            return (
              <Pressable
                key={word}
                accessibilityRole="button"
                accessibilityLabel={`Search for ${word}`}
                accessibilityState={{ selected }}
                onPress={() => onSuggestion(word)}
                style={[
                  styles.suggestion,
                  {
                    borderColor: selected ? accentEdgeOnFill(palette) : palette.panelBorder,
                    ...(selected ? accentFill(palette) : { backgroundColor: palette.card }),
                  },
                ]}
              >
                <Text style={[styles.suggestionText, { color: selected ? palette.accentText : palette.primaryText }]}>
                  {word}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <Text style={[styles.meta, { color: palette.secondaryText }]}>{countLine}</Text>
    </View>
  );
}

/** Staff only: matching named rooms. Free rooms can be picked; a room that is not free says why. */
function StaffRoomHits({
  units,
  pickedUnitId,
  palette,
  onPick,
}: {
  units: StayRoomSearchUnit[];
  pickedUnitId: string | null;
  palette: ThemePalette;
  onPick: (unit: StayRoomSearchUnit) => void;
}): BrandRenderingReactElement {
  return (
    <View style={styles.roomHits}>
      <Text style={[styles.label, { color: palette.tertiaryText }]}>ROOMS</Text>
      {units.map((unit) => {
        const room = stayRoomDisplayName(unit.name);
        const picked = unit.unitId === pickedUnitId;
        return (
          <Pressable
            key={unit.unitId}
            accessibilityRole="button"
            accessibilityLabel={unit.free ? `Hold ${room}, ${unit.offeringName}` : stayRoomBusyLine(unit)}
            accessibilityState={{ disabled: !unit.free, selected: picked }}
            disabled={!unit.free}
            onPress={() => onPick(unit)}
            style={[
              styles.roomHit,
              {
                borderColor: picked ? accentEdgeOnFill(palette) : palette.panelBorder,
                backgroundColor: picked ? palette.accentWash : palette.card,
              },
              !unit.free && styles.disabled,
            ]}
          >
            <View style={styles.flex}>
              <Text style={[styles.roomHitTitle, { color: palette.primaryText }]}>
                {room}
                <Text style={[styles.meta, { color: palette.tertiaryText }]}> · {unit.offeringName}</Text>
              </Text>
              {!unit.free ? (
                <Text style={[styles.meta, { color: palette.secondaryText }]}>{stayRoomBusyLine(unit)}</Text>
              ) : picked ? (
                <Text style={[styles.meta, { color: palette.secondaryText }]}>Held for this guest</Text>
              ) : null}
            </View>
            <View style={[styles.roomHitPill, { borderColor: palette.panelBorder }]}>
              <Text style={[styles.roomHitPillText, { color: palette.primaryText }]}>
                {unit.free ? "Free" : "Not free"}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  state: { minHeight: 140, padding: 20, gap: 10, justifyContent: "center" },
  label: { fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: "800" },
  body: { fontSize: 14, lineHeight: 20 },
  meta: { fontSize: 12, lineHeight: 17 },
  flex: { flex: 1, gap: 5 },
  disabled: { opacity: 0.55 },
  roomSearch: { gap: 8 },
  roomSearchField: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
  },
  roomSearchInput: { flex: 1, minHeight: 44, fontSize: 16 },
  roomSearchClear: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  roomSearchClearText: { fontSize: 22, fontWeight: "600" },
  suggestionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  suggestion: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  suggestionText: { fontSize: 13, fontWeight: "700" },
  roomHits: { gap: 8 },
  roomHit: {
    minHeight: 52,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  roomHitTitle: { fontSize: 15, fontWeight: "700" },
  roomHitPill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  roomHitPillText: { fontSize: 12, fontWeight: "700" },
  okBox: { borderWidth: 1, borderRadius: 12, padding: 12 },
});
