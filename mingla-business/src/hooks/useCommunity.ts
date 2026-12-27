/**
 * #3720 Slice G, #4931 — what is left of Community in the Host app: whether
 * anyone from Mingla support is there (#4420). The "News from Mingla" email
 * choice is in useCommunityEmailPref: Notification settings loads that one, and a
 * file both screens load would sit in the web boot chunk.
 */

import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { fetchSupportIsOnline } from "../services/communityService";

export function useSupportIsOnline(): {
  online: boolean;
  isLoading: boolean;
  refetch: () => Promise<unknown>;
} {
  const { isAuthReady, user } = useAuth();
  const enabled = isAuthReady && user !== null;

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["community", "supportOnline"],
    enabled,
    staleTime: 15 * 1000,
    refetchInterval: 60 * 1000,
    queryFn: fetchSupportIsOnline,
  });

  return { online: data === true, isLoading, refetch };
}
