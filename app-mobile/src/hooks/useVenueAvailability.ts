import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { supabase } from "../services/supabase";

/**
 * useVenueAvailability — META-ORCH-1148 sub-ORCH 2.2b (SPEC §4.D).
 * ---------------------------------------------------------------------------
 * Reads the truthful availability ENGINE `pg_venue_available_slots(venue,date,
 * party_size)` — venue-keyed since META-ORCH-1255(C)
 * (anon+authenticated EXECUTE post-2.2a keystone grant). The engine
 * is the SOLE slot source — this hook NEVER fabricates slots: an empty array =
 * "fully booked", NOT a fallback (I-PROPOSED-1148-AVAILABILITY-ENGINE-SOLE-SLOT-
 * SOURCE). Short staleTime — slots go stale fast as other guests book.
 *
 * `date` is the venue-local calendar day (YYYY-MM-DD). The engine derives the
 * venue IANA tz internally and emits each slot's UTC instant + a local label.
 * `enabled` only when all three params are set (the picker is on the slot step).
 */

export interface VenueSlot {
  /** UTC instant of the slot start (ISO 8601) — what we reserve against. */
  slotStartUtc: string;
  /** Venue-local HH:MM label from the engine. */
  label: string;
  /** Remaining seats; null = unlimited. */
  remaining: number | null;
  isFull: boolean;
}

interface EngineSlotRow {
  slot_start_utc: string;
  slot_local_label: string;
  remaining: number | null;
  is_full: boolean;
}

export const venueAvailabilityKeys = {
  all: ["venueAvailability"] as const,
  // META-ORCH-1255(C): the engine is venue-keyed — the key carries venueId.
  // #3729: a seating area narrows the times (null = anywhere).
  query: (venueId: string, date: string, partySize: number, spaceId: string | null = null) =>
    [...venueAvailabilityKeys.all, venueId, date, partySize, spaceId] as const,
};

async function fetchVenueSlots(
  venueId: string,
  date: string,
  partySize: number,
  spaceId: string | null,
): Promise<VenueSlot[]> {
  // META-ORCH-1255(C): pass p_venue_id — the venue_listings row from the
  // reservable resolver's additive venue_id column. The legacy p_brand_id arm
  // ([TRANSITIONAL-1], single-venue-only resolution) is for SHIPPED binaries;
  // new code always books the exact venue, so a multi-venue brand never gets
  // the fail-soft empty slot list.
  const { data, error } = await supabase.rpc("pg_venue_available_slots", {
    p_venue_id: venueId,
    p_date: date,
    p_party_size: partySize,
    ...(spaceId !== null ? { p_space_id: spaceId } : {}),
  });
  if (error !== null) throw error;
  const rows = (data ?? []) as EngineSlotRow[];
  return rows.map((r) => ({
    slotStartUtc: r.slot_start_utc,
    label: r.slot_local_label,
    remaining: r.remaining,
    isFull: r.is_full === true,
  }));
}

export function useVenueAvailability(
  venueId: string | null | undefined,
  date: string | null | undefined,
  partySize: number | null | undefined,
  spaceId: string | null = null,
): UseQueryResult<VenueSlot[]> {
  const enabled =
    typeof venueId === "string" &&
    venueId.length > 0 &&
    typeof date === "string" &&
    date.length > 0 &&
    typeof partySize === "number" &&
    Number.isInteger(partySize) &&
    partySize >= 1;
  return useQuery({
    queryKey: venueAvailabilityKeys.query(
      venueId ?? "none",
      date ?? "none",
      partySize ?? 0,
      spaceId,
    ),
    queryFn: () =>
      fetchVenueSlots(venueId as string, date as string, partySize as number, spaceId),
    enabled,
    // Slots go stale fast — short window, refetch on focus.
    // ORCH-1148: the focus comment was aspirational — make it real so returning to
    // the slot step (or back to the app) re-pulls live remaining-capacity.
    staleTime: 30 * 1000,
    gcTime: 60 * 1000,
    refetchOnWindowFocus: true,
  });
}
