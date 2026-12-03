/**
 * #4736 rework 4 (P1-1) — asks the server whether the bank country can still
 * change (one owner of the rule: brand-stripe-onboard `country_change_status`).
 * Phones only; read every time the screen mounts (it follows the partner's
 * live "details submitted").
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { BankCountryChangeStatus } from "../services/brandSetupService";

export const bankCountryChangeKeys = {
  all: ["bank-country-change"] as const,
  status: (brandId: string) => [...bankCountryChangeKeys.all, brandId] as const,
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
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: bankCountryChangeKeys.status(brandId ?? ""),
    queryFn: async () => {
      const { fetchBankCountryChangeStatus } = await import("../services/brandSetupService");
      return fetchBankCountryChangeStatus(brandId as string);
    },
    enabled: isAuthReady && enabled && brandId !== null && brandId.length > 0,
    staleTime: 0,
  });
};
