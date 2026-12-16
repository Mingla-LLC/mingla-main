// #4847 S4 — Admin › Flows. Every call returns the server's data or throws its
// error (the PostgREST code is kept, so the builder can tell a PT409 conflict
// from a failed check). No failure becomes an empty answer. Every gate (Website
// area for flows, CRM area for links, question sets and host types) is enforced
// again by the RPC; nothing here decides who may do what.
//
// Reads are M53 (flows_*); writes are M51 (admin_flow_*, flow_token_*). Forms
// that have not been turned into flows yet still use the Forms service.
import { supabase } from "../lib/supabase";
import { FormsError, getForm } from "./formsService";

async function rpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new FormsError(error.code || "server", error.message || "Something on the server failed.", error.details || null);
  return data;
}

/** The standard reason for a builder autosave: the audit log says it was the builder. */
export const AUTOSAVE_REASON = "Edited in the Flows builder";

// ── The list and the builder ────────────────────────────────────────────────
/** { rows, kpis, can_edit } */
export const listFlows = (status = null) => rpc("flows_list", { p_status: status });
/** { id, key, draft_rev } */
export const createFlow = (name, audience, reason) => rpc("admin_flow_create", { p_name: name, p_audience: audience, p_reason: reason });
/** { form, draft, draft_rev, live_version, versions, own_page }: the same read a form uses. */
export const getFlow = (id) => getForm(id);
/** Raises PT409 flow_draft_conflict or 22023 flow_definition_invalid (DETAIL = the problems). Returns { draft_rev, problems }. */
export const saveFlowDraft = (id, rev, draft, reason = AUTOSAVE_REASON) => rpc("admin_flow_save_draft", { p_form_id: id, p_expected_rev: rev, p_draft: draft, p_reason: reason });
export const saveFlowSettings = (id, settings, reason) => rpc("admin_flow_save_settings", { p_form_id: id, p_settings: settings, p_reason: reason });
/** Raises 22023 publish_check_failed (DETAIL = the failing list) or PT409. Returns { version, version_id, slug }. */
export const publishFlow = (id, rev, reason) => rpc("admin_flow_publish", { p_form_id: id, p_expected_rev: rev, p_reason: reason });
export const setFlowStatus = (id, status, reason) => rpc("admin_flow_set_status", { p_form_id: id, p_status: status, p_reason: reason });
/** The server's checks on any definition, for the Publish tab: [{ path, code }]. */
export const flowProblems = (draft, audience, publish = true) => rpc("flows_definition_problems", { p: draft, p_publish: publish, p_audience: audience });

// ── Responses, results, history ─────────────────────────────────────────────
/** { rows, total, counts, limit, offset } */
export const listResponses = (filters = {}, limit = 50, offset = 0) => rpc("flows_responses_list", { p_filters: filters, p_limit: limit, p_offset: offset });
export const getResponse = (id) => rpc("flows_response_detail", { p_response: id });
/** { days, started, funnel, grades, by_source, first_sale_by_grade } */
export const flowResults = (formId, days = 30) => rpc("flows_results", { p_form: formId, p_days: days });
/** [{ id, version, published_at, reason, who, is_live, definition }] newest first. */
export const flowVersions = (formId) => rpc("flows_versions", { p_form: formId });

// ── Links for a card (CRM area) ─────────────────────────────────────────────
/** Returns { id, token, expires_at }. The token is shown once and never stored in Admin. */
export const issueCardLink = (formId, recordId, channel, reason, submissionId = null) =>
  rpc("flow_token_issue", { p_kind: "outreach", p_form_id: formId, p_crm_record_id: recordId, p_submission_id: submissionId, p_channel: channel, p_reason: reason });
export const revokeCardLink = (tokenId, reason) => rpc("flow_token_revoke", { p_token_id: tokenId, p_reason: reason });
export const cardLinks = (recordId) => rpc("flows_card_tokens", { p_record: recordId });

// ── Next up ─────────────────────────────────────────────────────────────────
/** { count, items } */
export const leadsWaiting = (scope = "mine") => rpc("flows_leads_waiting", { p_scope: scope });

/** The problems list the server put in an error's DETAIL (publish_check_failed, flow_definition_invalid). */
export function problemsOf(error) {
  try {
    const parsed = JSON.parse(error?.detail || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
