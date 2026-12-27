import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase, trackedInvoke } from "../services/supabase";
import { getSessionUser } from "../services/sessionUser";
import { blockService } from "../services/blockService";
import { acceptFriendRequest as acceptRequest } from "../services/friendsService";
import { useAppStore } from "../store/appStore";
import { circleKeys } from "./queryKeys";
import { customHolidayKeys } from "./useCustomHolidays";
import { getDisplayName } from "../utils/getDisplayName";
import { logAppsFlyerEvent } from "../services/appsFlyerService";
import { mixpanelService } from "../services/mixpanelService";
import {
  useFriendsList,
  useFriendRequests as useFriendRequestsQuery,
  useBlockedUsers,
  friendsKeys,
} from "./useFriendsQuery";
import { settleNotificationByEntity } from "./useNotifications";
import { resolvePerson } from "../services/profileAccessService";

// Re-export types from service so existing imports work
export type { Friend, FriendRequest, BlockedUser } from "../services/friendsService";

export const useFriends = (options?: { autoFetchBlockedUsers?: boolean }) => {
  const { autoFetchBlockedUsers = true } = options || {};
  const queryClient = useQueryClient();

  // Get userId synchronously from Zustand store (set by useAuthSimple on login)
  const userId = useAppStore((s) => s.user?.id);

  // ── React Query hooks ──
  const friendsQuery = useFriendsList(userId);
  const requestsQuery = useFriendRequestsQuery(userId);
  const blockedQuery = useBlockedUsers(userId, autoFetchBlockedUsers);

  // ── Derived values (backwards-compatible) ──
  const friends = friendsQuery.data ?? [];
  const friendCount = friends.length;
  const friendRequests = requestsQuery.data ?? [];
  const blockedUsers = blockedQuery.data ?? [];
  const loading = friendsQuery.isLoading;
  const requestsLoading = requestsQuery.isLoading;
  const error = friendsQuery.error?.message ?? null;

  // ── Forced cache INVALIDATIONS (backwards-compatible names) ──
  //
  // Issue #1638 — READ THIS BEFORE CALLING ANY OF THE THREE BELOW.
  // Despite the `fetch*` / `load*` names these are NOT reads. Each one is a
  // `queryClient.invalidateQueries(...)` that marks the query invalidated and forces a
  // network round trip REGARDLESS of staleTime. The reads are the `useFriendsList` /
  // `useFriendRequests` / `useBlockedUsers` subscriptions above; simply calling
  // `useFriends()` is already enough to get the data.
  //
  // CONTRACT: call these ONLY after an action whose effect the user must see immediately
  // (accepting a request, blocking someone, pull-to-refresh, an explicit retry). NEVER
  // from a mount effect. Both #1638 mount call sites — `ProfilePage` and `ConnectionsPage`
  // — were removed because Wave 2.8 Path B unmounts a tab on every switch away, so "on
  // mount" meant "on every single tab tap", which defeated the 30s `useFriendsList`
  // staleTime and the 5-minute global default and made every Profile/Friends switch a
  // guaranteed network round trip. React Query's `refetchOnMount` + staleTime own mount
  // freshness; these functions own ACTION freshness.
  const fetchFriends = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: friendsKeys.list(userId ?? "") });
  }, [queryClient, userId]);

  const loadFriendRequests = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: friendsKeys.requests(userId ?? "") });
  }, [queryClient, userId]);

  const fetchBlockedUsers = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: friendsKeys.blocked(userId ?? "") });
  }, [queryClient, userId]);

  // ── Mutations ──

  const addFriend = useCallback(
    async (
      friendUserIdOrEmail: string,
      receiverEmail: string,
      receiverUsername?: string
    ) => {
      try {
        const {
          data: { user },
        } = await getSessionUser();
        if (!user) throw new Error("User not authenticated");

        // Get sender's profile info
        const { data: senderProfile } = await supabase
          .from("profiles")
          .select("username, display_name, first_name, last_name")
          .eq("id", user.id)
          .single();

        if (!senderProfile) throw new Error("Sender profile not found");

        const senderUsername = senderProfile.username || "user";
        const senderDisplayName = getDisplayName(senderProfile, senderUsername);

        let receiverId: string | null = null;
        let userExists = false;
        let receiverUsernameFinal = receiverUsername;

        // Issue #3969: people are found by id, email or username through the
        // server lookup, which never returns contact details.
        const identifier = friendUserIdOrEmail.match(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        )
          ? friendUserIdOrEmail
          : receiverEmail.trim().toLowerCase();

        if (identifier) {
          const person = await resolvePerson(identifier);
          if (person.user_exists && (person.is_blocked || !person.can_view)) {
            throw new Error("User not found. Please check the details and try again.");
          }
          if (person.user_exists && person.profile_id) {
            receiverId = person.profile_id;
            userExists = true;
            receiverUsernameFinal = person.username || receiverUsernameFinal;
          } else if (identifier === friendUserIdOrEmail) {
            throw new Error("User not found. Please try searching again.");
          }
        }

        let requestId: string | null = null;

        if (userExists && receiverId) {
          const { data: existingRequest } = await supabase
            .from("friend_requests")
            .select("id, status")
            .eq("sender_id", user.id)
            .eq("receiver_id", receiverId)
            .single();

          if (existingRequest) {
            if (existingRequest.status === "pending") {
              requestId = existingRequest.id;
            } else {
              const { data: updatedRequest, error: updateError } = await supabase
                .from("friend_requests")
                .update({ status: "pending", created_at: new Date().toISOString() })
                .eq("id", existingRequest.id)
                .select("id")
                .single();

              if (updateError) {
                console.error("Error updating friend request:", updateError);
                throw updateError;
              }
              requestId = updatedRequest.id;
            }
          } else {
            const { data: newRequest, error: insertError } = await supabase
              .from("friend_requests")
              .insert({
                sender_id: user.id,
                receiver_id: receiverId,
                status: "pending",
              })
              .select("id")
              .single();

            if (insertError) {
              console.error("Error creating friend request:", insertError);
              throw insertError;
            } else {
              requestId = newRequest.id;
            }
          }
        }

        // Attribution + analytics — DB write already succeeded.
        logAppsFlyerEvent('af_invite', { af_type: 'friend_request' });
        mixpanelService.trackFriendRequestSent({ recipientUsername: receiverId ?? '' });

        // Notifications are side effects — DB write already succeeded.
        try {
          const { error: notifyError } =
            await trackedInvoke("send-friend-request-email", {
              body: {
                senderId: user.id,
                receiverId: receiverId,
                receiverUsername: receiverUsernameFinal,
                senderUsername: senderUsername,
                senderDisplayName: senderDisplayName,
                requestId: requestId,
                userExists: userExists,
              },
            });

          if (notifyError) {
            console.warn("[useFriends] Notification failed (non-critical):", notifyError);
          }
        } catch (notifyErr: any) {
          console.warn("[useFriends] Notification failed (non-critical):", notifyErr);
        }

        // Invalidate friend requests cache
        if (userExists) {
          await queryClient.invalidateQueries({ queryKey: friendsKeys.requests(userId ?? "") });
        }
      } catch (error: any) {
        console.error("Error sending friend request:", error);
        throw error;
      }
    },
    [queryClient, userId]
  );

  const acceptFriendRequest = useCallback(
    async (requestId: string) => {
      try {
        await acceptRequest(requestId);

        // Invalidate pairing queries so pills and incoming requests update immediately
        await queryClient.invalidateQueries({ queryKey: ["pairings"] });

        // Invalidate all friends caches (friends list + requests)
        await queryClient.invalidateQueries({ queryKey: friendsKeys.all });
        await queryClient.invalidateQueries({ queryKey: circleKeys.all });

        // Clear the corresponding notification (fire-and-forget — DB trigger also handles this)
        if (userId) {
          settleNotificationByEntity(userId, queryClient, {
            relatedId: requestId,
            type: 'friend_request_received',
          }).catch(() => {});
        }
      } catch (error) {
        console.error("Error accepting friend request:", error);
        throw error;
      }
    },
    [queryClient, userId]
  );

  const declineFriendRequest = useCallback(
    async (requestId: string) => {
      try {
        const { error } = await supabase
          .from("friend_requests")
          .update({ status: "declined" })
          .eq("id", requestId);

        if (error) throw error;

        await queryClient.invalidateQueries({ queryKey: friendsKeys.requests(userId ?? "") });

        // Clear the corresponding notification (fire-and-forget — DB trigger also handles this)
        if (userId) {
          settleNotificationByEntity(userId, queryClient, {
            relatedId: requestId,
            type: 'friend_request_received',
          }).catch(() => {});
        }
      } catch (error) {
        console.error("Error declining friend request:", error);
        throw error;
      }
    },
    [queryClient, userId]
  );

  // #5040: the server ends the pairing (and its saved dates) with the friendship.
  const refreshEndedPairing = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["pairings"] });
    await queryClient.invalidateQueries({ queryKey: customHolidayKeys.all });
  }, [queryClient]);

  const removeFriend = useCallback(
    async (friendUserId: string) => {
      try {
        const { data, error } = await supabase.rpc('remove_friend_atomic', {
          p_friend_user_id: friendUserId,
        });

        if (error) throw error;

        const result = data as { success: boolean; error?: string };
        if (!result.success) {
          throw new Error(result.error || 'Failed to remove friend');
        }

        await queryClient.invalidateQueries({ queryKey: friendsKeys.all });
        await queryClient.invalidateQueries({ queryKey: circleKeys.all });
        await refreshEndedPairing();
      } catch (error) {
        console.error("Error removing friend:", error);
        throw error;
      }
    },
    [queryClient, refreshEndedPairing]
  );

  const blockFriend = useCallback(
    async (blockUserId: string, reason?: "harassment" | "spam" | "inappropriate" | "other") => {
      try {
        const result = await blockService.blockUser(blockUserId, reason);

        if (!result.success) {
          throw new Error(result.error || "Failed to block user");
        }

        // Invalidate all friends caches (friends list + blocked list)
        await queryClient.invalidateQueries({ queryKey: friendsKeys.all });
        await queryClient.invalidateQueries({ queryKey: circleKeys.all });
        await refreshEndedPairing();
      } catch (error) {
        console.error("Error blocking user:", error);
        throw error;
      }
    },
    [queryClient, refreshEndedPairing]
  );

  const unblockFriend = useCallback(
    async (blockedUserId: string) => {
      try {
        const result = await blockService.unblockUser(blockedUserId);

        if (!result.success) {
          throw new Error(result.error || "Failed to unblock user");
        }

        await queryClient.invalidateQueries({ queryKey: friendsKeys.blocked(userId ?? "") });
      } catch (error) {
        console.error("Error unblocking user:", error);
        throw error;
      }
    },
    [queryClient, userId]
  );

  const cancelFriendRequest = useCallback(
    async (requestId: string) => {
      try {
        const { error } = await supabase
          .from("friend_requests")
          .delete()
          .eq("id", requestId);

        if (error) throw error;

        await queryClient.invalidateQueries({ queryKey: friendsKeys.requests(userId ?? "") });
      } catch (error) {
        console.error("Error cancelling friend request:", error);
        throw error;
      }
    },
    [queryClient, userId]
  );

  return {
    friends,
    friendCount,
    friendRequests,
    blockedUsers,
    loading,
    requestsLoading,
    error,
    fetchFriends,
    fetchBlockedUsers,
    loadFriendRequests,
    addFriend,
    acceptFriendRequest,
    declineFriendRequest,
    removeFriend,
    blockFriend,
    unblockFriend,
    cancelFriendRequest,
  };
};
