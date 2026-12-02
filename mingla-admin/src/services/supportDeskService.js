// #4382 Wave 2 — the Support desk's reads and writes.
//
// Reads go straight to the tables under RLS (staff read every ticket, message
// and attachment). Every write is a gated RPC or the support-send edge
// function; nothing here inserts or updates a table from the browser.
// Attachments live in the PRIVATE support-attachments bucket and are only ever
// shown through signed links that last one hour.

import {
  invokeWithRefresh,
  isSessionExpiredError,
  SESSION_EXPIRED_MESSAGE,
  supabase,
} from "../lib/supabase";
import { extractFunctionError } from "../lib/edgeFunctionError";
import {
  ACTIVE_TICKET_CAP,
  ACTIVE_TICKET_STATUSES,
  CLOSED_PAGE_SIZE,
  DONE_TICKET_STATUSES,
} from "../lib/supportTicketMetrics";
import { WEBSITE_TOPIC, readyErrorMessage } from "../lib/websiteRequestModel";
import { inboxLookupsFromResults } from "../lib/supportInboxModel";

export const SUPPORT_ATTACHMENT_BUCKET = "support-attachments";
export const SIGNED_URL_SECONDS = 60 * 60;

const TICKET_COLUMNS = [
  "id", "ticket_number", "requester_user_id", "requester_segment", "subject",
  "status", "priority", "assigned_staff_id", "conversation_id", "brand_id",
  "visibility", "origin", "topic", "product_area", "client_meta",
  "imported_from", "last_sender_kind", "created_by", "created_at",
  "first_response_at", "resolved_at", "last_message_at", "next_update_at",
  "next_update_note", "support_workflow_revision",
].join(", ");
// (topic is in the list above: #4453 reads it to find website change requests.)

function unwrap(result, fallback) {
  if (result.error) throw new Error(result.error.message || fallback);
  return result.data;
}

const ID_CHUNK = 150; // keeps each `in.(...)` filter well under URL limits

function chunks(values, size = ID_CHUNK) {
  const out = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

/**
 * The inbox's tickets (#4382, tester P3d): EVERY active ticket (new, open,
 * pending) up to ACTIVE_TICKET_CAP, so an old open ticket never drops out of
 * the work views, plus the newest `closedLimit` resolved or closed tickets
 * (pages of CLOSED_PAGE_SIZE, "Load older"). Returns the rows with their image
 * and voice counts and the totals the page uses to say a view is partial:
 * { tickets, coverage: { activeLoaded, activeTotal, closedLoaded, closedTotal } }.
 */
export async function listSupportTickets({ closedLimit = CLOSED_PAGE_SIZE } = {}) {
  const [active, closed] = await Promise.all([
    supabase
      .from("support_tickets")
      .select(TICKET_COLUMNS, { count: "exact" })
      .in("status", ACTIVE_TICKET_STATUSES)
      .order("last_message_at", { ascending: false })
      .range(0, ACTIVE_TICKET_CAP - 1),
    supabase
      .from("support_tickets")
      .select(TICKET_COLUMNS, { count: "exact" })
      .in("status", DONE_TICKET_STATUSES)
      .order("last_message_at", { ascending: false })
      .range(0, Math.max(CLOSED_PAGE_SIZE, closedLimit) - 1),
  ]);
  const activeRows = unwrap(active, "Couldn't load the support inbox") || [];
  const closedRows = unwrap(closed, "Couldn't load resolved tickets") || [];
  const coverage = {
    activeLoaded: activeRows.length,
    activeTotal: typeof active.count === "number" ? active.count : activeRows.length,
    closedLoaded: closedRows.length,
    closedTotal: typeof closed.count === "number" ? closed.count : closedRows.length,
  };
  const tickets = [...activeRows, ...closedRows];
  if (tickets.length === 0) return { tickets: [], coverage };

  const byTicket = new Map();
  for (const ids of chunks(tickets.map((ticket) => ticket.id))) {
    const attachments = unwrap(
      await supabase
        .from("support_attachments")
        .select("ticket_id, kind, duration_ms, message_id")
        .in("ticket_id", ids)
        .not("message_id", "is", null)
        .limit(5000),
      "Couldn't load ticket attachments",
    ) || [];
    for (const row of attachments) {
      const entry = byTicket.get(row.ticket_id) || { image_count: 0, voice_ms: 0 };
      if (row.kind === "image") entry.image_count += 1;
      if (row.kind === "audio") entry.voice_ms += Number(row.duration_ms || 0);
      byTicket.set(row.ticket_id, entry);
    }
  }
  const websiteRequests = await loadWebsiteRequests(
    tickets.filter((ticket) => ticket.topic === WEBSITE_TOPIC).map((ticket) => ticket.id),
  );
  return {
    tickets: tickets.map((ticket) => ({
      ...ticket,
      image_count: byTicket.get(ticket.id)?.image_count || 0,
      voice_ms: byTicket.get(ticket.id)?.voice_ms || 0,
      website_request: websiteRequests.get(ticket.id) || null,
    })),
    coverage,
  };
}

/**
 * #4420 (step 5): one conversation by id, for an address that names one the
 * loaded list does not hold (an old resolved one). Same columns and counts as
 * the list rows; null when it does not exist or staff cannot read it.
 */
export async function getSupportTicket(id) {
  const row = unwrap(
    await supabase.from("support_tickets").select(TICKET_COLUMNS).eq("id", id).maybeSingle(),
    "Couldn't open that conversation",
  );
  if (!row) return null;
  const websiteRequests = await loadWebsiteRequests(row.topic === WEBSITE_TOPIC ? [row.id] : []);
  return { ...row, image_count: 0, voice_ms: 0, website_request: websiteRequests.get(row.id) || null };
}

/**
 * #4420 (step 5): the newest customer-visible message of each conversation, for
 * the list snippets: { [conversation_id]: message }. Internal notes are never
 * asked for (is_internal = false) and system lines are skipped, so a note's
 * words cannot reach a preview. Asks for at most 150 conversations at a time.
 */
export async function loadLastPublicMessages(conversationIds) {
  const ids = [...new Set((conversationIds || []).filter(Boolean))].slice(0, ID_CHUNK);
  if (ids.length === 0) return {};
  const rows = unwrap(
    await supabase
      .from("messages")
      .select("conversation_id, content, message_type, is_internal, sender_id, sender_role_snapshot, created_at")
      .in("conversation_id", ids)
      .eq("is_internal", false)
      .is("deleted_at", null)
      .neq("message_type", "system")
      .order("created_at", { ascending: false })
      .limit(ids.length * 6),
    "Couldn't load the message previews",
  ) || [];
  const latest = {};
  for (const row of rows) if (!latest[row.conversation_id]) latest[row.conversation_id] = row;
  return latest;
}

const WEBSITE_REQUEST_COLUMNS = [
  "ticket_id", "brand_id", "site_id", "requested_by", "page_path", "section_id",
  "section_label", "what", "why", "missing_capability", "draft_digest",
  "due_at", "ready_at", "ready_by", "ready_note", "created_at",
].join(", ");

/**
 * #4453 — the detail rows of these website change tickets, by ticket id. A
 * failed read (for example before the table exists) never blocks the inbox:
 * the tickets still list, without their request details.
 */
export async function loadWebsiteRequests(ticketIds) {
  const byTicket = new Map();
  for (const ids of chunks([...new Set((ticketIds || []).filter(Boolean))])) {
    const { data, error } = await supabase
      .from("support_website_requests")
      .select(WEBSITE_REQUEST_COLUMNS)
      .in("ticket_id", ids);
    if (error) {
      console.warn("[support desk] website request details unavailable:", error.message);
      return byTicket;
    }
    for (const row of data || []) byTicket.set(row.ticket_id, row);
  }
  return byTicket;
}

/**
 * #4453 — "Ready for review": the gated RPC posts the ready reply, moves the
 * ticket to Waiting and tells the owner (bell, push, email). Returns
 * { ok, data } or { ok:false, error, sessionExpired }. Never throws.
 */
export async function markWebsiteRequestReady(ticketId, note) {
  try {
    const trimmed = String(note || "").trim();
    const { data, error } = await supabase.rpc("issue_4453_website_request_ready", {
      p_ticket_id: ticketId,
      p_note: trimmed || null,
    });
    if (error) {
      if (isSessionExpiredError(error) || error.status === 401) {
        return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
      }
      return { ok: false, error: readyErrorMessage(error.message || error.code) };
    }
    return { ok: true, data };
  } catch (err) {
    if (isSessionExpiredError(err)) return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
    return { ok: false, error: readyErrorMessage(err?.message) };
  }
}

/**
 * Profiles (with segment) and every brand name, for the rows and filters.
 * #4226 Phase 2: the segment is the People classifier's (admin_people_lookup),
 * one owner with People and the person record.
 *
 * #4420 rework 3 (G1): never throws. The server lets only full admins call
 * admin_people_lookup, so for a Support teammate it is refused; a refused or
 * failed lookup is "no enrichment" (see inboxLookupsFromResults), and the
 * inbox still loads from the conversation rows. `missing` says what is absent.
 */
export async function loadInboxLookups(userIds) {
  const settle = (call) => Promise.resolve().then(call).catch((err) => (err instanceof Error ? err : new Error(String(err))));
  const [peoplePages, brands] = await Promise.all([
    Promise.all(chunks(userIds).map((ids) => settle(() => supabase.rpc("admin_people_lookup", { p_user_ids: ids, p_query: null })))),
    settle(() => supabase.from("brands").select("id, name").is("deleted_at", null).order("name", { ascending: true }).limit(2000)),
  ]);
  const out = inboxLookupsFromResults({ peoplePages, brands });
  if (out.missing.length) console.warn("[support desk] inbox shown without:", out.missing.join(", "));
  return out;
}

/** A ticket's thread with each message's attachments. */
export async function listTicketThread(ticket) {
  if (!ticket?.conversation_id) return [];
  const [messages, attachments] = await Promise.all([
    supabase
      .from("messages")
      .select("id, conversation_id, sender_id, content, message_type, created_at, deleted_at, is_internal, sender_display_name_snapshot, sender_role_snapshot")
      .eq("conversation_id", ticket.conversation_id)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(500),
    supabase
      .from("support_attachments")
      .select("id, message_id, storage_path, kind, mime, bytes, width, height, duration_ms, is_internal, import_copied_at, import_source_path, created_at")
      .eq("ticket_id", ticket.id)
      .not("message_id", "is", null)
      .order("created_at", { ascending: true })
      .limit(500),
  ]);
  const messageRows = unwrap(messages, "Couldn't load the conversation") || [];
  const attachmentRows = unwrap(attachments, "Couldn't load the attachments") || [];
  const byMessage = new Map();
  for (const row of attachmentRows) {
    const list = byMessage.get(row.message_id) || [];
    list.push(row);
    byMessage.set(row.message_id, list);
  }
  return messageRows.map((message) => ({ ...message, attachments: byMessage.get(message.id) || [] }));
}

/**
 * One-hour signed links for these storage paths: { [path]: url }. A path the
 * store refuses (for example a beta feedback file not copied yet) is left out.
 */
export async function signAttachmentUrls(paths) {
  const unique = [...new Set((paths || []).filter(Boolean))];
  if (unique.length === 0) return {};
  const { data, error } = await supabase.storage
    .from(SUPPORT_ATTACHMENT_BUCKET)
    .createSignedUrls(unique, SIGNED_URL_SECONDS);
  if (error) throw new Error(error.message || "Couldn't open the attachments");
  return Object.fromEntries((data || []).filter((row) => row.signedUrl && !row.error).map((row) => [row.path, row.signedUrl]));
}

/**
 * Register one prepared image for a ticket (or a ticket still being written,
 * by its client request id), then upload it to the exact path the server
 * chose. Returns the attachment id.
 */
export async function uploadSupportImage({ ticketId, blob, mime, width, height, isInternal, onProgress }) {
  const registered = unwrap(
    await supabase.rpc("issue_4382_register_support_attachment", {
      p_ticket_id: ticketId,
      p_kind: "image",
      p_mime: mime,
      p_bytes: blob.size,
      p_width: width,
      p_height: height,
      p_duration_ms: null,
      p_is_internal: Boolean(isInternal),
    }),
    "Couldn't start the upload",
  );
  onProgress?.(0.15);
  const { error } = await supabase.storage
    .from(registered.bucket || SUPPORT_ATTACHMENT_BUCKET)
    .upload(registered.storage_path, blob, { contentType: mime, upsert: false, cacheControl: "3600" });
  if (error) throw new Error(error.message || "The upload didn't finish");
  onProgress?.(1);
  return registered.attachment_id;
}

/** A support-* function that is not deployed yet: say so, never crash. */
function notDeployed(name) {
  return `Support actions aren't live yet. "${name}" isn't deployed, so this can't be saved until the support functions ship.`;
}

const SEND_ERRORS = {
  ticket_closed: "This ticket is closed, so it can't take new messages.",
  content_required: "Write a message or add an image first.",
  attachment_not_available: "One of the images isn't available any more. Remove it and add it again.",
  attachment_not_uploaded: "An image didn't finish uploading. Remove it, add it again and send.",
  next_update_must_be_future: "Pick a time in the future for the next update.",
  next_update_note_required: "Say what you'll do before then.",
  too_many_attachments: "Up to 10 images per message.",
};

/**
 * Call support-send. Returns { ok, data } or { ok:false, error, sessionExpired }.
 * Never throws.
 */
export async function sendSupportMessage(body) {
  try {
    const { data, error } = await invokeWithRefresh("support-send", { body });
    if (error) {
      const status = error?.context?.status ?? error?.status;
      if (status === 404) return { ok: false, error: notDeployed("support-send") };
      if (isSessionExpiredError(error) || status === 401) {
        return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
      }
      const raw = await extractFunctionError(error, "Couldn't send");
      const key = Object.keys(SEND_ERRORS).find((code) => String(raw).includes(code));
      return { ok: false, error: key ? SEND_ERRORS[key] : raw };
    }
    return { ok: true, data };
  } catch (err) {
    if (isSessionExpiredError(err)) return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
    return { ok: false, error: err?.message || "Couldn't send" };
  }
}

/** Invoke another support-* function (claim, status) with the same shape. */
export async function invokeSupportFunction(name, body) {
  try {
    const { data, error } = await invokeWithRefresh(name, { body });
    if (error) {
      const status = error?.context?.status ?? error?.status;
      if (status === 404) return { ok: false, error: notDeployed(name) };
      if (isSessionExpiredError(error) || status === 401) {
        return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
      }
      return { ok: false, error: await extractFunctionError(error, `${name} failed`) };
    }
    return { ok: true, data };
  } catch (err) {
    if (isSessionExpiredError(err)) return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
    return { ok: false, error: err?.message || `${name} failed` };
  }
}

/**
 * #4677 live support: Take it (and Take over) through support-claim. The
 * server refuses a conversation someone else holds unless takeOver is true:
 * that answer is { ok: false, held: true, holderName }, so the panel can ask
 * "Kunle has this. Take over?". The claimer becomes the request's first
 * owner on the server (claim_support_ticket and the owner sync).
 */
export async function claimSupportConversation(ticketId, { takeOver = false } = {}) {
  const body = takeOver ? { ticketId, takeOver: true } : { ticketId };
  try {
    const { data, error } = await invokeWithRefresh("support-claim", { body });
    if (error) {
      const status = error?.context?.status ?? error?.status;
      if (status === 409) {
        let parsed = null;
        try { parsed = typeof error?.context?.json === "function" ? await error.context.json() : null; } catch { parsed = null; }
        const holderName = typeof parsed?.holder_name === "string" && parsed.holder_name.trim() ? parsed.holder_name.trim() : null;
        return { ok: false, held: true, holderName, error: `${holderName || "Someone else"} has this.` };
      }
      if (status === 404) return { ok: false, error: notDeployed("support-claim") };
      if (isSessionExpiredError(error) || status === 401) {
        return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
      }
      return { ok: false, error: await extractFunctionError(error, "support-claim failed") };
    }
    return { ok: true, data };
  } catch (err) {
    if (isSessionExpiredError(err)) return { ok: false, sessionExpired: true, error: SESSION_EXPIRED_MESSAGE };
    return { ok: false, error: err?.message || "support-claim failed" };
  }
}

/** People for the New ticket form: name, username or email contains `query`. */
export async function searchPeople(query) {
  const text = String(query || "").trim();
  if (text.length < 2) return [];
  return unwrap(
    await supabase.rpc("admin_people_lookup", { p_user_ids: null, p_query: text }),
    "Couldn't search people",
  ) || [];
}

/** One person's support tickets, newest first (People drawer). */
export async function listPersonSupportTickets(userId) {
  if (!userId) return [];
  return unwrap(
    await supabase
      .from("support_tickets")
      .select("id, ticket_number, subject, status, visibility, origin, requester_segment, last_message_at, created_at")
      .eq("requester_user_id", userId)
      .order("last_message_at", { ascending: false })
      .limit(50),
    "Couldn't load this person's support tickets",
  ) || [];
}
