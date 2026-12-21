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

/** #4847 S4b: a builder autosave sends no reason, so the server writes no audit row (a restore still sends one). */
export const AUTOSAVE_REASON = null;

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
/** One response of any source (a flow response, a free-tool report, a booking, an Explorer sign-up, a Programme member) with its card block. */
export const getResponse = (id, source = null) => rpc("flows_response_detail", { p_response: id, p_source: source });

// ── #4847 M60: a response's card (card_links; every write goes through the server's one writer) ──
/** Save a person's grading (ICP, answers key -> a/b/c, a city or a country for "Somewhere else"). Never makes a card. Returns the detail. */
export const gradeResponse = (source, id, { icp = null, answers = {}, regionId = null, country = null } = {}) =>
  rpc("flows_response_grade", { p_source: source, p_id: id, p_icp: icp, p_answers: answers, p_region: regionId, p_country: country });
/** Make the graded card: { state, record_id, made, missing, card }. state needs_grading names what is missing. */
export const makeResponseCard = (source, id, requestKey) => rpc("flows_response_make_card", { p_source: source, p_id: id, p_request_key: requestKey });
/** Link to a card by hand (a pin). Returns the detail. */
export const linkResponseCard = (source, id, recordId) => rpc("flows_response_link_card", { p_source: source, p_id: id, p_record: recordId });
/** "Not their card": drop the pin; the server checks the response again. Returns the detail. */
export const unlinkResponseCard = (source, id) => rpc("flows_response_unlink_card", { p_source: source, p_id: id });
/** Work › Pipeline › Creators: Programme members with no Creators card yet ("New in the programme"). */
export const creatorProgramUnlinked = () => rpc("creator_program_unlinked");
/** { <record id>: { creator_id, verification, city, missing_steps } } for the Creators board's Programme chip. */
export const creatorProgramOnBoard = () => rpc("creator_program_on_board");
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

// ── #4847 S10: the flow each free tool offers after its report ───────────────
/** { can_edit, tools: [{ tool, tool_name, form_id, flow_name, flow_key, flow_status, updated_by, updated_at }] } */
export const toolFollowOns = () => rpc("tool_follow_ons_get");
/** Offer this flow after the tool's report (formId), or stop offering one (null). Always with a reason. */
export const setToolFollowOn = (tool, formId, reason) => rpc("tool_follow_on_set", { p_tool: tool, p_form_id: formId, p_reason: reason });

// ── Next up ─────────────────────────────────────────────────────────────────
/** { count, items } */
export const leadsWaiting = (scope = "mine") => rpc("flows_leads_waiting", { p_scope: scope });

// ── S4b (M54) ───────────────────────────────────────────────────────────────
/** [{ grade: A|B|C|none, responses, first_sale }]: responses with a card, by the grade at response time. */
export const firstSaleByGrade = (formId, days = 90) => rpc("flows_first_sale_by_grade", { p_form: formId, p_days: days });
/** { meta: { connected, pixel, capi_token, qualified_lead_on }, tiktok: { set_up }, reddit: { set_up } }: yes/no only. */
export const willItSend = () => rpc("flows_will_it_send");
/** Save a question set as a copy under a new name (a new host type with its questions). Returns { pipeline, icp, label, rubric_id }. */
export const copyQuestionSet = (pipeline, fromIcp, label, reason, draft = null) =>
  rpc("flows_question_set_copy", { p_pipeline: pipeline, p_from_icp: fromIcp, p_label: label, p_reason: reason, p_draft: draft });
/** { cards, flows, flow_list }: who a Save for all reaches. */
export const questionSetReach = (pipeline, icp) => rpc("flows_question_set_reach", { p_pipeline: pipeline, p_icp: icp });
/** { <host type id>: books_as | null } */
export const hostTypesBooksAs = (pipeline = "hosts") => rpc("flows_host_types_books_as", { p_pipeline: pipeline });
export const setBooksAs = (pipeline, icp, booksAs, reason) =>
  rpc("flows_host_type_books_as_set", { p_pipeline: pipeline, p_icp: icp, p_books_as: booksAs || null, p_reason: reason });
/** Who a staff booking is for: { ok, name, business, email, phone, time_zone } or { ok: false, error }. Read as you (CRM area). */
export const staffBookPrepare = (recordId) => rpc("flows_staff_book_prepare", { p_record_id: recordId });

/** An error from growth-tools-book, with the function's own code and words. */
async function functionError(error, fallback) {
  let payload = null;
  try { payload = await error?.context?.json?.(); } catch { payload = null; }
  return new FormsError(payload?.error || "server", payload?.message || fallback, null);
}
/** The Host demo calendar's open times (the same list the public scheduler offers): { tz, starts: [unix seconds] }. */
export async function demoSlots(timeZone) {
  const { data, error } = await supabase.functions.invoke("growth-tools-book", { body: { action: "slots", audience: "host", shape: "compact", time_zone: timeZone } });
  if (error) throw await functionError(error, "The calendar didn't answer. Try again.");
  if (!data || !Array.isArray(data.starts)) throw new FormsError("server", "The calendar didn't answer. Try again.", null);
  return data;
}
/** Book a demo for a card with your own session. Returns { ok, start, meet_url, linked }. */
export async function staffBook(recordId, startIso, timeZone) {
  const { data, error } = await supabase.functions.invoke("growth-tools-book", { body: { action: "staff_book", record_id: recordId, start: startIso, time_zone: timeZone } });
  if (error) throw await functionError(error, "The demo was not booked. Try again.");
  return data;
}

/** The problems list the server put in an error's DETAIL (publish_check_failed, flow_definition_invalid). */
export function problemsOf(error) {
  try {
    const parsed = JSON.parse(error?.detail || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
