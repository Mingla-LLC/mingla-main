import { useQuery } from "@tanstack/react-query";
import { supabase } from "../services/supabase";
import { chatKeys } from "./queryKeys";
import { brandGuestParticipantsFromMembers } from "../components/chat/brandGuestParticipants";

export interface ChatParticipant {
  userId: string;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
}

interface ProfileRow {
  id: string;
  display_name: string | null;
  username: string | null;
  avatar_url: string | null;
}

const readableName = (profile: ProfileRow | undefined): string => {
  const displayName = profile?.display_name?.trim();
  if (displayName) return displayName;
  const username = profile?.username?.trim();
  if (username) return username;
  return "Unknown";
};

/**
 * #4894: a brand Guest chat reads its people from the server's member list
 * (issue_4459_list_brand_guest_members), which leaves Mingla staff out and
 * builds every name server-side (never an email or a handle). See
 * brandGuestParticipantsFromMembers. A removed guest reads nobody.
 */
export interface ConversationParticipantsOptions {
  brandGuest?: boolean;
  removed?: boolean;
  /** #4943: a group chat. Only a group's people can change while it is open. */
  group?: boolean;
}

/**
 * #4943: how often an open chat re-reads who is in it. A Guest chat once a
 * minute; a group every 30 s (a "joined"/"added" row also refetches at once,
 * see MessageInterface groupJoinKey); a 1:1 chat never, its two people are fixed.
 */
export const GROUP_PARTICIPANTS_POLL_MS = 30_000;
export const BRAND_GUEST_PARTICIPANTS_POLL_MS = 60_000;
export function participantsPollMs(chat: { brandGuest: boolean; group: boolean }): number | false {
  if (chat.brandGuest) return BRAND_GUEST_PARTICIPANTS_POLL_MS;
  return chat.group ? GROUP_PARTICIPANTS_POLL_MS : false;
}

async function fetchBrandGuestParticipants(
  conversationId: string,
  currentUserId: string | null | undefined,
): Promise<ChatParticipant[]> {
  const { data, error } = await supabase.rpc("issue_4459_list_brand_guest_members", {
    p_conversation_id: conversationId,
  });
  if (error) throw error;
  return brandGuestParticipantsFromMembers(data, currentUserId);
}

// Two-step fetch: conversation_participants.user_id FK targets auth.users(id),
// NOT public.profiles(id), so PostgREST has no relationship to walk for an
// implicit `profiles!inner(...)` join (errors with "Could not find a
// relationship between 'conversation_participants' and 'profiles' in the
// schema cache"). Manual join via .in() avoids the schema-cache miss + works
// without adding a duplicate FK migration.
export function useConversationParticipants(
  conversationId: string | null,
  currentUserId?: string | null,
  options?: ConversationParticipantsOptions,
) {
  const brandGuest = options?.brandGuest === true;
  const removed = options?.removed === true;
  const group = options?.group === true;
  return useQuery<ChatParticipant[]>({
    // #4894: the source is part of the key (invalidations by the
    // participants prefix still reach it); a Guest chat's people change
    // rarely, so it polls the member list once a minute (participantsPollMs).
    queryKey: [...chatKeys.participants(conversationId), brandGuest ? "brand_guest" : "roster"],
    enabled: !!conversationId,
    staleTime: 30_000,
    refetchInterval: participantsPollMs({ brandGuest, group }),
    queryFn: async () => {
      if (!conversationId) return [];
      if (brandGuest) {
        if (removed) return [];
        return fetchBrandGuestParticipants(conversationId, currentUserId);
      }

      const { data: rows, error: rowsError } = await supabase
        .from("conversation_participants")
        .select("user_id")
        .eq("conversation_id", conversationId);

      if (rowsError) throw rowsError;

      const userIds = (rows ?? [])
        .map((r) => r.user_id as string)
        .filter((id) => id !== currentUserId);

      if (userIds.length === 0) return [];

      const { data: profiles, error: profilesError } = await supabase
        .from("profiles")
        .select("id, display_name, username, avatar_url")
        .in("id", userIds);

      if (profilesError) throw profilesError;

      const byId = new Map<string, ProfileRow>(
        ((profiles ?? []) as ProfileRow[]).map((p) => [p.id, p]),
      );

      return userIds.map((userId) => {
        const profile = byId.get(userId);
        return {
          userId,
          displayName: readableName(profile),
          username: profile?.username ?? null,
          avatarUrl: profile?.avatar_url ?? null,
        };
      });
    },
  });
}
