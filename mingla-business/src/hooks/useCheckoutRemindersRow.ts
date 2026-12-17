/**
 * #4928 S2 — the Checkout reminders entry row's read (its subtitle). The row's own hook file, so
 * the row and the settings screen (useCheckoutReminderSettings) share only the keys file.
 */
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { CheckoutReminderSettings } from "../services/unfinishedHostService";
import { checkoutReminderKeys, fetchCheckoutReminderSettings } from "./unfinishedCheckoutKeys";

export const useCheckoutRemindersRow = (brandId: string | null, eventId: string | null) => {
  // ORCH-1004: biz_checkout_reminder_settings_get checks auth.uid(); wait for the restored session.
  const { isAuthReady } = useAuth();
  return useQuery<CheckoutReminderSettings>({
    queryKey: checkoutReminderKeys.settings(brandId ?? "", eventId),
    queryFn: () => fetchCheckoutReminderSettings(brandId as string, eventId),
    enabled: isAuthReady && brandId !== null && brandId.length > 0,
    staleTime: 60_000,
  });
};
