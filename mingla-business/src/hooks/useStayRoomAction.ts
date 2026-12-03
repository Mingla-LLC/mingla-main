/**
 * #4691 — one named room's lifecycle (out of service, back in service, remove,
 * rename). A room action answers with the inventory snapshot (written straight
 * into the cache) and changes what the front desk can give, so the desk and
 * the free-room reads refetch. Loaded only by the lazily loaded room editor.
 */
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";

import {
  stayRoomAction,
  type StayRoomActionOp,
} from "../services/stayInventoryService";
import type { StayInventorySnapshot } from "../types/stayInventory";
import { stayInventoryKeys } from "./useStayInventory";

/** The front desk's cache prefix (useStayFrontDesk's keys start with it). */
const FRONT_DESK_PREFIX = ["venueFrontDesk"] as const;
/** useStayFrontDesk's free-room keys (stayFreeUnitKeys) start with it. */
const STAY_FREE_UNITS_PREFIX = ["stay-free-units"] as const;

export interface StayRoomActionInput {
  unitId: string;
  op: StayRoomActionOp;
  /** The room type's (offering's) version. */
  expectedVersion: number;
  name?: string;
}

export function useStayRoomAction(
  venueId: string | null,
): UseMutationResult<{ inventory: StayInventorySnapshot }, Error, StayRoomActionInput> {
  const queryClient = useQueryClient();
  return useMutation<{ inventory: StayInventorySnapshot }, Error, StayRoomActionInput>({
    mutationFn: (input) => {
      if (venueId === null) throw new Error("Stay venue is unavailable.");
      return stayRoomAction({ venueId, ...input });
    },
    onSuccess: ({ inventory }) => {
      if (venueId === null) return;
      queryClient.setQueryData(stayInventoryKeys.detail(venueId), inventory);
      void queryClient.invalidateQueries({ queryKey: FRONT_DESK_PREFIX });
      void queryClient.invalidateQueries({ queryKey: STAY_FREE_UNITS_PREFIX });
    },
    onError: (error) => {
      if (venueId === null) return;
      // Out of date: show what is true now.
      if (error.message.includes("stay_version_conflict")) {
        void queryClient.invalidateQueries({ queryKey: stayInventoryKeys.detail(venueId) });
      }
    },
  });
}

