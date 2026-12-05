/**
 * issue #3281 3e — the Host's meeting point reads and sends.
 *
 * One key factory for the "I'll send it" stops of an experience. A send
 * refreshes every event-orders query of that event (list, detail, summaries),
 * which carry each order's sent meeting point. Used only by the order screens.
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  fetchHostSendsStops,
  sendMeetingPoint,
  sendMeetingPointToDate,
  type HostSendsStop,
  type MeetingPointDateSendResult,
  type MeetingPointSendResult,
} from "../services/meetingPointService";

export const meetingPointKeys = {
  all: ["meeting-point"] as const,
  hostSendsStops: (eventId: string): readonly ["meeting-point", "host-sends-stops", string] =>
    [...meetingPointKeys.all, "host-sends-stops", eventId] as const,
};

const DISABLED_KEY = ["meeting-point-disabled"] as const;

/** The experience's "I'll send it" stops; disabled for anything else. */
export const useHostSendsStops = (
  eventId: string | null,
  isExperience: boolean,
): UseQueryResult<HostSendsStop[]> =>
  useQuery<HostSendsStop[]>({
    queryKey:
      eventId !== null && isExperience ? meetingPointKeys.hostSendsStops(eventId) : DISABLED_KEY,
    enabled: eventId !== null && isExperience,
    staleTime: 60 * 1000,
    queryFn: () => {
      if (eventId === null) throw new Error("eventId missing");
      return fetchHostSendsStops(eventId);
    },
  });

const useRefreshEventOrders = (eventId: string): (() => void) => {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey[0] === "event-orders" && query.queryKey[1] === eventId,
    });
  };
};

export const useSendMeetingPoint = (
  eventId: string,
): UseMutationResult<MeetingPointSendResult, Error, { orderId: string; text: string }> => {
  const refresh = useRefreshEventOrders(eventId);
  return useMutation<MeetingPointSendResult, Error, { orderId: string; text: string }>({
    mutationFn: ({ orderId, text }) => sendMeetingPoint(orderId, text),
    onSuccess: refresh,
  });
};

export const useSendMeetingPointToDate = (
  eventId: string,
): UseMutationResult<MeetingPointDateSendResult, Error, { localDate: string; text: string }> => {
  const refresh = useRefreshEventOrders(eventId);
  return useMutation<MeetingPointDateSendResult, Error, { localDate: string; text: string }>({
    mutationFn: ({ localDate, text }) => sendMeetingPointToDate(eventId, localDate, text),
    onSuccess: refresh,
  });
};
