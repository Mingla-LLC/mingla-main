/**
 * Mute or unmute one Brand group's notifications, shown at once and put back if
 * the server refuses.
 *
 * #4943: apart from useBrandGroups because every top bar loads that hook at
 * start-up, and only the open thread can mute.
 */
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { setBrandGroupMuted, type BrandGroupSummary } from "../services/brandGroupsService";
import { brandGroupKeys } from "./useBrandGroups";

export function useBrandGroupMute(): (conversationId: string, muted: boolean) => Promise<void> {
  const userId = useAuth().user?.id ?? null;
  const queryClient = useQueryClient();

  return useCallback(async (conversationId: string, muted: boolean): Promise<void> => {
    const key = brandGroupKeys.list(userId);
    const previous = queryClient.getQueryData<BrandGroupSummary[]>(key)
      ?.find((group) => group.conversation_id === conversationId)?.muted;
    if (previous === undefined) {
      throw new Error("This Brand group is no longer available.");
    }
    const show = (value: boolean): void => {
      queryClient.setQueryData<BrandGroupSummary[]>(key, (current) =>
        current?.map((group) =>
          group.conversation_id === conversationId ? { ...group, muted: value } : group
        ));
    };
    show(muted);
    try {
      show(await setBrandGroupMuted(conversationId, muted));
    } catch (cause) {
      show(previous);
      throw cause;
    }
  }, [queryClient, userId]);
}
