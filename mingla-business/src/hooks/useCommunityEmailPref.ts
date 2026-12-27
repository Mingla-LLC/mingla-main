/**
 * #3720 Slice G, #4931 — the "News from Mingla" email choice in Notification
 * settings. Apart from useCommunity, which Help & Support loads.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  getCommunityEmailPrefEnabled,
  setCommunityEmailPref,
} from "../services/communityEmailPrefService";

const STALE_MS = 30 * 1000;

const emailPrefKey = (userId: string) => ["community", "emailPref", userId] as const;

const DISABLED = ["community", "disabled"] as const;

export function useCommunityEmailPref(): {
  enabled: boolean;
  isLoading: boolean;
  setEnabled: (next: boolean) => Promise<void>;
  isSaving: boolean;
} {
  const { isAuthReady, user } = useAuth();
  const userId = user?.id ?? null;
  const enabled = isAuthReady && userId !== null;
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: enabled ? emailPrefKey(userId) : DISABLED,
    enabled,
    staleTime: STALE_MS,
    queryFn: getCommunityEmailPrefEnabled,
  });

  const mutation = useMutation({
    mutationFn: setCommunityEmailPref,
    onSuccess: (_void, next) => {
      if (userId !== null) {
        queryClient.setQueryData(emailPrefKey(userId), next);
      }
    },
  });

  return {
    enabled: data ?? true,
    isLoading,
    setEnabled: async (next: boolean): Promise<void> => {
      await mutation.mutateAsync(next);
    },
    isSaving: mutation.isPending,
  };
}
