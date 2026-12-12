/** #4764 — this brand's invite texts left this month (biz_offering_invite_text_allowance_v1). */
import { useQuery } from "@tanstack/react-query";

import { fetchInviteTextAllowance } from "../services/offeringInviteSendService";

export const inviteTextAllowanceKey = (brandId: string) => ["invite-text-allowance", brandId] as const;

export function useInviteTextAllowance(brandId: string | null, enabled = true) {
  return useQuery({
    queryKey: inviteTextAllowanceKey(brandId ?? ""),
    queryFn: () => fetchInviteTextAllowance(brandId as string),
    enabled: enabled && typeof brandId === "string" && brandId.length > 0,
    staleTime: 0,
  });
}
