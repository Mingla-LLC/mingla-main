/**
 * supportService — the Host app's side of a support request (#4382 Wave 4,
 * built on META-ORCH-1104 and #3720).
 *
 * A request is a support_tickets row that owns a conversation. This service
 * creates it through issue_4382_create_customer_ticket (topic, summary,
 * details, screenshots, brand, client_meta), uploads screenshots through
 * issue_4382_register_support_attachment and the private
 * `support-attachments` bucket, reads the thread (messages, internal notes
 * for staff, attachments) and sends through the `support-send` edge
 * function, which owns timestamps, audit, reopen-on-reply and pushes.
 *
 * Reads and writes THROW on failure (Prime Directive #5); the React Query
 * hooks and screens surface the error.
 */

import { supabase } from "./supabase";
import {
  SUPPORT_ATTACHMENTS_BUCKET,
  SUPPORT_SIGNED_URL_SECONDS,
  MAX_SUPPORT_IMAGE_BYTES,
  buildHostCreateTicketArgs,
  keepOwnTickets,
  ownOrBrandTicketFilter,
  parseSupportProductStage,
  supportCopy,
  supportImageMime,
  type HostCreateTicketInput,
  type SupportDisputeProof,
  type SupportPickedImage,
  type SupportProductStage,
  type SupportSpokenLine,
} from "../components/support/supportRequestModel";

const SUPPORT_TICKET_FIELDS =
  "id,ticket_number,subject,topic,status,priority,conversation_id,brand_id,requester_user_id,requester_segment,origin,visibility,created_at,last_message_at,last_sender_kind,resolved_at,next_update_at,next_update_note,money_only,dispute_proof";

/** A support ticket as the requester (or staff, through RLS) sees it. */
export interface SupportTicket {
  id: string;
  ticket_number: number | null;
  subject: string;
  topic: string | null;
  /** new | open | pending | resolved | closed (support_tickets.status CHECK). */
  status: string;
  /** low | normal | high | urgent (support_tickets.priority CHECK). */
  priority: string;
  conversation_id: string;
  brand_id: string | null;
  requester_user_id: string | null;
  requester_segment: string | null;
  origin: "customer" | "staff" | null;
  /** internal | person | brand. */
  visibility: "internal" | "person" | "brand" | null;
  created_at: string;
  last_message_at: string;
  last_sender_kind: "customer" | "staff" | null;
  resolved_at: string | null;
  next_update_at: string | null;
  next_update_note: string | null;
  /** #4931: about the brand's money (a payment dispute): the server shows it only to those who may see its payments. */
  money_only?: boolean;
  /** #4931: set on a payment dispute's request only. */
  dispute_proof: SupportDisputeProof | null;
  /** #4931: in My requests, what was said on a dispute that still needs an answer. */
  dispute_messages?: SupportSpokenLine[];
}

/** The brands this person is an active (accepted, not removed) member of. */
async function listMyBrandIds(userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("brand_team_members")
    .select("brand_id")
    .eq("user_id", userId)
    .is("removed_at", null)
    .not("accepted_at", "is", null);
  if (error) throw new Error(error.message);
  return [...new Set(((data ?? []) as { brand_id: string | null }[])
    .map((row) => row.brand_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/**
 * "My requests", newest activity first: tickets this person asked for, plus
 * brand-team tickets for brands they belong to (staff-opened brand tickets
 * have no requester). RLS also lets support staff read every ticket, so this
 * explicit filter is what keeps a host who is also on the Mingla team from
 * seeing the whole queue.
 */
export async function listOwnSupportTickets(userId: string): Promise<SupportTicket[]> {
  const brandIds = await listMyBrandIds(userId);
  const { data, error } = await supabase
    .from("support_tickets")
    .select(SUPPORT_TICKET_FIELDS)
    .or(ownOrBrandTicketFilter(userId, brandIds))
    .neq("visibility", "internal")
    .order("last_message_at", { ascending: false });
  if (error) throw new Error(error.message);
  return withDisputeMessages(keepOwnTickets((data ?? []) as SupportTicket[], userId, brandIds));
}

/**
 * #4931: whether a dispute still waits for proof depends on when the host last
 * wrote, so its messages come with it. Every other request needs no second read.
 */
async function withDisputeMessages(tickets: SupportTicket[]): Promise<SupportTicket[]> {
  const asked = tickets.filter((ticket) => ticket.dispute_proof?.state === "needs_answer").map((ticket) => ticket.conversation_id);
  if (asked.length === 0) return tickets;
  const { data, error } = await supabase
    .from("messages")
    .select("conversation_id, sender_id, sender_role_snapshot, is_internal, created_at")
    .in("conversation_id", asked)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  const said = (data ?? []) as (SupportSpokenLine & { conversation_id: string })[];
  return tickets.map((ticket) => asked.includes(ticket.conversation_id)
    ? { ...ticket, dispute_messages: said.filter((line) => line.conversation_id === ticket.conversation_id) }
    : ticket);
}

/**
 * Read one ticket the caller may see. Returns null when the row is absent or
 * RLS hides it (a foreign / deep-linked id) so the screen shows not-found.
 */
export async function getOwnSupportTicket(ticketId: string): Promise<SupportTicket | null> {
  const { data, error } = await supabase
    .from("support_tickets")
    .select(SUPPORT_TICKET_FIELDS)
    .eq("id", ticketId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SupportTicket | null) ?? null;
}

/**
 * The request's customer-safe Product stage, or null when it has none (or the
 * caller cannot see it). Throws on a failed read.
 */
export async function getSupportProductStage(ticketId: string): Promise<SupportProductStage | null> {
  const { data, error } = await supabase.rpc("issue_4382_ticket_product_stage", {
    p_ticket_id: ticketId,
  });
  if (error) throw new Error(error.message);
  return parseSupportProductStage(data);
}

// ── Attachments ────────────────────────────────────────────────────────────

export interface SupportAttachment {
  id: string;
  message_id: string | null;
  storage_path: string;
  kind: "image" | "audio";
  mime: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  is_internal: boolean;
}

export class SupportUploadError extends Error {
  constructor(
    readonly code: "wrong_type" | "too_large" | "upload_failed" | "register_failed",
    message: string,
  ) {
    super(message);
    this.name = "SupportUploadError";
  }
}

interface RegisteredAttachment {
  attachment_id: string;
  bucket: string;
  storage_path: string;
}

/**
 * Register then upload one screenshot. `ticketOrDraftId` is the ticket id, or
 * — before the ticket exists — the create call's client request id.
 * Returns the attachment id to pass to the create or send call.
 */
export async function uploadSupportImage(
  ticketOrDraftId: string,
  image: SupportPickedImage,
  options: { isInternal?: boolean } = {},
): Promise<string> {
  const mime = supportImageMime(image.mimeType, image.name);
  if (mime === null) {
    throw new SupportUploadError("wrong_type", "Only PNG, JPEG, WebP or HEIC images can be added.");
  }
  const bytes = typeof image.size === "number" && image.size > 0
    ? image.size
    : image.webFile?.size ?? null;
  if (bytes === null) {
    throw new SupportUploadError("upload_failed", "We couldn't read that image. Try another.");
  }
  if (bytes > MAX_SUPPORT_IMAGE_BYTES) {
    throw new SupportUploadError("too_large", "Images can be up to 10 MB each.");
  }

  const { data, error } = await supabase.rpc("issue_4382_register_support_attachment", {
    p_ticket_id: ticketOrDraftId,
    p_kind: "image",
    p_mime: mime,
    p_bytes: bytes,
    p_width: typeof image.width === "number" && image.width > 0 ? Math.round(image.width) : null,
    p_height: typeof image.height === "number" && image.height > 0 ? Math.round(image.height) : null,
    p_duration_ms: null,
    p_is_internal: options.isInternal === true,
  });
  if (error) throw new SupportUploadError("register_failed", error.message);
  const registered = data as RegisteredAttachment | null;
  if (!registered?.attachment_id || !registered.storage_path) {
    throw new SupportUploadError("register_failed", "We couldn't prepare that image.");
  }

  // Browser builds upload the File; native builds the local file URI.
  const body: File | FormData = image.webFile ?? (() => {
    const form = new FormData();
    form.append("file", { uri: image.uri, type: mime, name: image.name } as unknown as Blob);
    return form;
  })();
  const { error: uploadError } = await supabase.storage
    .from(registered.bucket || SUPPORT_ATTACHMENTS_BUCKET)
    .upload(registered.storage_path, body, { contentType: mime, upsert: false });
  if (uploadError) {
    throw new SupportUploadError("upload_failed", `Upload failed: ${uploadError.message}`);
  }
  return registered.attachment_id;
}

/** One-hour signed links for attachments, keyed by storage path. */
export async function signSupportAttachments(paths: readonly string[]): Promise<Record<string, string>> {
  if (paths.length === 0) return {};
  const { data, error } = await supabase.storage
    .from(SUPPORT_ATTACHMENTS_BUCKET)
    .createSignedUrls([...paths], SUPPORT_SIGNED_URL_SECONDS);
  if (error) throw new Error(error.message);
  const out: Record<string, string> = {};
  for (const row of data ?? []) {
    if (row.path && row.signedUrl && !row.error) out[row.path] = row.signedUrl;
  }
  return out;
}

// ── Create ─────────────────────────────────────────────────────────────────

/**
 * Create a Host request through issue_4382_create_customer_ticket. The
 * client request id doubles as the ticket id, so a retry after a dropped
 * response returns the same ticket instead of a second one.
 */
export async function createSupportTicket(input: HostCreateTicketInput): Promise<string> {
  const args = buildHostCreateTicketArgs(input);
  if (args.p_subject.length === 0) throw new Error("Add a short summary so we know what it's about.");
  if (args.p_message.length === 0 && args.p_attachment_ids.length === 0) {
    throw new Error("Tell us what happened.");
  }
  const { data, error } = await supabase.rpc("issue_4382_create_customer_ticket", args);
  if (error) {
    throw new Error(
      error.message === "attachment_not_uploaded" ? supportCopy("thread.not_uploaded") : error.message,
    );
  }
  if (typeof data !== "string" || data.length === 0) {
    throw new Error("We couldn't send your request. Try again.");
  }
  return data;
}

/**
 * @deprecated #3720 — staff delivery is enqueued by the create function.
 * Kept as a no-op for older callers.
 */
export async function notifyNewSupportTicket(_ticketId: string): Promise<void> {
  return;
}

// ── Thread ─────────────────────────────────────────────────────────────────

export interface SupportThreadMessage {
  id: string;
  sender_id: string | null;
  content: string;
  created_at: string;
  is_internal: boolean;
  /** "system" for sender-less lines such as "Reopened automatically". */
  message_type?: string | null;
  sender_display_name_snapshot: string | null;
  sender_role_snapshot: string | null;
  attachments: SupportAttachment[];
}

/**
 * The thread: messages oldest first with their attachments. RLS hides
 * internal notes and internal attachments from customers; staff see both.
 */
export async function listSupportThread(ticket: Pick<SupportTicket, "id" | "conversation_id">): Promise<SupportThreadMessage[]> {
  const [messagesResult, attachmentsResult] = await Promise.all([
    supabase
      .from("messages")
      .select("id, sender_id, content, created_at, is_internal, message_type, sender_display_name_snapshot, sender_role_snapshot")
      .eq("conversation_id", ticket.conversation_id)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(200),
    supabase
      .from("support_attachments")
      .select("id, message_id, storage_path, kind, mime, width, height, duration_ms, is_internal")
      .eq("ticket_id", ticket.id)
      .not("message_id", "is", null)
      .order("created_at", { ascending: true }),
  ]);
  if (messagesResult.error) throw new Error(messagesResult.error.message);
  if (attachmentsResult.error) throw new Error(attachmentsResult.error.message);
  const byMessage = new Map<string, SupportAttachment[]>();
  for (const attachment of (attachmentsResult.data ?? []) as SupportAttachment[]) {
    if (!attachment.message_id) continue;
    const list = byMessage.get(attachment.message_id) ?? [];
    list.push(attachment);
    byMessage.set(attachment.message_id, list);
  }
  return ((messagesResult.data ?? []) as Omit<SupportThreadMessage, "attachments">[]).map((message) => ({
    ...message,
    is_internal: message.is_internal === true,
    content: message.content ?? "",
    attachments: byMessage.get(message.id) ?? [],
  }));
}

export class SupportSendError extends Error {
  constructor(
    readonly code: "ticket_closed" | "forbidden" | "failed" | "held_by_other",
    message: string,
    /** #4734: on held_by_other, who has the chat (never an email). */
    readonly holderName: string | null = null,
  ) {
    super(message);
    this.name = "SupportSendError";
  }
}

export interface SupportSendResult {
  messageId: string | null;
  status: string | null;
  reopened: boolean;
}

interface FunctionErrorLike {
  message?: string;
  context?: { status?: number; json?: () => Promise<unknown> };
}

async function readSendError(error: FunctionErrorLike): Promise<SupportSendError> {
  const status = typeof error.context?.status === "number" ? error.context.status : null;
  let code: string | null = null;
  let message: string | null = null;
  let holder: string | null = null;
  if (typeof error.context?.json === "function") {
    try {
      const body = (await error.context.json()) as { error?: unknown; message?: unknown; holder_name?: unknown } | null;
      if (body && typeof body.error === "string") code = body.error;
      if (body && typeof body.message === "string") message = body.message;
      if (body && typeof body.holder_name === "string" && !body.holder_name.includes("@")) holder = body.holder_name.trim() || null;
    } catch {
      // The body was not JSON; fall back to the status below.
    }
  }
  // #4382: a 409 is "closed" only when the server says so; a file that never
  // finished uploading is also a 409 and must not read as a closed request.
  // #4734: a teammate has this chat now; support-send posted nothing.
  if (code === "held_by_other") {
    return new SupportSendError("held_by_other", `${holder ?? "Someone else"} has this.`, holder ?? "Someone else");
  }
  // #4734 P4: a key clash is never shown as its raw code; it reads "Not sent."
  if (code === "request_key_conflict") {
    return new SupportSendError("failed", supportCopy("thread.not_sent"));
  }
  if (code === "attachment_not_uploaded") {
    return new SupportSendError("failed", supportCopy("thread.not_uploaded"));
  }
  if (code === "ticket_closed" || (status === 409 && code === null)) {
    return new SupportSendError(
      "ticket_closed",
      message ?? "This request is closed. Start a new request and we'll pick it up.",
    );
  }
  if (status === 403) return new SupportSendError("forbidden", "You can't reply to this request.");
  // #4677 retest P4: still 401 after one refresh: the session really ended (the wording owner says "You're signed out").
  if (status === 401) return new SupportSendError("failed", "not_authenticated");
  return new SupportSendError("failed", code ?? error.message ?? "We couldn't send your message. Try again.");
}

/**
 * Send through `support-send`. A message may be text, screenshots or both.
 * `actorMode` says which composer this is: the requester's, or the staff
 * console's (where `isInternal` adds an internal note).
 */
export async function sendSupportMessage(
  ticketId: string,
  content: string,
  options: {
    attachmentIds?: readonly string[];
    actorMode?: "requester" | "staff";
    isInternal?: boolean;
    /**
     * #4734: the message's key, the same on every try; support-send posts it
     * once and returns the first message for a repeat.
     */
    requestKey?: string;
    /** #4734 (staff sends): refuse instead of posting when a teammate has the chat. */
    holderCheck?: boolean;
  } = {},
): Promise<SupportSendResult> {
  const trimmed = content.trim();
  const attachmentIds = [...(options.attachmentIds ?? [])];
  if (trimmed.length === 0 && attachmentIds.length === 0) {
    throw new Error("Write a message before sending.");
  }
  const actorMode = options.actorMode ?? "requester";
  const body: Record<string, unknown> = { ticketId, content: trimmed, actorMode };
  if (attachmentIds.length > 0) body.attachmentIds = attachmentIds;
  if (actorMode === "staff" && options.isInternal === true) body.isInternal = true;
  if (options.requestKey !== undefined) body.requestKey = options.requestKey;
  if (actorMode === "staff" && options.holderCheck === true) body.holderCheck = true;

  let { data, error } = await supabase.functions.invoke("support-send", { body });
  // #4677 retest P4: a first send after the tab sat idle can carry an access
  // token that expired before the background refresh ran; support-send (and
  // the gateway's verify_jwt) answer 401 before writing anything. Refresh the
  // session once and send again; a second 401 is reported as usual.
  if (error && (error as FunctionErrorLike).context?.status === 401) {
    const { error: refreshError } = await supabase.auth.refreshSession();
    if (!refreshError) ({ data, error } = await supabase.functions.invoke("support-send", { body }));
  }
  if (error) throw await readSendError(error as FunctionErrorLike);
  if (data && typeof data === "object" && "error" in data) {
    const errVal = (data as { error?: unknown }).error;
    throw new SupportSendError(
      errVal === "ticket_closed" ? "ticket_closed" : "failed",
      typeof errVal === "string" ? errVal : "We couldn't send your message.",
    );
  }
  const result = (data ?? {}) as { message_id?: unknown; status?: unknown; reopened?: unknown };
  return {
    messageId: typeof result.message_id === "string" ? result.message_id : null,
    status: typeof result.status === "string" ? result.status : null,
    reopened: result.reopened === true,
  };
}
