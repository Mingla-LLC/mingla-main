/**
 * issue #3281 3e — the Host's meeting point sends (the order screen's card
 * only; the stops read is useMeetingPointStops). A send refreshes every event-orders query of that event (list, detail, summaries),
 * which carry each order's sent meeting point. Used only by the order screens.
 */
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";

import {
  sendMeetingPoint,
  sendMeetingPointToDate,
  type MeetingPointDateSendResult,
  type MeetingPointSendResult,
} from "../services/meetingPointService";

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
