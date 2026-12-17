/**
 * #4928 S2 — the host's Checkout reminders settings (event, or the brand default new events follow).
 * Reads and writes go through `biz_checkout_reminder_settings_get/_set`; the server enforces the
 * roles, the allowed timings and that a code is this brand's own live code for the event.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  getReminderSettings,
  setReminderSettings,
  type CheckoutReminderSettings,
  type SetReminderSettingsInput,
} from "../services/unfinishedCheckoutService";

export const checkoutReminderKeys = {
  all: ["checkoutReminders"] as const,
  settings: (brandId: string, eventId: string | null) =>
    [...checkoutReminderKeys.all, "settings", brandId, eventId ?? "brand"] as const,
};

export const useCheckoutReminderSettings = (brandId: string | null, eventId: string | null) => {
  // ORCH-1004: biz_checkout_reminder_settings_get checks auth.uid(); wait for the restored session
  // so a cold web load reads "loading", not a refusal.
  const { isAuthReady } = useAuth();
  return useQuery<CheckoutReminderSettings>({
    queryKey: checkoutReminderKeys.settings(brandId ?? "", eventId),
    queryFn: () => getReminderSettings(brandId as string, eventId),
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
    mutationFn: setReminderSettings,
    onSuccess: (stored, input) => {
      queryClient.setQueryData(checkoutReminderKeys.settings(input.brandId, input.eventId), stored);
    },
    onError,
  });
};
