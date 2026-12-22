/**
 * useStarterTemplates — read-only list of the 5 Mingla starter-pack
 * email templates (ORCH-0863). 5-min stale because starter templates are
 * seeded by migration and never change at runtime.
 */

import { useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import type { MarketingTemplateRow } from "../../types/marketing";
import { marketingKeys } from "./marketingKeys";

// #4972 — the template service loads on first use, not with every screen that shows templates
// (a static import from several screens puts it in the boot bundle).
const loadTemplates = () => import("../../services/marketing/marketingTemplateService");
import { useAuth } from "../../context/AuthContext";

const STALE_TIME_MS = 5 * 60 * 1000;

export interface UseStarterTemplatesState {
  data: MarketingTemplateRow[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: UseQueryResult<MarketingTemplateRow[]>["refetch"];
}

export function useStarterTemplates(): UseStarterTemplatesState {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady;
  const query = useQuery<MarketingTemplateRow[]>({
    queryKey: enabled
      ? marketingKeys.templates.starter
      : marketingKeys.templates.all,
    queryFn: async () => (await loadTemplates()).listStarterTemplates(),
    enabled,
    staleTime: STALE_TIME_MS,
  });
  return useMemo(
    () => ({
      data: query.data,
      isLoading: query.isLoading,
      isError: query.isError,
      refetch: query.refetch,
    }),
    [query.data, query.isLoading, query.isError, query.refetch],
  );
}
