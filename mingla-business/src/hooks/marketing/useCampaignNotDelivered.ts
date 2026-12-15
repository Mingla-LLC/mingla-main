/**
 * useCampaignNotDelivered — #4892: who one sent method did not reach, for the
 * campaign report's "Didn't get it" list (SMS, email and push alike).
 *
 * Read only once the method has started sending; disabled otherwise. Under
 * campaigns.all, so every invalidation of campaigns refreshes it.
 */

import { useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../../context/AuthContext";
import {
  getCampaignNotDelivered,
  type NotDeliveredRow,
} from "../../services/marketing/marketingReportService";
import { marketingKeys } from "./marketingKeys";

const STALE_TIME_MS = 30 * 1000;

export interface UseCampaignNotDeliveredState {
  data: NotDeliveredRow[] | undefined;
  isError: boolean;
  /** False while disabled or on the first fetch (I-DISABLED-QUERY-IS-LOADING). */
  hasResolved: boolean;
  refetch: UseQueryResult<NotDeliveredRow[]>["refetch"];
}

export function useCampaignNotDelivered(
  campaignId: string | null,
): UseCampaignNotDeliveredState {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady && campaignId !== null;
  const query = useQuery<NotDeliveredRow[]>({
    queryKey: enabled
      ? marketingKeys.campaigns.notDelivered(campaignId as string)
      : marketingKeys.campaigns.all,
    queryFn: () => getCampaignNotDelivered(campaignId as string),
    enabled,
    staleTime: STALE_TIME_MS,
  });
  return useMemo(
    () => ({
      data: query.data,
      isError: query.isError,
      hasResolved: query.isFetched,
      refetch: query.refetch,
    }),
    [query.data, query.isError, query.isFetched, query.refetch],
  );
}
