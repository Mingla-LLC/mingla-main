/**
 * #4736 rework 4 (P1-1) — asks the server whether the bank country can still
 * change (one owner of the rule: brand-stripe-onboard `country_change_status`).
 * Phones only; read every time the screen mounts (it follows the partner's
 * live "details submitted").
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { BankCountryChangeStatus } from "../services/brandSetupService";

// Scoped to the signed-in user (the answer depends on who asks: owner or
// not), so a sign-in as someone else never reads another person's answer.
export const bankCountryChangeKeys = {
  all: ["bank-country-change"] as const,
  user: (userId: string) => [...bankCountryChangeKeys.all, userId] as const,
  status: (userId: string, brandId: string) => [...bankCountryChangeKeys.user(userId), brandId] as const,
};

export type BankCountryChangeView = "change" | "locked" | "hidden";

/** What the country card shows for the server's answer. */
export const bankCountryChangeView = (
  answer: BankCountryChangeStatus | null | undefined,
): BankCountryChangeView => {
  if (answer === null || answer === undefined) return "hidden";
  if (answer.changeable === true || answer.changeable === null) return "change";
  return answer.reason === "forbidden" ? "hidden" : "locked";
};

export const useBankCountryChangeStatus = (
  brandId: string | null,
  enabled: boolean,
): UseQueryResult<BankCountryChangeStatus, Error> => {
  const { isAuthReady, user } = useAuth();
  const userId = user?.id ?? "";
  return useQuery({
    queryKey: bankCountryChangeKeys.status(userId, brandId ?? ""),
    queryFn: async () => {
      const { fetchBankCountryChangeStatus } = await import("../services/brandSetupService");
      return fetchBankCountryChangeStatus(brandId as string);
    },
    enabled: isAuthReady && userId.length > 0 && enabled && brandId !== null && brandId.length > 0,
    staleTime: 0,
  });
};
