/**
 * #4764 — polls biz_offering_invite_send_progress_v1 every 3 s until the send
 * is done. react-query stops polling on unmount; the module-level tracker
 * (inviteSendTracker) keeps going so the finish toast still shows.
 */
import { useQuery } from "@tanstack/react-query";

import { fetchInviteSendProgress } from "../services/offeringInviteSendService";
import { INVITE_PROGRESS_POLL_MS } from "../features/invites/textEveryone/inviteSendTracker";

export const inviteSendProgressKey = (eventId: string, clientRequestId: string) =>
  ["invite-send-progress", eventId, clientRequestId] as const;

export function useInviteSendProgress(eventId: string, clientRequestId: string | null) {
  return useQuery({
    queryKey: inviteSendProgressKey(eventId, clientRequestId ?? ""),
    queryFn: () => fetchInviteSendProgress(eventId, clientRequestId as string),
    enabled: eventId.length > 0 && typeof clientRequestId === "string" && clientRequestId.length > 0,
    refetchInterval: (query) => (query.state.data?.state === "done" ? false : INVITE_PROGRESS_POLL_MS),
    refetchIntervalInBackground: true,
    staleTime: 0,
  });
}
