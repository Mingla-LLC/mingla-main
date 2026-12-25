/**
 * #5023 — City report hooks. The read polls every 5 s, for at most 3 minutes, and only while the
 * server says a first scan or a date check is running.
 */
import { useRef } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  CityReportNotAllowedError,
  readCityReport,
  setCityReportItemHidden,
} from "../services/cityReportService";
import type { CityReport, CityReportRequest } from "../types/cityReport";
import { cityReportKeys } from "./cityReportKeys";

export const CITY_REPORT_STALE_MS = 5 * 60_000;
export const CITY_REPORT_POLL_MS = 5_000;
export const CITY_REPORT_POLL_LIMIT_MS = 3 * 60_000;

export const cityReportIsChecking = (report: CityReport | undefined): boolean =>
  report !== undefined &&
  (report.state === "first_scan" || report.dates.some((date) => date.coverage === "checking"));

/** The next poll, or false. Pure, so the 3-minute stop is tested. */
export const cityReportPollInterval = (
  report: CityReport | undefined,
  startedAt: number | null,
  now: number,
): number | false =>
  cityReportIsChecking(report) && (startedAt === null || now - startedAt < CITY_REPORT_POLL_LIMIT_MS)
    ? CITY_REPORT_POLL_MS
    : false;

export function useCityReport(request: CityReportRequest | null): UseQueryResult<CityReport, Error> {
  const { isAuthReady } = useAuth();
  const poll = useRef<{ hash: string; at: number } | null>(null);
  return useQuery<CityReport, Error>({
    queryKey: request === null ? cityReportKeys.idle() : cityReportKeys.read(request),
    queryFn: () => {
      if (request === null) throw new Error("City report asked without a place.");
      return readCityReport(request);
    },
    enabled: isAuthReady && request !== null,
    staleTime: CITY_REPORT_STALE_MS,
    retry: (failures, error) => !(error instanceof CityReportNotAllowedError) && failures < 2,
    refetchInterval: (query) => {
      if (!cityReportIsChecking(query.state.data)) {
        poll.current = null;
        return false;
      }
      if (poll.current === null || poll.current.hash !== query.queryHash) {
        poll.current = { hash: query.queryHash, at: Date.now() };
      }
      return cityReportPollInterval(query.state.data, poll.current.at, Date.now());
    },
  });
}

export interface CityReportHideInput {
  reportId: string;
  itemKeys: string[];
  hidden: boolean;
}

/** "Not competition for me" and "Bring back". Every report of the brand is read again afterwards. */
export function useCityReportHide(
  brandId: string | null,
): UseMutationResult<void, Error, CityReportHideInput> {
  const client = useQueryClient();
  return useMutation<void, Error, CityReportHideInput>({
    mutationFn: async ({ reportId, itemKeys, hidden }) => {
      if (brandId === null) throw new Error("City report change needs a brand.");
      await Promise.all(
        itemKeys.map((itemKey) => setCityReportItemHidden({ brandId, reportId, itemKey, hidden })),
      );
    },
    // Settled, not success: bringing back several events can stop half way.
    onSettled: async () => {
      if (brandId !== null) await client.invalidateQueries({ queryKey: cityReportKeys.brand(brandId) });
    },
  });
}
