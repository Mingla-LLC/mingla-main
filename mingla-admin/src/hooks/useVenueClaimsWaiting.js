// Issue #4711 — how many venue claims wait for review, for the menu's Venue
// claims badge, the Brands tab and the Dashboard. Each copy polls through
// useOpsPoll (lib/pollGate), only for people who may open the queue, and every
// answer is published to one shared count (lib/venueClaimsWaiting.js) that all
// copies show: when the queue announces a review, whichever copy reads first
// updates every surface at once (#4711 rework, P2).
import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { canOpenPage } from "../lib/access";
import { countPendingClaims } from "../services/adminClaimsService";
import {
  VENUE_CLAIMS_CHANGED,
  VENUE_CLAIMS_COUNT_EVENT,
  latestVenueClaimsCount,
  publishVenueClaimsCount,
  venueClaimsWaitingState,
} from "../lib/venueClaimsWaiting";
import { useOpsPoll } from "./useOpsWork";

async function loadAndPublish() {
  const count = await countPendingClaims();
  publishVenueClaimsCount(count);
  return count;
}

export function useVenueClaimsWaiting() {
  const { access } = useAuth();
  const enabled = canOpenPage(access, "claims");
  const [shared, setShared] = useState(latestVenueClaimsCount);
  useEffect(() => {
    const onCount = (e) => setShared(Number(e.detail));
    window.addEventListener(VENUE_CLAIMS_COUNT_EVENT, onCount);
    return () => window.removeEventListener(VENUE_CLAIMS_COUNT_EVENT, onCount);
  }, []);
  const poll = useOpsPoll(loadAndPublish, {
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
  return { ...venueClaimsWaitingState({ enabled, data: shared ?? poll.data, error: poll.error }), refetch };
}
