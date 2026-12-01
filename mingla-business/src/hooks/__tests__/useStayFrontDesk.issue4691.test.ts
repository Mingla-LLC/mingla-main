/* eslint-disable import/first */
/**
 * #4691 — after a front-desk action the Stay screens refresh: the action's
 * day goes into the desk cache, and the room availability (stay inventory)
 * and the staff reservation lists and details are invalidated, so Rooms and
 * Requests never show a guest the desk has already checked out or no-showed.
 *
 * Fails-on-revert: dropping either invalidation in onSuccess fails the first
 * case.
 */
import { describe, expect, it, jest } from "@jest/globals";

jest.mock("../../services/supabase", () => ({ supabase: { rpc: jest.fn(), from: jest.fn() } }));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));

const setQueryData = jest.fn();
const invalidateQueries = jest.fn((..._a: unknown[]) => Promise.resolve());
let mutationOptions: Record<string, (...a: unknown[]) => unknown> = {};
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined }),
  useQueryClient: () => ({ setQueryData, invalidateQueries }),
  useMutation: (opts: Record<string, (...a: unknown[]) => unknown>) => {
    mutationOptions = opts;
    return {};
  },
}));

import { stayInventoryKeys } from "../useStayInventory";
import { stayStaffReservationKeys } from "../useStayStaffReservations";
import { useStayFrontDeskAction } from "../useStayFrontDesk";
import { venueFeatureKeys } from "../venueFeatureKeys";

const day = { venueId: "v-1", localDate: "2026-12-01" };

describe("#4691 front desk action: the Stay screens refresh", () => {
  it("writes the day and invalidates the stay inventory and the staff reservation lists", () => {
    setQueryData.mockClear();
    invalidateQueries.mockClear();
    useStayFrontDeskAction("b-1", "v-1");
    mutationOptions.onSuccess?.(day);
    expect(setQueryData).toHaveBeenCalledWith(venueFeatureKeys.frontDesk("b-1", "v-1", "today"), day);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: stayInventoryKeys.detail("v-1") });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: stayStaffReservationKeys.all });
    expect(stayStaffReservationKeys.venue("v-1").slice(0, 1)).toEqual([...stayStaffReservationKeys.all]);
  });

  it("does nothing without a brand or venue", () => {
    setQueryData.mockClear();
    invalidateQueries.mockClear();
    useStayFrontDeskAction(null, "v-1");
    mutationOptions.onSuccess?.(day);
    expect(setQueryData).not.toHaveBeenCalled();
    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
