// Issue #3429 — authenticated Ari logical-turn status, cooperative cancel, retry.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/cors.ts";
import {
  type AriTurnAttemptRow,
  loadAriTurnStatus,
} from "../_shared/agentTurnSweep.ts";
import { isDeterministicTurnRefusal } from "../_shared/ariTurnRetry.ts";
import { resumeFlowForHost } from "./flowResume.ts";
import { flowSetupState, flowTakeOver } from "./flowSetup.ts";

type TurnAction =
  | "status"
  | "cancel"
  | "retry"
  | "flow_resume"
  | "flow_setup_state"
  | "flow_take_over";
interface RequestBody {
  action?: TurnAction;
  client_turn_id?: string;
  /** #3355 P3 flow_resume: the chat to resume. */
  conversation_id?: string;
  /** #3355 P3 flow_resume: why the Host is asking (reload or back from a handoff). */
  trigger?: "resume" | "handoff_return";
  /** #2830 flow_setup_state: the brand whose Website setup to read. */
  brand_id?: string;
  /** #2830 flow_take_over. */
  run_id?: string;
  expected_revision?: number;
  mode?: "continue" | "take_over";
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return response(405, { code: "METHOD_NOT_ALLOWED" });
  }
  // REWORK-2 R-5: authenticate BEFORE the body is read. This is a control
  // plane — cancel and retry — and parsing first let an unauthenticated holder
  // of the public anon key tell a malformed body (400) from an unauthenticated
  // caller (401) and probe this function's request shape. `agent-attachments`
  // and `agent-conversation` already authenticate first; this now matches them.
  // Nothing below may read `request.json()` before `getUser` has resolved.
  const authHeader = request.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return response(401, { code: "UNAUTHENTICATED" });
  }
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !anonKey || !serviceKey) {
    return response(500, { code: "INTERNAL" });
  }
  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const jwt = authHeader.slice("Bearer ".length);
  const { data: userData, error: userError } = await userClient.auth.getUser(
    jwt,
  );
  if (userError || !userData.user) {
    return response(401, { code: "UNAUTHENTICATED" });
  }
  const userId = userData.user.id;
  let body: RequestBody;
  try {
    body = await request.json() as RequestBody;
  } catch {
    return response(400, { code: "BAD_REQUEST" });
  }
  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  // #3355 P3: resume is not a turn. It never creates a user row or an attempt
  // (so it never counts toward the daily limit); it returns the chat's current
  // card, or — after a handoff — re-reads canonical state once.
  if (body.action === "flow_resume") {
    if (
      !body.conversation_id || !UUID_PATTERN.test(body.conversation_id) ||
      (body.trigger !== undefined && body.trigger !== "resume" &&
        body.trigger !== "handoff_return")
    ) {
      return response(400, { code: "BAD_REQUEST" });
    }
    const resumed = await resumeFlowForHost({
      service: admin,
      userClient,
      userId,
      conversationId: body.conversation_id,
      trigger: body.trigger ?? "resume",
    });
    return response(resumed.status, resumed.body);
  }
  // #2830: who is on Website setup, and taking it over. Like flow_resume these
  // are not turns: no attempt row, no rate limit.
  if (body.action === "flow_setup_state") {
    if (!body.brand_id || !UUID_PATTERN.test(body.brand_id)) {
      return response(400, { code: "BAD_REQUEST" });
    }
    const state = await flowSetupState({
      service: admin,
      userId,
      brandId: body.brand_id,
    });
    return response(state.status, state.body);
  }
  if (body.action === "flow_take_over") {
    if (
      !body.run_id || !UUID_PATTERN.test(body.run_id) ||
      !Number.isInteger(body.expected_revision) ||
      (body.mode !== "continue" && body.mode !== "take_over") ||
      (body.conversation_id !== undefined && body.conversation_id !== null &&
        !UUID_PATTERN.test(body.conversation_id))
    ) {
      return response(400, { code: "BAD_REQUEST" });
    }
    const taken = await flowTakeOver({
      service: admin,
      userId,
      runId: body.run_id,
      expectedRevision: body.expected_revision as number,
      mode: body.mode,
      conversationId: body.conversation_id ?? null,
    });
    return response(taken.status, taken.body);
  }
  if (
    !body.action || !body.client_turn_id ||
    !UUID_PATTERN.test(body.client_turn_id)
  ) {
    return response(400, { code: "BAD_REQUEST" });
  }
  let { data: attempt, error: attemptError } = await userClient
    .from("agent_turn_attempts")
    .select(
      "id,conversation_id,user_message_id,client_turn_id,attempt_number,status,error_code,accepted_at,started_at,terminal_at,updated_at",
    )
    .eq("client_turn_id", body.client_turn_id)
    .maybeSingle();
  if (attemptError) return response(500, { code: "STATUS_UNAVAILABLE" });

  if (!attempt && body.action === "cancel") {
    const now = new Date().toISOString();
    const { error: guardError } = await admin.from("agent_turn_claim_guards")
      .upsert({
        user_id: userId,
        client_turn_id: body.client_turn_id,
        state: "cancelled",
        expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        updated_at: now,
      }, {
        onConflict: "user_id,client_turn_id",
        ignoreDuplicates: true,
      });
    if (guardError) return response(500, { code: "STOP_FAILED" });
    const { data: claimedAfterGuard, error: claimedAfterGuardError } =
      await admin
        .from("agent_turn_attempts")
        .select(
          "id,conversation_id,user_message_id,client_turn_id,attempt_number,status,error_code,accepted_at,started_at,terminal_at,updated_at",
        )
        .eq("user_id", userId)
        .eq("client_turn_id", body.client_turn_id)
        .maybeSingle();
    if (claimedAfterGuardError) return response(500, { code: "STOP_FAILED" });
    attempt = claimedAfterGuard;
    if (!attempt) {
      return response(200, {
        accepted: false,
        changed: true,
        attempt: {
          id: body.client_turn_id,
          conversation_id: "",
          user_message_id: "",
          client_turn_id: body.client_turn_id,
          attempt_number: 0,
          status: "stopped",
          error_code: "STOP_BEFORE_ACCEPTANCE",
          accepted_at: now,
          started_at: null,
          terminal_at: now,
          updated_at: now,
        },
      });
    }
  }

  if (!attempt && body.action === "retry") {
    const { data: cleared, error: clearError } = await admin
      .from("agent_turn_claim_guards")
      .delete()
      .eq("user_id", userId)
      .eq("client_turn_id", body.client_turn_id)
      .eq("state", "cancelled")
      .select("client_turn_id");
    if (clearError) return response(500, { code: "RETRY_FAILED" });
    const now = new Date().toISOString();
    return response(200, {
      accepted: false,
      changed: (cleared?.length ?? 0) > 0,
      attempt: {
        id: body.client_turn_id,
        conversation_id: "",
        user_message_id: "",
        client_turn_id: body.client_turn_id,
        attempt_number: 0,
        status: "accepted",
        error_code: null,
        accepted_at: now,
        started_at: null,
        terminal_at: null,
        updated_at: now,
      },
    });
  }

  if (!attempt) return response(404, { code: "TURN_NOT_FOUND" });

  if (body.action === "status") {
    // REWORK-1: an attempt whose worker died is terminalized here (420 s)
    // before its canonical events are returned.
    const status = await loadAriTurnStatus({
      userClient,
      admin,
      userId,
      attempt: attempt as AriTurnAttemptRow,
    });
    if (!status.ok) return response(500, { code: status.code });
    return response(200, { attempt: status.attempt, events: status.events });
  }

  if (body.action === "cancel") {
    if (["stopped", "failed", "completed"].includes(attempt.status)) {
      return response(200, {
        attempt: { ...attempt, status: attempt.status },
        changed: false,
      });
    }
    const now = new Date().toISOString();
    const { data: stopped, error: stopError } = await admin
      .from("agent_turn_attempts")
      .update({
        status: "stopped",
        terminal_at: now,
        updated_at: now,
        error_code: null,
      })
      .eq("id", attempt.id)
      .eq("user_id", userId)
      .eq("attempt_number", attempt.attempt_number)
      .in("status", [
        "accepted",
        "running",
        "cancelling",
        "reconciliation_required",
      ])
      .select(
        "id,conversation_id,user_message_id,client_turn_id,attempt_number,status,error_code,accepted_at,started_at,terminal_at,updated_at",
      )
      .maybeSingle();
    if (stopError) return response(500, { code: "STOP_FAILED" });
    if (!stopped) return response(409, { code: "TURN_STATE_CHANGED" });
    const { error: eventError } = await admin.rpc(
      "append_agent_activity_event",
      {
        p_attempt_id: stopped.id,
        p_user_id: userId,
        p_attempt_number: stopped.attempt_number,
        p_event_type: "stopped",
        p_now: now,
      },
    );
    if (eventError) return response(500, { code: "STOP_EVENT_FAILED" });
    return response(200, { attempt: stopped, accepted: true, changed: true });
  }

  // A retry may have atomically advanced to accepted even when its HTTP
  // response or the endpoint's post-RPC read was lost. Returning that same
  // attempt makes the control action idempotently resumable; the client can
  // safely invoke agent-chat again with the unchanged client_turn_id.
  if (body.action === "retry" && attempt.status === "accepted") {
    return response(200, {
      attempt,
      accepted: true,
      changed: false,
      resumed: true,
    });
  }

  if (
    !["stopped", "failed", "reconciliation_required"].includes(attempt.status)
  ) {
    return response(409, { code: "RETRY_NOT_ALLOWED" });
  }
  // #3355 P1 (D-2): a deterministic refusal (stale choice, plan moved on, cap,
  // typed refusal) would be refused again by replaying the same payload. The
  // owner acts on the refusal instead; no new attempt is created.
  if (
    attempt.status === "failed" &&
    isDeterministicTurnRefusal(attempt.error_code)
  ) {
    return response(409, {
      code: "RETRY_NOT_USEFUL",
      error_code: attempt.error_code,
    });
  }
  const nextAttemptNumber = attempt.attempt_number + 1;
  const now = new Date().toISOString();
  const { data: retryWon, error: retryError } = await admin.rpc(
    "retry_agent_chat_terminal_turn",
    {
      p_attempt_id: attempt.id,
      p_attempt_number: attempt.attempt_number,
      p_user_id: userId,
      p_now: now,
    },
  );
  if (retryError) return response(500, { code: "RETRY_FAILED" });
  if (retryWon !== true) return response(409, { code: "TURN_STATE_CHANGED" });
  // The locked RPC's true result proves this exact row advanced. Constructing
  // its documented state avoids an ambiguous 500 from a second database read
  // after the mutation already succeeded.
  const retried = {
    ...attempt,
    attempt_number: nextAttemptNumber,
    status: "accepted",
    error_code: null,
    accepted_at: now,
    started_at: null,
    terminal_at: null,
    updated_at: now,
  };
  // `accepted` only records retry intent. The execution function emits the
  // retry-start event after it atomically owns accepted -> running.
  return response(200, { attempt: retried, accepted: true, changed: true });
});
