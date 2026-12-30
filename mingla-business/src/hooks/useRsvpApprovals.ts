/**
 * ORCH-1150 — host RSVP approve/deny/remove + bulk-approve React Query hooks (A2).
 *
 * useRsvpGuestList(eventId) — host-scoped guest list (RLS host-read).
 * useSetRsvpStatus()        — approve/deny/remove mutation; invalidates the
 *                             guest list + going-count keys on success.
 * useBulkApproveRsvps()     — bulk approve all pending up to capacity.
 *
 * ORCH-1150: do NOT merge back into the event/ticket path. See SPEC §5.4.
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { checkInRsvpGuestByHand, type RsvpScanResponse } from "../services/scanRsvpService";
import {
  bulkApproveRsvps,
  fetchRsvpApprovalMode,
  listRsvpGuests,
  removeHeldRsvpGuest,
  setRsvpStatus,
  type BulkApproveResult,
  type RsvpGuest,
  type SetRsvpStatusResult,
} from "../services/rsvpApprovals";
import { rosterAnswersKey } from "./rosterAnswersKey";

export const rsvpGuestKeys = {
  all: ["rsvp-guests"] as const,
  list: (eventId: string) => [...rsvpGuestKeys.all, eventId] as const,
  approvalMode: (eventId: string) => [...rsvpGuestKeys.all, "approval-mode", eventId] as const,
};

/**
 * #4931: a decision changes who is asked and who answered, so "a of n answered"
 * and each row's answered dot are read again with the guest list.
 */
function refreshAfterDecision(queryClient: QueryClient, eventId: string | null): void {
  if (eventId === null || eventId.length === 0) return;
  void queryClient.invalidateQueries({ queryKey: rsvpGuestKeys.list(eventId) });
  void queryClient.invalidateQueries({ queryKey: rosterAnswersKey(eventId) });
}

export function useRsvpGuestList(eventId: string | null, enabled = true) {
  const { isAuthReady } = useAuth();
  return useQuery<RsvpGuest[]>({
    queryKey: rsvpGuestKeys.list(eventId ?? ""),
    queryFn: () => listRsvpGuests(eventId!),
    enabled: isAuthReady && enabled && eventId !== null && eventId.length > 0,
    staleTime: 10_000,
  });
}

/** #4931: whether this RSVP lets people straight in or the host approves each one; undefined until read. */
export function useRsvpApprovalMode(eventId: string) {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: rsvpGuestKeys.approvalMode(eventId),
    queryFn: () => fetchRsvpApprovalMode(eventId),
    enabled: isAuthReady && eventId.length > 0,
    staleTime: 10_000,
  });
}

export function useSetRsvpStatus(eventId: string | null) {
  const queryClient = useQueryClient();
  return useMutation<
    SetRsvpStatusResult,
    Error,
    { rsvpId: string; status: "approved" | "denied" }
  >({
    mutationFn: ({ rsvpId, status }) => setRsvpStatus(eventId!, rsvpId, status),
    onSuccess: () => refreshAfterDecision(queryClient, eventId),
  });
}

export function useBulkApproveRsvps(eventId: string | null) {
  const queryClient = useQueryClient();
  return useMutation<BulkApproveResult, Error, void>({
    mutationFn: () => bulkApproveRsvps(eventId!),
    onSuccess: () => refreshAfterDecision(queryClient, eventId),
  });
}

/** #4508 - frees the extra seat of a plus-one already on the list. Settles once
 * the refreshed list is in, so the row and the count change together. */
export function useRemoveHeldRsvpGuest(eventId: string) {
  const queryClient = useQueryClient();
  return useMutation<void, Error, { guestId: string }>({
    mutationFn: ({ guestId }) => removeHeldRsvpGuest(guestId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: rsvpGuestKeys.list(eventId) }),
  });
}

/**
 * #4508 - admit one plus-one by hand. Refreshes the same things a door scan
 * does: the host guest list and the check-in summary on the scanner screen.
 */
export function useCheckInRsvpGuest(eventId: string | null) {
  const queryClient = useQueryClient();
  return useMutation<RsvpScanResponse, Error, { guestId: string }>({
    mutationFn: ({ guestId }) => checkInRsvpGuestByHand(guestId),
    onSuccess: () => {
      if (eventId !== null && eventId.length > 0) {
        void queryClient.invalidateQueries({ queryKey: rsvpGuestKeys.list(eventId) });
        void queryClient.invalidateQueries({ queryKey: ["rsvpCheckinSummary", eventId] });
      }
    },
  });
}
