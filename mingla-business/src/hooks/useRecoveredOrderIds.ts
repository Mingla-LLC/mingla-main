/**
 * #4928 S3 — Orders' "After reminder" label: the event's order ids paid after a reminder. Orders'
 * own hook file, so the Orders page carries nothing else of the unfinished-checkout code.
 */
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  loadUnfinishedHostService,
  UNFINISHED_STALE_MS,
  unfinishedKeys,
} from "./unfinishedCheckoutKeys";

export { canReadUnfinished } from "./unfinishedCheckoutKeys";

export const useRecoveredOrderIds = (eventId: string | null, enabled: boolean) => {
  // ORCH-1004: biz_event_recovered_order_ids checks auth.uid(); wait for the restored session.
  const { isAuthReady } = useAuth();
  return useQuery<string[], Error>({
    queryKey: eventId !== null && enabled ? unfinishedKeys.recoveredOrders(eventId) : unfinishedKeys.idle(),
    queryFn: async () => (await loadUnfinishedHostService()).getRecoveredOrderIds(eventId as string),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: UNFINISHED_STALE_MS,
  });
};
