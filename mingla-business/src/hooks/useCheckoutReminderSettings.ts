/**
 * #4928 S2 — the host's Checkout reminders settings (event, or the brand default new events follow).
 * Reads and writes go through `biz_checkout_reminder_settings_get/_set`; the server enforces the
 * roles, the allowed timings and that a code is this brand's own live code for the event.
 * The service loads on intent (the same chunk as every other host unfinished-checkout read).
 * The settings screen's own hook file; the entry row reads through useCheckoutRemindersRow.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type {
  CheckoutReminderSettings,
  SetReminderSettingsInput,
} from "../services/unfinishedHostService";
import { checkoutReminderKeys, fetchCheckoutReminderSettings, loadUnfinishedHostService } from "./unfinishedCheckoutKeys";

export { checkoutReminderKeys };

export const useCheckoutReminderSettings = (brandId: string | null, eventId: string | null) => {
  // ORCH-1004: biz_checkout_reminder_settings_get checks auth.uid(); wait for the restored session
  // so a cold web load reads "loading", not a refusal.
  const { isAuthReady } = useAuth();
  return useQuery<CheckoutReminderSettings>({
    queryKey: checkoutReminderKeys.settings(brandId ?? "", eventId),
    queryFn: () => fetchCheckoutReminderSettings(brandId as string, eventId),
    enabled: isAuthReady && brandId !== null && brandId.length > 0,
    staleTime: 60_000,
  });
};

/** Saves; on success the answer (the stored settings) replaces the cached read. */
export const useSaveCheckoutReminderSettings = (
  onError: (error: Error) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation<CheckoutReminderSettings, Error, SetReminderSettingsInput>({
    mutationFn: async (input) => (await loadUnfinishedHostService()).setReminderSettings(input),
    onSuccess: (stored, input) => {
      queryClient.setQueryData(checkoutReminderKeys.settings(input.brandId, input.eventId), stored);
    },
    onError,
  });
};
