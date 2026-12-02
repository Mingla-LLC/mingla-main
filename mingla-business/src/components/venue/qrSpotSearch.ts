/**
 * #4691 — the QR codes sheet's search and Rooms / Tables chips. Loaded only by
 * the lazily loaded VenueSpotsSheet (qrSpots.ts is shared more widely).
 */
import { roomNameMatches, roomSearchTokens } from "@mingla/brand-rendering/stayRoomSearch";

import type { QrSpot } from "./qrSpots";

export type QrSpotKindFilter = "all" | "room" | "table";

export function qrSpotKindMatches(spot: Pick<QrSpot, "kind">, kind: QrSpotKindFilter): boolean {
  if (kind === "all") return true;
  return kind === "room" ? spot.kind === "room_unit" : spot.kind === "table";
}

/** The spots that match the search ("11" finds Room 110 to 119) and the chip. */
export function filterQrSpots<T extends Pick<QrSpot, "kind" | "label">>(
  spots: readonly T[],
  query: string,
  kind: QrSpotKindFilter,
): T[] {
  return spots.filter((s) => qrSpotKindMatches(s, kind) && roomNameMatches(s.label, query));
}

/** All N, then Rooms and Tables, each only when it has a code. */
export function qrSpotChips(
  spots: readonly Pick<QrSpot, "kind">[],
): { id: QrSpotKindFilter; label: string; count: number }[] {
  const rooms = spots.filter((s) => s.kind === "room_unit").length;
  const tables = spots.filter((s) => s.kind === "table").length;
  const chips: { id: QrSpotKindFilter; label: string; count: number }[] = [
    { id: "all", label: `All ${spots.length}`, count: spots.length },
  ];
  if (rooms > 0) chips.push({ id: "room", label: "Rooms", count: rooms });
  if (tables > 0) chips.push({ id: "table", label: "Tables", count: tables });
  return chips;
}

/** "3 of 28 codes match" while searching, "Showing 28 codes" otherwise. */
export function qrSpotCountLine(shown: number, total: number, query: string): string {
  if (roomSearchTokens(query).length > 0) return `${shown} of ${total} ${total === 1 ? "code matches" : "codes match"}`;
  return shown === 1 ? "Showing 1 code" : `Showing ${shown} codes`;
}
