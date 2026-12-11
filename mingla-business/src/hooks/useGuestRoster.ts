import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  fetchGuestRosterAccess,
  type GuestRosterAccess,
} from "../services/guestRosterService";
import type {
  GuestRosterFilter,
  GuestRosterSort,
} from "../types/guestRoster";

export const guestRosterKeys = {
  all: ["guest-roster"] as const,
  access: (eventId: string) => ["guest-roster", eventId, "access"] as const,
  list: (
    eventId: string,
    filter: GuestRosterFilter,
    search: string,
    sort: GuestRosterSort,
    dayId: string | null = null,
  ) => ["guest-roster", eventId, filter, search.trim().toLowerCase(), sort, dayId ?? "all-days"] as const,
};

export function useGuestRosterAccess(eventId: string | null): UseQueryResult<GuestRosterAccess> {
  const { isAuthReady, user } = useAuth();
  return useQuery<GuestRosterAccess>({
    queryKey: eventId === null ? (["guest-roster", "access-disabled"] as const) : guestRosterKeys.access(eventId),
    enabled: isAuthReady && user !== null && eventId !== null,
    staleTime: 30_000,
    queryFn: () => {
      if (eventId === null) throw new Error("guest_roster_event_required");
      return fetchGuestRosterAccess(eventId);
    },
  });
}

// issue #3281 — the live roster list hook (useGuestRoster) lives in
// useGuestRosterList.ts, loaded only by the guests screen, so its refresh
// owner stays out of the web __common chunk that every Host route shares.
