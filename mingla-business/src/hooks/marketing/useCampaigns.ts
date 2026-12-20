/**
 * useCampaigns — paginated campaign list with optional status filter.
 * Constitution #4 (query key factory) + #5 (server state via React Query).
 */

import { useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { listCampaigns } from "../../services/marketing/marketingCampaignService";
import { marketingKeys } from "./marketingKeys";
import type { CampaignStatus, MarketingCampaignRow } from "../../types/marketing";
import { useAuth } from "../../context/AuthContext";

const STALE_TIME_MS = 30 * 1000;
/**
 * #4972 (E) — while any campaign is scheduled or sending, the list re-reads every 20 s, so a row
 * the send job just claimed flips from "Scheduled for …" to Sending (and a finished one to Sent)
 * without a reload. Nothing pending: no polling.
 */
export const CAMPAIGNS_LIVE_REFETCH_MS = 20 * 1000;

export function campaignsLiveRefetchInterval(rows: readonly MarketingCampaignRow[] | undefined): number | false {
  return (rows ?? []).some((row) => row.status === "scheduled" || row.status === "sending")
    ? CAMPAIGNS_LIVE_REFETCH_MS
    : false;
}

export interface UseCampaignsState {
  data: MarketingCampaignRow[] | undefined;
  isLoading: boolean;
  isError: boolean;
  /**
   * True once the query has resolved at least one fetch. `false` while
   * `enabled: false` (auth bootstrap). Per I-DISABLED-QUERY-IS-LOADING
   * (ORCH-0889).
   */
  hasResolved: boolean;
  refetch: UseQueryResult<MarketingCampaignRow[]>["refetch"];
}

export function useCampaigns(input: {
  brand_id: string | null | undefined;
  status?: CampaignStatus;
}): UseCampaignsState {
  const { isAuthReady } = useAuth();
  const enabled =
    isAuthReady &&
    typeof input.brand_id === "string" &&
    input.brand_id.length > 0;
  const query = useQuery<MarketingCampaignRow[]>({
    queryKey: enabled
      ? marketingKeys.campaigns.list(input.brand_id as string, input.status)
      : marketingKeys.campaigns.all,
    queryFn: async () =>
      listCampaigns({
        brand_id: input.brand_id as string,
        status: input.status,
      }),
    enabled,
    staleTime: STALE_TIME_MS,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    refetchInterval: (q) => campaignsLiveRefetchInterval(q.state.data),
  });

  return useMemo(
    () => ({
      data: query.data,
      isLoading: query.isLoading,
      isError: query.isError,
      hasResolved: query.isFetched,
      refetch: query.refetch,
    }),
    [query.data, query.isLoading, query.isError, query.isFetched, query.refetch],
  );
}
