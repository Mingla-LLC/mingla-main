/**
 * ORCH-0821 — Ari edge function client.
 *
 * Wraps `agent-chat` and `agent-confirm-action` with typed responses and
 * graceful error extraction (mirrors the app-mobile edgeFunctionError pattern).
 * Issue #2060: responses are protocol-v1 envelopes; this module asserts them
 * and unwraps nested domain payloads so existing UI kinds keep working.
 */

import { supabase } from "./supabase";
import { getSessionUser } from "./sessionUser";
import type { AriSentAttachment } from "./ariAttachmentService";
import type { AriClientContext } from "../config/routes";
import type { AriUiCapabilitiesV2 } from "../components/ari/renditions/ariRenditionCapabilities";
// Type-only cite keeps #2060 gates happy without pulling the recovery registry
// into the web boot chunk (ORCH-1083). Runtime assert below is structural.
import type { AriResponseEnvelope } from "./agentReliability";

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

export type AgentChoicePayload =
  | { type: "slot_patch"; slot_updates: Record<string, unknown> }
  | {
      type: "task_command";
      command:
        "pause" | "resume" | "cancel" | "start_new" | "continue_planning";
      replacement_request?: string;
    }
  | { type: "handoff"; route: string };

export interface AgentChoicesV2 {
  schema_version: 2;
  question_id: string;
  kind: "clarifying" | "multi_select" | "next_step";
  prompt: string;
  required_slot_keys: string[];
  options: { id: string; label: string; payload: AgentChoicePayload }[];
}

/**
 * #3355 P3 — one card from Ari's server flow engine (readiness preamble,
 * handoff, summary). Interactive only while it is the run's current card.
 */
export interface AriFlowArtefact {
  schema_version: 1;
  artefact_id: string;
  run_id: string;
  step_key: string;
  question_id: string | null;
  kind: "question" | "handoff" | "summary" | "busy" | "notice";
  title: string;
  text: string;
  options: { id: string; label: string; route?: string }[];
  handoff?: {
    item_key: string;
    item_label: string;
    route: string | null;
    route_label: string;
    can_caller_fix: boolean;
    who_can_fix: string;
  };
  /**
   * #2830 P4 — "form": answered with the real form control on the card's
   * rendition (phone chip + number, choices, text) as a bound answer.
   */
  answer_mode?: "form";
  rendition?: unknown;
  /** #3355 P7 — the record the card is about (an event's cover upload). */
  subject_id?: string;
}

/** #3355 P3 — what the server says about the chat's flow run. */
export interface AriFlowState {
  run_id: string;
  /** #2830 P4 — which flow ("website_setup", "create_event", …). */
  flow_key?: string;
  status: string;
  current_artefact_id: string | null;
  current_step_key: string | null;
  lease_owner_name: string | null;
  owner_name: string;
  view_only: boolean;
  /** #2830 — the field the open card asks about. */
  current_field_key?: string | null;
}

/** #3355 P3 (I-ARI-BOUND-ANSWERS) — a structured card answer. */
export interface AriFlowAnswer {
  run_id: string;
  step_key: string;
  question_id: string;
  choice_id: string;
  display_text: string;
  /** #2830 P4 — a form card's values (choice_id "answer"). */
  values?: AriFlowAnswerValues;
}

/** #2830 P4 — what a form-shaped flow card submits. */
export interface AriFlowAnswerValues {
  choices: string[];
  country: string | null;
  response: string;
  /** #3355 P7 — a place picked from the address search on an Ari card. */
  place?: AriFlowPlaceValue;
}

/** #3355 P7 — the picked place (AddressInput) an Ari card submits. */
export interface AriFlowPlaceValue {
  venue_name: string;
  address: string;
  city: string;
  country_code: string | null;
  lat: number;
  lng: number;
  feature_type: string | null;
  /**
   * #3355 P9 — the address search's own id for the pick, the same id the
   * experience wizard stores as a stop's place_id.
   */
  place_id?: string | null;
}

/** #3355 P3 — the next step the server already persisted. */
export interface AriFlowNext {
  message_id: string;
  text: string;
  artefact?: AriFlowArtefact;
}

export interface AgentChoiceSubmissionV2 {
  question_id: string;
  option_ids: string[];
  free_text?: string;
}

export interface AriBatchPresentation {
  items: {
    index: number;
    args_summary: { label: string; value: string }[];
  }[];
  shared: { label: string; value: string }[];
}

export interface AriPaceV1 {
  v: 1;
  tier: string;
  first_word_floor_ms: number;
  short_floor_ms: number;
}

export interface AriWorkTrailV1 {
  v: 1;
  steps: {
    label_key: string;
    label: string;
    outcome: "ok" | "empty" | "failed";
  }[];
  checked_count: number;
  elapsed_ms: number;
  /** #4599 one checked answer: details fixed before the answer was shown. */
  fixed_count?: number;
  /** #4599: lines left out because they could not be re-checked in time. */
  left_out_count?: number;
  /** #4599: one plain-words row per fix, shown in the trail. */
  fixes?: AriWorkTrailFixV1[];
}

export interface AriWorkTrailFixV1 {
  label: string;
  kind: "fixed" | "left_out";
}

export type AgentChatResponse =
  | {
      kind: "text";
      text: string;
      conversation_id: string;
      message_id: string;
      task_state_revision: number;
      client_turn_id: string;
      attempt_status: "completed";
      conversation_title: string;
      choices?: AgentChoicesV2;
      handoff_route?: string;
      flow?: AriFlowArtefact;
      flow_state?: AriFlowState | null;
      /** #4453 Website workspace — Ari's one question with tappable answers. */
      site_question?: AriSiteQuestion;
      pace?: AriPaceV1;
      work_trail?: AriWorkTrailV1;
    }
  | {
      // #3355 P3: the answered card was no longer current; nothing changed.
      kind: "question_stale";
      code: "QUESTION_STALE";
      message: string;
      conversation_id: string;
      next: AriFlowArtefact | null;
      flow_state: AriFlowState | null;
      /** #2830 — why, when a teammate took this Website setup over. */
      taken_over_text?: string;
    }
  | {
      kind: "pending_action";
      pending_action_id: string;
      tool_name: string;
      tool_args: Record<string, unknown>;
      batch?: AriBatchPresentation;
      conversation_id: string;
      message_id: string;
      task_state_revision: number;
      client_turn_id: string;
      attempt_status: "completed";
      conversation_title: string;
      pace?: AriPaceV1;
      work_trail?: AriWorkTrailV1;
    }
  | {
      kind: "error";
      code: string;
      message: string;
      conversation_id?: string;
      client_turn_id?: string;
      attempt_status?: "failed";
      retry_after_seconds?: number;
      cooldown_until?: string;
    };

export type AgentConfirmResponse =
  | {
      kind: "executed";
      pending_action_id: string;
      tool_name: string;
      result: unknown;
      followup_text?: string;
      /** #3355 P3: the next step, already saved as an Ari message. */
      next?: AriFlowNext | null;
      flow_state?: AriFlowState | null;
    }
  | { kind: "cancelled"; pending_action_id: string }
  | {
      kind: "proposal_replaced";
      pending_action_id: string;
      replaced_pending_action_id: string;
      tool_name: string;
      tool_args: Record<string, unknown>;
      task_state_revision: number;
    }
  // META-ORCH-1009 Sub-E (C2): an expired Hub proposal no longer 410s — the
  // edge fn returns this so the Hub can render a regenerate / re-snap CTA.
  | {
      kind: "expired_regenerate";
      pending_action_id: string;
      status: "expired";
      parser_source: string | null;
      tool_name: string;
      brand_id: string | null;
      regenerate: { cta: string; title: string; body: string };
    }
  | { kind: "error"; code: string; message: string };

/** #4453 — where a turn comes from when it is not the main Ari chat. */
export type AriWorkflowContext = "website_setup" | "website_workspace";

/** #4453 Website workspace — the section the owner opened Ari from. */
export interface AriSiteFocus {
  page_id: string;
  /** "" is the home page. */
  page_path: string;
  section_id: string;
  section_type: string;
  /** The section's plain name, at most 80 characters. */
  section_label: string;
}

/** #4453 Website workspace — a question Ari asks with two to four answers to tap. */
export interface AriSiteQuestion {
  prompt: string;
  options: string[];
}

export interface SendMessageArgs {
  conversation_id: string | null;
  message?: string;
  client_turn_id: string;
  client_timezone: string;
  locale: string;
  choice_response?: AgentChoiceSubmissionV2;
  brand_id?: string | null;
  attachment_ids?: string[];
  ari_ui?: AriUiCapabilitiesV2;
  workflow_context?: AriWorkflowContext;
  /** #4453 — only with workflow_context "website_workspace". */
  site_focus?: AriSiteFocus;
  flow_answer?: AriFlowAnswer;
  /** #2830 P4 — opening Website setup (structured, never owner words). */
  website_setup_kickoff?: { part?: string };
  /**
   * #4304 — First Home with Ari. Context only (never the owner's words): the
   * host has no brand / nothing made yet, and what they said they host.
   */
  first_run?: AriFirstRunHint;
  /** #3355 Wave C (C2) — the Host screen the host is on (context only). */
  client_context?: AriClientContext;
}

/** #4304 — what the app knows about a first-run host when they send. */
export interface AriFirstRunHint {
  stage: "no_brand" | "empty_brand";
  intent:
    | "brand"
    | "events"
    | "rsvp"
    | "experiences"
    | "trips"
    | "venue"
    | "about"
    | null;
}

export interface ConfirmActionArgs {
  pending_action_id: string;
  edited_args?: Record<string, unknown>;
  batch_indexes?: number[];
  /** #3355 P3: the server returns the next Website setup gap with the receipt. */
  workflow_context?: AriWorkflowContext;
  ari_ui?: AriUiCapabilitiesV2;
  /** #4389 AR-13: the brand the card is shown under; the server refuses a mismatch. */
  brand_id?: string;
}

function allowUnattestedRelease(): boolean {
  // Local/dev edge functions often lack MINGLA_RELEASE_SHA. Production builds
  // require a real attestation; foundation tests still reject unattested by default.
  return typeof __DEV__ !== "undefined" && __DEV__ === true;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RELEASE_SHA_RE = /^[0-9a-f]{40}$/i;
const RETRYABILITY = new Set([
  "never",
  "after_backoff",
  "after_reconnect",
  "after_reauth",
  "server_reconcile",
]);
const OPERATION_STATES = new Set([
  "none",
  "sending",
  "pending",
  "executing",
  "executed",
  "failed",
  "cancelled",
  "expired",
  "reconciliation_required",
]);

/**
 * Structural envelope assert for the shared chat client. The exhaustive
 * registry-tuple assert lives in `agentReliability` and is loaded only on the
 * Ari chat route (via useAgentChat) so ORCH-1083 stays under budget.
 */
function assertAriEnvelope(
  value: unknown,
  options: { allowUnattested?: boolean } = {},
): asserts value is AriResponseEnvelope {
  if (!value || typeof value !== "object") {
    throw new TypeError("ARI_ENVELOPE_REQUIRED");
  }
  const envelope = value as Partial<AriResponseEnvelope>;
  const releaseOk = options.allowUnattested
    ? typeof envelope.release_sha === "string" &&
      (RELEASE_SHA_RE.test(envelope.release_sha) ||
        envelope.release_sha === "unattested")
    : typeof envelope.release_sha === "string" &&
      RELEASE_SHA_RE.test(envelope.release_sha);
  const functionVersionOk = options.allowUnattested
    ? typeof envelope.function_version === "string" &&
      envelope.function_version.length > 0
    : typeof envelope.function_version === "string" &&
      envelope.function_version.length > 0 &&
      envelope.function_version !== "unknown";
  if (
    envelope.protocol_version !== 1 ||
    (envelope.kind !== "success" && envelope.kind !== "error") ||
    typeof envelope.code !== "string" ||
    envelope.code.length === 0 ||
    typeof envelope.user_message !== "string" ||
    envelope.user_message.length === 0 ||
    !RETRYABILITY.has(envelope.retryability as string) ||
    !OPERATION_STATES.has(envelope.operation_state as string) ||
    typeof envelope.request_id !== "string" ||
    !UUID_RE.test(envelope.request_id) ||
    (envelope.client_turn_id !== null &&
      (typeof envelope.client_turn_id !== "string" ||
        !UUID_RE.test(envelope.client_turn_id))) ||
    (envelope.execution_id !== null &&
      (typeof envelope.execution_id !== "string" ||
        !UUID_RE.test(envelope.execution_id))) ||
    !releaseOk ||
    !functionVersionOk ||
    typeof envelope.safe_to_retry !== "boolean" ||
    (envelope.retryability === "never" && envelope.safe_to_retry) ||
    (envelope.retryability === "server_reconcile" && envelope.safe_to_retry) ||
    (envelope.kind === "error" && "data" in envelope)
  ) {
    throw new TypeError("ARI_ENVELOPE_INVALID");
  }
}

function unwrapAriDomainPayload<T extends { kind: string }>(
  raw: unknown,
  fallback: string,
):
  | T
  | {
      kind: "error";
      code: string;
      message: string;
      retry_after_seconds?: number;
    } {
  try {
    assertAriEnvelope(raw, { allowUnattested: allowUnattestedRelease() });
  } catch {
    return { kind: "error", code: "ENVELOPE_INVALID", message: fallback };
  }
  const envelope = raw as AriResponseEnvelope;
  if (envelope.kind === "error") {
    return {
      kind: "error",
      code: envelope.code,
      message: envelope.user_message,
      ...(typeof envelope.retry_after_seconds === "number"
        ? { retry_after_seconds: envelope.retry_after_seconds }
        : {}),
    };
  }
  const data = envelope.data;
  if (
    !data ||
    typeof data !== "object" ||
    typeof (data as { kind?: unknown }).kind !== "string"
  ) {
    return { kind: "error", code: "EMPTY", message: fallback };
  }
  return data as T;
}

/** Ari-only transports reuse the same attested envelope boundary. */
export function parseAgentChatResponsePayload(
  raw: unknown,
  fallback = "Ari couldn't respond — try again",
): AgentChatResponse {
  return unwrapAriDomainPayload<Exclude<AgentChatResponse, { kind: "error" }>>(
    raw,
    fallback,
  ) as AgentChatResponse;
}

// ----------------------------------------------------------------------------
// Error extraction (mirrors app-mobile/src/utils/edgeFunctionError.ts)
// ----------------------------------------------------------------------------

async function extractError(
  error: unknown,
  fallback: string,
): Promise<{
  code: string;
  message: string;
  retry_after_seconds?: number;
  cooldown_until?: string;
}> {
  const safeLegacyMessage = (code: unknown): string => {
    switch (code) {
      case "CONVERSATION_BRAND_MISMATCH":
        return "This conversation belongs to a different brand.";
      default:
        return fallback;
    }
  };
  try {
    const err = error as Record<string, unknown> | null | undefined;
    if (!err) return { code: "EDGE_ERROR", message: fallback };
    if (err.name === "FunctionsFetchError")
      return { code: "TRANSPORT_UNAVAILABLE", message: fallback };
    const ctx = err.context as Response | undefined;
    if (ctx && typeof ctx.text === "function") {
      try {
        const raw = await ctx.text();
        try {
          const body = JSON.parse(raw);
          if (
            body?.protocol_version === 1 &&
            typeof body.user_message === "string"
          ) {
            try {
              assertAriEnvelope(body, {
                allowUnattested: allowUnattestedRelease(),
              });
              return {
                code: typeof body.code === "string" ? body.code : "EDGE_ERROR",
                message: body.user_message,
                ...(typeof body.retry_after_seconds === "number"
                  ? { retry_after_seconds: body.retry_after_seconds }
                  : {}),
              };
            } catch {
              return { code: "ENVELOPE_INVALID", message: fallback };
            }
          }
          // Legacy/non-envelope bodies are diagnostic input, not product copy.
          // Gateways and local runtimes can put transport details such as
          // "name resolution failed" here. Preserve the machine code for
          // reporting, but fail closed to the caller-owned public sentence.
          if (body?.message && typeof body.message === "string")
            return {
              code: typeof body.code === "string" ? body.code : "EDGE_ERROR",
              message: safeLegacyMessage(body.code),
              ...(typeof body.retry_after_seconds === "number"
                ? { retry_after_seconds: body.retry_after_seconds }
                : {}),
              ...(typeof body.cooldown_until === "string"
                ? { cooldown_until: body.cooldown_until }
                : {}),
            };
          if (body?.error && typeof body.error === "string")
            return {
              code: typeof body.code === "string" ? body.code : "EDGE_ERROR",
              message: fallback,
            };
        } catch {
          if (raw && raw.length < 300 && !raw.startsWith("<!"))
            return { code: "EDGE_ERROR", message: fallback };
        }
      } catch {
        // fall through
      }
      const status = (ctx as Response).status;
      if (status === 401)
        return {
          code: "UNAUTHENTICATED",
          message: "Sign in again to continue with Ari.",
        };
      if (status === 403)
        return {
          code: "FORBIDDEN",
          message: "Your current access does not allow this action.",
        };
      if (status === 410)
        return {
          code: "STALE_PROPOSAL",
          message:
            "This proposal changed. Review the latest version before confirming.",
        };
      if (status === 429)
        return {
          code: "RATE_LIMITED",
          message: "Ari is busy right now. Try again shortly.",
        };
    }
    // SDK/runtime exception text is likewise never user-facing. It can contain
    // DNS errors, provider identifiers, URLs, or internal status slugs.
    const msg = err.message;
    if (typeof msg === "string" && !msg.startsWith("Edge Function returned")) {
      return { code: "EDGE_ERROR", message: fallback };
    }
  } catch {
    // ignore
  }
  return { code: "EDGE_ERROR", message: fallback };
}

// ----------------------------------------------------------------------------
// Calls
// ----------------------------------------------------------------------------

export async function sendAgentMessage(
  args: SendMessageArgs,
): Promise<AgentChatResponse> {
  const { data, error } = await supabase.functions.invoke<unknown>(
    "agent-chat",
    {
      body: args,
    },
  );
  if (error) {
    const typed = await extractError(error, "Ari couldn't respond — try again");
    return { kind: "error", ...typed };
  }
  if (!data) {
    return {
      kind: "error",
      code: "EMPTY",
      message: "Ari returned an empty response",
    };
  }
  return parseAgentChatResponsePayload(data, "Ari returned an empty response");
}

export async function confirmAgentAction(
  args: ConfirmActionArgs,
): Promise<AgentConfirmResponse> {
  const { data, error } = await supabase.functions.invoke<unknown>(
    "agent-confirm-action",
    // #3355 P3: this Host never authors a continuation message; the server
    // returns (and saves) the next step instead.
    { body: { action: "confirm", continuation: "server", ...args } },
  );
  if (error) {
    const typed = await extractError(
      error,
      "Couldn't complete that action — try again",
    );
    return { kind: "error", ...typed };
  }
  if (!data) {
    return { kind: "error", code: "EMPTY", message: "Empty response" };
  }
  return unwrapAriDomainPayload<
    Exclude<AgentConfirmResponse, { kind: "error" }>
  >(data, "Empty response") as AgentConfirmResponse;
}

export async function cancelAgentAction(
  pending_action_id: string,
  ari_ui?: AriUiCapabilitiesV2,
): Promise<AgentConfirmResponse> {
  const { data, error } = await supabase.functions.invoke<unknown>(
    "agent-confirm-action",
    {
      body: {
        action: "cancel",
        pending_action_id,
        ...(ari_ui ? { ari_ui } : {}),
      },
    },
  );
  if (error) {
    const typed = await extractError(error, "Couldn't cancel — try again");
    return { kind: "error", ...typed };
  }
  if (!data) {
    return { kind: "error", code: "EMPTY", message: "Empty response" };
  }
  return unwrapAriDomainPayload<
    Exclude<AgentConfirmResponse, { kind: "error" }>
  >(data, "Empty response") as AgentConfirmResponse;
}

// ----------------------------------------------------------------------------
// DB reads (used by hooks)
// ----------------------------------------------------------------------------

export interface AgentConversation {
  id: string;
  title: string | null;
  brand_id: string | null;
  created_at: string;
  updated_at: string;
  title_source?:
    "legacy" | "provisional" | "generated" | "manual" | "legacy_fallback";
  title_generation_version?: string | null;
  title_generated_at?: string | null;
}

export interface AgentMessage {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "tool";
  content:
    | {
        text?: string;
        structured?: unknown;
        local_delivery?: "sending" | "sent" | "failed" | "stopped";
        local_error?: string;
        attachments?: AriSentAttachment[];
        local_reveal?: boolean;
      }
    | Record<string, unknown>;
  client_turn_id: string | null;
  tool_calls: {
    tool_name: string;
    args: Record<string, unknown>;
    pending_action_id: string;
    batch?: AriBatchPresentation;
  } | null;
  tool_results: Record<string, unknown> | null;
  created_at: string;
}

export interface AgentUserProfileRow {
  user_id: string;
  display_name: string | null;
  preferred_timezone: string | null;
  preferred_currency: string | null;
  communication_style: "concise" | "detailed";
  autopilot_tools: string[];
  proactive_messages_enabled: boolean;
  ai_disclosure_acknowledged_at: string | null;
}

export async function fetchConversations(): Promise<AgentConversation[]> {
  const { data, error } = await supabase
    .from("agent_conversations")
    .select(
      "id, title, brand_id, created_at, updated_at, title_source, title_generation_version, title_generated_at",
    )
    .order("updated_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as AgentConversation[];
}

export async function fetchMessages(
  conversationId: string,
): Promise<AgentMessage[]> {
  const [messagesResult, attachmentsResult] = await Promise.all([
    supabase
      .from("agent_messages")
      .select(
        "id, conversation_id, role, content, tool_calls, tool_results, client_turn_id, created_at",
      )
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true }),
    supabase
      .from("agent_attachments")
      .select(
        "id,message_id,original_filename,verified_mime,file_type,verified_size_bytes,display_order,state",
      )
      .eq("conversation_id", conversationId)
      .eq("state", "ready")
      .order("display_order", { ascending: true }),
  ]);
  if (messagesResult.error) throw messagesResult.error;
  if (attachmentsResult.error) throw attachmentsResult.error;
  const attachmentsByMessage = new Map<string, AriSentAttachment[]>();
  for (const row of attachmentsResult.data ?? []) {
    if (!row.message_id) continue;
    const current = attachmentsByMessage.get(row.message_id) ?? [];
    current.push({
      id: row.id,
      original_filename: row.original_filename,
      verified_mime: row.verified_mime,
      file_type: row.file_type as AriSentAttachment["file_type"],
      verified_size_bytes: row.verified_size_bytes,
      display_order: row.display_order,
      state: "ready",
    });
    attachmentsByMessage.set(row.message_id, current);
  }
  return (messagesResult.data ?? []).map((raw) => {
    const message = raw as AgentMessage;
    const attachments = attachmentsByMessage.get(message.id);
    if (!attachments?.length) return message;
    return { ...message, content: { ...message.content, attachments } };
  });
}

export async function fetchProfile(): Promise<AgentUserProfileRow | null> {
  const {
    data: { user },
  } = await getSessionUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from("agent_user_profile")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  return (data ?? null) as AgentUserProfileRow | null;
}

export async function upsertProfile(
  patch: Partial<Omit<AgentUserProfileRow, "user_id">>,
): Promise<AgentUserProfileRow> {
  const {
    data: { user },
  } = await getSessionUser();
  if (!user) throw new Error("Not authenticated");
  const { data, error } = await supabase
    .from("agent_user_profile")
    .upsert({
      user_id: user.id,
      ...patch,
      updated_at: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (error) throw error;
  return data as AgentUserProfileRow;
}

export async function acknowledgeDisclosure(): Promise<void> {
  await upsertProfile({
    ai_disclosure_acknowledged_at: new Date().toISOString(),
  });
}

export async function deleteConversation(
  conversationId: string,
): Promise<void> {
  const { data, error } = await supabase.functions.invoke<{
    deleted?: boolean;
  }>("agent-conversation", {
    body: { action: "delete", conversation_id: conversationId },
  });
  if (error || !data?.deleted)
    throw new Error("Conversation not found or already deleted");
}

export async function deleteAllAriData(): Promise<void> {
  const { data, error } = await supabase.functions.invoke<{
    deleted?: boolean;
  }>("agent-conversation", { body: { action: "delete_all" } });
  if (error || !data?.deleted) throw new Error("Couldn't delete Ari data");
}

export async function renameAgentConversation(
  conversationId: string,
  title: string,
): Promise<AgentConversation> {
  const { data, error } = await supabase.functions.invoke<{
    conversation?: AgentConversation;
  }>("agent-conversation", {
    body: { action: "rename", conversation_id: conversationId, title },
  });
  if (error || !data?.conversation)
    throw new Error("Couldn't rename this conversation.");
  return data.conversation;
}

export async function regenerateAgentConversationTitle(
  conversationId: string,
  confirmReplaceManual = false,
): Promise<AgentConversation> {
  const { data, error } = await supabase.functions.invoke<{
    conversation?: AgentConversation;
    code?: string;
    message?: string;
  }>("agent-conversation", {
    body: {
      action: "regenerate",
      conversation_id: conversationId,
      confirm_replace_manual: confirmReplaceManual,
    },
  });
  if (error || !data?.conversation) {
    throw new Error(
      data?.message ??
        "Couldn’t update the title. Your previous title is unchanged.",
    );
  }
  return data.conversation;
}
