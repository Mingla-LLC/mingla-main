/**
 * The signed-in person's Brand groups (Messages), with unread counts.
 *
 * #4943 B10: every mount (TopBar, inbox, thread, guest-chat) shares one cached
 * list and one live channel per person. Before, each mount kept its own copy
 * and re-read the whole list on every message.
 */
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { joinHostRealtime } from "../realtime/lazyRealtime";
import { listBrandGroups, type BrandGroupSummary } from "../services/brandGroupsService";

export const brandGroupKeys = {
  list: (userId: string | null) => ["brandGroups", userId] as const,
};

/** A mount reuses a list read at most this long ago; older, it reads again. */
const REUSE_MS = 10_000;
const NONE: BrandGroupSummary[] = [];

export function useBrandGroups(): {
  groups: BrandGroupSummary[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
} {
  // Wait for the restored session: an earlier read is signed out and would cache "no groups" (ORCH-1004).
  const { user, isAuthReady } = useAuth();
  const userId = user?.id ?? null;
  const enabled = isAuthReady && userId !== null;
  const queryClient = useQueryClient();
  // This mount shows "loading" until a read no older than this has finished.
  const [readSince] = useState(() => Date.now() - REUSE_MS);

  const { data, error, dataUpdatedAt, errorUpdatedAt, refetch } = useQuery({
    queryKey: brandGroupKeys.list(userId),
    enabled,
    staleTime: REUSE_MS,
    retry: false,
    queryFn: async () => {
      const result = await listBrandGroups();
      if (result.error) throw new Error(result.error);
      return result.groups;
    },
  });
  const groups = data ?? NONE;

  // A refetch replaces a read already in flight, so it always sees the caller's write.
  const refresh = useCallback(async (): Promise<void> => {
    if (enabled) await refetch();
  }, [enabled, refetch]);

  // Live only after the first read succeeds: a failed read has nothing to keep fresh.
  const live = data !== undefined;
  useEffect(() => {
    if (userId === null || !live) return;
    return joinHostRealtime((rt) => rt.subscribeSharedTables(
      `brand-groups:list:${userId}`,
      (channel, onChange) => channel
        .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, onChange)
        .on("postgres_changes", { event: "*", schema: "public", table: "brand_group_reads" }, onChange),
      () => void queryClient.invalidateQueries({ queryKey: brandGroupKeys.list(userId) }),
    ));
  }, [live, queryClient, userId]);

  return {
    groups,
    loading: userId !== null && Math.max(dataUpdatedAt, errorUpdatedAt) < readSince,
    error: error?.message ?? null,
    refresh,
  };
}
