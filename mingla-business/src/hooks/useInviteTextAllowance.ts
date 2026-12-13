/** #4764 — this brand's invite texts left this month (biz_offering_invite_text_allowance_v1). */
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { fetchInviteTextAllowance } from "../services/offeringInviteSendService";

export const inviteTextAllowanceKey = (brandId: string) => ["invite-text-allowance", brandId] as const;

export function useInviteTextAllowance(brandId: string | null, enabled = true) {
  // ORCH-1004: biz_offering_invite_text_allowance_v1 checks auth.uid(); wait for
  // the restored session so a cold web load reads "loading", not a refusal.
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: inviteTextAllowanceKey(brandId ?? ""),
    queryFn: () => fetchInviteTextAllowance(brandId as string),
    enabled: isAuthReady && enabled && typeof brandId === "string" && brandId.length > 0,
    staleTime: 0,
  });
}
