/**
 * Issue #4832: a friend's profile opened from a chat returns to that chat.
 *
 * The profile is an in-tree overlay in app/index.tsx. Opening it unmounts the
 * tab tree, so ConnectionsPage comes back with no chat open. The chat names
 * itself in `returnTo` when it opens the profile; leaving the profile (on-screen
 * back or Android Back, one path) reopens it through the existing chat paths.
 */
export type FriendProfileReturnTo = {
  /** The open chat (DM or group). Reopened via the messages deep link. */
  conversationId?: string;
  /** A DM's other person, used when the chat has no conversation id yet. */
  dmUserId?: string;
};

export type FriendProfileNavOptions = {
  focus?: "paired";
  returnTo?: FriendProfileReturnTo;
};

export type FriendProfileReturnAction =
  | { kind: "conversation"; conversationId: string }
  | { kind: "dm"; userId: string }
  | null;

/** What leaving the profile should reopen; null keeps the host's own back. */
export function resolveFriendProfileReturn(
  returnTo: FriendProfileReturnTo | null | undefined,
): FriendProfileReturnAction {
  if (!returnTo) return null;
  const conversationId = returnTo.conversationId?.trim();
  if (conversationId) return { kind: "conversation", conversationId };
  const userId = returnTo.dmUserId?.trim();
  if (userId) return { kind: "dm", userId };
  return null;
}
