/**
 * #3720 Slice F — admin Community RPCs (Slice E schema).
 *
 * Mutations go through SECURITY DEFINER RPCs only. List reads use PostgREST
 * under RLS (admins see drafts via is_admin_user() policies).
 */

import { invokeWithRefresh, SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from "../lib/supabase";
import { todayIso } from "../lib/opsModel";

function throwRpc(error) {
  if (!error) return;
  const msg = error.message || String(error);
  if (/not_authorized/i.test(msg))
    throw new Error("You need admin access for this action.");
  if (/not_found/i.test(msg)) throw new Error("That item was not found.");
  if (/invalid_title|invalid_lane|invalid_status|invalid_role/i.test(msg)) {
    throw new Error("Check the form fields and try again.");
  }
  if (/admin_use_is_admin_user/i.test(msg)) {
    throw new Error(
      "Admins already have full community access — do not add them as community staff.",
    );
  }
  throw new Error(msg);
}

// ── Announcements ────────────────────────────────────────────────────────────

export async function listAnnouncements() {
  const { data, error } = await supabase
    .from("community_announcements")
    .select(
      "id, title, body_md, status, published_at, author_user_id, created_at, updated_at",
    )
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function upsertAnnouncement({ id = null, title, bodyMd, actionLine = null, roadmapCardId = null }) {
  let { data, error } = await supabase.rpc("issue_3720_admin_upsert_announcement", {
    p_id: id,
    p_title: title,
    p_body_md: bodyMd,
    p_action_line: actionLine,
    p_roadmap_card_id: roadmapCardId,
  });
  if (error?.code === "PGRST202") {
    ({ data, error } = await supabase.rpc("community_upsert_announcement", {
      p_id: id,
      p_title: title,
      p_body_md: bodyMd,
    }));
  }
  throwRpc(error);
  return data;
}

export async function publishAnnouncement(id) {
  const { data, error } = await supabase.rpc("community_publish_announcement", {
    p_id: id,
  });
  throwRpc(error);
  return data;
}

export async function getAnnouncementNotificationStatus(campaignId = null) {
  const { data, error } = await supabase.rpc(
    "community_get_announcement_notification_status",
    { p_campaign_id: campaignId },
  );
  throwRpc(error);
  return data;
}

export async function listAnnouncementDeliveries() {
  const { data, error } = await supabase.rpc(
    "issue_3720_admin_announcement_deliveries",
  );
  throwRpc(error);
  return data ?? [];
}

export async function retryAnnouncementDelivery(campaignId) {
  const { data, error } = await supabase.rpc(
    "issue_3720_admin_retry_announcement",
    { p_campaign_id: campaignId },
  );
  throwRpc(error);
  return Number(data ?? 0);
}

export async function archiveAnnouncement(id) {
  const { data, error } = await supabase.rpc("community_archive_announcement", {
    p_id: id,
  });
  throwRpc(error);
  return data;
}

// ── Roadmap ──────────────────────────────────────────────────────────────────

// Internal notes are staff-only: the table grants signed-in users every column
// except internal_note, so Admin reads cards through this Admin-checked RPC.
export async function listRoadmapCards() {
  const { data, error } = await supabase.rpc("issue_3720_admin_list_roadmap_cards");
  if (error) throw error;
  return data ?? [];
}

export async function upsertRoadmapCard({
  id = null,
  publicTitle,
  publicBody = "",
  internalNote = "",
  lane = "now",
  status = "draft",
}) {
  const { data, error } = await supabase.rpc("community_upsert_roadmap_card", {
    p_id: id,
    p_public_title: publicTitle,
    p_public_body: publicBody,
    p_internal_note: internalNote,
    p_lane: lane,
    p_status: status,
  });
  throwRpc(error);
  return data;
}

export async function reorderRoadmap(orderedIds) {
  const { error } = await supabase.rpc("community_reorder_roadmap", {
    p_ordered_ids: orderedIds,
  });
  throwRpc(error);
}

export async function getRoadmapNotificationPreview() {
  const { data, error } = await supabase.rpc(
    "community_roadmap_notification_preview",
  );
  throwRpc(error);
  return data;
}

export async function notifyRoadmapChange(requestKey) {
  const { data, error } = await supabase.rpc(
    "community_notify_roadmap_change",
    { p_request_key: requestKey },
  );
  throwRpc(error);
  return data;
}

export async function getRoadmapNotificationStatus(campaignId = null) {
  const { data, error } = await supabase.rpc(
    "community_get_roadmap_notification_status",
    { p_campaign_id: campaignId },
  );
  throwRpc(error);
  return data;
}

// ── Community staff (retired by #3988) ───────────────────────────────────────
// The server now answers role_retired; kept for one release only.

export async function setCommunityStaff({
  userId,
  role,
  enabled = true,
  displayName = null,
}) {
  const { error } = await supabase.rpc("community_set_staff", {
    p_user_id: userId,
    p_role: role,
    p_enabled: enabled,
    p_display_name: displayName,
  });
  throwRpc(error);
}

// ── Community moderation ────────────────────────────────────────────────────

export async function listCommunityModerationQueue() {
  const { data, error } = await supabase.rpc(
    "issue_3720_community_moderation_queue",
  );
  throwRpc(error);
  return data ?? [];
}

export async function listAdminCommunityPosts(kind, filter = "all") {
  const { data, error } = await supabase.rpc("issue_3720_admin_list_posts", {
    p_kind: kind,
    p_filter: filter,
  });
  throwRpc(error);
  return data ?? [];
}

export async function updateAdminIdea({
  postId,
  status,
  publicResponse = "",
  mergeInto = null,
  promote = false,
}) {
  const { data, error } = await supabase.rpc("issue_3720_admin_update_idea", {
    p_post_id: postId,
    p_status: status,
    p_public_response: publicResponse,
    p_merge_into: mergeInto,
    p_promote: Boolean(promote),
  });
  throwRpc(error);
  return data;
}

export async function runAdminQuestionAction({ postId, action, answer = "" }) {
  const { data, error } = await supabase.rpc(
    "issue_3720_admin_question_action",
    { p_post_id: postId, p_action: action, p_answer: answer },
  );
  throwRpc(error);
  return data === true;
}

export async function listModerationWorkspace(section) {
  const { data, error } = await supabase.rpc(
    "issue_3720_admin_moderation_workspace",
    { p_section: section },
  );
  throwRpc(error);
  return data ?? [];
}

export async function runModerationAction({ queueType, recordId, action, reason = "" }) {
  const { data, error } = await supabase.rpc("issue_3720_admin_moderate", {
    p_queue_type: queueType,
    p_record_id: recordId,
    p_action: action,
    p_reason: reason,
  });
  throwRpc(error);
  return data === true;
}

export async function moderateCommunityItem({ queueType, recordId, action }) {
  const { data, error } = await supabase.rpc(
    "issue_3720_community_moderate",
    {
      p_queue_type: queueType,
      p_record_id: recordId,
      p_action: action,
    },
  );
  throwRpc(error);
  return data === true;
}

export async function getCommunityCutoverStatus() {
  const { data, error } = await supabase.rpc(
    "issue_3720_community_cutover_status",
  );
  throwRpc(error);
  return data;
}

export async function recordCommunityCutoverEvidence({ key, state, evidenceRef }) {
  const { data, error } = await supabase.rpc(
    "issue_3720_community_record_cutover_evidence",
    { p_key: key, p_state: state, p_evidence_ref: evidenceRef },
  );
  throwRpc(error);
  return data === true;
}

// ── Support online + availability ────────────────────────────────────────────

export async function fetchSupportIsOnline() {
  const { data, error } = await supabase.rpc("support_is_online");
  if (error) throw error;
  return Boolean(data);
}

export async function setSupportAvailable(available) {
  const { data, error } = await supabase.rpc("support_set_available", {
    p_available: Boolean(available),
  });
  if (error) throw error;
  return Boolean(data);
}

export async function listSupportStaffRoster() {
  const { data, error } = await supabase
    .from("support_staff")
    .select("user_id, role, enabled, available, display_name, updated_at")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function listAdminTeamRoster() {
  const { data, error } = await supabase.rpc("issue_3720_admin_team_roster");
  throwRpc(error);
  return data ?? [];
}

// ── #3988 People and roles ──────────────────────────────────────────────────
// One Community & Support role per teammate (off | teammate | lead), stored in
// support_staff and written only by these Owner/Admin RPCs. Errors are thrown
// as-is so the panel can say what happened from the server code.

export async function listPeopleAndPermissions() {
  const { data, error } = await supabase.rpc("issue_3988_admin_people");
  if (error) throw error;
  return data ?? [];
}

export async function setPeoplePermissions({ userId, role, displayName = null }) {
  const { data, error } = await supabase.rpc("issue_3988_set_permissions", {
    p_user_id: userId,
    p_role: role,
    p_display_name: displayName,
  });
  if (error) throw error;
  return Array.isArray(data) ? data[0] ?? null : data ?? null;
}

export async function removeOrphanStaff(userId) {
  const { data, error } = await supabase.rpc("issue_3988_remove_orphan_staff", {
    p_user_id: userId,
  });
  if (error) throw error;
  return Number(data || 0);
}

// ── Overview helpers ─────────────────────────────────────────────────────────

export async function countOpenSupportTickets() {
  const { count, error } = await supabase
    .from("support_tickets")
    .select("id", { count: "exact", head: true })
    .in("status", ["new", "open", "pending"]);
  if (error) throw error;
  return count ?? 0;
}

export async function countDraftAnnouncements() {
  const { count, error } = await supabase
    .from("community_announcements")
    .select("id", { count: "exact", head: true })
    .eq("status", "draft");
  if (error) throw error;
  return count ?? 0;
}

export async function getAdminCommunityOverview() {
  const { data, error } = await supabase.rpc("issue_3720_admin_overview");
  throwRpc(error);
  return data ?? {};
}

// ── Official Brand groups ───────────────────────────────────────────────────

export async function listOfficialBrandGroups() {
  const { data, error } = await supabase.rpc("issue_3720_list_brand_groups");
  if (error) throw error;
  return (data ?? []).map((group) => ({
    ...group,
    unread_count: Number(group.unread_count || 0),
    member_count: Number(group.member_count || 0),
  }));
}

export async function listOfficialBrandGroupMessages(conversationId) {
  const { data, error } = await supabase.rpc("issue_3720_list_brand_group_messages", {
    p_conversation_id: conversationId,
    p_limit: 200,
    p_before: null,
  });
  if (error) throw error;
  return (data ?? []).slice().reverse();
}

export async function markOfficialBrandGroupRead(conversationId) {
  const { error } = await supabase.rpc("issue_3720_mark_brand_group_read", {
    p_conversation_id: conversationId,
  });
  if (error) throw error;
}

// Retained for older admin clients while #3988 replaces the panel control.
export async function setOfficialBrandGroupWatch(conversationId, enabled) {
  const { data, error } = await supabase.rpc("issue_3720_set_brand_group_watch", {
    p_conversation_id: conversationId,
    p_enabled: Boolean(enabled),
  });
  if (error) throw error;
  return data === true;
}

export async function setOfficialBrandGroupMuted(conversationId, muted) {
  const { data, error } = await supabase.rpc("issue_3988_set_brand_group_muted", {
    p_conversation_id: conversationId,
    p_muted: Boolean(muted),
  });
  if (error) throw error;
  return data === true;
}

export async function sendOfficialBrandGroupMessage({
  conversationId,
  content,
  replyToId = null,
  relatedMessageIds = [],
}) {
  const { data, error } = await supabase.rpc("issue_3720_send_brand_group_message", {
    p_conversation_id: conversationId,
    p_content: content,
    p_reply_to_id: replyToId,
    p_related_message_ids: relatedMessageIds,
    p_actor_mode: "support",
  });
  if (error) throw error;
  return data;
}

const ALLOWED_FILE_MIMES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/gif",
  "video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-m4a",
  "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/plain", "text/csv", "application/csv",
]);

export async function prepareOfficialBrandGroupFiles(conversationId, files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 10) throw new Error("Choose up to 10 files at a time.");
  const total = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
  if (total > 250 * 1024 * 1024) throw new Error("Choose files totaling no more than 250 MB.");
  for (const file of files) {
    if (!ALLOWED_FILE_MIMES.has(String(file.type || "").toLowerCase())) throw new Error(`${file.name} is not a supported file type.`);
    if (file.size < 1 || file.size > 100 * 1024 * 1024) throw new Error(`${file.name} must be between 1 byte and 100 MB.`);
  }
  const { data, error } = await supabase.rpc("issue_3720_prepare_brand_group_files", {
    p_conversation_id: conversationId,
    p_actor_mode: "support",
    p_files: files.map((file) => ({ name: file.name, mime_type: file.type, size_bytes: file.size })),
  });
  if (error) throw error;
  return (data ?? []).map((row, index) => ({
    fileId: row.file_id,
    storagePath: row.storage_path,
    name: row.name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    file: files[index],
  }));
}

export async function uploadOfficialBrandGroupFile(prepared, onProgress) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("Your admin session expired. Sign in again to continue.");
  const path = prepared.storagePath.split("/").map(encodeURIComponent).join("/");
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${SUPABASE_URL}/storage/v1/object/brand-group-file-staging/${path}`);
    xhr.setRequestHeader("Authorization", `Bearer ${session.access_token}`);
    xhr.setRequestHeader("apikey", SUPABASE_ANON_KEY);
    xhr.setRequestHeader("Content-Type", prepared.mimeType);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    xhr.onerror = () => reject(new Error("Upload interrupted. Try again."));
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) || xhr.status === 409
      ? resolve()
      : reject(new Error("Upload failed. Try again."));
    xhr.send(prepared.file);
  });
  onProgress(1);
}

export async function finalizeOfficialBrandGroupFile(fileId) {
  return (await finalizeOfficialBrandGroupFileDetail(fileId)).messageId;
}

/** #4847 M31: the finished file's message and, when it is kept in the host library, its library row. */
export async function finalizeOfficialBrandGroupFileDetail(fileId) {
  const { data, error } = await invokeWithRefresh("brand-group-files", {
    body: { action: "finalize", file_id: fileId },
  });
  if (error) throw error;
  if (data?.code) throw new Error(data.code === "DRIVE_NOT_READY" ? "The shared Drive folder is still being prepared. Try again shortly." : "Couldn't finish this file. Try again.");
  return { messageId: data?.message_id ?? null, hostFileId: data?.host_file_id ?? null };
}

export async function openOfficialBrandGroupFile(fileId, { thumb = false } = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("Your admin session expired. Sign in again to continue.");
  // #4270 W7: the Media tab asks for the small thumbnail the Host app uses.
  const variant = thumb ? "&variant=thumb" : "";
  const response = await fetch(`${SUPABASE_URL}/functions/v1/brand-group-files?file_id=${encodeURIComponent(fileId)}${variant}`, {
    headers: { Authorization: `Bearer ${session.access_token}`, apikey: SUPABASE_ANON_KEY },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(response.status === 404 ? "You no longer have access to this file." : "Couldn't open this file.");
  return URL.createObjectURL(await response.blob());
}

// ── #4270 W7: the staff Brand group inbox ───────────────────────────────────
// Each throws the Supabase error; the panel says what failed.

/**
 * Who waits on Mingla Support and since when, and (Hosts and Creators access
 * only) each brand's host card, owners and plan. `withPlan: false` is the
 * light refresh after a message: no plan reads.
 */
export async function listBrandGroupInbox({ withPlan = true } = {}) {
  const { data, error } = await supabase.rpc("issue_4270_brand_group_inbox", {
    p_today: todayIso(),
    p_with_plan: withPlan,
  });
  if (error) throw error;
  return data ?? [];
}

/** The brand team by display name and role (never an address). */
export async function listBrandGroupPeople(conversationId) {
  const { data, error } = await supabase.rpc("issue_4270_brand_group_people", {
    p_conversation_id: conversationId,
  });
  if (error) throw error;
  return data ?? [];
}

/** How far each brand teammate has read (#4304), for "Seen by". */
export async function listBrandGroupReadState(conversationId) {
  const { data, error } = await supabase.rpc("issue_4304_list_brand_group_read_state", {
    p_conversation_id: conversationId,
  });
  if (error) throw error;
  return data ?? [];
}

/** Reactions on the loaded messages (#4304 scopes them to the group). */
export async function listBrandGroupReactions(messageIds) {
  if (!Array.isArray(messageIds) || messageIds.length === 0) return [];
  const { data, error } = await supabase
    .from("direct_message_reactions")
    .select("id, message_id, user_id, emoji")
    .in("message_id", [...messageIds]);
  if (error) throw error;
  return data ?? [];
}

export async function addBrandGroupReaction({ messageId, userId, emoji }) {
  const { data, error } = await supabase
    .from("direct_message_reactions")
    .insert({ message_id: messageId, user_id: userId, emoji })
    .select("id, message_id, user_id, emoji")
    .single();
  if (error) throw error;
  return data;
}

export async function removeBrandGroupReaction(rowId) {
  const { data, error } = await supabase
    .from("direct_message_reactions")
    .delete()
    .eq("id", rowId)
    .select("id");
  if (error) throw error;
  // A zero-row delete (already gone, or not yours) is not a silent success.
  if (!Array.isArray(data) || data.length === 0) throw new Error("That reaction was already removed.");
}

/** Photos and videos ("media") or files ("files") shared in a group, newest first. */
export async function listOfficialBrandGroupMedia(conversationId, kind, cursor = null) {
  const { data, error } = await supabase.rpc("issue_3988_list_brand_group_media", {
    p_conversation_id: conversationId,
    p_kind: kind === "files" ? "files" : "media",
    p_cursor_created_at: cursor?.createdAt ?? null,
    p_cursor_id: cursor?.id ?? null,
    p_limit: 60,
  });
  if (error) throw error;
  return {
    totals: { media: Number(data?.totals?.media || 0), files: Number(data?.totals?.files || 0) },
    rows: Array.isArray(data?.rows) ? data.rows : [],
    nextCursor: data?.nextCursor ?? null,
  };
}

// ── Reported enquiries (#4111) ──────────────────────────────────────────────
// Staff see an enquiry only while the brand or the guest has an open report
// on it (D8). The RPCs raise `forbidden` for anyone else and
// `report_not_found` once the report was already handled.

function throwEnquiryReportRpc(error, fallback) {
  if (!error) return;
  const msg = error.message || String(error);
  if (/forbidden/i.test(msg) || error.code === "42501") {
    throw new Error("You need a Community & Support role to review reported enquiries.");
  }
  if (/report_not_found/i.test(msg)) {
    throw new Error("This report was already handled by someone else. Refresh the list.");
  }
  throw new Error(msg || fallback);
}

export async function listReportedEnquiries() {
  const { data, error } = await supabase.rpc("admin_list_reported_enquiries", { p_limit: 100 });
  throwEnquiryReportRpc(error, "Couldn't load reported enquiries.");
  return Array.isArray(data) ? data : [];
}

export async function dismissEnquiryReport(enquiryId) {
  const { data, error } = await supabase.rpc("admin_enquiry_dismiss_report", { p_enquiry_id: enquiryId });
  throwEnquiryReportRpc(error, "Couldn't dismiss this report.");
  if (data !== true) throw new Error("Couldn't dismiss this report. Nothing changed. Try again.");
  return true;
}

export async function blockEnquirySenderEverywhere(enquiryId) {
  const { data, error } = await supabase.rpc("admin_enquiry_block_everywhere", { p_enquiry_id: enquiryId });
  throwEnquiryReportRpc(error, "Couldn't block this sender.");
  if (data !== true) throw new Error("Couldn't block this sender. Nothing changed. Try again.");
  return true;
}
