/**
 * #4931 — read and write `notification_channel_prefs`, the switches the sender
 * checks. No row means on.
 */

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { supabase } from "../services/supabase";

export type ChannelPrefChannel = "push" | "inapp";

export interface ChannelPrefRow {
  category_key: string;
  channel: string;
  enabled: boolean;
}

export function useNotificationChannelPrefs(userId: string | null): {
  isOn: (kinds: readonly string[], channel: ChannelPrefChannel) => boolean;
  unavailable: boolean;
  isError: boolean;
  set: (kinds: readonly string[], channels: readonly ChannelPrefChannel[], enabled: boolean) => Promise<void>;
} {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["notification-channel-prefs", userId] as const, [userId]);
  const query = useQuery<readonly ChannelPrefRow[]>({
    queryKey,
    enabled: userId !== null,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("notification_channel_prefs")
        .select("category_key, channel, enabled")
        .eq("user_id", userId as string)
        .returns<ChannelPrefRow[]>();
      if (error) throw error;
      return data ?? [];
    },
  });

  const off = useMemo(
    () => new Set((query.data ?? []).filter((row) => !row.enabled).map((row) => `${row.channel}:${row.category_key}`)),
    [query.data],
  );
  // A switch covering several kinds reads on while any of them is on.
  const isOn = useCallback(
    (kinds: readonly string[], channel: ChannelPrefChannel): boolean =>
      kinds.some((kind) => !off.has(`${channel}:${kind}`)),
    [off],
  );

  const set = useCallback(
    async (kinds: readonly string[], channels: readonly ChannelPrefChannel[], enabled: boolean): Promise<void> => {
      if (userId === null) return;
      const previous = queryClient.getQueryData<readonly ChannelPrefRow[]>(queryKey) ?? [];
      const rows = kinds.flatMap((category_key) => channels.map((channel) => ({ category_key, channel, enabled })));
      const written = new Set(rows.map((row) => `${row.channel}:${row.category_key}`));
      queryClient.setQueryData<readonly ChannelPrefRow[]>(queryKey, [
        ...previous.filter((row) => !written.has(`${row.channel}:${row.category_key}`)),
        ...rows,
      ]);
      const updated_at = new Date().toISOString();
      const { error } = await supabase
        .from("notification_channel_prefs")
        .upsert(rows.map((row) => ({ ...row, user_id: userId, updated_at })), { onConflict: "user_id,category_key,channel" });
      if (error) {
        queryClient.setQueryData(queryKey, previous);
        throw error;
      }
      void queryClient.invalidateQueries({ queryKey });
    },
    [queryClient, queryKey, userId],
  );

  return {
    isOn,
    unavailable: query.data === undefined,
    isError: query.isError,
    set,
  };
}
