/**
 * The signed-in person's Brand groups (Messages), with unread counts.
 *
 * #4943 B10: every mount (TopBar, inbox, thread, guest-chat) shares one cached
 * list and one live channel per person. Before, each mount kept its own copy
 * and re-read the whole list on every message.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { subscribeSharedTables } from "../realtime/sharedTableChannel";
import {
  listBrandGroups,
  setBrandGroupMuted,
  type BrandGroupSummary,
} from "../services/brandGroupsService";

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
  unreadCount: number;
  refresh: () => Promise<void>;
  setMuted: (conversationId: string, muted: boolean) => Promise<void>;
} {
  const userId = useAuth().user?.id ?? null;
  const queryClient = useQueryClient();
  // This mount shows "loading" until a read no older than this has finished.
  const [readSince] = useState(() => Date.now() - REUSE_MS);

  const { data, error, dataUpdatedAt, errorUpdatedAt, refetch } = useQuery({
    queryKey: brandGroupKeys.list(userId),
    enabled: userId !== null,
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
    if (userId !== null) await refetch();
  }, [refetch, userId]);

  // Live only after the first read succeeds: a failed read has nothing to keep fresh.
  const live = data !== undefined;
  useEffect(() => {
    if (userId === null || !live) return;
    return subscribeSharedTables(
      `brand-groups:list:${userId}`,
      (channel, onChange) => channel
        .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, onChange)
        .on("postgres_changes", { event: "*", schema: "public", table: "brand_group_reads" }, onChange),
      () => void queryClient.invalidateQueries({ queryKey: brandGroupKeys.list(userId) }),
    );
  }, [live, queryClient, userId]);

  const unreadCount = useMemo(
    () => groups.reduce((total, group) => total + group.unread_count, 0),
    [groups],
  );

  const setMuted = useCallback(async (
    conversationId: string,
    muted: boolean,
  ): Promise<void> => {
    const previous = groups.find((group) => group.conversation_id === conversationId)?.muted;
    if (previous === undefined) {
      throw new Error("This Brand group is no longer available.");
    }
    const show = (value: boolean): unknown =>
      queryClient.setQueryData<BrandGroupSummary[]>(brandGroupKeys.list(userId), (current) =>
        current?.map((group) =>
          group.conversation_id === conversationId ? { ...group, muted: value } : group
        ));
    show(muted);
    try {
      show(await setBrandGroupMuted(conversationId, muted));
    } catch (cause) {
      show(previous);
      throw cause;
    }
  }, [groups, queryClient, userId]);

  return {
    groups,
    loading: userId !== null && Math.max(dataUpdatedAt, errorUpdatedAt) < readSince,
    error: error?.message ?? null,
    unreadCount,
    refresh,
    setMuted,
  };
}
