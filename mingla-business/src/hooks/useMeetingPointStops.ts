/**
 * issue #3281 3e — the experience's "I'll send it" stops and the rule for
 * which bookings take a meeting point. Shared by the orders list and the order
 * screen's Meeting point card, so it stays tiny: the read itself loads on
 * demand (meetingPointStops.ts), and the send code lives with the card.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import type { HostSendsStop } from "../services/meetingPointStops";

export type { HostSendsStop };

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
    queryFn: async () => {
      if (eventId === null) throw new Error("eventId missing");
      return (await import("../services/meetingPointStops")).fetchHostSendsStops(eventId);
    },
  });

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
