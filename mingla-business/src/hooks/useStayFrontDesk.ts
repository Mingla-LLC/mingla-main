/**
 * #4691 — the hotel front desk: the day (Today, Check-in and the Overview
 * tiles read the same query) and one action at a time. An action answers with
 * the refreshed day, written straight into the cache; a refusal refetches the
 * day so the screen shows what is true now. `localDate` null = the venue's own
 * today (its timezone decides, not the phone's).
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  fetchFrontDeskDay,
  frontDeskErrorRefetches,
  runFrontDeskAction,
  toStayFrontDeskError,
  type FrontDeskActionInput,
  type StayFrontDeskDay,
  type StayFrontDeskError,
} from "../services/stayFrontDeskService";
import { stayInventoryKeys } from "./useStayInventory";
import { stayStaffReservationKeys } from "./useStayStaffReservations";

/**
 * #4691 — the front desk's query keys live with its (lazily loaded) hook, not
 * in `venueFeatureKeys`, which the boot chunk carries.
 */
export const stayFrontDeskKeys = {
  all: (brandId: string, venueId: string): readonly string[] =>
    ["venueFrontDesk", brandId, venueId] as const,
  day: (brandId: string, venueId: string, localDate: string): readonly string[] =>
    ["venueFrontDesk", brandId, venueId, localDate] as const,
};

export function useStayFrontDesk(
  brandId: string | null,
  venueId: string | null,
  localDate: string | null = null,
  options: { enabled?: boolean; live?: boolean } = {},
): UseQueryResult<StayFrontDeskDay, StayFrontDeskError> {
  const { isAuthReady } = useAuth();
  const enabled =
    isAuthReady &&
    options.enabled !== false &&
    brandId !== null &&
    brandId.length > 0 &&
    venueId !== null &&
    venueId.length > 0;
  return useQuery<StayFrontDeskDay, StayFrontDeskError>({
    queryKey: enabled
      ? stayFrontDeskKeys.day(brandId as string, venueId as string, localDate ?? "today")
      : (["venueFrontDesk", "disabled"] as const),
    enabled,
    staleTime: 15_000,
    // Guests arrive and leave all day: keep the desk current (as the venue day).
    refetchInterval: options.live === true ? 30_000 : false,
    refetchOnWindowFocus: true,
    // A forbidden desk stays forbidden: do not retry it.
    retry: (count, error) => error.code !== "front_desk_forbidden" && count < 2,
    queryFn: async () => {
      try {
        return await fetchFrontDeskDay(venueId as string, localDate);
      } catch (e) {
        throw toStayFrontDeskError(e);
      }
    },
  });
}

export function useStayFrontDeskAction(
  brandId: string | null,
  venueId: string | null,
): UseMutationResult<StayFrontDeskDay, StayFrontDeskError, FrontDeskActionInput> {
  const queryClient = useQueryClient();
  return useMutation<StayFrontDeskDay, StayFrontDeskError, FrontDeskActionInput>({
    mutationFn: async (input) => {
      try {
        return await runFrontDeskAction(input);
      } catch (e) {
        throw toStayFrontDeskError(e);
      }
    },
    onSuccess: (day) => {
      if (brandId === null || venueId === null) return;
      // The action answers with today's desk.
      queryClient.setQueryData(stayFrontDeskKeys.day(brandId, venueId, "today"), day);
      queryClient.setQueryData(stayFrontDeskKeys.day(brandId, venueId, day.localDate), day);
      // A check-out, no-show or room move changes what the Stay screens show:
      // the rooms' availability and the staff reservation lists and details.
      void queryClient.invalidateQueries({ queryKey: stayInventoryKeys.detail(venueId) });
      void queryClient.invalidateQueries({ queryKey: stayStaffReservationKeys.all });
    },
    onError: (error) => {
      if (brandId === null || venueId === null) return;
      if (frontDeskErrorRefetches(error.code)) {
        void queryClient.invalidateQueries({ queryKey: stayFrontDeskKeys.all(brandId, venueId) });
      }
    },
  });
}
