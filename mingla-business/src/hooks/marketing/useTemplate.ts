/**
 * useTemplate — single template fetch by id (ORCH-0863). Used by the
 * Template detail screen (`templates/[id].tsx`) for both read-only and
 * editable modes.
 */

import { useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import type { MarketingTemplateRow } from "../../types/marketing";
import { marketingKeys } from "./marketingKeys";

// #4972 — the template service loads on first use, not with every screen that shows templates
// (a static import from several screens puts it in the boot bundle).
const loadTemplates = () => import("../../services/marketing/marketingTemplateService");
import { useAuth } from "../../context/AuthContext";

const STALE_TIME_MS = 60 * 1000;

export interface UseTemplateState {
  data: MarketingTemplateRow | null | undefined;
  isLoading: boolean;
  isError: boolean;
  /**
   * True once the query has resolved at least one fetch. `false` while
   * `enabled: false` (the `templates/new` sentinel route, or templateId
   * not yet provided). Per I-DISABLED-QUERY-IS-LOADING (ORCH-0889).
   */
  hasResolved: boolean;
  refetch: UseQueryResult<MarketingTemplateRow | null>["refetch"];
}

export function useTemplate(
  templateId: string | null | undefined,
): UseTemplateState {
  // The "new" sentinel route param (templates/new) means "no fetch" — the
  // caller renders an empty editor.
  const { isAuthReady } = useAuth();
  const enabled =
    isAuthReady &&
    typeof templateId === "string" &&
    templateId.length > 0 &&
    templateId !== "new";
  const query = useQuery<MarketingTemplateRow | null>({
    queryKey: enabled
      ? marketingKeys.templates.byId(templateId as string)
      : marketingKeys.templates.all,
    queryFn: async () => (await loadTemplates()).getTemplate(templateId as string),
    enabled,
    staleTime: STALE_TIME_MS,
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
