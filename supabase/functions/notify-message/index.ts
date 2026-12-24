import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  BRAND_GUESTS_PUSH_CHUNK,
  brandChatSenderName,
  brandGuestsIdempotencyKey,
  brandGuestsGuestRecipients,
  brandGuestsPushCopy,
  brandGuestsTeamRecipients,
  brandGuestsTeamSpellItem,
  CHECKED_FILE_BROADCAST_EVENT,
  checkedFileBroadcastPayload,
  checkedFilePlan,
  type CheckedFileRow,
  chunked,
  groupRecipients,
  hasMuted,
  messagePushData,
  pushMessageId,
  resolveReplyAuthor,
  storedMentionUserIds,
  unifiedMessageIdempotencyKey,
  unifiedMessageTitle,
  unsentBeforePush,
} from "./messageKeys.ts";
import { HOST_SPELL_COOLDOWN } from "../_shared/hostSpellNotify.ts";
import { constantTimeEqualSecret } from "../_shared/contentShareProxyAuth.ts";

// Loose type alias for the Supabase admin client passed into helper functions. The strict
// generic-defaulted SupabaseClient<unknown, never, ...> from ReturnType<typeof createClient>
// narrows query results to `never`, which breaks property access on Postgrest responses
// when no Database type is generated. Edge functions in this codebase do not maintain
// generated Database types (vs the mobile app which uses the strict client); a loose alias
// is consistent with existing Mingla edge-function patterns.
// deno-lint-ignore no-explicit-any
type AdminSupabaseClient = any;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function truncate(str: string | undefined, maxLen: number): string {
  if (!str) return "";
  return str.length > maxLen ? str.slice(0, maxLen - 1) + "…" : str;
}

/**
 * ORCH-0898 [Consumer collab session → Friends-tab group chat] type discriminator.
 *
 * Post-ORCH-0898 canonical types:
 *   - "message"         — unified DM + group chat message notification. Fans out to all
 *                          conversation_participants (minus sender + muted) via the new
 *                          conversation_participants.notifications_muted column.
 *   - "message_mention" — unified mention notification (was "board_mention").
 *   - "board_card_message" — RETAINED as-is for the per-card Discover-deck chat feature.
 *                            board_card_messages table is NOT migrated by ORCH-0898 per
 *                            SPEC §2.2 non-goals.
 *
 * Backward-compat: the legacy types (direct_message, board_message, board_mention,
 * direct_card_message) are RETAINED for one release as deprecated aliases that route to
 * the equivalent new handler. After ORCH-0902 [board* services consolidation] CLOSE, the
 * legacy aliases are dropped. Each legacy-type path logs a console.warn deprecation note
 * so we can track call sites during the transition window.
 */
interface NotifyMessageRequest {
  type:
    // ORCH-0898 canonical types:
    | "message"
    | "message_mention"
    | "board_card_message"
    // Legacy deprecated aliases (1-release backward-compat window):
    | "direct_message"
    | "board_message"
    | "board_mention"
    | "direct_card_message";
  senderId: string;
  conversationId?: string;
  recipientId?: string;
  messagePreview?: string;
  sessionId?: string;
  sessionName?: string;
  messageId?: string;
  mentionedUserIds?: string[];
  savedCardId?: string;
  cardName?: string;
  cardSaverId?: string;
  otherCommenterIds?: string[];
  // ORCH-0667: direct_card_message specific fields (still relevant for shared-card pushes).
  cardId?: string;       // place_pool.id — analytics dedup
  cardTitle?: string;    // for push body
  cardImageUrl?: string; // optional, reserved for rich-push v2
}

/** #4456: reads whether a message was already removed (admin client, no content). */
function messageRowLookup(adminClient: AdminSupabaseClient) {
  return async (messageId: string) => {
    const { data, error } = await adminClient
      .from("messages")
      .select("id, deleted_at")
      .eq("id", messageId)
      .maybeSingle();
    if (error) console.warn("[notify-message] message lookup failed:", error.code ?? "error");
    return { deletedAt: (data?.deleted_at as string | null) ?? null, found: !!data, error: !!error };
  };
}

// #4579: the brand chat name for a sender, from the database (never a handle).
function brandSenderNameLookup(adminClient: AdminSupabaseClient) {
  return async (brandId: string, senderId: string, fallback: string) => {
    const { data, error } = await adminClient.rpc("issue_4579_brand_member_name", {
      p_brand_id: brandId,
      p_user_id: senderId,
      p_fallback: fallback,
    });
    if (error) console.warn("[issue_4579] brand sender name lookup failed:", error.code ?? "error");
    return { name: typeof data === "string" ? data : null, error: !!error };
  };
}

async function callNotifyDispatch(
  supabaseUrl: string,
  serviceRoleKey: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const notifyUrl = `${supabaseUrl}/functions/v1/notify-dispatch`;
  const response = await fetch(notifyUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "unknown");
    console.warn("[notify-message] notify-dispatch error:", response.status, errText);
  }
}

/**
 * #4459: a message in a brand Guest chat. Everything is read from the database
 * with the service key: the message (it must be this sender's, in this chat,
 * and not unsent), the roster, the brand team, the replied-to author and the
 * stored mentions. Any recipient list or preview the app sent is ignored. A
 * brand post pushes every unmuted guest (in batches); a guest post pushes only
 * the tagged and replied-to members.
 */
async function handleBrandGuestsMessage(
  adminClient: AdminSupabaseClient,
  supabaseUrl: string,
  serviceRoleKey: string,
  senderId: string,
  conv: { id: string; name?: string | null; brand_id?: string | null },
  messageId: string | undefined,
): Promise<{ notified: number }> {
  const id = pushMessageId(messageId);
  if (!id || !conv.brand_id) return { notified: 0 };

  const { data: message, error: messageErr } = await adminClient
    .from("messages")
    .select("id, conversation_id, sender_id, sender_kind, sender_display_name_snapshot, reply_to_id, mentions, content, deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (messageErr || !message) {
    console.warn("[notify-message] brand_guests message lookup failed:", messageErr?.code ?? "not_found");
    return { notified: 0 };
  }
  if (message.conversation_id !== conv.id || message.deleted_at !== null) return { notified: 0 };
  // A brand post stores no sender (guests never learn which team member wrote
  // it); its author is in brand_guest_post_authors, read here with the
  // service key.
  const fromBrand = message.sender_kind === "brand";
  if (fromBrand) {
    const { data: author } = await adminClient
      .from("brand_guest_post_authors")
      .select("author_id")
      .eq("message_id", id)
      .maybeSingle();
    if ((author as { author_id?: string | null } | null)?.author_id !== senderId) return { notified: 0 };
  } else if (message.sender_id !== senderId) {
    return { notified: 0 };
  }

  const [membersResult, teamResult, blocksResult, replyResult] = await Promise.all([
    adminClient.from("conversation_participants").select("user_id, notifications_muted").eq("conversation_id", conv.id),
    adminClient
      .from("brand_team_members")
      .select("user_id")
      .eq("brand_id", conv.brand_id)
      .not("accepted_at", "is", null)
      .is("removed_at", null),
    adminClient
      .from("blocked_users")
      .select("blocker_id, blocked_id")
      .or(`blocker_id.eq.${senderId},blocked_id.eq.${senderId}`),
    message.reply_to_id
      ? adminClient
        .from("messages")
        .select("id, sender_id, sender_kind")
        .eq("id", message.reply_to_id)
        .eq("conversation_id", conv.id)
        .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (membersResult.error || teamResult.error || blocksResult.error) {
    console.warn("[notify-message] brand_guests roster lookup failed");
    return { notified: 0 };
  }

  const team = new Set(((teamResult.data ?? []) as { user_id: string }[]).map((row) => row.user_id));
  // #4459 D2: a brand post stores no sender, so a reply to one reaches the
  // team member who wrote it through brand_guest_post_authors.
  const repliedTo = replyResult.data as { id?: string; sender_id?: string | null; sender_kind?: string | null } | null;
  const replyToAuthorId = await resolveReplyAuthor(repliedTo, async (messageId) => {
    const { data } = await adminClient
      .from("brand_guest_post_authors")
      .select("author_id")
      .eq("message_id", messageId)
      .maybeSingle();
    return (data as { author_id?: string | null } | null)?.author_id ?? null;
  });
  const blocked = new Set<string>();
  for (const row of (blocksResult.data ?? []) as { blocker_id: string; blocked_id: string }[]) {
    blocked.add(row.blocker_id === senderId ? row.blocked_id : row.blocker_id);
  }
  const recipientInput = {
    senderId,
    senderKind: message.sender_kind,
    replyToAuthorId,
    mentionedUserIds: storedMentionUserIds(message.mentions),
    members: ((membersResult.data ?? []) as { user_id: string; notifications_muted: boolean }[]).map((row) => ({
      userId: row.user_id,
      muted: row.notifications_muted === true,
      isTeam: team.has(row.user_id),
    })),
    blockedWithSender: blocked,
  };
  // #4931 F-1 + N1: guests keep the Explorer notice; the team hears about a
  // guest's post in the Host app, grouped per chat (business.brand_guest_message).
  const recipients = brandGuestsGuestRecipients(recipientInput);
  const teamRecipients = brandGuestsTeamRecipients(recipientInput);
  const preview = truncate(String(message.content ?? ""), 100);
  const teamNotified = await enqueueBrandGuestsTeamNotices(adminClient, {
    brandId: conv.brand_id,
    conversationId: conv.id,
    messageId: id,
    senderName: message.sender_display_name_snapshot,
    preview,
    recipients: teamRecipients,
  });
  if (recipients.length === 0) return { notified: teamNotified };

  // #4630 (Q3, A1): the copy is per recipient. A guest sees "<Brand>"; a team
  // member (tagged or replied to) keeps "<Brand> Guests", as the Host app runs
  // a Team and a Guests chat per brand. (#4931: team members no longer get
  // this Explorer notice; they get the Host one above.)
  const copyFor = (recipientId: string) => brandGuestsPushCopy({
    brandName: conv.name,
    senderKind: message.sender_kind,
    senderDisplayName: message.sender_display_name_snapshot,
    preview,
    recipientIsTeam: team.has(recipientId),
  });
  const deepLink = `mingla://chat/${conv.id}?type=group`;
  const personal = new Set(recipientInput.mentionedUserIds);
  if (replyToAuthorId) personal.add(replyToAuthorId);

  for (const batch of chunked(recipients, BRAND_GUESTS_PUSH_CHUNK)) {
    await Promise.allSettled(batch.map((recipientId) => {
      const copy = copyFor(recipientId);
      return callNotifyDispatch(supabaseUrl, serviceRoleKey, {
        userId: recipientId,
        type: "board_message_received",
        title: copy.title,
        body: copy.body,
        deepLink,
        data: messagePushData(deepLink, id),
        // The notification row a guest can read never names a team member.
        actorId: fromBrand ? null : senderId,
        relatedId: conv.id,
        relatedType: "conversation",
        idempotencyKey: brandGuestsIdempotencyKey(id, recipientId),
        pushOverrides: {
          androidChannelId: "messages",
          collapseId: `brand_guests:${conv.id}`,
          // #4931: a tag or a reply is for this person; other posts in a busy chat update quietly.
          alwaysSound: personal.has(recipientId),
        },
      });
    }));
  }
  return { notified: recipients.length + teamNotified };
}

/**
 * #4931 F-1 + N1: one grouped Host notice per team member and chat. The spell
 * (issue_4931_enqueue_host_spell) merges a busy chat into one row and waits
 * out the 5-minute cooldown after each send. First name and a preview only.
 */
async function enqueueBrandGuestsTeamNotices(
  adminClient: AdminSupabaseClient,
  input: {
    brandId: string;
    conversationId: string;
    messageId: string;
    senderName: string | null | undefined;
    preview: string;
    recipients: readonly string[];
  },
): Promise<number> {
  const item = brandGuestsTeamSpellItem(input);
  let enqueued = 0;
  for (const userId of input.recipients) {
    const { error } = await adminClient.rpc("issue_4931_enqueue_host_spell", {
      p_category: "business.brand_guest_message",
      p_user: userId,
      p_brand: input.brandId,
      p_group_key: `brand_guests:${input.conversationId}`,
      p_item: item,
      p_cooldown: HOST_SPELL_COOLDOWN["business.brand_guest_message"],
    });
    if (error) {
      console.warn("[notify-message] brand_guests team notice failed:", error.code ?? "error");
      continue;
    }
    enqueued += 1;
  }
  return enqueued;
}

/**
 * ORCH-0898: unified "message" handler — fans out to conversation_participants for both
 * direct DMs and group chats. Replaces the legacy direct_message + board_message paths.
 *
 * Behavior:
 *   - Looks up the conversation row to determine type (direct | group), name, and
 *     linked_entity_type (direct | session | trip) for OneSignal template + deep-link.
 *   - Queries conversation_participants for recipients (minus sender + muted).
 *   - Renders title: direct → `<sender>`; group → `<sender> in <conversation.name>`.
 *   - Deep-link: direct → mingla://chat/<conv>?type=direct
 *                group/session → mingla://chat/<conv>?type=group&sessionId=<s>
 *                group/trip   → mingla://chat/<conv>?type=group&eventId=<e>
 */
async function handleUnifiedMessage(
  adminClient: AdminSupabaseClient,
  supabaseUrl: string,
  serviceRoleKey: string,
  senderId: string,
  senderName: string,
  conversationId: string,
  messagePreview: string | undefined,
  messageId?: string,
): Promise<{ notified: number }> {
  // #4456: a message unsent before its push goes out pushes nothing.
  if (await unsentBeforePush(messageId, messageRowLookup(adminClient))) {
    return { notified: 0 };
  }

  // Fetch conversation metadata (single query — includes type, name, linked_entity_type, session_id, event_id).
  const { data: conv, error: convErr } = await adminClient
    .from("conversations")
    .select("id, type, name, linked_entity_type, session_id, event_id, brand_id, program_kind, program_target_user_id")
    .eq("id", conversationId)
    .maybeSingle();

  if (convErr || !conv) {
    console.warn("[notify-message] conversation not found or error:", conversationId, convErr);
    return { notified: 0 };
  }

  // #4459: a brand Guest chat never fans out to its whole roster.
  if (conv.linked_entity_type === "brand_guests") {
    return await handleBrandGuestsMessage(adminClient, supabaseUrl, serviceRoleKey, senderId, conv, messageId);
  }

  const isGroup = conv.type === "group";
  const { data: members, error: membersErr } = await adminClient
    .from("conversation_participants")
    .select("user_id, notifications_muted")
    .eq("conversation_id", conversationId)
    .neq("user_id", senderId);
  if (membersErr || !members) return { notified: 0 };

  // #4931: the stored message says who is tagged. They get the mention and nothing else. The app
  // asks for the same mention itself; both use one key, so it goes out once.
  const storedId = isGroup ? pushMessageId(messageId) : null;
  const { data: stored } = storedId
    ? await adminClient.from("messages").select("mentions, sender_id, conversation_id")
      .eq("id", storedId).maybeSingle()
    : { data: null };
  const mentions = stored?.sender_id === senderId && stored?.conversation_id === conversationId
    ? storedMentionUserIds(stored.mentions)
    : [];
  const { tagged, others } = groupRecipients({ senderId, members, mentionedUserIds: mentions });
  const mentioned = tagged.length > 0
    ? await handleUnifiedMention(
      supabaseUrl,
      serviceRoleKey,
      adminClient,
      senderId,
      senderName,
      conversationId,
      storedId as string,
      messagePreview,
      tagged,
    )
    : { notified: 0 };

  // #4931: in a friend chat, muting the person mutes their messages.
  const recipients: string[] = [];
  for (const userId of others) {
    if (!isGroup && await hasMuted(adminClient, { recipientId: userId, senderId })) continue;
    recipients.push(userId);
  }
  if (recipients.length === 0) return mentioned;

  // Render title + deep-link based on conversation type.
  const titleSenderName = await brandChatSenderName(
    { linkedEntityType: conv.linked_entity_type, brandId: conv.brand_id, senderId, fallback: senderName },
    brandSenderNameLookup(adminClient),
  );
  const title = unifiedMessageTitle({
    conversationType: conv.type,
    conversationName: conv.name,
    programKind: conv.program_kind,
    programTargetUserId: conv.program_target_user_id,
    senderId,
    senderName: titleSenderName,
  });

  let deepLink = `mingla://chat/${conversationId}?type=${conv.type}`;
  if (isGroup && conv.linked_entity_type === "session" && conv.session_id) {
    deepLink = `mingla://chat/${conversationId}?type=group&sessionId=${conv.session_id}`;
  } else if (isGroup && conv.linked_entity_type === "trip" && conv.event_id) {
    deepLink = `mingla://chat/${conversationId}?type=group&eventId=${conv.event_id}`;
  }

  // Idempotency key: collapse messages within the same 5-minute bucket for groups (mirrors
  // legacy board_message behavior). Direct DMs key on the message id when the caller sends
  // one (#4114: a send retry re-notifies and must not push twice); see messageKeys.ts.
  const messageTimestamp = Date.now();

  const dispatches = recipients.map((recipientId) => {
    const idempotencyKey = unifiedMessageIdempotencyKey({
      isGroup,
      conversationId,
      senderId,
      recipientId,
      messageId,
      nowMs: messageTimestamp,
    });

    const pushOverrides: Record<string, unknown> = {
      androidChannelId: "messages",
    };
    if (isGroup) {
      pushOverrides.collapseId = `group:${conversationId}`;
    } else {
      pushOverrides.threadId = `dm:${conversationId}`;
    }

    return callNotifyDispatch(supabaseUrl, serviceRoleKey, {
      userId: recipientId,
      type: isGroup ? "board_message_received" : "direct_message_received",
      title,
      body: truncate(messagePreview, 100),
      // ORCH-1030: pass the chat deep link TOP-LEVEL (not only nested in `data`)
      // so notify-dispatch fills BOTH `data.deepLink` (what the client routes
      // on) and the `deep_link` column. A nested-only value is nulled by
      // notify-dispatch (index.ts:307 `deepLink: deepLink || null`), which is
      // why 0/8 board_message_received rows carried a deep link.
      deepLink,
      data: messagePushData(deepLink, messageId),
      actorId: senderId,
      relatedId: conversationId,
      relatedType: "conversation",
      idempotencyKey,
      pushOverrides,
    });
  });

  await Promise.allSettled(dispatches);
  return { notified: recipients.length + mentioned.notified };
}

/**
 * ORCH-0898: unified "message_mention" handler — replaces the legacy board_mention path.
 * Mentions are explicit recipient lists (the mentioned users), not roster fan-out.
 */
async function handleUnifiedMention(
  supabaseUrl: string,
  serviceRoleKey: string,
  adminClient: AdminSupabaseClient,
  senderId: string,
  senderName: string,
  conversationId: string,
  messageId: string,
  messagePreview: string | undefined,
  mentionedUserIds: string[],
): Promise<{ notified: number }> {
  // #4456: a message unsent before its push goes out pushes nothing.
  if (await unsentBeforePush(messageId, messageRowLookup(adminClient))) {
    return { notified: 0 };
  }

  // Fetch conversation metadata for title + deep-link.
  const { data: conv } = await adminClient
    .from("conversations")
    .select("id, type, name, linked_entity_type, session_id, event_id, brand_id")
    .eq("id", conversationId)
    .maybeSingle();

  // #4459: tags and replies in a brand Guest chat are pushed by the "message"
  // handler from the stored message; a client-supplied mention list is ignored.
  if (conv?.linked_entity_type === "brand_guests") {
    return { notified: 0 };
  }

  const titleConvName = conv?.name && conv.name.trim() !== ""
    ? conv.name
    : conv?.type === "group"
      ? "your group chat"
      : "your chat";
  const isGroup = conv?.type === "group";
  const titleSenderName = await brandChatSenderName(
    { linkedEntityType: conv?.linked_entity_type, brandId: conv?.brand_id, senderId, fallback: senderName },
    brandSenderNameLookup(adminClient),
  );

  let deepLink = `mingla://chat/${conversationId}?type=${conv?.type ?? "direct"}&messageId=${messageId}`;
  if (isGroup && conv?.linked_entity_type === "session" && conv.session_id) {
    deepLink = `mingla://chat/${conversationId}?type=group&sessionId=${conv.session_id}&messageId=${messageId}`;
  } else if (isGroup && conv?.linked_entity_type === "trip" && conv.event_id) {
    deepLink = `mingla://chat/${conversationId}?type=group&eventId=${conv.event_id}&messageId=${messageId}`;
  }

  const dedupedMentionedUserIds = [...new Set(mentionedUserIds)].filter((uid) => uid !== senderId);

  // ORCH-0908 I-PROPOSED-CHAT-MENTION-MUTE-RESPECTED: on the old provider a muted chat
  // suppresses the push for tagged people and keeps the in-app row. #4931: on our own sender a
  // tag is told once even when the chat is muted. notify-dispatch knows which sender it is.
  const { data: muteRows, error: muteErr } = await adminClient
    .from("conversation_participants")
    .select("user_id, notifications_muted")
    .eq("conversation_id", conversationId)
    .in("user_id", dedupedMentionedUserIds);

  if (muteErr) {
    console.warn("[notify-message] mention mute lookup failed:", muteErr);
  }

  const mutedSet = new Set(
    ((muteRows ?? []) as { user_id: string; notifications_muted: boolean }[])
      .filter((row) => row.notifications_muted === true)
      .map((row) => row.user_id),
  );

  const dispatches = dedupedMentionedUserIds.map((mentionedUserId) =>
    callNotifyDispatch(supabaseUrl, serviceRoleKey, {
      userId: mentionedUserId,
      type: "board_message_mention",
      title: `${titleSenderName} mentioned you in "${titleConvName}"`,
      body: truncate(messagePreview || "", 100),
      // ORCH-1030: top-level deepLink so notify-dispatch fills data.deepLink +
      // the deep_link column (same fix as board_message_received above).
      deepLink,
      data: messagePushData(deepLink, messageId),
      actorId: senderId,
      relatedId: messageId,
      relatedType: "message",
      idempotencyKey: `mention:${messageId}:${mentionedUserId}`,
      skipPush: mutedSet.has(mentionedUserId),
      tagged: true,
      pushOverrides: {
        androidChannelId: "messages",
      },
    })
  );

  await Promise.allSettled(dispatches);
  return { notified: dedupedMentionedUserIds.length };
}

/** The sender's name for push titles (profiles; "Someone" when none). */
async function senderNameFor(adminClient: AdminSupabaseClient, senderId: string): Promise<string> {
  const { data: senderProfile } = await adminClient
    .from("profiles")
    .select("display_name, first_name, last_name, avatar_url")
    .eq("id", senderId)
    .single();
  return senderProfile?.display_name ||
    [senderProfile?.first_name, senderProfile?.last_name].filter(Boolean).join(" ") ||
    "Someone";
}

/**
 * #4969 `file_checked` (service role only; called by chat-file-verify, by the
 * one writer that flipped the file to ok). Everything is read from the
 * database: the file must be a checked, live file message; its sender (or a
 * brand post's team author) is the actor. Sends what the app sends for a
 * just-sent message, through the same handlers: the `chat:<id>` broadcast,
 * the mention push and the message push (checkedFilePlan).
 */
async function handleCheckedFile(
  adminClient: AdminSupabaseClient,
  supabaseUrl: string,
  serviceRoleKey: string,
  rawMessageId: unknown,
): Promise<Response> {
  const messageId = pushMessageId(rawMessageId);
  if (!messageId) return jsonResponse({ error: "messageId required for file_checked" }, 400);
  const { data: message, error: messageErr } = await adminClient
    .from("messages")
    .select("*")
    .eq("id", messageId)
    .maybeSingle();
  if (messageErr || !message) {
    console.warn("[notify-message] file_checked lookup failed:", messageErr?.code ?? "not_found");
    return jsonResponse({ success: true, notified: 0 });
  }
  const row = message as CheckedFileRow;
  const [authorResult, convResult, membersResult] = await Promise.all([
    row.sender_id === null
      ? adminClient.from("brand_guest_post_authors").select("author_id").eq("message_id", messageId).maybeSingle()
      : Promise.resolve({ data: null }),
    adminClient.from("conversations").select("linked_entity_type").eq("id", row.conversation_id).maybeSingle(),
    adminClient.from("conversation_participants").select("user_id").eq("conversation_id", row.conversation_id),
  ]);
  const plan = checkedFilePlan({
    message: row,
    postAuthorId: (authorResult.data as { author_id?: string | null } | null)?.author_id ?? null,
    linkedEntityType: (convResult.data as { linked_entity_type?: string | null } | null)?.linked_entity_type ?? null,
    participantIds: ((membersResult.data ?? []) as { user_id: string }[]).map((m) => m.user_id),
  });
  if (!plan.announce) return jsonResponse({ success: true, notified: 0, reason: plan.reason });

  const senderName = await senderNameFor(adminClient, plan.senderId);

  // The instant-delivery broadcast the sender's app sends for a new message
  // (useBroadcastReceiver); postgres_changes stays the backup.
  try {
    const broadcast = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      body: JSON.stringify({
        messages: [{
          topic: plan.topic,
          event: CHECKED_FILE_BROADCAST_EVENT,
          payload: checkedFileBroadcastPayload(row, senderName),
          private: false,
        }],
      }),
    });
    if (!broadcast.ok) console.warn("[notify-message] file_checked broadcast failed:", broadcast.status);
    await broadcast.body?.cancel();
  } catch (error) {
    console.warn("[notify-message] file_checked broadcast failed:", error instanceof Error ? error.message : "error");
  }

  let notified = 0;
  if (plan.mentionedUserIds.length > 0) {
    notified += (await handleUnifiedMention(
      supabaseUrl,
      serviceRoleKey,
      adminClient,
      plan.senderId,
      senderName,
      row.conversation_id,
      messageId,
      plan.mentionPreview,
      plan.mentionedUserIds,
    )).notified;
  }
  if (plan.notifyOthers) {
    notified += (await handleUnifiedMessage(
      adminClient,
      supabaseUrl,
      serviceRoleKey,
      plan.senderId,
      senderName,
      row.conversation_id,
      plan.messagePreview,
      messageId,
    )).notified;
  }
  return jsonResponse({ success: true, notified });
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // ── Auth ──────────────────────────────────────────────────────────────
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return jsonResponse({ error: "Missing or invalid Authorization header" }, 401);
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // #4969: the service key may ask for exactly one thing, `file_checked`
    // (chat-file-verify announcing a file it just marked ok). Every other
    // request needs a signed-in sender, below.
    const bearerToken = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (await constantTimeEqualSecret(bearerToken, SUPABASE_SERVICE_ROLE_KEY ?? "")) {
      const internalBody = await req.json().catch(() => null) as { type?: unknown; messageId?: unknown } | null;
      if (internalBody?.type !== "file_checked") return jsonResponse({ error: "Forbidden" }, 403);
      const internalAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      return await handleCheckedFile(internalAdmin, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, internalBody.messageId);
    }

    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
      error: authError,
    } = await userClient.auth.getUser();

    if (authError || !user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    // ── Parse body ───────────────────────────────────────────────────────
    const body: NotifyMessageRequest = await req.json();
    const { type, senderId } = body;

    if (senderId !== user.id) {
      return jsonResponse({ error: "senderId must match authenticated user" }, 403);
    }

    // ── Get sender profile ───────────────────────────────────────────────
    const senderName = await senderNameFor(adminClient, senderId);

    // ── Route by type ────────────────────────────────────────────────────

    // ORCH-0898 canonical: unified message type.
    if (type === "message") {
      const { conversationId, messagePreview, messageId } = body;
      if (!conversationId) {
        return jsonResponse({ error: "conversationId required for message" }, 400);
      }
      const { notified } = await handleUnifiedMessage(
        adminClient,
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        senderId,
        senderName,
        conversationId,
        messagePreview,
        messageId,
      );
      return jsonResponse({ success: true, notified });
    }

    // ORCH-0898 canonical: unified mention type.
    if (type === "message_mention") {
      const { conversationId, messageId, messagePreview, mentionedUserIds } = body;
      if (!conversationId || !messageId || !mentionedUserIds?.length) {
        return jsonResponse(
          { error: "conversationId, messageId, and mentionedUserIds required for message_mention" },
          400,
        );
      }
      const { notified } = await handleUnifiedMention(
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        adminClient,
        senderId,
        senderName,
        conversationId,
        messageId,
        messagePreview,
        mentionedUserIds,
      );
      return jsonResponse({ success: true, notified });
    }

    // ──── LEGACY DEPRECATED ALIASES (1-release backward-compat window) ────
    //
    // After ORCH-0902 [board* services consolidation] CLOSES, the legacy type names below
    // are dropped. Until then they route through the new unified handlers so the consumer
    // app + business app can migrate at their own pace.

    if (type === "direct_message") {
      console.warn("[notify-message] DEPRECATED type=direct_message — migrate to type=message (ORCH-0898). Routing through unified handler.");
      const { conversationId, messagePreview, messageId } = body;
      if (!conversationId) {
        return jsonResponse({ error: "conversationId required for direct_message (deprecated)" }, 400);
      }
      const { notified } = await handleUnifiedMessage(
        adminClient,
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        senderId,
        senderName,
        conversationId,
        messagePreview,
        messageId,
      );
      return jsonResponse({ success: true, notified });
    }

    if (type === "board_message") {
      console.warn("[notify-message] DEPRECATED type=board_message — migrate to type=message (ORCH-0898). Looking up conversation by session_id + routing through unified handler.");
      const { sessionId, messagePreview } = body;
      if (!sessionId) {
        return jsonResponse({ error: "sessionId required for board_message (deprecated)" }, 400);
      }
      // Look up the conversation row linked to this session.
      const { data: conv } = await adminClient
        .from("conversations")
        .select("id")
        .eq("session_id", sessionId)
        .eq("linked_entity_type", "session")
        .maybeSingle();
      if (!conv) {
        // Fallback for sessions whose conversation row hasn't been backfilled yet (shouldn't
        // happen post-ORCH-0898 migration, but defensive).
        return jsonResponse({ error: "No unified conversation found for session — ensure ORCH-0898 migration applied" }, 404);
      }
      const { notified } = await handleUnifiedMessage(
        adminClient,
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        senderId,
        senderName,
        conv.id as string,
        messagePreview,
      );
      return jsonResponse({ success: true, notified });
    }

    if (type === "board_mention") {
      console.warn("[notify-message] DEPRECATED type=board_mention — migrate to type=message_mention (ORCH-0898). Looking up conversation by session_id + routing through unified handler.");
      const { sessionId, messageId, messagePreview, mentionedUserIds } = body;
      if (!sessionId || !messageId || !mentionedUserIds?.length) {
        return jsonResponse(
          { error: "sessionId, messageId, and mentionedUserIds required for board_mention (deprecated)" },
          400,
        );
      }
      const { data: conv } = await adminClient
        .from("conversations")
        .select("id")
        .eq("session_id", sessionId)
        .eq("linked_entity_type", "session")
        .maybeSingle();
      if (!conv) {
        return jsonResponse({ error: "No unified conversation found for session — ensure ORCH-0898 migration applied" }, 404);
      }
      const { notified } = await handleUnifiedMention(
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        adminClient,
        senderId,
        senderName,
        conv.id as string,
        messageId,
        messagePreview,
        mentionedUserIds,
      );
      return jsonResponse({ success: true, notified });
    }

    // ORCH-0667: direct card share (sender shares a saved card via DM). NOT migrated by
    // ORCH-0898 — kept as-is for the legacy DM card-share UX. Future ORCH may unify into
    // type=message once card_payload propagation through the unified handler is verified.
    if (type === "direct_card_message") {
      const { conversationId, recipientId, messageId, cardTitle, cardId } = body;
      if (!conversationId || !recipientId || !messageId || !cardTitle) {
        return jsonResponse(
          { error: "conversationId, recipientId, messageId, and cardTitle required for direct_card_message" },
          400,
        );
      }

      // #4456: a card unsent before its push goes out pushes nothing.
      if (await unsentBeforePush(messageId, messageRowLookup(adminClient))) {
        return jsonResponse({ success: true, notified: 0 });
      }

      // #4931: a shared card follows the chat's mute, and the friend's.
      if (await hasMuted(adminClient, { recipientId, senderId, conversationId })) {
        return jsonResponse({ success: true, notified: 0 });
      }

      const titleTrunc = truncate(cardTitle, 60);

      await callNotifyDispatch(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        userId: recipientId,
        type: "direct_card_message",
        title: `${senderName} shared an experience`,
        body: `🔖 ${titleTrunc}`,
        data: {
          // ORCH-1080 S-3: normalize the lossy legacy `mingla://messages/{id}`
          // shape to the canonical `mingla://chat/{id}?type=direct`, so the
          // client `chat` parser preserves the `type` param (the `messages`
          // parser is the deprecated lossy alias). Cosmetic for direct card
          // messages (no session), but aligns the deep-link contract.
          deepLink: `mingla://chat/${conversationId}?type=direct`,
          messageId,
          cardId: cardId ?? undefined,
        },
        actorId: senderId,
        relatedId: messageId,
        relatedType: "message",
        idempotencyKey: `card_share:${messageId}:${recipientId}`,
        pushOverrides: {
          androidChannelId: "messages",
          threadId: `dm:${conversationId}`,
          collapseId: `card_share:${messageId}`,
        },
      });

      return jsonResponse({ success: true, notified: 1 });
    }

    // ORCH-0898 NON-GOAL: per-card chat on Discover deck cards. board_card_messages table
    // NOT migrated. Retained for the legacy feature path.
    if (type === "board_card_message") {
      const { sessionId, savedCardId, cardName, messagePreview, cardSaverId, otherCommenterIds } = body;
      if (!sessionId || !savedCardId || !cardName) {
        return jsonResponse({ error: "sessionId, savedCardId, and cardName required for board_card_message" }, 400);
      }

      // Collect unique recipients: cardSaver + other commenters, excluding sender
      const recipientSet = new Set<string>();
      if (cardSaverId && cardSaverId !== senderId) recipientSet.add(cardSaverId);
      if (otherCommenterIds) {
        for (const id of otherCommenterIds) {
          if (id !== senderId) recipientSet.add(id);
        }
      }

      if (recipientSet.size === 0) {
        return jsonResponse({ success: true, notified: 0 });
      }

      const fiveBucket = Math.floor(Date.now() / (5 * 60 * 1000));

      const dispatches = Array.from(recipientSet).map((recipientId) =>
        callNotifyDispatch(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
          userId: recipientId,
          type: "board_card_message",
          title: `${senderName} commented on ${cardName}`,
          body: truncate(messagePreview, 100),
          data: { deepLink: `mingla://session/${sessionId}?card=${savedCardId}` },
          actorId: senderId,
          relatedId: savedCardId,
          relatedType: "board_saved_card",
          idempotencyKey: `card_msg:${savedCardId}:${fiveBucket}:${recipientId}`,
          pushOverrides: {
            androidChannelId: "messages",
          },
        })
      );

      await Promise.allSettled(dispatches);
      return jsonResponse({ success: true, notified: recipientSet.size });
    }

    return jsonResponse({ error: `Unknown message type: ${type}` }, 400);
  } catch (err: unknown) {
    console.error("[notify-message] Unhandled error:", err);
    return jsonResponse({ error: (err as Error).message || "Internal server error" }, 500);
  }
});
