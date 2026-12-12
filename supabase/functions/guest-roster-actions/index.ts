import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { handler as offeringDispatch } from "../offering-invite-dispatch/index.ts";
import { dispatchV2, type MinimalClient } from "../_shared/notifyV2.ts";
import { loadSmsRates } from "../_shared/smsPriceTable.ts";
import { handleFormRequest, isFormRequestBody } from "./formRequest.ts";

type Channel = "email" | "push" | "sms";
type PreviewBody = {
  operation: "preview";
  eventId: string;
  action: "reminder" | "retry_delivery";
  rosterKeys: string[];
  channels: Channel[];
};
type ExecuteBody = {
  operation: "execute";
  previewId: string;
  clientRequestId: string;
};
// #4764: invite specific Your Book people to a published offering, and remove one invite.
type InvitePreviewBody = {
  operation: "invite_preview";
  eventId: string;
  brandPersonIds: string[];
  channels: Channel[];
};
type InviteRemoveBody = {
  operation: "invite_remove";
  eventId: string;
  rosterKey: string;
  clientRequestId: string;
};
type Body = PreviewBody | ExecuteBody | InvitePreviewBody | InviteRemoveBody;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const cors = { ...corsHeaders, "content-type": "application/json", "cache-control": "no-store" };

const json = (body: Record<string, unknown>, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: cors });

const isChannels = (channels: unknown): boolean =>
  Array.isArray(channels) && channels.length >= 1 && channels.length <= 3 &&
  channels.every((channel) => channel === "email" || channel === "sms" || channel === "push") &&
  new Set(channels).size === channels.length;

export function isBody(value: unknown): value is Body {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  if (body.operation === "invite_preview") {
    const ids = body.brandPersonIds;
    return Object.keys(body).length === 4 &&
      Object.keys(body).every((key) => ["operation", "eventId", "brandPersonIds", "channels"].includes(key)) &&
      typeof body.eventId === "string" && UUID.test(body.eventId) &&
      Array.isArray(ids) && ids.length >= 1 && ids.length <= 500 &&
      ids.every((id) => typeof id === "string" && UUID.test(id)) && new Set(ids).size === ids.length &&
      isChannels(body.channels);
  }
  if (body.operation === "invite_remove") {
    return Object.keys(body).length === 4 &&
      Object.keys(body).every((key) => ["operation", "eventId", "rosterKey", "clientRequestId"].includes(key)) &&
      typeof body.eventId === "string" && UUID.test(body.eventId) &&
      typeof body.rosterKey === "string" && body.rosterKey.length >= 1 && body.rosterKey.length <= 100 &&
      typeof body.clientRequestId === "string" && UUID.test(body.clientRequestId);
  }
  if (body.operation === "preview") {
    const channels = body.channels;
    const rosterKeys = body.rosterKeys;
    return Object.keys(body).every((key) => ["operation", "eventId", "action", "rosterKeys", "channels"].includes(key)) &&
      typeof body.eventId === "string" && UUID.test(body.eventId) &&
      (body.action === "reminder" || body.action === "retry_delivery") &&
      Array.isArray(rosterKeys) && rosterKeys.length >= 1 && rosterKeys.length <= 500 &&
      rosterKeys.every((key) => typeof key === "string" && key.length >= 1 && key.length <= 100) &&
      new Set(rosterKeys).size === rosterKeys.length &&
      Array.isArray(channels) && channels.length >= 1 && channels.length <= 3 &&
      channels.every((channel) => channel === "email" || channel === "sms" || channel === "push") &&
      new Set(channels).size === channels.length;
  }
  if (body.operation === "execute") {
    return Object.keys(body).every((key) => ["operation", "previewId", "clientRequestId"].includes(key)) &&
      typeof body.previewId === "string" && UUID.test(body.previewId) &&
      typeof body.clientRequestId === "string" && UUID.test(body.clientRequestId);
  }
  return false;
}

async function parseDispatch(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : { error: "offering_dispatch_invalid_response" };
}

type RpcError = { message: string; details?: string | null } | null;

/** #4764: map the invite resolver's refusal to the app contract. */
export function inviteResolveRefusal(error: RpcError): { code: string; status: number } {
  const message = error?.message ?? "";
  if (message.includes("forbidden")) return { code: "forbidden", status: 403 };
  if (message.includes("guest_roster_invite_people_invalid")) return { code: "invite_people_invalid", status: 409 };
  return { code: "preview_failed", status: 409 };
}

/** #4764: map the invite remove refusal to the app contract. */
export function inviteRemoveRefusal(error: RpcError): { code: string; status: number } {
  const message = error?.message ?? "";
  if (message.includes("forbidden")) return { code: "forbidden", status: 403 };
  if (message.includes("status_changed")) return { code: "status_changed", status: 409 };
  if (message.includes("idempotency_mismatch")) return { code: "idempotency_key_reused", status: 409 };
  return { code: "remove_failed", status: 409 };
}

/** #4764: the dispatch's over-cap refusal, as the app contract shapes it. */
export function executeRefusal(result: Record<string, unknown>): Record<string, unknown> {
  if (result.error === "invite_text_monthly_limit_exceeded") {
    return { ok: false, code: "invite_text_monthly_limit_exceeded", cap: result.cap ?? null, used: result.used ?? null };
  }
  return { ok: false, code: result.error ?? "execute_failed", providerIo: result.providerIo ?? false };
}

export async function handler(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return json({ ok: false, code: "method_not_allowed" }, 405);
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > 262_144) return json({ ok: false, code: "request_too_large" }, 413);
  let untrusted: unknown;
  try { untrusted = JSON.parse(text); } catch { return json({ ok: false, code: "invalid_json" }, 400); }
  // #4514 wave 4: the form operations (Ask guests to answer, Remind) have their own body.
  if (isFormRequestBody(untrusted)) return await formRequest(request, untrusted);
  if (!isBody(untrusted)) return json({ ok: false, code: "invalid_request" }, 400);
  const body = untrusted;
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authorization = request.headers.get("authorization") ?? "";
  if (!url || !anonKey || !serviceKey || !authorization.startsWith("Bearer ")) {
    return json({ ok: false, code: "unauthorized" }, 401);
  }
  const user = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
  const service = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: actorData, error: actorError } = await user.auth.getUser();
  if (actorError || actorData.user === null) return json({ ok: false, code: "unauthorized" }, 401);
  const actorId = actorData.user.id;

  if (body.operation === "invite_remove") {
    const { error: removeError } = await service.rpc("biz_guest_roster_invite_remove", {
      p_actor_id: actorId, p_event_id: body.eventId, p_roster_key: body.rosterKey,
      p_client_request_id: body.clientRequestId,
    });
    if (removeError) {
      const refusal = inviteRemoveRefusal(removeError);
      return json({ ok: false, code: refusal.code }, refusal.status);
    }
    return json({ ok: true });
  }

  if (body.operation === "invite_preview" || body.operation === "preview") {
    const channels = [...body.channels].sort() as Channel[];
    const action = body.operation === "invite_preview" ? "invitation" : body.action;
    const { data: resolved, error: resolveError } = body.operation === "invite_preview"
      ? await service.rpc("biz_guest_roster_resolve_invite_people", {
        p_actor_id: actorId, p_event_id: body.eventId,
        p_brand_person_ids: [...body.brandPersonIds].sort(), p_channels: channels,
      })
      : await service.rpc("biz_guest_roster_resolve_action", {
        p_actor_id: actorId, p_event_id: body.eventId, p_action: body.action,
        p_roster_keys: [...body.rosterKeys].sort(), p_channels: channels,
      });
    if (resolveError || resolved === null) {
      if (body.operation === "invite_preview") {
        const refusal = inviteResolveRefusal(resolveError);
        return json({ ok: false, code: refusal.code }, refusal.status);
      }
      const forbidden = resolveError?.message.includes("forbidden") ?? false;
      const changed = resolveError?.message.includes("status_changed") ?? false;
      return json({ ok: false, code: forbidden ? "forbidden" : changed ? "status_changed" : "preview_invalid" }, forbidden ? 403 : 409);
    }
    const resolution = resolved as { selection: Record<string, unknown>; selectedCount: number };
    const dispatchResponse = await offeringDispatch(new Request("https://internal/offering-invite-dispatch", {
      method: "POST",
      headers: { authorization, "content-type": "application/json", "x-mingla-internal-service-key": serviceKey },
      body: JSON.stringify({ eventId: body.eventId, purpose: action, selection: resolution.selection,
        channels, clientRequestId: crypto.randomUUID(), mode: "preview" }),
    }));
    const preview = await parseDispatch(dispatchResponse);
    if (!dispatchResponse.ok) return json({ ok: false, code: preview.error ?? "preview_failed" }, dispatchResponse.status);
    const { data: previewId, error: storeError } = await service.rpc("biz_guest_roster_store_preview", {
      p_actor_id: actorId, p_event_id: body.eventId, p_action: action,
      p_selection: resolution.selection, p_channels: channels, p_selected_count: resolution.selectedCount,
      p_quote_hash: preview.quoteHash,
      p_estimated_cost_minor: preview.estimatedCostMinor, p_currency: preview.currency,
    });
    if (storeError || typeof previewId !== "string") return json({ ok: false, code: "preview_persistence_failed" }, 500);
    return json({ ok: true, previewId, expiresInSeconds: 300, selectedCount: resolution.selectedCount,
      eligibleCount: preview.eligibleCount, reachableCount: preview.reachableCount,
      suppressedCount: preview.suppressedCount, skippedCount: preview.skippedCount,
      skipReasonCounts: preview.skipReasonCounts, perChannelReachable: preview.perChannelReachable,
      smsSegments: preview.smsSegments, estimatedCostMinor: preview.estimatedCostMinor,
      currency: preview.currency, lastContactAt: preview.lastContactAt });
  }

  // #4764: an invitation's send group is keyed by the app's clientRequestId
  // (so biz_offering_invite_send_progress_v1 finds it); reminders and retries
  // keep the preview id as their stable execution identity. The preview row's
  // claim (get_preview) uses the same key, so a retry with the same
  // clientRequestId replays and a different one is refused, never sent twice.
  const { data: peek } = await service.from("guest_roster_action_previews")
    .select("action").eq("id", body.previewId).maybeSingle();
  const executeKey = (peek as { action?: string } | null)?.action === "invitation"
    ? body.clientRequestId
    : body.previewId;
  const { data: stored, error: previewError } = await service.rpc("biz_guest_roster_get_preview", {
    p_actor_id: actorId, p_preview_id: body.previewId, p_client_request_id: executeKey,
  });
  if (previewError || stored === null) {
    const forbidden = previewError?.message.includes("forbidden") ?? false;
    const expired = previewError?.message.includes("expired") ?? false;
    return json({ ok: false, code: forbidden ? "forbidden" : expired ? "preview_expired" : "preview_invalid" }, forbidden ? 403 : 409);
  }
  const preview = stored as { eventId: string; action: string; selection: Record<string, unknown>; channels: Channel[];
    quoteHash: string; estimatedCostMinor: number; currency: string | null };
  const dispatchResponse = await offeringDispatch(new Request("https://internal/offering-invite-dispatch", {
    method: "POST",
    headers: { authorization, "content-type": "application/json", "x-mingla-internal-service-key": serviceKey },
    body: JSON.stringify({ eventId: preview.eventId, purpose: preview.action, selection: preview.selection,
      channels: preview.channels, clientRequestId: executeKey, mode: "confirm",
      quoteHash: preview.quoteHash, expectedCostMinor: preview.estimatedCostMinor, currency: preview.currency }),
  }));
  const result = await parseDispatch(dispatchResponse);
  if (!dispatchResponse.ok) return json(executeRefusal(result), dispatchResponse.status);
  const { error: consumeError } = await service.rpc("biz_guest_roster_consume_preview", {
    p_actor_id: actorId, p_preview_id: body.previewId, p_client_request_id: executeKey,
  });
  if (consumeError) return json({ ok: false, code: "preview_consume_failed", providerIo: result.providerIo ?? false }, 502);
  return json({ ok: true, status: "queued", groupId: result.groupId, selectedCount: result.selectedCount,
    reachableCount: result.reachableCount, suppressedCount: result.suppressedCount,
    estimatedCostMinor: result.estimatedCostMinor, currency: result.currency, replayed: result.replayed ?? false });
}

async function formRequest(request: Request, body: Parameters<typeof handleFormRequest>[0]): Promise<Response> {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authorization = request.headers.get("authorization") ?? "";
  if (!url || !anonKey || !serviceKey || !authorization.startsWith("Bearer ")) {
    return json({ ok: false, code: "unauthorized" }, 401);
  }
  const user = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
  const service = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: actorData, error: actorError } = await user.auth.getUser();
  if (actorError || actorData.user === null) return json({ ok: false, code: "unauthorized" }, 401);
  const result = await handleFormRequest(body, actorData.user.id, {
    rpc: async (fn, args) => {
      const { data, error } = await service.rpc(fn, args);
      return { data, error: error === null ? null : { message: error.message, code: error.code ?? null } };
    },
    dispatch: (input) => dispatchV2(service as unknown as MinimalClient, input),
    smsRates: () => loadSmsRates(service).catch(() => null),
  });
  return json(result.body, result.status);
}

if (import.meta.main) serve(handler);
