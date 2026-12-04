import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { guestVenueTablesKeys, type GuestTableOption } from "@mingla/brand-rendering/venueFloor/guestTables";
import { fetchGuestTables } from "@mingla/brand-rendering/venueFloor/guestTableRead";

import { supabase } from "../services/supabase";

/**
 * #3729 — the guest table map for one time (Explorer's "Pick your table"
 * step), read through the one shared owner and keyed by the one shared key
 * factory the public venue page uses. Short-lived: tables go fast.
 */
export function useGuestVenueTables(input: {
  venueId: string;
  date: string | null;
  partySize: number;
  slotStartUtc: string | null;
  enabled: boolean;
}): UseQueryResult<GuestTableOption[]> {
  const { venueId, date, partySize, slotStartUtc, enabled } = input;
  return useQuery({
    queryKey: guestVenueTablesKeys.slot(venueId, date, partySize, slotStartUtc),
    queryFn: () =>
      fetchGuestTables(supabase, {
        venueId,
        date: date ?? "",
        partySize,
        slotStartUtc: slotStartUtc ?? "",
        spaceId: null,
      }),
    enabled: enabled && date !== null && slotStartUtc !== null && venueId.length > 0,
    staleTime: 10 * 1000,
    gcTime: 60 * 1000,
  });
}
