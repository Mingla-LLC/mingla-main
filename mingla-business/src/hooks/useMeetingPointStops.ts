/**
 * issue #3281 3e — the experience's "I'll send it" stops and the rule for
 * which bookings take a meeting point. Shared by the orders list and the order
 * screen's Meeting point card, so it stays tiny: the read itself loads on
 * demand (meetingPointStops.ts), and the send code lives with the card.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { HostSendsStop } from "../services/meetingPointStops";

export type { HostSendsStop };

export const meetingPointKeys = {
  all: ["meeting-point"] as const,
  hostSendsStops: (
    eventId: string,
    userId: string,
  ): readonly ["meeting-point", "host-sends-stops", string, string] =>
    [...meetingPointKeys.all, "host-sends-stops", eventId, userId] as const,
};

const DISABLED_KEY = ["meeting-point-disabled"] as const;

/**
 * The experience's "I'll send it" stops; disabled for anything else.
 *
 * ORCH-1004 — experience_stops is read through the brand team's row policy
 * (auth.uid()), so before the session is ready RLS would answer an empty list
 * as a success and hide every "Needs meeting point" pill. The query waits for
 * isAuthReady (a not-ready query reads as loading) and is keyed by the signed-in
 * user, so one account's answer is never shown to another. A failed read throws
 * (status "error"): callers show a retry, never "no meeting point needed".
 */
export const useHostSendsStops = (
  eventId: string | null,
  isExperience: boolean,
): UseQueryResult<HostSendsStop[]> => {
  const { user, isAuthReady } = useAuth();
  const userId = user?.id ?? null;
  const enabled = isAuthReady && userId !== null && eventId !== null && isExperience;
  return useQuery<HostSendsStop[]>({
    queryKey:
      enabled && eventId !== null && userId !== null
        ? meetingPointKeys.hostSendsStops(eventId, userId)
        : DISABLED_KEY,
    enabled,
    staleTime: 60 * 1000,
    queryFn: async () => {
      if (eventId === null) throw new Error("eventId missing");
      return (await import("../services/meetingPointStops")).fetchHostSendsStops(eventId);
    },
  });
};

/**
 * The order takes a meeting point: its experience has an "I'll send it" stop
 * and the booking is live (paid or partly refunded, not cancelled). Same rule
 * as the server's send check and reminder sweep.
 */
export const orderTakesMeetingPoint = (
  order: { status: string; cancelledAt: string | null },
  hostSendsStopCount: number,
): boolean =>
  hostSendsStopCount > 0 &&
  (order.status === "paid" || order.status === "refunded_partial") &&
  order.cancelledAt === null;

/** "Needs meeting point" pill: takes one, and none has been sent yet. */
export const orderNeedsMeetingPoint = (
  order: { status: string; cancelledAt: string | null; meetingPoint?: unknown },
  hostSendsStopCount: number,
): boolean =>
  orderTakesMeetingPoint(order, hostSendsStopCount) &&
  (order.meetingPoint === null || order.meetingPoint === undefined);
