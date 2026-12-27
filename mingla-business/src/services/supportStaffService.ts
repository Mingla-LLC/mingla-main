/**
 * supportStaffService — META-ORCH-1104 Phase 3 (business-app staff console).
 *
 * Staff-side data access for the support inbox. Mirrors the mingla-admin desk
 * (`SupportDeskPage.jsx`) so the phone console and the PC desk share ONE queue
 * and ONE set of lifecycle actions (SPEC §7.1, parity with §6.1):
 *
 *   - `listSupportQueue()`     — reads ALL `support_tickets` via the live
 *                                `is_support_staff()` RLS path (staff/admin see
 *                                all; everyone else sees zero — SPEC §2.7/§3.3).
 *   - `setSupportAvailable()`  — the staffer's on-duty toggle via the
 *                                column-restricted `support_set_available` RPC
 *                                (SPEC §2.7).
 *   - `claimSupportTicket()`   — the `support-claim` edge fn (re-asserts staff
 *                                server-side; seeds the staffer participant via
 *                                the SECURITY DEFINER `claim_support_ticket`).
 *   - `setSupportTicketStatus`/`setSupportTicketPriority` — the
 *                                `support-set-status` edge fn (legal transitions
 *                                only, server-enforced).
 *
 * GRACEFUL DEGRADATION (dispatch requirement): the `support-*` edge fns are NOT
 * deployed yet. Every edge-fn call routes through `invokeSupportFn`, which
 * special-cases a 404 into a clear `{ ok:false, code:'not_deployed' }` result and
 * NEVER throws — exactly the admin desk's posture. The queue read + availability
 * RPC are already live (Phase 0), so the inbox is usable read-only + the toggle
 * works before the edge fns ship.
 *
 * This service THROWS on a genuine DB error for the reads (Prime Directive #5);
 * the edge-fn helpers return a structured result instead of throwing so the UI
 * can show a toast without a crash.
 *
 * Per SPEC §7.1 (Lane C Findings 2.4, 3, 4).
 */

import { supabase } from "./supabase";

/** A support ticket as STAFF see it (all rows, via is_support_staff() RLS). */
export interface SupportQueueTicket {
  id: string;
  /** #4382: null on staff-opened internal tickets and imported beta reports. */
  requester_user_id: string | null;
  requester_segment: string;
  ticket_number: number | null;
  /** customer | staff (#4382). */
  origin: string | null;
  /** internal | person | brand (#4382). */
  visibility: string | null;
  last_sender_kind: string | null;
  subject: string;
  status: string;
  priority: string;
  assigned_staff_id: string | null;
  conversation_id: string;
  brand_id: string | null;
  created_at: string;
  first_response_at: string | null;
  resolved_at: string | null;
  last_message_at: string;
}

const QUEUE_COLUMNS =
  "id, ticket_number, requester_user_id, requester_segment, origin, visibility, last_sender_kind, subject, status, priority, assigned_staff_id, conversation_id, brand_id, created_at, first_response_at, resolved_at, last_message_at";

/**
 * List the full support queue (newest activity first). RLS returns ALL rows to
 * staff/admin and ZERO rows to everyone else — so a non-staff caller who forces
 * past the hidden console card still reads nothing (SPEC §3.3, T-3.1). Throws on
 * a genuine DB error (never a silent `[]`).
 */
export async function listSupportQueue(): Promise<SupportQueueTicket[]> {
  const { data, error } = await supabase
    .from("support_tickets")
    .select(QUEUE_COLUMNS)
    .order("last_message_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as SupportQueueTicket[];
}

/**
 * The staffer's on-duty toggle. Writes `available` through the column-restricted
 * `support_set_available(p_available)` RPC (SPEC §2.7) — the staffer may flip
 * ONLY their own `available`; `enabled`/`role` stay admin-only. The RPC RAISEs
 * `not_support_staff` for a non-staff caller, which surfaces as a thrown error.
 * Returns the new value the server persisted.
 */
export async function setSupportAvailable(available: boolean): Promise<boolean> {
  const { data, error } = await supabase.rpc("support_set_available", {
    p_available: available,
  });
  if (error) throw new Error(error.message);
  return data === true;
}

/**
 * #4677 retest P3-3: who has this conversation (staff view only). Null when
 * nobody does. Throws on a failed read (the thread shows its error state).
 */
export async function getSupportTicketHolder(ticketId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("support_tickets")
    .select("assigned_staff_id")
    .eq("id", ticketId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const id = (data as { assigned_staff_id?: unknown } | null)?.assigned_staff_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** Structured edge-fn result — never throws; UI shows a toast on !ok. */
export interface SupportFnResult {
  ok: boolean;
  /**
   * 'not_deployed' (404) | 'forbidden' (403) | 'held' (409: #4677, another
   * staff member has this conversation) | 'error' | undefined on ok.
   */
  code?: "not_deployed" | "forbidden" | "held" | "error";
  /**
   * Plain words for 'not_deployed', 'forbidden' and 'held' only. An 'error'
   * carries no message: the screen words it through the #4677 wording owner
   * (`describeUserFacingError`) from `cause`, so no raw server text is shown.
   */
  message?: string;
  /** #4677: on 'held', who has it (never an email). */
  holderName?: string;
  /** On 'error': what failed (the server's error code when it sent one), for the wording owner. */
  cause?: unknown;
}

/**
 * #4677 retest P2-1: supabase-js `functions.invoke` returns a
 * `FunctionsHttpError` whose `context` IS the fetch `Response`: the HTTP
 * status is `error.context.status` and the body is `await
 * error.context.json()`. The error itself has no `status`. (A relay or fetch
 * failure has no Response, so no status.)
 */
interface FunctionsErrorLike {
  message?: unknown;
  context?: { status?: unknown; json?: () => Promise<unknown> } | null;
}

function httpStatusOf(error: unknown): number | null {
  const status = (error as FunctionsErrorLike | null)?.context?.status;
  return typeof status === "number" ? status : null;
}

/** The JSON body of a non-2xx answer, or null (read once; never throws). */
async function errorBodyOf(error: unknown): Promise<Record<string, unknown> | null> {
  const context = (error as FunctionsErrorLike | null)?.context;
  try {
    const body = typeof context?.json === "function" ? await context.json() : null;
    return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** #4677: who holds it, from a 409 claimed_by_other body ({ holder_name }); never an email. */
function holderNameOf(body: Record<string, unknown> | null): string {
  const name = body?.holder_name;
  return typeof name === "string" && name.trim().length > 0 && !name.includes("@") ? name.trim() : "Someone else";
}

/**
 * Invoke a `support-*` edge fn with graceful degradation. A 404 (fn not deployed
 * yet) becomes `{ ok:false, code:'not_deployed' }`; a 403 becomes
 * `{ ok:false, code:'forbidden' }`; a support-claim 409 becomes `code:'held'`
 * with the holder's name; anything else `{ ok:false, code:'error', cause }`.
 * NEVER throws — the inbox stays usable (read-only) before the fns ship and a
 * non-staff caller's forbidden response is shown, not crashed.
 */
async function invokeSupportFn(
  fnName: string,
  body: Record<string, unknown>,
): Promise<SupportFnResult> {
  try {
    const { data, error } = await supabase.functions.invoke(fnName, { body });
    if (error) {
      const status = httpStatusOf(error);
      const answer = await errorBodyOf(error);
      if (status === 404) {
        return {
          ok: false,
          code: "not_deployed",
          message:
            "Support actions aren't live yet — the queue is read-only until the support functions ship.",
        };
      }
      if (status === 403) {
        return {
          ok: false,
          code: "forbidden",
          message: "Only Mingla Support can do that.",
        };
      }
      if (status === 409 && fnName === "support-claim") {
        const holderName = holderNameOf(answer);
        return { ok: false, code: "held", holderName, message: `${holderName} has this.` };
      }
      const serverCode = typeof answer?.error === "string" && answer.error.length > 0 ? answer.error : null;
      return { ok: false, code: "error", cause: serverCode ?? error };
    }
    const errField = (data as { error?: unknown } | null)?.error;
    if (typeof errField === "string" && errField.length > 0) {
      return { ok: false, code: "error", cause: errField };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, code: "error", cause: err };
  }
}

/**
 * #4677 retest P3-2: the names of the staff holding these conversations, so
 * the inbox says "Seth has this" (as Admin does). Staff and admins only
 * (server-checked); never an email. A failed read returns an empty map: the
 * row then says "Someone else has this", never a crash.
 */
export async function listSupportHolderNames(userIds: readonly string[]): Promise<Record<string, string>> {
  const ids = [...new Set(userIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (ids.length === 0) return {};
  const { data, error } = await supabase.rpc("issue_4677_support_holder_names", { p_users: ids });
  if (error) {
    console.warn("[support] reading who holds each chat failed", error.message);
    return {};
  }
  const names: Record<string, string> = {};
  for (const row of (data ?? []) as { user_id?: unknown; name?: unknown }[]) {
    if (typeof row.user_id === "string" && typeof row.name === "string" && row.name.trim() && !row.name.includes("@")) {
      names[row.user_id] = row.name.trim();
    }
  }
  return names;
}

/**
 * #4677 polish, #4931: the names over the host's own messages ("Bisi", not
 * "You"), by user id. Best effort: whoever cannot be read is left out, and the
 * thread says "Your team" or "Host team".
 */
export async function listSupportHostNames(userIds: readonly string[]): Promise<Record<string, string>> {
  const ids = [...new Set(userIds)];
  const names: Record<string, string> = {};
  if (ids.length === 0) return names;
  try {
    const { data } = await supabase.from("profiles").select("id, display_name").in("id", ids);
    for (const row of (data ?? []) as { id: string; display_name: string | null }[]) {
      const name = (row.display_name ?? "").trim();
      if (name && !name.includes("@")) names[row.id] = name;
    }
  } catch (err) {
    console.warn("[support] reading the host's names failed", err instanceof Error ? err.message : err);
  }
  return names;
}

/**
 * Claim a ticket: assigns the caller as the staffer, flips new→open, and seeds
 * the staffer as a conversation participant (idempotent) — all server-side via
 * the `support-claim` edge fn → `claim_support_ticket` SECURITY DEFINER RPC. The
 * staff id is ALWAYS the verified JWT caller, never a client-supplied id (SPEC
 * §3.2 #6, T-3.5).
 *
 * #4677: a ticket another staff member holds is refused (`code: 'held'`,
 * `holderName`) unless `takeOver` is true; a takeover leaves an internal note
 * and the host sees "{name} from Mingla joined".
 */
export async function claimSupportTicket(
  ticketId: string,
  options: { takeOver?: boolean } = {},
): Promise<SupportFnResult> {
  return invokeSupportFn(
    "support-claim",
    options.takeOver === true ? { ticketId, takeOver: true } : { ticketId },
  );
}

/** #4734: a rota teammate for the Hand to a teammate sheet. */
export interface SupportTeammate {
  userId: string;
  name: string;
  available: boolean;
}

/**
 * #4734: the enabled rota minus me, Available first (support-claim
 * `{action:"teammates"}`). Throws on any failure so the sheet shows its error
 * with Try again (an older server answers 400 here).
 */
export async function listSupportTeammates(): Promise<SupportTeammate[]> {
  const { data, error } = await supabase.functions.invoke("support-claim", { body: { action: "teammates" } });
  if (error) throw new Error(`support_teammates_${httpStatusOf(error) ?? "failed"}`);
  const answer = data as { ok?: unknown; teammates?: unknown } | null;
  if (answer?.ok !== true || !Array.isArray(answer.teammates)) throw new Error("support_teammates_failed");
  return answer.teammates.flatMap((row): SupportTeammate[] => {
    const r = row as { user_id?: unknown; name?: unknown; available?: unknown } | null;
    if (typeof r?.user_id !== "string" || r.user_id.length === 0) return [];
    return [{ userId: r.user_id, name: holderNameOf({ holder_name: r.name }), available: r.available === true }];
  });
}

/** #4734: what a hand-off answered. */
export type SupportHandOffResult =
  | { ok: true; name: string }
  | { ok: false; code: "held"; holderName: string }
  | { ok: false; code: "error"; cause: unknown };

/**
 * #4734: hand the conversation to a teammate (support-claim `{ticketId,
 * handTo}`). Counts only when the server says `handed_off` or
 * `already_theirs` with that teammate as the holder. Never throws.
 */
export async function handSupportTicket(ticketId: string, handTo: string): Promise<SupportHandOffResult> {
  try {
    const { data, error } = await supabase.functions.invoke("support-claim", { body: { ticketId, handTo } });
    if (error) {
      const answer = await errorBodyOf(error);
      if (httpStatusOf(error) === 409 && answer?.error === "claimed_by_other") {
        return { ok: false, code: "held", holderName: holderNameOf(answer) };
      }
      return { ok: false, code: "error", cause: typeof answer?.error === "string" ? answer.error : error };
    }
    const r = data as { status?: unknown; assigned_staff_id?: unknown; handed_to_name?: unknown } | null;
    if ((r?.status !== "handed_off" && r?.status !== "already_theirs") || r.assigned_staff_id !== handTo) {
      return { ok: false, code: "error", cause: "hand_off_unconfirmed" };
    }
    return { ok: true, name: holderNameOf({ holder_name: r.handed_to_name }) };
  } catch (err) {
    return { ok: false, code: "error", cause: err };
  }
}

/** Set a legal status transition (server-enforced legality, SPEC §2.1). */
export async function setSupportTicketStatus(
  ticketId: string,
  status: string,
): Promise<SupportFnResult> {
  return invokeSupportFn("support-set-status", { ticketId, status });
}

/** Set ticket priority (low | normal | high | urgent). */
export async function setSupportTicketPriority(
  ticketId: string,
  priority: string,
): Promise<SupportFnResult> {
  return invokeSupportFn("support-set-status", { ticketId, priority });
}
