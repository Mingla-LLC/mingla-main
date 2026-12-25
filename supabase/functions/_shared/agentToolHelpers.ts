// #1970 / #424 Wave 0 — shared Ari executor helpers.
// I-ARI-USER-JWT-ONLY: every helper takes the caller JWT client. No service role.

// deno-lint-ignore-file no-explicit-any
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ARI_REFUSAL_COPY,
  detectAriRefusalCode,
  DOMAIN_REFUSED_CODE,
} from "./ariRefusalCopy.ts";
import { matchAriAppRoute } from "./ariAppMap.ts";

export type AgentRequiredRole =
  | "business_user"
  | "self"
  | "scanner"
  | "marketing_manager"
  | "finance_manager"
  | "event_manager"
  // issue #1978 — venue claim feedback/resubmit are brand-owner-only, matching
  // the canonical `biz_role_rank('brand_owner')` gate the RPCs enforce.
  | "brand_owner"
  | "brand_admin"
  | "deed_owner";

export type AgentResourceKind =
  | "none"
  | "optional_brand"
  | "brand"
  | "event"
  | "campaign"
  | "stay_reservation"
  | "venue_reservation"
  // issue #1978 — venue lifecycle resources. `venue` derives the tenant brand
  // from `venue_listings.id`; `venue_feedback` derives it from the feedback row
  // and requires its venue to agree, so a claim id can never straddle brands.
  | "venue"
  | "venue_feedback";

export type AgentHostAdAction =
  | "read"
  | "plan"
  | "fund"
  | "launch"
  | "pause"
  | "end";

export interface AgentAuthorizationDeclaration {
  requiredRole: AgentRequiredRole;
  resource: AgentResourceKind;
  /**
   * Host Ads permissions are independent capabilities, not a role ladder.
   * When present, these exact actions replace the coarse requiredRole check.
   */
  hostAdActions?: readonly AgentHostAdAction[];
}

/**
 * Durable execution identity for a confirmed Ari proposal. Read-only tools use
 * a null operation id; every write owner must require the pending-action id and
 * bind its database receipt to it.
 */
export interface AgentToolExecutionContext {
  operationId: string | null;
  /**
   * #3355 bundle 5 — this confirm retries an approval already `executing`
   * (an earlier attempt may have committed and lost its answer).
   */
  retry?: boolean;
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  executor: (
    args: Record<string, unknown>,
    userClient: SupabaseClient,
    userId: string,
    context?: AgentToolExecutionContext,
  ) => Promise<unknown>;
}

export interface AgentTool
  extends AgentToolDefinition, AgentAuthorizationDeclaration {}

/**
 * #3355 Wave B (B4) — what Ari can do after a refusal: open a Host screen (an
 * App Map pattern, never a guessed route) or call another tool.
 */
export type AriNextStep =
  | { kind: "route"; route: string; screen: string }
  | { kind: "tool"; tool: string };

export interface ToolErrorGuidance {
  /** One plain sentence for the host: why it did not happen. No codes. */
  user_reason?: string;
  /** The step that moves the host forward, or null when there is none. */
  next_step?: AriNextStep | null;
}

const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";

/** A route template ("/brand/{brandId}/payments") as an App Map step, or null. */
export function ariRouteStep(template: string): AriNextStep | null {
  const entry = matchAriAppRoute(
    template.replace(/\{[A-Za-z_]+\}/g, PLACEHOLDER_ID),
  );
  return entry
    ? { kind: "route", route: entry.pattern, screen: entry.title }
    : null;
}

const toolStep = (tool: string): AriNextStep => ({ kind: "tool", tool });

/**
 * Safe defaults for the common refusal codes. Anything not listed gets a
 * neutral reason and no next step (never a guessed screen).
 */
const TOOL_ERROR_GUIDANCE: Readonly<
  Record<string, { user_reason: string; next_step: () => AriNextStep | null }>
> = Object.freeze({
  INVALID_ARGS: {
    user_reason: "A detail in the request was missing or not valid.",
    next_step: () => null,
  },
  BRAND_ACCESS_DENIED: {
    user_reason: "That isn't on a brand you can manage.",
    next_step: () => toolStep("list_brands"),
  },
  OWNERSHIP_DENIED: {
    user_reason: "That isn't on a brand you can manage.",
    next_step: () => toolStep("list_brands"),
  },
  ROLE_DENIED: {
    user_reason: "Your role on this brand can't do that.",
    next_step: () => ariRouteStep("/brand/{brand_id}/team"),
  },
  MONEY_ROLE_DENIED: {
    user_reason: "Only the brand owner or a finance manager can do that.",
    next_step: () => ariRouteStep("/brand/{brand_id}/team"),
  },
  PAYOUT_NOT_READY: {
    user_reason: "This brand can't take payments yet.",
    next_step: () => ariRouteStep("/brand/{brand_id}/payments/onboard"),
  },
  PAYOUT_CHECK_FAILED: {
    user_reason: "Mingla couldn't check this brand's payment setup just now.",
    next_step: () => toolStep("get_payout_status"),
  },
  ORGANISER_TERMS_REQUIRED: {
    user_reason:
      "The Organiser Terms need to be accepted in the Mingla Host app first.",
    next_step: () => null,
  },
  NOT_FOUND: {
    user_reason: "Ari couldn't find that.",
    next_step: () => toolStep("get_operator_snapshot"),
  },
  UNKNOWN_TOOL: {
    user_reason: "That isn't something Ari can do from chat.",
    next_step: () => toolStep("search_mingla_guide"),
  },
  HANDOFF_NOT_ALLOWED: {
    user_reason: "Ari can't open that screen.",
    next_step: () => toolStep("search_mingla_guide"),
  },
  AD_AUDIENCE_NOT_OWNED: {
    user_reason: "That audience isn't one of this brand's.",
    next_step: () => toolStep("list_ad_audiences"),
  },
  DISCOUNT_PROPOSAL_REFUSED: {
    user_reason: "That discount can't be set up as asked.",
    next_step: () => toolStep("list_discounts"),
  },
  REVISION_CONFLICT: {
    user_reason: "It changed since Ari last read it.",
    next_step: () => null,
  },
  RPC_FAILED: {
    user_reason: "Mingla couldn't complete that just now.",
    next_step: () => null,
  },
  READ_FAILED: {
    user_reason: "Mingla couldn't read that just now.",
    next_step: () => null,
  },
  WRITE_FAILED: {
    user_reason: "Mingla couldn't save that just now.",
    next_step: () => null,
  },
  RESOURCE_CHECK_FAILED: {
    user_reason: "Mingla couldn't check that just now.",
    next_step: () => null,
  },
});

export const TOOL_ERROR_GUIDED_CODES: readonly string[] = Object.freeze(
  Object.keys(TOOL_ERROR_GUIDANCE),
);

export class ToolError extends Error {
  /** #3355 Wave B (B4): why, in the host's words. */
  readonly user_reason: string;
  /** #3355 Wave B (B4): a Host screen (App Map) or a tool, else null. */
  readonly next_step: AriNextStep | null;
  constructor(
    public code: string,
    message: string,
    guidance: ToolErrorGuidance = {},
  ) {
    super(message);
    this.name = "ToolError";
    const fallback = TOOL_ERROR_GUIDANCE[code];
    this.user_reason = guidance.user_reason?.trim() ||
      fallback?.user_reason ||
      "That didn't go through.";
    this.next_step = guidance.next_step !== undefined
      ? guidance.next_step
      : fallback?.next_step() ?? null;
  }
}

/** The observation the agent loop hands the model for a failed tool call. */
export function normalizeAriToolError(error: unknown): {
  code: string;
  message: string;
  user_reason: string;
  next_step: AriNextStep | null;
  recoverable: boolean;
} {
  if (error instanceof ToolError) {
    return {
      code: error.code,
      message: error.message,
      user_reason: error.user_reason,
      next_step: error.next_step,
      recoverable: error.code !== "TURN_STOPPED",
    };
  }
  return {
    code: "TOOL_FAILED",
    message: error instanceof Error
      ? error.message
      : "The tool failed without a usable reason.",
    user_reason: "That didn't go through.",
    next_step: null,
    recoverable: true,
  };
}

export function deriveSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

export function isString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

export function isUuid(v: unknown): v is string {
  return typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

export function requireAgentOperationId(
  context?: AgentToolExecutionContext,
): string {
  if (!isUuid(context?.operationId)) {
    throw new ToolError(
      "OPERATION_ID_REQUIRED",
      "This write must be confirmed from its original Ari proposal.",
    );
  }
  return context.operationId;
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export async function resolveEventBrand(
  client: SupabaseClient,
  eventId: string,
): Promise<string> {
  const { data, error } = await client
    .from("events")
    .select("id, brand_id")
    .eq("id", eventId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new ToolError("RESOURCE_CHECK_FAILED", error.message);
  if (!data) {
    throw new ToolError("BRAND_ACCESS_DENIED", "That resource is unavailable");
  }
  return (data as any).brand_id as string;
}

/**
 * Whether the brand can take payments now (`pg_brand_can_collect`, the same
 * RPC the Host uses). Throws PAYOUT_CHECK_FAILED when the read fails.
 */
export async function brandCanCollect(
  client: SupabaseClient,
  brandId: string,
): Promise<boolean> {
  const { data, error } = await client.rpc("pg_brand_can_collect", {
    p_brand_id: brandId,
  });
  if (error) throw new ToolError("PAYOUT_CHECK_FAILED", error.message);
  return data === true ||
    (data as { can_collect?: boolean } | null)?.can_collect === true;
}

/**
 * Payout-readiness gate. Paid publish / a new paid LIVE tier MUST call this.
 * A draft may hold paid tickets before payments are set up (#3355 P6, Seth's
 * decision 3): drafts are checked at publish, like the Host form.
 * Reuses `pg_brand_can_collect` — same RPC the manual UI uses.
 */
export async function assertCanCollect(
  client: SupabaseClient,
  brandId: string,
): Promise<void> {
  const ready = await brandCanCollect(client, brandId);
  if (!ready) {
    throw new ToolError(
      "PAYOUT_NOT_READY",
      "This brand cannot collect payments yet. Finish Stripe or Paystack onboarding first (Ari can show status, but cannot skip KYC).",
    );
  }
}

/**
 * Issue #3645 — the Organiser Terms refusal.
 *
 * A paid publish by a member who has not accepted the current Organiser Terms
 * is refused by the database with `mingla_tos_not_accepted`. Ari acts as the
 * signed-in member and has no way to accept the terms for them, so the only
 * honest answer is to send them to the app. The refusal is deterministic and
 * raised before any write, so it is a typed, terminal failure: it must never
 * be reported as "result unknown" and never as a publish.
 *
 * The sentence is stored as the failure reason and shown in the thread as
 * "That didn't go through. <sentence>", so it is one plain line under 200
 * characters with no code in it.
 */
export const ORGANISER_TERMS_SERVER_CODE = "mingla_tos_not_accepted";
export const ORGANISER_TERMS_REQUIRED_CODE = "ORGANISER_TERMS_REQUIRED";
export const ORGANISER_TERMS_REQUIRED_MESSAGE =
  "Accept the Organiser Terms in the Mingla Host app, then ask me again. Nothing has changed.";

// The code as a whole token, the way the Host app matches it: a longer code
// that merely contains it (a future `mingla_tos_not_accepted_v2`) is a
// different refusal and must not become this terminal one.
const ORGANISER_TERMS_SERVER_CODE_TOKEN =
  /(?:^|[^a-z0-9_])mingla_tos_not_accepted(?:$|[^a-z0-9_])/;

/** The typed refusal when `raw` carries the server's terms code, else null. */
export function organiserTermsRefusal(raw: unknown): ToolError | null {
  return typeof raw === "string" && ORGANISER_TERMS_SERVER_CODE_TOKEN.test(raw)
    ? new ToolError(
      ORGANISER_TERMS_REQUIRED_CODE,
      ORGANISER_TERMS_REQUIRED_MESSAGE,
      { user_reason: ORGANISER_TERMS_REQUIRED_MESSAGE },
    )
    : null;
}

/**
 * The same refusal read off a failed edge-function call. A non-2xx answer
 * arrives as a generic message with the real body on `context`; only a body
 * whose `code` or `detail` is exactly the terms code counts. The body is read
 * from a clone and any failure to read it means "not this refusal".
 */
async function organiserTermsRefusalFromInvoke(
  error: { message?: unknown; context?: unknown },
): Promise<ToolError | null> {
  const direct = organiserTermsRefusal(error.message);
  if (direct) return direct;
  const context = error.context as
    | { clone?: () => { json?: () => Promise<unknown> } }
    | null
    | undefined;
  if (!context || typeof context.clone !== "function") return null;
  try {
    const body = await context.clone().json?.() as
      | { code?: unknown; detail?: unknown }
      | null
      | undefined;
    if (
      body?.code === ORGANISER_TERMS_SERVER_CODE ||
      body?.detail === ORGANISER_TERMS_SERVER_CODE
    ) {
      return organiserTermsRefusal(ORGANISER_TERMS_SERVER_CODE);
    }
  } catch {
    // Not JSON, or already consumed: not a refusal this helper recognises.
  }
  return null;
}

/**
 * Issue #3355 P1 (D-9) — a deterministic publish/money refusal, typed.
 *
 * The RPC raised a known refusal code (see ariRefusalCopy.ts), so its whole
 * transaction rolled back: nothing was saved. The refusal is terminal with
 * the owner sentence as its message, never RPC_FAILED (which the confirm path
 * must treat as "maybe committed" and answer 202 "verifying").
 */
export function ariDomainRefusal(raw: unknown): ToolError | null {
  const code = detectAriRefusalCode(raw);
  if (code === null) return null;
  const copy = ARI_REFUSAL_COPY[code];
  // #3355 Wave B (B4): the refusal's own fix screen, as an App Map step.
  return new ToolError(DOMAIN_REFUSED_CODE, copy.message, {
    user_reason: copy.message,
    next_step: copy.fixRoute ? ariRouteStep(copy.fixRoute) : null,
  });
}

/**
 * Re-type an executor failure that carries a refusal code. Only the
 * transport-shaped codes are candidates; anything already typed keeps its
 * meaning, and a real transport failure carries no refusal token, so it stays
 * ambiguous and keeps its receipt recovery.
 */
export function retypeAriRefusal(err: unknown): unknown {
  if (
    err instanceof ToolError &&
    ["RPC_FAILED", "EDGE_FAILED", "WRITE_FAILED"].includes(err.code)
  ) {
    return ariDomainRefusal(err.message) ?? err;
  }
  return err;
}

async function ariDomainRefusalFromInvoke(
  error: { message?: unknown; context?: unknown },
): Promise<ToolError | null> {
  const direct = ariDomainRefusal(error.message);
  if (direct) return direct;
  const context = error.context as
    | { clone?: () => { json?: () => Promise<unknown> } }
    | null
    | undefined;
  if (!context || typeof context.clone !== "function") return null;
  try {
    const body = await context.clone().json?.() as
      | { code?: unknown; detail?: unknown; error?: unknown; reason?: unknown }
      | null
      | undefined;
    for (
      const candidate of [body?.code, body?.detail, body?.reason, body?.error]
    ) {
      const refusal = ariDomainRefusal(candidate);
      if (refusal) return refusal;
    }
  } catch {
    // Not JSON, or already consumed: not a refusal this helper recognises.
  }
  return null;
}

export async function callRpc<T = unknown>(
  client: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) {
    const terms = organiserTermsRefusal(error.message);
    if (terms) throw terms;
    const refusal = ariDomainRefusal(error.message);
    if (refusal) throw refusal;
    throw new ToolError("RPC_FAILED", `${fn}: ${error.message}`);
  }
  return data as T;
}

export interface InvokeFnOptions {
  /**
   * #4304 — refusals scoped to this one edge writer: its response `detail`
   * mapped to an owner sentence. Matched exactly (not as a global token), so
   * a generic detail word only means this writer's refusal here.
   */
  refusals?: Readonly<Record<string, string>>;
  /**
   * #5022 — this writer words its own refusals for staff: a 4xx answer is
   * `{ error: <code>, message: <sentence> }`, and nothing went ahead. The
   * sentence is passed on as it is. A 5xx is not a refusal: the outcome may be
   * unknown, so it stays EDGE_FAILED.
   */
  serverSentence?: boolean;
}

/** The writer's own sentence on a 4xx answer, else null. */
async function invokeRefusalSentence(
  error: { context?: unknown },
): Promise<string | null> {
  const context = error.context as
    | { status?: unknown; clone?: () => { json?: () => Promise<unknown> } }
    | null
    | undefined;
  const status = context?.status;
  if (typeof status !== "number" || status < 400 || status >= 500) return null;
  try {
    const body = await context?.clone?.().json?.() as
      | { error?: unknown; message?: unknown }
      | null
      | undefined;
    if (typeof body?.error === "string" && typeof body.message === "string") {
      return body.message.trim() || null;
    }
  } catch {
    // Not JSON, or already consumed: no sentence to pass on.
  }
  return null;
}

/** The `detail` (or `code`) of a non-2xx edge answer, else null. */
async function invokeErrorDetail(
  error: { context?: unknown },
): Promise<string | null> {
  const context = error.context as
    | { clone?: () => { json?: () => Promise<unknown> } }
    | null
    | undefined;
  if (!context || typeof context.clone !== "function") return null;
  try {
    const body = await context.clone().json?.() as
      | { code?: unknown; detail?: unknown }
      | null
      | undefined;
    if (typeof body?.detail === "string") return body.detail;
    if (typeof body?.code === "string") return body.code;
  } catch {
    // Not JSON, or already consumed: no detail to report.
  }
  return null;
}

export async function invokeFn<T = unknown>(
  client: SupabaseClient,
  name: string,
  body: Record<string, unknown>,
  headers?: Record<string, string>,
  options?: InvokeFnOptions,
): Promise<T> {
  const { data, error } = await client.functions.invoke(name, {
    body,
    headers,
  });
  if (error) {
    const terms = await organiserTermsRefusalFromInvoke(error);
    if (terms) throw terms;
    const detail = await invokeErrorDetail(error);
    if (
      options?.refusals && detail !== null &&
      Object.hasOwn(options.refusals, detail)
    ) {
      throw new ToolError(DOMAIN_REFUSED_CODE, options.refusals[detail]);
    }
    const sentence = options?.serverSentence
      ? await invokeRefusalSentence(error)
      : null;
    if (sentence) {
      throw new ToolError(DOMAIN_REFUSED_CODE, sentence, {
        user_reason: sentence,
      });
    }
    const refusal = await ariDomainRefusalFromInvoke(error);
    if (refusal) throw refusal;
    // #4304: keep the writer's own detail code in the receipt so a failure
    // is diagnosable from agent_pending_actions without the edge logs.
    throw new ToolError(
      "EDGE_FAILED",
      `${name}: ${error.message}${detail ? ` (${detail})` : ""}`,
    );
  }
  return data as T;
}
