/**
 * #4962 — React Query hooks for the inbox-safe-campaigns reads. Constitution #4
 * (key factory: deliverabilityKeys) and #5 (server state via React Query).
 *
 * Every hook fails QUIET: a read that errors (or a server that does not have
 * the function yet) leaves `data` undefined and the surface says nothing,
 * exactly as it did before this feature. None of these ever blocks a send.
 */

import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../../context/AuthContext";
import type {
  BrandEmailHealth,
  BrandEmailListHealth,
  BrandSendingAddress,
  CampaignSendProgress,
  EmailPacingEstimate,
  PersonEmailStatus,
} from "../../services/marketing/emailDeliverabilityService";

/**
 * #4972 — the service loads on the first read, not with the screen: several screens use these
 * hooks, and a static import would put the service in the boot bundle every guest downloads.
 */
const loadService = () => import("../../services/marketing/emailDeliverabilityService");
/** Mirrors emailDeliverabilityService.PEOPLE_EMAIL_STATUS_MAX (the server's per-read cap). */
const PEOPLE_EMAIL_STATUS_MAX = 1000;
import { deliverabilityKeys } from "./deliverabilityKeys";

const HEALTH_STALE_MS = 60 * 1000;
/** The list row and report poll about once a minute while a send is going out. */
export const SEND_PROGRESS_POLL_MS = 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isId = (value: string | null | undefined): value is string =>
  typeof value === "string" && UUID_RE.test(value);

/** Warning / pause state of one brand's email campaigns (in-app only). */
export function useBrandEmailHealth(brandId: string | null | undefined): {
  data: BrandEmailHealth | undefined;
  hasResolved: boolean;
} {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady && isId(brandId);
  const query = useQuery<BrandEmailHealth>({
    queryKey: enabled ? deliverabilityKeys.brandHealth(brandId as string) : deliverabilityKeys.all,
    queryFn: async () => (await loadService()).getBrandEmailHealth(brandId as string),
    enabled,
    staleTime: HEALTH_STALE_MS,
    retry: false,
  });
  return { data: query.data, hasResolved: query.isFetched };
}

/** How far one email campaign has got. Polls while rows are still waiting. */
export function useCampaignSendProgress(campaignId: string | null | undefined): {
  data: CampaignSendProgress | null | undefined;
  hasResolved: boolean;
} {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady && isId(campaignId);
  const query = useQuery<CampaignSendProgress | null>({
    queryKey: enabled ? deliverabilityKeys.campaignProgress(campaignId as string) : deliverabilityKeys.all,
    queryFn: async () => (await loadService()).getCampaignSendProgress(campaignId as string),
    enabled,
    staleTime: 30 * 1000,
    retry: false,
    refetchInterval: (q) => {
      const data = q.state.data;
      return data !== null && data !== undefined && data.waitingPaced + data.waitingHeld > 0
        ? SEND_PROGRESS_POLL_MS
        : false;
    },
  });
  return { data: query.data, hasResolved: query.isFetched };
}

/** "Can't receive email" and "Opted out of email" counts for People. */
export function useBrandEmailListHealth(brandId: string | null | undefined): {
  data: BrandEmailListHealth | undefined;
  hasResolved: boolean;
} {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady && isId(brandId);
  const query = useQuery<BrandEmailListHealth>({
    queryKey: enabled ? deliverabilityKeys.listHealth(brandId as string) : deliverabilityKeys.all,
    queryFn: async () => (await loadService()).getBrandEmailListHealth(brandId as string),
    enabled,
    staleTime: HEALTH_STALE_MS,
    retry: false,
  });
  return { data: query.data, hasResolved: query.isFetched };
}

/** "Email bounced" / "Opted out" per person, for the people on screen (at most 1,000). */
export function useBrandPeopleEmailStatus(
  brandId: string | null | undefined,
  personIds: readonly string[],
): { data: Record<string, PersonEmailStatus> | undefined } {
  const { isAuthReady } = useAuth();
  const ids = personIds.slice(0, PEOPLE_EMAIL_STATUS_MAX);
  const idsKey = ids.join(",");
  const enabled = isAuthReady && isId(brandId) && ids.length > 0;
  const query = useQuery<Record<string, PersonEmailStatus>>({
    queryKey: enabled ? deliverabilityKeys.peopleStatus(brandId as string, idsKey) : deliverabilityKeys.all,
    queryFn: async () => (await loadService()).getBrandPeopleEmailStatus(brandId as string, ids),
    enabled,
    staleTime: HEALTH_STALE_MS,
    retry: false,
  });
  return { data: query.data };
}

/**
 * The composer's estimate is cheap and its inputs move (today's room shrinks as other sends go,
 * staff can change the allowance): re-read it on every composer mount, when the app comes back,
 * and after this long. The recipient count is part of the key, so a new count reads afresh.
 */
export const PACING_ESTIMATE_STALE_MS = 15 * 1000;

/** Will a send of this size go out gradually, and about when would it finish. */
export function useEmailPacingEstimate(
  brandId: string | null | undefined,
  recipients: number | null | undefined,
  active: boolean,
): { data: EmailPacingEstimate | undefined; refetch: () => void } {
  const { isAuthReady } = useAuth();
  const count = typeof recipients === "number" && Number.isFinite(recipients) ? Math.max(0, Math.floor(recipients)) : 0;
  const enabled = active && isAuthReady && isId(brandId) && count > 0;
  const query = useQuery<EmailPacingEstimate>({
    queryKey: enabled ? deliverabilityKeys.pacingEstimate(brandId as string, count) : deliverabilityKeys.all,
    queryFn: async () => (await loadService()).getEmailPacingEstimate(brandId as string, count),
    enabled,
    staleTime: PACING_ESTIMATE_STALE_MS,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    retry: false,
  });
  const { refetch } = query;
  const refetchIfEnabled = useCallback(() => {
    if (enabled) void refetch();
  }, [enabled, refetch]);
  return { data: query.data, refetch: refetchIfEnabled };
}

/**
 * The From address the brand's next email goes from (the composer preview).
 * Quiet on error: the preview then shows the brand name alone, as before.
 */
export function useBrandSendingAddress(brandId: string | null | undefined): {
  data: BrandSendingAddress | undefined;
} {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady && isId(brandId);
  const query = useQuery<BrandSendingAddress>({
    queryKey: enabled ? deliverabilityKeys.sendingAddress(brandId as string) : deliverabilityKeys.all,
    queryFn: async () => (await loadService()).getBrandSendingAddress(brandId as string),
    enabled,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  return { data: query.data };
}
