// Issue #4383 — the Communications screens' server calls. Every call goes
// through a SECURITY DEFINER RPC that checks who is calling first; every
// failure throws a CommunicationsError carrying the server code (no silent
// catch, never an empty list on failure).
//
// Each function names its RPC in its own `supabase.rpc("…")` call, so the
// screen contract test (issue_3988_tab_capability_contract) can see it.

import { supabase } from "../lib/supabase";
import { CommunicationsError } from "../lib/communicationsErrors";

function unwrap({ data, error }) {
  if (error) throw new CommunicationsError(error);
  return data;
}

const list = (rows) => (Array.isArray(rows) ? rows : []);

// ── Push ─────────────────────────────────────────────────────────────────────

export async function getPushAudienceCounts() {
  return unwrap(await supabase.rpc("issue_4383_push_preview"));
}

/** `push` is lib/pushPage.js pushPayload. No id makes a new one; no time saves a draft. */
export async function savePush(id, revision, push) {
  return unwrap(await supabase.rpc("admin_push_save_v1", { p_id: id, p_revision: revision, p_push: push }));
}

export async function sendPushNow(id, revision) {
  return unwrap(await supabase.rpc("issue_4383_push_send_now", { p_id: id, p_revision: revision }));
}

export async function cancelPush(id) {
  return unwrap(await supabase.rpc("issue_4383_push_cancel", { p_id: id }));
}

export async function sendPushTestToMe(id) {
  return unwrap(await supabase.rpc("issue_4383_push_test_to_me", { p_id: id }));
}

/**
 * Can the server test unsaved words, delete a draft and count who is still
 * waiting? `schedule` is admin_push_schedule_v1's answer. Until it says so,
 * Admin offers neither (the same way as customAlertsReady).
 */
export const pushExtrasReady = (schedule) => schedule?.push_ready === true;

/** One to your own phone with these unsaved words (lib/pushPage.js pushTestPayload). Saves nothing. */
export async function testPushWords(push) {
  return unwrap(await supabase.rpc("admin_push_test_v1", { p_push: push }));
}

/** Deletes a draft, or puts it back as it was (Undo). */
export async function deletePushDraft(id, deleted = true) {
  return unwrap(await supabase.rpc("admin_push_draft_delete_v1", { p_id: id, p_deleted: deleted }));
}

/** Leaves out everyone it hasn't reached. Answers the push plus `left_out`. */
export async function stopPush(id) {
  return unwrap(await supabase.rpc("admin_push_stop_v1", { p_id: id }));
}

export async function retryPushDelivery(campaignId) {
  return Number(unwrap(await supabase.rpc("issue_3720_admin_retry_announcement", { p_campaign_id: campaignId })) ?? 0);
}

export async function getPushHome() {
  return unwrap(await supabase.rpc("admin_push_home_v1"));
}

/** Every push that is a draft or has a time, however far ahead, and the last 100 others. */
export async function listPushes() {
  return unwrap(await supabase.rpc("issue_4383_push_list")) || [];
}

export async function getPushSchedule(days = 7, zone = "Africa/Lagos") {
  return unwrap(await supabase.rpc("admin_push_schedule_v1", { p_days: days, p_zone: zone }));
}

/** Pushes and past announcements, newest first, 50 at a time. `after` is the last answer's `next`. */
export async function getSentPushes({ audience = null, search = "", after = null } = {}) {
  return unwrap(await supabase.rpc("admin_push_sent_v1", {
    p_before: after?.before ?? null,
    p_before_id: after?.before_id ?? null,
    p_audience: audience,
    p_search: search.trim() || null,
  }));
}

// ── Mingla's own alerts ──────────────────────────────────────────────────────

export async function getPushAlerts() {
  return unwrap(await supabase.rpc("admin_push_alerts_v1"));
}

/** `changes` holds only what changed (lib/pushAlerts.js alertChanges, or { on }). Answers the alert as saved. */
export async function savePushAlert(id, revision, changes) {
  return unwrap(await supabase.rpc("admin_push_alert_save_v1", { p_id: id, p_revision: revision, p_changes: changes }));
}

export async function skipPushAlert(id, eventDateId, skip) {
  return unwrap(await supabase.rpc("admin_push_alert_skip_v1", { p_id: id, p_event_date_id: eventDateId, p_skip: skip }));
}

export async function testPushAlert(id, variant, words = null) {
  return unwrap(await supabase.rpc("admin_push_alert_test_v1", { p_id: id, p_variant: variant, p_title: words?.title ?? null, p_body: words?.body ?? null }));
}

// ── Roadmap ──────────────────────────────────────────────────────────────────

export async function scheduleRoadmapCard(cardId, goLiveAt, timezone) {
  return unwrap(await supabase.rpc("issue_4383_roadmap_schedule_card", { p_card_id: cardId, p_go_live_at: goLiveAt, p_timezone: timezone }));
}

export async function unscheduleRoadmapCard(cardId) {
  return unwrap(await supabase.rpc("issue_4383_roadmap_unschedule_card", { p_card_id: cardId }));
}

export async function scheduleRoadmapNotice(scheduledFor, timezone) {
  return unwrap(await supabase.rpc("issue_4383_roadmap_schedule_notice", { p_scheduled_for: scheduledFor, p_timezone: timezone }));
}

export async function cancelRoadmapNotice(id) {
  return unwrap(await supabase.rpc("issue_4383_roadmap_cancel_notice", { p_id: id }));
}

export async function listRoadmapScheduled() {
  const data = unwrap(await supabase.rpc("issue_4383_roadmap_scheduled_list"));
  return { cards: list(data?.cards), notices: list(data?.notices) };
}

// ── Overview ─────────────────────────────────────────────────────────────────

export async function listScheduledCommunications() {
  return list(unwrap(await supabase.rpc("issue_4383_scheduled_communications")));
}

export async function listCommunicationsFailures() {
  return list(unwrap(await supabase.rpc("issue_4383_communications_failures")));
}

// ── Email ────────────────────────────────────────────────────────────────────

export async function listScheduledEmails() {
  return list(unwrap(await supabase.rpc("issue_4383_email_scheduled_list")));
}
