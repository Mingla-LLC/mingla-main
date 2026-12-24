// Issue #4114 — idempotency keys for unified chat message pushes.
//
// Direct messages: one key per (conversation, message, recipient) when the
// caller names the message, so a send retry that notifies again lands on the
// same key and notify-dispatch (which refuses a second notification with an
// existing idempotency_key) delivers exactly one push. Callers that do not send
// a message id (app builds from before #4114) keep the old per-call key.
//
// Groups: unchanged — one key per recipient per 5-minute bucket, so a burst of
// group messages collapses into one push.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UnifiedMessageKeyInput {
  isGroup: boolean;
  conversationId: string;
  senderId: string;
  recipientId: string;
  messageId?: string | null;
  nowMs: number;
}

export function unifiedMessageIdempotencyKey(input: UnifiedMessageKeyInput): string {
  if (input.isGroup) {
    const fiveBucket = Math.floor(input.nowMs / (5 * 60 * 1000));
    return `group_msg:${input.conversationId}:${fiveBucket}:${input.recipientId}`;
  }
  const messageId = typeof input.messageId === "string" ? input.messageId.trim().toLowerCase() : "";
  if (UUID.test(messageId)) {
    return `dm_msg:${input.conversationId}:${messageId}:${input.recipientId}`;
  }
  return `dm:${input.senderId}:${input.conversationId}:${input.nowMs}`;
}

export interface UnifiedMessageTitleInput {
  conversationType: string;
  conversationName?: string | null;
  programKind?: "local" | "creator" | null;
  programTargetUserId?: string | null;
  senderId: string;
  senderName: string;
}

/** #4187: an Admin-authored program message is presented as the official team. */
export function unifiedMessageTitle(input: UnifiedMessageTitleInput): string {
  const officialTeam = Boolean(
    input.programKind && input.programTargetUserId && input.senderId !== input.programTargetUserId
  );
  if (officialTeam && input.conversationName) return input.conversationName;
  if (input.conversationType === "group" && input.conversationName) {
    return `${input.senderName} in ${input.conversationName}`;
  }
  return input.senderName;
}

/** #4579: looks up the name a brand chat shows for a sender (issue_4579_brand_member_name). */
export interface BrandSenderNameLookup {
  (brandId: string, senderId: string, fallback: string): Promise<{ name: string | null; error: boolean }>;
}

/**
 * #4579: the sender name for a push from a brand-linked chat. A Mingla admin
 * added to the brand automatically is named by issue_4579_admin_public_name
 * (their real first name, or "Mingla Team"), never an email or handle; anyone
 * else keeps their profile name. Other chats are unchanged. A failed lookup
 * never falls back to a name that could be a handle: it says "Someone".
 */
export async function brandChatSenderName(
  input: { linkedEntityType?: string | null; brandId?: string | null; senderId: string; fallback: string },
  lookup: BrandSenderNameLookup,
): Promise<string> {
  if (input.linkedEntityType !== "brand" || !input.brandId) return input.fallback;
  const result = await lookup(input.brandId, input.senderId, input.fallback);
  const name = result.error ? "" : (result.name ?? "").trim();
  return name.length > 0 ? name : "Someone";
}

/** #4456: a message id the push may carry, normalized, or null. */
export function pushMessageId(messageId: unknown): string | null {
  const id = typeof messageId === "string" ? messageId.trim().toLowerCase() : "";
  return UUID.test(id) ? id : null;
}

/**
 * #4456: the dispatch `data` for a chat push. It names the message, so an
 * unsend can quiet the in-app row it creates (notifications.data.messageId).
 */
export function messagePushData(deepLink: string, messageId: unknown): Record<string, string> {
  const id = pushMessageId(messageId);
  return id ? { deepLink, messageId: id } : { deepLink };
}

export interface MessageRowLookup {
  (messageId: string): Promise<{ deletedAt: string | null; found: boolean; error: boolean }>;
}

/**
 * #4456: true when the message was unsent (or removed) before its push went
 * out, so nothing is sent. A failed lookup does not block the push: an unsend
 * that lands later still quiets the in-app row.
 */
export async function unsentBeforePush(messageId: unknown, lookup: MessageRowLookup): Promise<boolean> {
  const id = pushMessageId(messageId);
  if (!id) return false;
  const row = await lookup(id);
  if (row.error) return false;
  return row.found && row.deletedAt !== null;
}

// ── #4459: the brand Guest chat (linked_entity_type 'brand_guests') ─────────
//
// One chat per brand, possibly hundreds of guests, so pushes follow Seth's rule
// (issue comment 6929280999):
//   - a post from the brand (sender_kind 'brand') pushes every guest who has
//     not muted the chat;
//   - a guest's post pushes only the people it tags or replies to, and no one
//     else (the brand team included, unless tagged or replied to).
// Muted members, blocked pairs and people no longer in the chat never get a
// push. Recipients come from the database only; a list sent by the app is
// ignored.

/** Dispatches per batch for a brand post. */
export const BRAND_GUESTS_PUSH_CHUNK = 100;
/** Mentions are capped at 10 when the message is written; never more here. */
export const BRAND_GUESTS_MAX_MENTIONS = 10;

export interface BrandGuestsMember {
  userId: string;
  muted: boolean;
  isTeam: boolean;
}

export interface BrandGuestsRecipientInput {
  senderId: string;
  senderKind: string | null | undefined;
  /** Author of the message this one replies to (from the database), if any. */
  replyToAuthorId?: string | null;
  /** User ids stored in messages.mentions (from the database). */
  mentionedUserIds: readonly string[];
  members: readonly BrandGuestsMember[];
  /** People with a block either way with the sender. */
  blockedWithSender: ReadonlySet<string>;
}

export function brandGuestsRecipients(input: BrandGuestsRecipientInput): string[] {
  const reachable = (member: BrandGuestsMember): boolean =>
    member.userId !== input.senderId && !member.muted && !input.blockedWithSender.has(member.userId);

  if (input.senderKind === "brand") {
    return input.members.filter((member) => !member.isTeam && reachable(member)).map((member) => member.userId);
  }

  const targets: string[] = [];
  if (input.replyToAuthorId) targets.push(input.replyToAuthorId);
  for (const id of input.mentionedUserIds.slice(0, BRAND_GUESTS_MAX_MENTIONS)) targets.push(id);
  const byId = new Map(input.members.map((member) => [member.userId, member]));
  const out: string[] = [];
  for (const id of targets) {
    const member = byId.get(id);
    if (!member || !reachable(member) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

/**
 * #4931 N1 + O1: who on the brand team hears about a guest's post. Every team
 * member in the chat, except the sender, anyone blocked with the sender and
 * anyone who muted the chat; a tag, or a reply to their own post, reaches them
 * even when muted. A brand post notifies no team member.
 */
export function brandGuestsTeamRecipients(input: BrandGuestsRecipientInput): string[] {
  if (input.senderKind === "brand") return [];
  const tagged = new Set<string>(input.mentionedUserIds.slice(0, BRAND_GUESTS_MAX_MENTIONS));
  if (input.replyToAuthorId) tagged.add(input.replyToAuthorId);
  const out: string[] = [];
  for (const member of input.members) {
    if (!member.isTeam || member.userId === input.senderId) continue;
    if (input.blockedWithSender.has(member.userId)) continue;
    if (member.muted && !tagged.has(member.userId)) continue;
    if (!out.includes(member.userId)) out.push(member.userId);
  }
  return out;
}

/** #4931: the guests a message reaches through the Explorer notice (never the team). */
export function brandGuestsGuestRecipients(input: BrandGuestsRecipientInput): string[] {
  const team = new Set(input.members.filter((member) => member.isTeam).map((member) => member.userId));
  return brandGuestsRecipients(input).filter((id) => !team.has(id));
}

/**
 * #4931: the spell item for a guest's post. The sender's first name only (never
 * a surname, phone or email) and the preview the push shows.
 */
export function brandGuestsTeamSpellItem(input: {
  conversationId: string;
  messageId: string;
  senderName: string | null | undefined;
  preview: string;
}): Record<string, unknown> {
  const first = (input.senderName ?? "").trim().split(/\s+/)[0] ?? "";
  return {
    name: first || null,
    preview: input.preview,
    conversation_id: input.conversationId,
    message_id: input.messageId,
    deep_link: `mingla-business://messages/${input.conversationId}`,
  };
}

/** The user ids stored in a messages.mentions value (entries with a userId). */
export function storedMentionUserIds(mentions: unknown): string[] {
  if (!Array.isArray(mentions)) return [];
  const ids: string[] = [];
  for (const entry of mentions) {
    const id = entry && typeof entry === "object" ? (entry as { userId?: unknown }).userId : null;
    if (typeof id === "string" && UUID.test(id) && !ids.includes(id.toLowerCase())) ids.push(id.toLowerCase());
  }
  return ids;
}

/**
 * #4931: who a group message reaches. People tagged in it get the mention, even when they muted the
 * chat (notify-dispatch decides what a mute means); everyone else gets the message unless muted. No
 * one is in both lists, so nobody is told twice.
 */
export function groupRecipients(input: {
  senderId: string;
  members: readonly { user_id: string; notifications_muted: boolean | null }[];
  mentionedUserIds: readonly string[];
}): { tagged: string[]; others: string[] } {
  const mentioned = new Set(input.mentionedUserIds.map((id) => id.toLowerCase()));
  const tagged: string[] = [];
  const others: string[] = [];
  for (const member of input.members) {
    if (member.user_id === input.senderId) continue;
    if (mentioned.has(member.user_id.toLowerCase())) tagged.push(member.user_id);
    else if (member.notifications_muted !== true) others.push(member.user_id);
  }
  return { tagged, others };
}

/**
 * #4931: has this person muted the chat, or the friend writing in it? A failed read does not hide a
 * message.
 */
export async function hasMuted(
  // deno-lint-ignore no-explicit-any
  admin: any,
  input: { recipientId: string; senderId: string; conversationId?: string },
): Promise<boolean> {
  const [person, chat] = await Promise.all([
    admin.from("muted_users").select("id")
      .eq("muter_id", input.recipientId).eq("muted_id", input.senderId).maybeSingle(),
    input.conversationId
      ? admin.from("conversation_participants").select("notifications_muted")
        .eq("conversation_id", input.conversationId).eq("user_id", input.recipientId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (person.error || chat.error) {
    console.warn("[notify-message] mute lookup failed:", (person.error ?? chat.error).code ?? "error");
  }
  return Boolean(person.data) ||
    (chat.data as { notifications_muted?: boolean } | null)?.notifications_muted === true;
}

export function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

export function brandGuestsIdempotencyKey(messageId: string, recipientId: string): string {
  return `brand_guests:${messageId}:${recipientId}`;
}

export interface BrandGuestsPushCopyInput {
  brandName: string | null | undefined;
  senderKind: string | null | undefined;
  senderDisplayName: string | null | undefined;
  preview: string;
  /** #4630 A1: the recipient is on the brand's team (keeps "<Brand> Guests"). */
  recipientIsTeam: boolean;
}

/**
 * #4630 (Q3, A1): a guest's push is titled "<Brand>" (fallback "Mingla"); a
 * brand team member keeps "<Brand> Guests", because the Host app runs two
 * chats per brand (Team and Guests) and that title tells them apart. A brand
 * post previews as the brand, a tag or reply as "<sender>: <preview>".
 */
export function brandGuestsPushCopy(input: BrandGuestsPushCopyInput): { title: string; body: string } {
  const brand = (input.brandName ?? "").trim();
  const title = input.recipientIsTeam
    ? (brand ? `${brand} Guests` : "Guests")
    : (brand || "Mingla");
  if (input.senderKind === "brand") return { title, body: input.preview };
  const sender = (input.senderDisplayName ?? "").trim() || "A guest";
  return { title, body: `${sender}: ${input.preview}` };
}

/**
 * #4459 D2: who wrote the message being replied to. A brand post stores no
 * sender (guests never learn which team member wrote it), so its author is
 * looked up in brand_guest_post_authors with the service key.
 */
export async function resolveReplyAuthor(
  repliedTo: { id?: string; sender_id?: string | null; sender_kind?: string | null } | null,
  lookupBrandPostAuthor: (messageId: string) => Promise<string | null>,
): Promise<string | null> {
  if (!repliedTo) return null;
  if (repliedTo.sender_id) return repliedTo.sender_id;
  if (repliedTo.sender_kind !== "brand" || !repliedTo.id) return null;
  return await lookupBrandPostAuthor(repliedTo.id);
}

// ── #4969: a chat file announced once the server has checked it ─────────────
//
// A file message is hidden from everyone but its sender until chat-file-verify
// marks it `ok` (I-4969-CHAT-FILE-CHECKED), so the app cannot announce it at
// send time. The one writer that flips it to ok (the sender's own check or the
// 2-minute retry) calls notify-message `file_checked` with the service key, and
// this plan reproduces exactly what the app sends for a just-sent message:
// the `chat:<conversation>` `new_message` broadcast, a mention push for the
// tagged recipients, and the ordinary message push for the rest (a brand Guest
// chat: the one `message` push, which decides its own recipients).

export const CHECKED_FILE_BROADCAST_EVENT = "new_message";

export interface CheckedFileRow {
  id: string;
  conversation_id: string;
  sender_id: string | null;
  message_type: string;
  file_check_status: string | null;
  deleted_at: string | null;
  file_name?: string | null;
  content?: string | null;
  mentions?: unknown;
  sender_display_name_snapshot?: string | null;
  [column: string]: unknown;
}

export type CheckedFilePlan =
  | { announce: false; reason: "not_a_checked_file" | "no_sender" }
  | {
    announce: true;
    senderId: string;
    brandGuests: boolean;
    /** Tagged recipients (mention push); empty in a brand Guest chat. */
    mentionedUserIds: string[];
    /** True when someone besides the tagged is in the chat (the message push). */
    notifyOthers: boolean;
    messagePreview: string;
    mentionPreview: string;
    topic: string;
  };

/**
 * What a checked file's announcement sends. `postAuthorId` is a brand post's
 * team author (brand_guest_post_authors); `participantIds` the chat's members.
 */
export function checkedFilePlan(input: {
  message: CheckedFileRow;
  postAuthorId: string | null;
  linkedEntityType: string | null;
  participantIds: readonly string[];
}): CheckedFilePlan {
  const { message } = input;
  if (message.message_type !== "file" || message.file_check_status !== "ok" || message.deleted_at !== null) {
    return { announce: false, reason: "not_a_checked_file" };
  }
  const senderId = pushMessageId(message.sender_id ?? input.postAuthorId);
  if (senderId === null) return { announce: false, reason: "no_sender" };
  const brandGuests = input.linkedEntityType === "brand_guests";
  const others = [...new Set(input.participantIds.map((id) => id.toLowerCase()))].filter((id) => id !== senderId);
  const tagged = new Set(storedMentionUserIds(message.mentions));
  const mentionedUserIds = brandGuests ? [] : others.filter((id) => tagged.has(id));
  const notifyOthers = brandGuests || others.some((id) => !tagged.has(id));
  return {
    announce: true,
    senderId,
    brandGuests,
    mentionedUserIds,
    notifyOthers,
    // The same words the app's sendMessageNotifications uses for a file.
    messagePreview: `📄 ${message.file_name || "Document"}`,
    mentionPreview: String(message.content ?? "").slice(0, 100),
    topic: `chat:${message.conversation_id}`,
  };
}

/** The broadcast payload: the row as the app's realtime enrichment shapes it. */
export function checkedFileBroadcastPayload(message: CheckedFileRow, senderName: string): Record<string, unknown> {
  const snapshot = typeof message.sender_display_name_snapshot === "string"
    ? message.sender_display_name_snapshot.trim()
    : "";
  return { ...message, sender_name: snapshot || senderName, is_read: false, isSystem: false };
}
