// Issue #3802 (Wave 1) — the ONLY caller of the crm_* server functions.
//
// No other file in the admin app may call a crm_ function (a test pins this).
// The Hosts and Creators tables have no client access at all: every read and
// write goes through these functions, which check the person's role, record
// who did it and are safe to repeat. The agent connector (a later wave) calls
// the same functions.
//
// Every function here returns the server's data or throws a CrmError carrying
// { token, message, detail } — never a raw database or network error.
// Invariant: I-PROPOSED-3802-CRM-HAS-ONE-FUNCTION-WRITE-PATH.

import { supabase } from "../lib/supabase";
import { parseServerError } from "../lib/crmModel";
import { createBoardLoader } from "../lib/crmBoardLoader";

export class CrmError extends Error {
  constructor({ token, message, detail }) {
    // The message is the server's own sentence or nothing. It is NEVER the
    // token: a token is not something to show a person (lib/crmModel.js turns
    // it into words).
    super(typeof message === "string" ? message : "");
    this.name = "CrmError";
    this.token = token;
    this.detail = detail || "";
  }
}

/** A fresh key per new request; the same key again changes nothing on the server. */
export function newRequestKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`.padEnd(12, "0");
}

async function call(run) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new CrmError({ token: "network", message: "" });
  }
  let result;
  try {
    result = await run();
  } catch (err) {
    console.error("[crm] request failed:", err?.message || err);
    throw new CrmError(parseServerError(err));
  }
  if (result.error) {
    const parsed = parseServerError(result.error);
    if (parsed.token === "unknown" || parsed.token === "not_ready") {
      console.error("[crm] server refused:", result.error.code, result.error.message);
    }
    throw new CrmError(parsed);
  }
  return result.data;
}

export function fetchConfig() {
  return call(() => supabase.rpc("crm_config"));
}

export function listRecords(pipeline) {
  return call(() => supabase.rpc("crm_records_list", { p_pipeline: pipeline }));
}

export function getRecord(id) {
  return call(() => supabase.rpc("crm_record_get", { p_id: id }));
}

export function duplicateCheck(pipeline, name, excludeId = null) {
  return call(() =>
    supabase.rpc("crm_duplicate_check", { p_pipeline: pipeline, p_name: name, p_exclude: excludeId })
  );
}

/** kind: "brand" | "place". Returns { kind, results }. */
export function linkSearch(kind, query) {
  return call(() => supabase.rpc("crm_link_search", { p_kind: kind, p_query: query }));
}

/** Returns { status: "created", record, moved_to } or { status: "duplicate", existing }. */
export function createRecord(pipeline, fields, requestKey) {
  return call(() =>
    supabase.rpc("crm_record_create", {
      p_pipeline: pipeline,
      p_fields: fields,
      p_request_key: requestKey || newRequestKey(),
    })
  );
}

/** Returns { record, changed, moved_to }. */
export function updateRecord(id, changes) {
  return call(() => supabase.rpc("crm_record_update", { p_id: id, p_changes: changes }));
}

/**
 * Returns { record, changed, activity_id }. `expectedFrom` is the stage the
 * card was in when the person chose to move it: the server refuses the move
 * (stage_changed) if the card has moved since, so two people can never move
 * one card to different stages at once. It is sent on every move.
 */
export function moveStage(id, toStage, reason = null, expectedFrom = null) {
  return call(() =>
    supabase.rpc("crm_record_move_stage", {
      p_id: id,
      p_to: toStage,
      p_reason: reason,
      p_expected_from: expectedFrom,
    })
  );
}

/** Returns { record, changed }. */
export function undoStageMove(activityId) {
  return call(() => supabase.rpc("crm_record_undo_stage_move", { p_activity_id: activityId }));
}

/** Returns { record, changed }. */
export function setOwners(id, ownerEmails) {
  return call(() =>
    supabase.rpc("crm_record_set_owners", { p_id: id, p_owner_emails: ownerEmails })
  );
}

/**
 * #4571 W3: owners (1 to 10 once there is one) and watchers (0 to 10) in one
 * step; nobody both. `expectedUpdatedAt` is the card's updated_at as read.
 */
export function setRecordPeople(id, ownerEmails, watcherEmails, expectedUpdatedAt = null) {
  return call(() =>
    supabase.rpc("crm_record_set_people", {
      p_id: id, p_owner_emails: ownerEmails, p_watcher_emails: watcherEmails, p_expected_updated_at: expectedUpdatedAt,
    })
  );
}

/** #4571 W3: every open or recently closed Work card and subtask pointing at a record. */
export function recordWork(id) {
  return call(() => supabase.rpc("crm_record_work", { p_id: id }));
}

/** #4571 W3: My calls today, in the SOP order. `today` is the viewer's day. */
export function callsQueue(today) {
  return call(() => supabase.rpc("crm_calls_queue", { p_today: today || null }));
}

/** #4571 W3: a handle's follower count, as a person read it (null clears it). */
export function setFollowers(identifierId, followers) {
  return call(() => supabase.rpc("crm_identifier_set_followers", { p_identifier_id: identifierId, p_followers: followers }));
}

/** entry: { kind: "note", body } or { kind: "touch", channel, direction, ... }. */
export function logActivity(id, entry, requestKey) {
  return call(() =>
    supabase.rpc("crm_record_log", {
      p_id: id,
      p_entry: entry,
      p_request_key: requestKey || newRequestKey(),
    })
  );
}

/** Owner and admin only (the server refuses everyone else). */
export function deleteRecord(id) {
  return call(() => supabase.rpc("crm_record_delete", { p_id: id }));
}

/** Owner and admin only. The Undo after a delete. */
export function restoreRecord(id) {
  return call(() => supabase.rpc("crm_record_restore", { p_id: id }));
}

// ── Homes, targets and Beta leads (issue #3802, Wave 1) ────────────────────

/** The numbers on a role home. `today` is the viewer's own day, YYYY-MM-DD. */
export function fetchHomeSummary(today) {
  return call(() => supabase.rpc("crm_home_summary", { p_today: today || null }));
}

/** The team dashboard. Owner and admin only (the server refuses everyone else). */
export function fetchTeamSummary(today) {
  return call(() => supabase.rpc("crm_team_summary", { p_today: today || null }));
}

/**
 * Issue #4130 — the Team dashboard's numbers for a period and the one before
 * it (hosts contacted and onboarded, stage moves, beta leads). Owner and
 * admin only.
 */
export function fetchTeamPulse(from, to) {
  return call(() => supabase.rpc("crm_team_pulse", { p_from: from, p_to: to }));
}

/**
 * Set, change or remove (monthlyTarget = null) one monthly host target.
 * Owner and admin only. Returns { changed, previous, target }.
 */
export function setTarget(regionId, icp, monthlyTarget) {
  return call(() =>
    supabase.rpc("crm_target_set", {
      p_region_id: regionId,
      p_icp: icp,
      p_monthly_target: monthlyTarget ?? null,
    })
  );
}

/** Returns { leads, total, new_count, truncated }. */
export function listBetaLeads() {
  return call(() => supabase.rpc("crm_beta_leads_list"));
}

/**
 * Add one beta lead to Hosts. Safe to repeat: a lead becomes at most one
 * host. Returns { status: created | exists | linked | duplicate, record, ... }.
 */
export function betaLeadToHost(leadId) {
  return call(() => supabase.rpc("crm_beta_lead_to_host", { p_lead_id: leadId }));
}

/**
 * Whether each of 1 to 50 candidates ({ name?, identifiers? }) is new, already
 * in the pipeline, or marked with a contact rule. Returns
 * { pipeline, results, counts }. Reads only.
 */
export function contactCheck(pipeline, candidates) {
  return call(() => supabase.rpc("crm_contact_check", { p_pipeline: pipeline, p_candidates: candidates }));
}

// #4571 W4: booked demos and host cards. Needs linking, the Hosts banner count
// and a person's link decisions. The answers never carry an email or a phone.
export function demoInbox() {
  return call(() => supabase.rpc("crm_demo_inbox"));
}

export function demoInboxCount() {
  return call(() => supabase.rpc("crm_demo_inbox_count"));
}

export function demoSuggestions(bookingId) {
  return call(() => supabase.rpc("crm_demo_suggestions", { p_booking_id: bookingId }));
}

/** source: confirmed_suggestion (Confirm) or picked (Pick another host). */
export function demoLink(bookingId, recordId, source) {
  return call(() => supabase.rpc("crm_demo_link", { p_booking_id: bookingId, p_record_id: recordId, p_source: source }));
}

export function demoCreateRecord(bookingId) {
  return call(() => supabase.rpc("crm_demo_create_record", { p_booking_id: bookingId }));
}

export function demoNotAHost(bookingId) {
  return call(() => supabase.rpc("crm_demo_not_a_host", { p_booking_id: bookingId }));
}

export function demoUnlink(bookingId) {
  return call(() => supabase.rpc("crm_demo_unlink", { p_booking_id: bookingId }));
}

// #4571 W6a: Archived and Merge (people only; the server refuses an agent).
export function archiveRecord(id, reason) {
  return call(() => supabase.rpc("crm_record_archive", { p_id: id, p_reason: reason }));
}
export function unarchiveRecord(id) {
  return call(() => supabase.rpc("crm_record_unarchive", { p_id: id }));
}
export function listArchived(pipeline) {
  return call(() => supabase.rpc("crm_records_archived_list", { p_pipeline: pipeline }));
}
export function mergeRecords(keepId, dropId, requestKey) {
  return call(() => supabase.rpc("crm_record_merge", { p_keep: keepId, p_drop: dropId, p_request_key: requestKey }));
}
export function unmergeRecords(mergeId) {
  return call(() => supabase.rpc("crm_record_unmerge", { p_merge_id: mergeId }));
}
export function recordMerges(id) {
  return call(() => supabase.rpc("crm_record_merges_json", { p_id: id }));
}
export function duplicatePairs(pipeline) {
  return call(() => supabase.rpc("crm_duplicate_pairs", { p_pipeline: pipeline }));
}
// #4847 M27: "Not a duplicate" (with a reason) and its undo; people only.
export function dismissDuplicate(aId, bId, reason) {
  return call(() => supabase.rpc("crm_duplicate_dismiss", { p_a: aId, p_b: bId, p_reason: reason }));
}
export function undismissDuplicate(aId, bId) {
  return call(() => supabase.rpc("crm_duplicate_undismiss", { p_a: aId, p_b: bId }));
}
// #4847 M27: many brands and places on one card. Each answers { status, link_id, moved_to, record, links, duplicates }.
export function addCardLink(recordId, kind, targetId, requestKey = newRequestKey()) {
  return call(() => supabase.rpc("crm_record_link_add", { p_record: recordId, p_kind: kind, p_target: targetId, p_request_key: requestKey }));
}
export function removeCardLink(recordId, linkId, reason) {
  return call(() => supabase.rpc("crm_record_link_remove", { p_record: recordId, p_link_id: linkId, p_reason: reason }));
}
export function setMainCardLink(recordId, linkId) {
  return call(() => supabase.rpc("crm_record_link_set_main", { p_record: recordId, p_link_id: linkId }));
}

// #4571 W6b: the Team dashboard's weekly numbers (Lagos days), from the data.
export function fetchOutreachNumbers(from, to) {
  return call(() => supabase.rpc("crm_outreach_numbers", { p_from: from, p_to: to }));
}

// #4571 W6c: the nightly cadence sweep (owner or admin to read; owner to switch).
export function fetchSweepStatus(runId = null) {
  return call(() => supabase.rpc("crm_cadence_sweep_status", { p_run_id: runId }));
}
export function runSweepDryRun() {
  return call(() => supabase.rpc("crm_cadence_sweep_preview"));
}
export function configureSweep(mode, reportCardId = null) {
  return call(() => supabase.rpc("crm_cadence_sweep_configure", { p_mode: mode, p_report_card_id: reportCardId }));
}

// ── #4847 P4: the rebuilt Work screens ──────────────────────────────────
// Next up (S2), the Pipeline board per pipeline (S3, S33), Calls (S4), the
// host card (S6, S22, S24, S26, S33, S34), Up for grabs (S15), saved views
// (S18.8), Work › Settings (S35, S38). Every edit sends a reason; the server
// refuses one without it.
export function fetchNextUp(scope = "mine", owner = null) {
  return call(() => supabase.rpc("work_next_up", { p_owner: owner, p_scope: scope }));
}
// #4943: the board reads in pages (crm_board_page) and, between full reads, asks
// crm_board_stamp whether anything changed; unchanged, the cards on screen stay.
// crm_board_list stays the fallback until the paged read is deployed.
const loadBoard = createBoardLoader({
  page: (args) => call(() => supabase.rpc("crm_board_page", args)),
  stamp: () => call(() => supabase.rpc("crm_board_stamp")),
  whole: (pipeline) => call(() => supabase.rpc("crm_board_list", { p_pipeline: pipeline })),
});
export function fetchBoard(pipeline) {
  return loadBoard(pipeline);
}
export function previewMove(recordId, pipeline, to) {
  return call(() => supabase.rpc("crm_move_preview", { p_record: recordId, p_pipeline: pipeline, p_to: to }));
}
export function moveInPipeline(recordId, pipeline, to, { reason = null, expectedFrom = null, skipAutomations = false } = {}) {
  return call(() =>
    supabase.rpc("crm_record_move_stage", {
      p_id: recordId, p_to: to, p_reason: reason, p_expected_from: expectedFrom, p_pipeline: pipeline, p_skip_automations: !!skipAutomations,
    })
  );
}
export function fetchCalls(scope = "mine", owner = null, country = null) {
  return call(() => supabase.rpc("crm_calls_list", { p_scope: scope, p_owner: owner, p_country: country }));
}
export function placePoolLoad(cityId, minScore, n, reason, dryRun) {
  return call(() => supabase.rpc("crm_place_pool_load", { p_city: cityId, p_min_score: minScore, p_n: n, p_reason: reason, p_dry_run: dryRun }));
}
export function winback(reasons, n, reason, dryRun) {
  return call(() => supabase.rpc("crm_winback", { p_reasons: reasons, p_n: n, p_reason: reason, p_dry_run: dryRun }));
}
export function pickUp(recordId, pipeline) {
  return call(() => supabase.rpc("crm_record_pick_up", { p_record: recordId, p_pipeline: pipeline }));
}
export function assignTo(recordId, pipeline, email, reason = null) {
  return call(() => supabase.rpc("crm_record_assign", { p_record: recordId, p_pipeline: pipeline, p_email: email, p_reason: reason }));
}
export function ownerLoads() {
  return call(() => supabase.rpc("crm_owner_loads"));
}
export function clearAlert(alertId, reason) {
  return call(() => supabase.rpc("crm_alert_clear", { p_alert: alertId, p_reason: reason }));
}
export function setDemoOutcome(bookingId, outcome, reason) {
  return call(() => supabase.rpc("crm_demo_set_outcome", { p_booking: bookingId, p_outcome: outcome, p_reason: reason }));
}
// #4847 S8 (M55): touches and demo outcomes. The card's touch line, the six-touch "mark Lost?" (confirm or dismiss),
// Needs an outcome (mine or team), and Work › Settings › Touches. Each server function checks the person again.
export function fetchTouches(recordId) {
  return call(() => supabase.rpc("touches_card", { p_record: recordId }));
}
export function decideLostSuggestion(recordId, decision, reason = null) {
  return call(() => supabase.rpc("touches_lost_decide", { p_record: recordId, p_decision: decision, p_reason: reason }));
}
export function fetchDemosNeedingOutcome(scope = "mine") {
  return call(() => supabase.rpc("demo_outcome_needing", { p_scope: scope }));
}
export function fetchTouchRules() {
  return call(() => supabase.rpc("touches_rules_get"));
}
export function setTouchRules(patch, reason) {
  return call(() => supabase.rpc("touches_rules_set", { p_patch: patch, p_reason: reason }));
}
// #4847 M41/M42: the next-action engine. One next action per open host card (the Next line, Next up,
// the Pipeline marks), push to a new time with a reason, hand to someone, the call schedule, conversion.
export function fetchNextAction(recordId) {
  return call(() => supabase.rpc("crm_next_action_get", { p_record: recordId }));
}
export function pushNextAction(recordId, dueIso, reason) {
  return call(() => supabase.rpc("crm_next_action_push", { p_record: recordId, p_due: dueIso, p_reason: reason }));
}
export function handNextAction(recordId, email, reason = null) {
  return call(() => supabase.rpc("crm_next_action_hand", { p_record: recordId, p_email: email, p_reason: reason }));
}
export function fetchNextActionsBoard() {
  return call(() => supabase.rpc("crm_next_actions_board"));
}
export function fetchCallSchedule() {
  return call(() => supabase.rpc("crm_call_schedule_get"));
}
export function setCallSchedule(patch, reason = null) {
  return call(() => supabase.rpc("crm_call_schedule_set", { p_patch: patch, p_reason: reason }));
}
// #4847 S10: Work › Settings: the "Review tool lead" task for new free-tool cards (off by default; owner or admin, with a reason).
export function fetchToolCardsSettings() {
  return call(() => supabase.rpc("tool_cards_settings_get"));
}
export function setToolCardsNextAction(on, reason) {
  return call(() => supabase.rpc("tool_cards_settings_set", { p_on: on, p_reason: reason }));
}
export function fetchConversion(days) {
  return call(() => supabase.rpc("crm_conversion", { p_days: days }));
}
// #4847 M38: a card's email threads, one thread (named by any email in it) and marking it read.
export function fetchCardEmailThreads(recordId) {
  return call(() => supabase.rpc("crm_card_email_threads", { p_record: recordId }));
}
export function fetchCardEmailThread(emailId) {
  return call(() => supabase.rpc("crm_card_email_thread", { p_email: emailId }));
}
export function markCardEmailThreadRead(emailId) {
  return call(() => supabase.rpc("crm_card_email_thread_read", { p_email: emailId }));
}
export function fetchHistory(recordId, { filter = null, pipeline = null, before = null, limit = 30 } = {}) {
  return call(() => supabase.rpc("crm_history", { p_record: recordId, p_filter: filter, p_pipeline: pipeline, p_before: before, p_limit: limit }));
}
export function fetchRecordPipelines(recordId) {
  return call(() => supabase.rpc("crm_record_pipelines_get", { p_record: recordId }));
}
export function addToPipeline(recordId, pipeline, stage, reason) {
  return call(() => supabase.rpc("crm_record_pipeline_add", { p_record: recordId, p_pipeline: pipeline, p_stage: stage, p_reason: reason }));
}
export function parkRecord(recordId, pipeline, until, reason) {
  return call(() => supabase.rpc("crm_record_park", { p_record: recordId, p_pipeline: pipeline, p_until: until, p_reason: reason }));
}
export function unparkRecord(recordId, pipeline, reason) {
  return call(() => supabase.rpc("crm_record_unpark", { p_record: recordId, p_pipeline: pipeline, p_reason: reason }));
}
export function setOwnersInPipeline(recordId, pipeline, emails, main, reason) {
  return call(() => supabase.rpc("crm_record_owners_set", { p_id: recordId, p_pipeline: pipeline, p_owner_emails: emails, p_main: main, p_reason: reason }));
}
export function setIcps(recordId, pipeline, icps, main, reason) {
  return call(() => supabase.rpc("crm_record_icp_set", { p_record: recordId, p_pipeline: pipeline, p_icps: icps, p_main: main, p_reason: reason }));
}
export function createIcpAndSet(recordId, pipeline, label, reason) {
  return call(() => supabase.rpc("crm_icp_create_and_set", { p_record: recordId, p_pipeline: pipeline, p_label: label, p_reason: reason }));
}
export function similarIcps(pipeline, text) {
  return call(() => supabase.rpc("crm_icp_similar", { p_pipeline: pipeline, p_text: text }));
}
export function gradeCard(recordId, pipeline) {
  return call(() => supabase.rpc("grading_card_get", { p_record: recordId, p_pipeline: pipeline }));
}
export function saveAnswers(recordId, pipeline, answers, source = "panel") {
  return call(() => supabase.rpc("grading_answers_save", { p_record: recordId, p_pipeline: pipeline, p_answers: answers, p_source: source, p_dates: null }));
}
export function gradeByHand(recordId, pipeline, grade, reason) {
  return call(() => supabase.rpc("crm_record_set_grade_by_hand", { p_record: recordId, p_pipeline: pipeline, p_grade: grade, p_reason: reason }));
}
export function fetchRubrics(pipeline) {
  return call(() => supabase.rpc("grading_rubrics_get", { p_pipeline: pipeline }));
}
export function identifierMatches(pipeline, idents) {
  return call(() => supabase.rpc("crm_identifier_matches", { p_pipeline: pipeline, p_idents: idents, p_exclude: null }));
}
// #4847 S14.6: saved views are ops_ functions, so opsService.js (the one ops_ caller) sends them.
export { fetchSavedViews, saveView, deleteView } from "./opsService";
// Work › Settings › Stages (S35) and Lead rotation (S38).
export function fetchStagesAdmin(pipeline) {
  return call(() => supabase.rpc("crm_stages_admin", { p_pipeline: pipeline }));
}
export function stageRename(pipeline, id, label, hint, reason) {
  return call(() => supabase.rpc("crm_stage_rename", { p_pipeline: pipeline, p_id: id, p_label: label, p_hint: hint, p_reason: reason }));
}
export function stageMove(pipeline, ids, reason) {
  return call(() => supabase.rpc("crm_stage_move", { p_pipeline: pipeline, p_ids: ids, p_reason: reason }));
}
export function stageAdd(pipeline, label, after, hint, proofRule, reason) {
  return call(() => supabase.rpc("crm_stage_add", { p_pipeline: pipeline, p_label: label, p_after: after, p_hint: hint, p_proof_rule: proofRule, p_id: null, p_reason: reason }));
}
/** #4847 P9 (M25): what proves a move into a stage, with a reason; a new version. */
export function stageSetProof(pipeline, id, proofRule, reason) {
  return call(() => supabase.rpc("crm_stage_set_proof", { p_pipeline: pipeline, p_id: id, p_proof_rule: proofRule, p_reason: reason }));
}
export function stageRetire(pipeline, id, reason) {
  return call(() => supabase.rpc("crm_stage_retire", { p_pipeline: pipeline, p_id: id, p_reason: reason }));
}
export function stageRestore(versionId, reason) {
  return call(() => supabase.rpc("crm_stage_restore", { p_version_id: versionId, p_reason: reason }));
}
export function fetchRotation(country) {
  return call(() => supabase.rpc("crm_rotation_get", { p_country: country }));
}
export function rotationAdd(country, email, reason) {
  return call(() => supabase.rpc("crm_rotation_add", { p_country: country, p_email: email, p_reason: reason }));
}
export function rotationRemove(country, email, reason) {
  return call(() => supabase.rpc("crm_rotation_remove", { p_country: country, p_email: email, p_reason: reason }));
}
export function rotationPause(country, email, until, reason) {
  return call(() => supabase.rpc("crm_rotation_pause", { p_country: country, p_email: email, p_until: until, p_reason: reason }));
}
export function rotationUnpause(country, email, reason) {
  return call(() => supabase.rpc("crm_rotation_unpause", { p_country: country, p_email: email, p_reason: reason }));
}
export function rotationMove(country, email, position, reason) {
  return call(() => supabase.rpc("crm_rotation_move", { p_country: country, p_email: email, p_position: position, p_reason: reason }));
}
export function fetchAutomations() {
  return call(() => supabase.rpc("automations_list"));
}
// #4847 U6 Grading (S8, S26, S27, S37). Anyone with the Hosts and creators
// area edits, with a reason; every save is a new version (Seth's answer 2).
export function fetchQuestions() {
  return call(() => supabase.rpc("grading_questions_get"));
}
export function saveRubric(pipeline, icp, payload, reason) {
  return call(() => supabase.rpc("grading_rubric_save", {
    p_pipeline: pipeline, p_icp: icp, p_questions: payload.questions, p_cutoffs: payload.cutoffs,
    p_rules: payload.rules, p_grade_actions: payload.grade_actions, p_reason: reason,
  }));
}
export function saveQuestion(key, formWording, callWording, answers, expiresRule, reason) {
  return call(() => supabase.rpc("grading_question_save", {
    p_key: key, p_form_wording: formWording, p_call_wording: callWording, p_answers: answers, p_expires_rule: expiresRule, p_reason: reason,
  }));
}
export function retireQuestion(key, reason) {
  return call(() => supabase.rpc("grading_question_retire", { p_key: key, p_reason: reason }));
}
export function sendToOwners(pipeline, stage, reason) {
  return call(() => supabase.rpc("grading_send_to_owners", { p_pipeline: pipeline, p_stage: stage, p_reason: reason }));
}
export function icpAdd(pipeline, label, copyFrom, reason) {
  return call(() => supabase.rpc("crm_icp_add", { p_pipeline: pipeline, p_label: label, p_id: null, p_copy_rubric_from: copyFrom || null, p_reason: reason, p_needs_rubric: !copyFrom }));
}
export function icpRename(pipeline, id, label, reason) {
  return call(() => supabase.rpc("crm_icp_rename", { p_pipeline: pipeline, p_id: id, p_label: label, p_reason: reason }));
}
export function icpRetire(pipeline, id, moveTo, reason) {
  return call(() => supabase.rpc("crm_icp_retire", { p_pipeline: pipeline, p_id: id, p_move_to: moveTo || null, p_reason: reason }));
}
export function gradingDoors(pipeline) {
  return call(() => supabase.rpc("grading_doors", { p_pipeline: pipeline }));
}
// #4847 U7 Automations (S23, S25). Card automations are edited here with a
// reason; a form's own automations stay in its form; system reminders change
// words and timing only (Q27).
export function fetchAutomation(id) {
  return call(() => supabase.rpc("automation_get", { p_id: id }));
}
export function saveAutomation(id, a, expectedRev, reason) {
  return call(() => supabase.rpc("automation_save", {
    p_id: id || null, p_name: a.name, p_origin: a.origin || "pipeline", p_trigger: a.trigger, p_filters: a.filters || {},
    p_flow: a.flow, p_stops: a.stops || {}, p_expected_rev: expectedRev ?? 0, p_reason: reason,
  }));
}
export function publishCardAutomation(id, expectedRev, reason) {
  return call(() => supabase.rpc("automation_publish", { p_id: id, p_expected_rev: expectedRev, p_reason: reason }));
}
export function setAutomationOn(id, on, reason) {
  return call(() => supabase.rpc("automation_set_on", { p_id: id, p_on: on, p_reason: reason }));
}
export function saveSystemAutomation(key, words, timing, reason) {
  return call(() => supabase.rpc("automation_system_save", { p_key: key, p_words: words, p_timing: timing, p_reason: reason }));
}
export function fetchAutomationSends(automationId = null, recordId = null, limit = 200) {
  return call(() => supabase.rpc("automation_sends", { p_automation: automationId, p_record: recordId, p_limit: limit }));
}
export function viewAutomationSend(id) {
  return call(() => supabase.rpc("automation_send_view", { p_send: id }));
}
/** S25: the sender's own renderer in preview mode (forms-admin "preview"); nothing is sent. */
export async function previewAutomationEmail(automationId, stepId, recordId = null) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new CrmError({ token: "network", message: "" });
  const { data, error } = await supabase.functions.invoke("forms-admin", { body: { action: "preview", automation_id: automationId, step_id: stepId, record_id: recordId || "" } });
  if (error) {
    let message = "";
    try { const body = await error.context?.json?.(); message = body?.message || ""; } catch { message = ""; }
    throw new CrmError({ token: "preview_failed", message: message || "The email could not be filled. The step is held until it can." });
  }
  return data;
}
/** #4847 S4.1: the weekly call target the Calls progress reads (Team dashboard sets it). */
export function setCallTarget(email, target, reason) {
  return call(() => supabase.rpc("outreach_call_target_set", { p_email: email, p_target: target, p_reason: reason }));
}
/** #4847 S16.2: the card's demo steps (history only since M28: a demo's Confirm and Reconfirm are Work cards now; no screen lists steps). */
export function fetchDemoSteps(recordId) {
  return call(() => supabase.rpc("crm_record_demo_steps", { p_record: recordId }));
}

// ── #4847 P6: calls, email, WhatsApp, the upload link, per-card runs ──────────────────

/** Edge functions answer {ok:false, code, message}; this keeps the server's sentence. */
async function invokeFn(name, body) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new CrmError({ token: "network", message: "" });
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let parsed = {};
    try { parsed = (await error.context?.json?.()) || {}; } catch { parsed = {}; }
    console.error(`[crm] ${name} refused:`, parsed.code || error.message);
    throw new CrmError({ token: parsed.code || "unknown", message: parsed.message || "" });
  }
  return data;
}

/** S29.7: the card's calls (summary, Play, Read transcript, Undo) and whether I may hear them. */
export function fetchRecordCalls(recordId) {
  return call(() => supabase.rpc("crm_record_calls", { p_record: recordId }));
}
export function fetchCallTranscript(callId) {
  return call(() => supabase.rpc("crm_call_transcript", { p_call: callId }));
}
export function undoCallOutcome(callId, reason = null) {
  return call(() => supabase.rpc("crm_call_undo", { p_call: callId, p_reason: reason }));
}
/** S29.8: calls on a number that is on no card. */
export function fetchUnlinkedCalls(limit = 50) {
  return call(() => supabase.rpc("crm_calls_unlinked", { p_limit: limit }));
}
export function linkCall(callId, recordId) {
  return call(() => supabase.rpc("crm_call_link", { p_call: callId, p_record: recordId }));
}
/** S29.2: a 5-minute link, only for admins and the card's owners (the database checks). */
export function playCallRecording(callId) {
  return invokeFn("call-recording-fetch", { action: "play", call_id: callId });
}
/** S29.10: the one-off PressOne back-fill (admins). */
export function runPressOneBackfill() {
  return invokeFn("pressone-backfill", {});
}

/** S10: a What we need link for a host card (30 days). */
export function createUploadLink(recordId) {
  return call(() => supabase.rpc("crm_upload_link_create", { p_record: recordId }));
}

/** S6.7, S23.20: what is running on the card, and Pause, Resume, Skip the next email, Stop. */
export function fetchCardRuns(recordId) {
  return call(() => supabase.rpc("automation_card_runs", { p_record: recordId }));
}
export function actOnCardRun(runId, action, { days = 7, reason = null } = {}) {
  return call(() => supabase.rpc("automation_card_run_act", { p_run: runId, p_action: action, p_days: days, p_reason: reason }));
}

/** S28.6: Messages › Email. */
export function fetchEmailInbox(scope = "mine", filter = "all", search = null) {
  return call(() => supabase.rpc("admin_email_inbox", { p_scope: scope, p_filter: filter, p_search: search, p_limit: 100 }));
}
/** #4847 M47: an email on no card (and the rest of its Gmail thread) goes onto a card. */
export function linkEmail(emailId, recordId) {
  return call(() => supabase.rpc("crm_email_link", { p_email: emailId, p_record: recordId }));
}
export function fetchEmailThread(thread) {
  return call(() => supabase.rpc("admin_email_thread", { p_thread: thread }));
}
export function fetchEmailBackfill() {
  return call(() => supabase.rpc("crm_email_backfill_status"));
}
export function gmailMailboxes(mailbox = null, enabled = null) {
  return call(() => supabase.rpc("gmail_sync_admin", { p_mailbox: mailbox, p_enabled: enabled }));
}

/** #4847: the From addresses a card email may use (own address on usemingla.com + shared ones), and the admin list. */
export function fetchEmailSenders() {
  return call(() => supabase.rpc("outreach_email_senders"));
}
/** #4847: owners and admins add / rename / switch on or off (p_remove: take off) a shared From address. */
export function setEmailSender(address, { label = null, enabled = null, remove = false } = {}) {
  return call(() => supabase.rpc("outreach_email_sender_set", { p_address: address, p_label: label, p_enabled: enabled, p_remove: remove }));
}

/** S39: Messages › WhatsApp. */
export function fetchWhatsAppInbox(scope = "mine", filter = "all", search = null, line = null) {
  // #4847 M48: an optional line (us, ng); null is every line.
  return call(() => supabase.rpc("whatsapp_inbox", { p_scope: scope, p_filter: filter, p_search: search, p_line: line }));
}
export function fetchWhatsAppThread(threadId) {
  return call(() => supabase.rpc("whatsapp_thread", { p_thread: threadId }));
}
export function markWhatsAppRead(threadId) {
  return call(() => supabase.rpc("whatsapp_thread_read", { p_thread: threadId }));
}
export function assignWhatsApp(threadId, email) {
  return call(() => supabase.rpc("whatsapp_thread_assign", { p_thread: threadId, p_email: email }));
}
export function linkWhatsApp(threadId, recordId) {
  return call(() => supabase.rpc("whatsapp_thread_link", { p_thread: threadId, p_record: recordId }));
}
export function fetchWhatsAppTemplates(threadId) {
  return call(() => supabase.rpc("whatsapp_templates_list", { p_thread: threadId }));
}
/** #4847 M47: the Messages › WhatsApp tab badge (chats with unread messages, on a card or not). */
export function fetchWhatsAppUnread() {
  return call(() => supabase.rpc("whatsapp_unread_count"));
}
/** #4847 M47: owners and admins switch the WhatsApp inbox on or off (logged). M48: per line (default Mingla US). */
export function setWhatsAppInboxLive(on, reason = null, lineKey = "us") {
  return call(() => supabase.rpc("whatsapp_inbox_live_set", { p_on: on, p_reason: reason, p_line_key: lineKey }));
}
/** #4847 M48: the WhatsApp lines (Health and settings): state, owner, senders, unread. */
export function fetchWhatsAppLines() {
  return call(() => supabase.rpc("whatsapp_lines_list"));
}
/** #4847 M48: owners and admins change a line's name, owner or senders (logged). */
export function updateWhatsAppLine(key, patch) {
  return call(() => supabase.rpc("whatsapp_line_update", { p_key: key, p_patch: patch }));
}
/** #4847 M48: Send from — find or make the chat for a number on a line. */
export function openWhatsAppThread(lineKey, number, recordId = null) {
  return call(() => supabase.rpc("whatsapp_thread_open", { p_line_key: lineKey, p_e164: number, p_record: recordId }));
}
/** #4847 M47: cards whose phone number has these digits (Link to a card). */
export function searchCardsByPhone(query) {
  return call(() => supabase.rpc("crm_card_phone_search", { p_query: query }));
}
/** The server refuses text outside 24 hours, after STOP and on Do not contact (S39.5, S39.11). */
export function sendWhatsApp(threadId, { kind = "text", body = "", template = null } = {}) {
  return invokeFn("whatsapp-send", { action: "send", thread_id: threadId, kind, body, template });
}
export function whatsAppMediaUrl(messageId) {
  return invokeFn("whatsapp-send", { action: "media_url", message_id: messageId });
}
/** S40: ringing for me (owner first, everyone with calls on after 10 s). */
export function fetchRinging() {
  return call(() => supabase.rpc("whatsapp_ringing_for_me"));
}
export function whatsAppCall(callId, step, sdp = null) {
  return invokeFn("whatsapp-send", { action: "call", call_id: callId, step, sdp });
}
/** S30.6: one exported chat (.txt). */
export function importWhatsAppExport(fileName, text, recordId = null) {
  return invokeFn("whatsapp-import", { file_name: fileName, text, record_id: recordId });
}
/** U7 Health: storage, cron, PressOne, call summaries, WhatsApp and webhooks. */
export function fetchOutreachHealth() {
  return call(() => supabase.rpc("outreach_health"));
}
/** S25: "Send me a test" for a card automation's email (to me only, "[Test]" first; a blank is refused). */
export function sendCardAutomationTest(automationId, stepId, recordId = null) {
  return invokeFn("forms-admin", { action: "test_card_email", automation_id: automationId, step_id: stepId, record_id: recordId || "" });
}

// ── #4847 S41: the Review queue (the data move) ──────────────────────────────
/** Batches with done of total (live), and one page of a batch's rows. */
export function fetchReviewQueue(batch, { show = "open", evidence = "any", offset = 0, limit = 25 } = {}) {
  return call(() => supabase.rpc("crm_review_queue", { p_batch: batch, p_show: show, p_evidence: evidence, p_offset: offset, p_limit: limit }));
}
/** One card: evidence, the suggestion and every stage with what it is missing. */
export function fetchReviewCard(recordId, pipeline = null) {
  return call(() => supabase.rpc("crm_review_card", { p_record: recordId, p_pipeline: pipeline }));
}
/** A person only (S41.11); the proof is checked from New lead. */
export function reviewConfirm(recordId, pipeline, stage, evidence, reason) {
  return call(() => supabase.rpc("crm_review_confirm", { p_record: recordId, p_pipeline: pipeline, p_stage: stage, p_evidence: evidence || [], p_reason: reason }));
}
/** S41.10: a page (up to 25) of cards with no evidence, to their suggestion, with one reason. */
export function reviewConfirmBulk(recordIds, pipeline, stage, reason) {
  return call(() => supabase.rpc("crm_review_confirm_bulk", { p_records: recordIds, p_pipeline: pipeline, p_stage: stage, p_reason: reason }));
}
/** #4847 M47: confirm every Needs review card whose suggested stage is the stage it is in (one reason, audited). */
export function reviewConfirmUnchanged(reason) {
  return call(() => supabase.rpc("crm_review_confirm_unchanged", { p_reason: reason }));
}
/** S41.9: the old stage comes back and the card needs review again. */
export function reviewUndo(recordId, pipeline, reason) {
  return call(() => supabase.rpc("crm_review_undo", { p_record: recordId, p_pipeline: pipeline || null, p_reason: reason }));
}
/** Admins: expected null is a preview (the count); otherwise the typed count must match. */
export function reviewUndoBatch(batch, since, expected, reason) {
  return call(() => supabase.rpc("crm_review_undo_batch", { p_batch: batch, p_since: since, p_expected: expected, p_reason: reason }));
}
/** #4847 M28: retired on the server (demo tasks stay Work cards); it moves nothing and no screen offers it. */
export function moveDemoCards(dryRun) {
  return call(() => supabase.rpc("crm_4847_move_demo_cards", { p_dry_run: dryRun }));
}
export function matchLeads(dryRun) {
  return call(() => supabase.rpc("crm_4847_match_leads", { p_dry_run: dryRun }));
}
export function linkLead(leadId, recordId, reason) {
  return call(() => supabase.rpc("crm_4847_lead_link", { p_lead: leadId, p_record: recordId, p_reason: reason }));
}
export function fetchMoveRuns() {
  return call(() => supabase.rpc("crm_4847_move_runs"));
}
export function undoMoveRun(runId, reason) {
  return call(() => supabase.rpc("crm_4847_move_undo", { p_run: runId, p_reason: reason }));
}

// ── #4847 M29: a host card is a person ──────────────────────────────────────
/** {person: "Name"} adds or renames the person; {person: null} marks "contact not known yet"; {business_name}. */
export function setPerson(recordId, changes) {
  return call(() => supabase.rpc("crm_record_set_person", { p_id: recordId, p_changes: changes }));
}
/** The Review batch "Host cards are people now": done of total and a page of rows. */
export function fetchPersonReview({ show = "open", offset = 0, limit = 25 } = {}) {
  return call(() => supabase.rpc("crm_person_review_queue", { p_show: show, p_offset: offset, p_limit: limit }));
}
/** Confirm keeps the cards as they are (1 to 25). A person only. */
export function personReviewConfirm(recordIds) {
  return call(() => supabase.rpc("crm_person_review_confirm", { p_records: recordIds }));
}
/** Fix: the person's name, or null for "contact not known yet". A person only. */
export function personReviewFix(recordId, person) {
  return call(() => supabase.rpc("crm_person_review_fix", { p_record: recordId, p_person: person || null }));
}

// #4847 B1 (M30): the card's Contacts: the host (name, rule, role) and their team on every brand they are on, by
// name and role only (never an email or a phone), plus the other host cards on those brands.
export function fetchHostContacts(recordId) {
  return call(() => supabase.rpc("crm_host_contacts", { p_record: recordId }));
}
