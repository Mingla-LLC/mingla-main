/**
 * #3720 Slice G — what is left of Community in the Host app: the "News from
 * Mingla" email choice and support availability (#4420, #4931).
 *
 * Server state in React Query (Const #5). Key factory only; mutations
 * invalidate the matching lists / counts.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  fetchSupportIsOnline,
  getCommunityEmailPrefEnabled,
  setCommunityEmailPref,
} from "../services/communityService";

const STALE_MS = 30 * 1000;

export const communityKeys = {
  all: ["community"] as const,
  emailPref: (userId: string) => ["community", "emailPref", userId] as const,
  supportOnline: ["community", "supportOnline"] as const,
};

const DISABLED = ["community", "disabled"] as const;

export function useCommunityEmailPref(): {
  enabled: boolean;
  isLoading: boolean;
  setEnabled: (next: boolean) => Promise<void>;
  isSaving: boolean;
} {
  const { isAuthReady, user } = useAuth();
  const userId = user?.id ?? null;
  const queryEnabled = isAuthReady && userId !== null;
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: queryEnabled ? communityKeys.emailPref(userId) : DISABLED,
    enabled: queryEnabled,
    staleTime: STALE_MS,
    queryFn: getCommunityEmailPrefEnabled,
  });

  const mutation = useMutation({
    mutationFn: setCommunityEmailPref,
    onSuccess: (_void, next) => {
      if (userId !== null) {
        queryClient.setQueryData(communityKeys.emailPref(userId), next);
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

export function useSupportIsOnline(): {
  online: boolean;
  isLoading: boolean;
  refetch: () => Promise<unknown>;
} {
  const { isAuthReady, user } = useAuth();
  const enabled = isAuthReady && user !== null;

  const { data, isLoading, refetch } = useQuery({
    queryKey: communityKeys.supportOnline,
    enabled,
    staleTime: 15 * 1000,
    refetchInterval: 60 * 1000,
    queryFn: fetchSupportIsOnline,
  });

  return { online: data === true, isLoading, refetch };
}
