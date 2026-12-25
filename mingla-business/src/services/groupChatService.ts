import { supabase } from "./supabase";
import { getSessionUser } from "./sessionUser";

// #4459 — the event, trip and RSVP "Group chat" screens now run the brand's ONE
// Guest chat (linked_entity_type 'brand_guests'), shared by every guest of the
// brand. The per-listing chats are retired. Every write goes through the
// issue_4459_* RPCs: team posts are stamped as the brand, removal is sticky
// (restore lifts it), and the roster read is the server's member list.


export interface EventGroupConversation {
  id: string;
  name: string;
  /** #4459: the brand this Guest chat belongs to. */
  brand_id: string;
  /**
   * Live event title fetched at read-time. Use THIS in the header — `name` is a
   * cached snapshot from when the auto-create trigger fired, which becomes stale
   * if the planner later renames the event (e.g., "Untitled draft" → "Beach Party").
   */
  event_name: string;
  is_broadcast_only: boolean;
  is_enabled: boolean;
}

export interface EventGroupMessage {
  id: string;
  sender_id: string | null;
  content: string;
  created_at: string;
  marketing_campaign_id: string | null;
  /** 'text' | 'image' | 'video' | 'file' | 'card' per messages.message_type CHECK constraint. */
  message_type: string;
  /**
   * Attachment location. Host uploads and pre-#4114 Explorer media: a public
   * URL into the `messages` bucket. Explorer media since #4114 Wave 4: an
   * object path in the private `message-attachments` bucket (signed in
   * components/groupChat/GroupChatMessageMedia). NULL for plain text.
   */
  file_url: string | null;
  /** #4114 Wave 4: a photo or video each recipient may open once; never shown in the host panel. */
  view_once?: boolean | null;
  /** #4969: a GIF's GIPHY reference (message_type 'gif'; never a stored file). */
  gif?: unknown;
  /** #4969: a file's server check (I-4969-CHAT-FILE-CHECKED); others only ever read 'ok' or NULL. */
  file_check_status?: "pending" | "ok" | "refused" | null;
  /** #4969: a PDF's first-page preview (the photo-thumbnail sibling path). */
  thumb_path?: string | null;
  file_name: string | null;
  file_size: number | null;
  sender_display_name_snapshot: string | null;
  sender_role_snapshot: string | null;
  /** #4459: 'brand' for team posts (shown as the brand), 'guest' for guests. */
  sender_kind?: "guest" | "brand" | "system" | null;
  /** #4459: who on the team wrote a brand post (team-only read). */
  author_id?: string | null;
  author_name?: string | null;
  /**
   * #4579 — the brand post's author is a Mingla admin added to the brand.
   * #4894: the server then returns no author id and no name; the post reads
   * "As {brand}" only.
   */
  author_is_mingla_team?: boolean;
  reply_to_id: string | null;
  related_message_ids: string[];
  /** #4931 D8: members named with @ in this message. */
  mentions?: Array<{ userId?: string; name?: string }> | null;
}

export interface EventGroupParticipant {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
  joined_at: string;
  /** #4459: a brand team member (never removable from the Guest chat). */
  is_team: boolean;
  /** #4459: the guest chose "Show me as going" on a booking with the brand. */
  shown_as_going: boolean;
}

export async function getEventGroupChat(eventId: string): Promise<{
  conversation: EventGroupConversation | null;
  error: string | null;
}> {
  // #4459: the listing's brand, then that brand's Guest chat (the team is a
  // member through the team mirror, so RLS lets it read the row).
  // orch-strict-grep-allow events-type-filter — #4459 every listing type (event, trip, experience, RSVP) opens its brand's Guest chat
  const { data: event, error: eventError } = await supabase
    .from("events")
    .select("brand_id")
    .eq("id", eventId)
    .maybeSingle();
  if (eventError) return { conversation: null, error: eventError.message };
  const brandId = (event as { brand_id?: string | null } | null)?.brand_id ?? null;
  if (brandId === null) return { conversation: null, error: null };
  return getBrandGuestChat(brandId);
}

/** #4459: a brand's Guest chat by brand id. */
export async function getBrandGuestChat(brandId: string): Promise<{
  conversation: EventGroupConversation | null;
  error: string | null;
}> {
  const { data, error } = await supabase
    .from("conversations")
    .select("id, name, brand_id, is_broadcast_only, is_enabled, brands!brand_id(name)")
    .eq("brand_id", brandId)
    .eq("linked_entity_type", "brand_guests")
    .maybeSingle();
  if (error) return { conversation: null, error: error.message };
  if (data === null) return { conversation: null, error: null };
  const brandName =
    (data as { brands?: { name?: string | null } | null }).brands?.name?.trim() ||
    data.name?.trim() ||
    "Your brand";
  return {
    conversation: {
      id: data.id,
      name: brandName,
      brand_id: (data as { brand_id: string }).brand_id,
      event_name: `${brandName} Guests`,
      is_broadcast_only: Boolean(data.is_broadcast_only),
      is_enabled: Boolean(data.is_enabled),
    },
    error: null,
  };
}

export interface GuestChatSendOptions {
  /** #4931 D8: the message this one quotes (same chat). */
  replyToId?: string | null;
  /** #4931 D8: members named with @ (the server keeps current members only). */
  mentions?: Array<{ userId: string; name: string }>;
}

export async function postPlannerMessage(
  conversationId: string,
  content: string,
  options: GuestChatSendOptions = {},
): Promise<{ messageId: string | null; error: string | null }> {
  const { data: auth } = await getSessionUser();
  const userId = auth.user?.id ?? null;
  if (userId === null) return { messageId: null, error: "Not signed in" };

  // #4459: Guest chats are text only in v1 (photos follow on #4456's storage rule).

  const trimmed = content.trim();
  if (trimmed.length === 0) return { messageId: null, error: "Message is empty." };

  const { data, error } = await supabase.rpc("issue_4459_send_brand_guest_message", {
    p_conversation_id: conversationId,
    p_content: trimmed,
    p_reply_to_id: options.replyToId ?? null,
    p_mentions: (options.mentions ?? []).slice(0, 10).map((m) => ({ userId: m.userId, name: m.name })),
  });
  if (error) return { messageId: null, error: brandGuestErrorCopy(error) };
  const messageId = (data as { id?: string } | null)?.id ?? null;
  if (messageId === null) return { messageId: null, error: "Message failed. Try again." };

  // The server decides who is pushed (every unmuted guest for a brand post);
  // the app only names the message.
  supabase.functions
    .invoke("notify-message", {
      body: { type: "message", senderId: userId, conversationId, messageId },
    })
    .catch((err: unknown) => console.warn("[groupChatService] guest chat notify failed", err));
  return { messageId, error: null };
}

/** #4459: plain words for a refused Guest chat write. */
export function brandGuestErrorCopy(error: { code?: string | null; message?: string | null; details?: string | null }): string {
  const message = error.message ?? "";
  if (message.includes("chat_disabled")) return "This Guest chat is switched off.";
  if (error.code === "22023" && error.details === "user") return "That person is on your team, so they stay in the chat.";
  if (error.code === "22023") return "Messages need 1 to 4000 characters.";
  if (error.code === "42501") return "Only your brand team can do that.";
  return "Something went wrong. Try again.";
}

export async function listMessages(
  conversationId: string,
  limit = 80,
): Promise<{ messages: EventGroupMessage[]; error: string | null }> {
  const { data, error } = await supabase
    .from("messages")
    .select(
      // #4969: gif, file_check_status and thumb_path (20290310044969 / 20290310054969).
      "id, sender_id, content, created_at, marketing_campaign_id, message_type, file_url, file_name, file_size, sender_display_name_snapshot, sender_role_snapshot, sender_kind, reply_to_id, related_message_ids, view_once, mentions, gif, file_check_status, thumb_path",
    )
    .eq("conversation_id", conversationId)
    .is("deleted_at", null)
    // #4420 P2-2: the NEWEST `limit` messages (newest first, then reversed
    // below). Ascending + limit returned the OLDEST 80, so a busy room never
    // showed its latest messages.
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (error) return { messages: [], error: error.message };
  // Oldest first, as every caller expects (the panel appends new ones last).
  const messages = ((data ?? []) as EventGroupMessage[]).slice().reverse();
  // #4459: a brand post stores no sender (guests never see which team member
  // wrote it); the team reads the author from brand_guest_post_authors.
  const brandIds = messages.filter((m) => m.sender_kind === "brand").map((m) => m.id);
  if (brandIds.length === 0) return { messages, error: null };
  // #4579: names come from the server (issue_4579_brand_guest_post_authors);
  // the client never reads profiles for this. #4894: a post by Mingla staff
  // comes back with no author id and no name (is_mingla_team true), and reads
  // "As {brand}" only.
  const { data: authors, error: authorsError } = await supabase.rpc("issue_4579_brand_guest_post_authors", {
    p_conversation_id: conversationId,
    p_message_ids: brandIds,
  });
  if (authorsError) return { messages, error: null };
  const byMessage = new Map(
    ((authors ?? []) as Array<{ message_id: string; author_id: string | null; author_name: string | null; is_mingla_team?: boolean | null }>)
      .filter((a) => Boolean(a.author_id) || a.is_mingla_team === true)
      .map((a) => [a.message_id, a]),
  );
  return {
    messages: messages.map((m) => {
      const author = byMessage.get(m.id);
      if (!author) return m;
      if (author.is_mingla_team === true) {
        return { ...m, author_id: null, author_name: null, author_is_mingla_team: true };
      }
      return { ...m, author_id: author.author_id, author_name: author.author_name ?? "A teammate", author_is_mingla_team: false };
    }),
    error: null,
  };
}

export async function listParticipants(
  conversationId: string,
): Promise<{ participants: EventGroupParticipant[]; error: string | null }> {
  // #4459: the team reads the whole roster through the server's member list.
  const { data, error } = await supabase.rpc("issue_4459_list_brand_guest_members", {
    p_conversation_id: conversationId,
  });
  if (error) return { participants: [], error: brandGuestErrorCopy(error) };
  const members = Array.isArray((data as { members?: unknown } | null)?.members)
    ? ((data as { members: Array<Record<string, unknown>> }).members)
    : [];
  return {
    participants: members.map((member) => ({
      user_id: String(member.userId ?? ""),
      display_name: typeof member.displayName === "string" && member.displayName ? member.displayName : "Guest",
      avatar_url: typeof member.avatarUrl === "string" ? member.avatarUrl : null,
      joined_at: typeof member.joinedAt === "string" ? member.joinedAt : new Date(0).toISOString(),
      is_team: member.isTeam === true,
      shown_as_going: member.shownAsGoing === true,
    })),
    error: null,
  };
}

/**
 * #4420: the team member has seen the Guests side up to now. Moves only the
 * caller's own read marker (conversation_participants.last_read_at, the
 * "update their own participation" policy); the guests unread count
 * (issue_4420_brand_guest_activity) counts guest messages after it.
 */
export async function markBrandGuestChatRead(
  conversationId: string,
): Promise<{ error: string | null }> {
  const { data: auth } = await getSessionUser();
  const userId = auth.user?.id ?? null;
  if (userId === null) return { error: "Not signed in" };
  const { data, error } = await supabase
    .from("conversation_participants")
    .update({ last_read_at: new Date().toISOString() })
    .eq("conversation_id", conversationId)
    .eq("user_id", userId)
    .select("id");
  if (error) return { error: error.message };
  // 0 rows means the marker did not move (not a participant, or RLS refused):
  // say so, never a silent success.
  if (!data || data.length === 0) return { error: "Could not mark this chat read" };
  return { error: null };
}

/**
 * #4931 N1: whether the signed-in team member muted this Guest chat (their own
 * conversation_participants row, the same flag Explorer writes). Throws on a
 * failed read so the switch shows an error, never a made-up "on".
 */
export async function fetchMyGuestChatMuted(conversationId: string): Promise<boolean> {
  const { data: auth } = await getSessionUser();
  const userId = auth.user?.id ?? null;
  if (userId === null) throw new Error("Not signed in");
  const { data, error } = await supabase
    .from("conversation_participants")
    .select("notifications_muted")
    .eq("conversation_id", conversationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("You are not in this chat");
  return data.notifications_muted === true;
}

/**
 * #4931 N1: mute or unmute this Guest chat for the signed-in team member only.
 * A tag or a reply to their own post still notifies them (O1, server side).
 */
export async function setMyGuestChatMuted(
  conversationId: string,
  muted: boolean,
): Promise<{ error: string | null }> {
  const { data: auth } = await getSessionUser();
  const userId = auth.user?.id ?? null;
  if (userId === null) return { error: "Not signed in" };
  const { data, error } = await supabase
    .from("conversation_participants")
    .update({ notifications_muted: muted })
    .eq("conversation_id", conversationId)
    .eq("user_id", userId)
    .select("id");
  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: "Could not change notifications for this chat" };
  return { error: null };
}

export async function setBroadcastOnly(
  conversationId: string,
  isBroadcastOnly: boolean,
): Promise<{ error: string | null }> {
  // #4459: announcements only, team only (the RPC refuses anyone else).
  const { error } = await supabase.rpc("issue_4459_set_brand_guest_announcements_only", {
    p_conversation_id: conversationId,
    p_value: isBroadcastOnly,
  });
  return { error: error ? brandGuestErrorCopy(error) : null };
}

export async function removeParticipant(
  conversationId: string,
  userId: string,
): Promise<{ error: string | null }> {
  // #4459: sticky — new bookings never add them back; restoreParticipant lifts it.
  const { error } = await supabase.rpc("issue_4459_remove_brand_guest", {
    p_conversation_id: conversationId,
    p_user_id: userId,
  });
  return { error: error ? brandGuestErrorCopy(error) : null };
}

export async function restoreParticipant(
  conversationId: string,
  userId: string,
): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc("issue_4459_restore_brand_guest", {
    p_conversation_id: conversationId,
    p_user_id: userId,
  });
  return { error: error ? brandGuestErrorCopy(error) : null };
}

export async function deleteMessage(
  messageId: string,
): Promise<{ error: string | null }> {
  // #4459: the #4456 unsend path; guests see "Message removed by <Brand>".
  const { error } = await supabase.rpc("unsend_messages", { p_message_ids: [messageId] });
  return { error: error ? brandGuestErrorCopy(error) : null };
}

// ── #4931 D8 / G2: reactions and Seen by in the Guest chat ──────────────────

export interface GuestChatReaction {
  emoji: string;
  count: number;
  /** The brand has reacted with this emoji (a team member's tap toggles it). */
  brand: boolean;
}

/**
 * Reactions on a page of Guest chat messages: guests' own rows
 * (direct_message_reactions) plus the brand's (brand_guest_brand_reactions,
 * which names no person). Throws on a read failure; the caller shows the
 * messages without pills and logs.
 */
export async function listGuestChatReactions(messageIds: string[]): Promise<Map<string, GuestChatReaction[]>> {
  const byMessage = new Map<string, GuestChatReaction[]>();
  if (messageIds.length === 0) return byMessage;
  const [guests, brand] = await Promise.all([
    supabase.from("direct_message_reactions").select("message_id, emoji").in("message_id", messageIds),
    supabase.from("brand_guest_brand_reactions").select("message_id, emoji").in("message_id", messageIds),
  ]);
  if (guests.error) throw new Error(guests.error.message);
  if (brand.error) throw new Error(brand.error.message);
  const add = (messageId: string, emoji: string, isBrand: boolean): void => {
    const list = byMessage.get(messageId) ?? [];
    const found = list.find((r) => r.emoji === emoji);
    if (found) {
      found.count += 1;
      found.brand = found.brand || isBrand;
    } else {
      list.push({ emoji, count: 1, brand: isBrand });
    }
    byMessage.set(messageId, list);
  };
  for (const row of (guests.data ?? []) as Array<{ message_id: string; emoji: string }>) add(row.message_id, row.emoji, false);
  for (const row of (brand.data ?? []) as Array<{ message_id: string; emoji: string }>) add(row.message_id, row.emoji, true);
  return byMessage;
}

/** G2: the team reacts as the brand (toggle). Never writes a reaction under a person. */
export async function toggleBrandGuestReaction(messageId: string, emoji: string): Promise<{ reacted: boolean | null; error: string | null }> {
  const { data, error } = await supabase.rpc("issue_4931_toggle_brand_guest_reaction", {
    p_message_id: messageId,
    p_emoji: emoji,
  });
  if (error) return { reacted: null, error: brandGuestErrorCopy(error) };
  return { reacted: (data as { reacted?: boolean } | null)?.reacted === true, error: null };
}

/**
 * "Seen by n": guests (not the team) who marked a brand post read. Returns
 * null when the reads cannot be loaded, so nothing is shown rather than a
 * wrong number.
 */
export async function countGuestReaders(messageId: string, teamUserIds: ReadonlySet<string>): Promise<number | null> {
  const { data, error } = await supabase.from("message_reads").select("user_id").eq("message_id", messageId);
  if (error) {
    console.warn("[groupChatService] Seen by read failed", error);
    return null;
  }
  return ((data ?? []) as Array<{ user_id: string }>).filter((r) => !teamUserIds.has(r.user_id)).length;
}
