// Issue #4711 — how many venue claims wait for review, for the menu's Venue
// claims badge, the Brands tab and the Dashboard. One shared poll per key
// (useOpsPoll, lib/pollGate), only for people who may open the queue. The
// queue announces a review so every count refreshes at once.
import { useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { canOpenPage } from "../lib/access";
import { countPendingClaims } from "../services/adminClaimsService";
import { VENUE_CLAIMS_CHANGED, venueClaimsWaitingState } from "../lib/venueClaimsWaiting";
import { useOpsPoll } from "./useOpsWork";

export function useVenueClaimsWaiting() {
  const { access } = useAuth();
  const enabled = canOpenPage(access, "claims");
  const poll = useOpsPoll(countPendingClaims, {
    key: `${access?.email || ""}|venue-claims-waiting`,
    intervalMs: 60_000,
    enabled,
  });
  const refetch = poll.refetch;
  useEffect(() => {
    const refresh = () => { refetch?.({ quiet: true }); };
    window.addEventListener(VENUE_CLAIMS_CHANGED, refresh);
    return () => window.removeEventListener(VENUE_CLAIMS_CHANGED, refresh);
  }, [refetch]);
  return { ...venueClaimsWaitingState({ enabled, data: poll.data, error: poll.error }), refetch };
}
