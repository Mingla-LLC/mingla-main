import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { mapCuratedSnapshot, mapPlaceSnapshot, publicSnapshotResponse, sharedCardOneLink, shareText } from "./snapshot.ts";
import { createContentShareV1, logShareRejection, refreshContentShareV1, validatePublicContentShareEnvelope } from "../_shared/contentShareService.ts";
import { isPlaceShareServable } from "../_shared/contentShare.ts";
import { constantTimeEqualSecret, contentShareCreateRateLimitArgs } from "../_shared/contentShareProxyAuth.ts";
import { resolveRuntimeBoolean } from "../_shared/runtimeConfig.ts";
import { warmContentShareCard } from "../_shared/contentShareCardWarm.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-mingla-shared-card-proxy",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
});
const SHARE_RE = /^[a-f0-9]{36}$/;
const CONTENT_SHARE_RE = /^[0-9A-Za-z]{16}$/;
const clean = shareText;
async function actorHash(secret: string, actor: string) {
  const bytes = new TextEncoder().encode(`${secret}:${actor}`);
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}
// #3872 — who shared the link and whether the friend discount applies.
async function publicReferralContext(db: any, shortCode: string) {
  const [sharer, discount] = await Promise.all([
    db.rpc("public_content_share_sharer", { p_short_code: shortCode }),
    db.rpc("public_content_share_friend_discount", { p_short_code: shortCode }),
  ]);
  if (sharer.error || discount.error) throw new Error("referral_context_unavailable");
  return { sharedBy: sharer.data ?? null, friendDiscount: discount.data === true };
}
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  // #4832: the one structured refusal line for the outer catch names the op and kind only.
  let op: "create" | "refresh" | "read" = req.method === "POST" ? "create" : "read";
  let logKind: unknown;
  try {
    if (req.method === "GET") {
      const expectedProxySecret = Deno.env.get("SHARED_CARD_PROXY_SECRET") || "";
      const providedProxySecret = req.headers.get("x-mingla-shared-card-proxy") || "";
      if (!expectedProxySecret || !providedProxySecret ||
        !(await constantTimeEqualSecret(providedProxySecret, expectedProxySecret))) {
        return json({ error: "not_found" }, 404);
      }
      const url = Deno.env.get("SUPABASE_URL")!;
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const db = createClient(url, serviceKey, { auth: { persistSession: false } });
      const requestUrl = new URL(req.url);
      const shareId = requestUrl.searchParams.get("shareId") || "";
      const shortCode = requestUrl.searchParams.get("code") || "";
      const requestedVersion = requestUrl.searchParams.get("version");
      const validVersion = requestedVersion === null || /^[1-9][0-9]*$/.test(requestedVersion);
      if ((!SHARE_RE.test(shareId) && !CONTENT_SHARE_RE.test(shortCode)) || !validVersion) return json({ error: "not_found" }, 404);
      // Vercel WAF is the gateway-backed rate limit and owns caller fairness.
      // This single aggregate bucket is only a
      // defense-in-depth circuit breaker, so no public share can exhaust a
      // per-share bucket and deny that link to every other viewer.
      const hash = await actorHash(serviceKey, "trusted-vercel-share-proxy");
      const { data: allowed, error: limitError } = await db.rpc("consume_shared_card_rate_limit", {
        p_actor_hash: hash, p_action: "read", p_limit: 6000, p_window_seconds: 60,
      });
      if (limitError) throw limitError;
      if (!allowed) {
        logShareRejection({ op: "read", status: 429, reason: "rate_limited" });
        return json({ error: "rate_limited" }, 429);
      }
      if (shortCode) {
        const exactVersion = requestedVersion === null ? null : Number(requestedVersion);
        if (exactVersion === null) {
          op = "refresh";
          const refreshed = await refreshContentShareV1(db, shortCode);
          if (refreshed.status !== 200 || !("contentShare" in refreshed.body) || !refreshed.body.contentShare) {
            return json(refreshed.body, refreshed.status);
          }
          const referral = await publicReferralContext(db, shortCode);
          return json({ ...refreshed.body, ...referral }, refreshed.status);
        }
        const { data, error } = await db.rpc("resolve_content_share_version", { p_code: shortCode, p_version: exactVersion });
        if (error || !data) return json({ error: "not_found" }, 404);
        if (data.gone === true) return json({ error: "gone" }, 410);
        const envelope=validatePublicContentShareEnvelope(data);
        if(!envelope) return json({ error:"unavailable" },503);
        return json({ contentShare:envelope, ...(await publicReferralContext(db, shortCode)) });
      }
      const { data: alias, error: aliasError } = await db.rpc("resolve_content_share_alias", { p_share_id: shareId });
      if (aliasError) return json({ error: "unavailable" }, 503);
      if (alias) {
        if (alias.gone === true) return json({ error: "gone" }, 410);
        const envelope=validatePublicContentShareEnvelope(alias);
        if(!envelope) return json({ error:"unavailable" },503);
        const facts = envelope.facts;
        const details = envelope.publicDetails;
        const media = envelope.media || {};
        return json({
          snapshot: {
            share_id: shareId, snapshot_version: 1, kind: facts.kind, title: facts.title,
            cover_url: media.posterUrl || media.url || null,
            metadata: {
              category: facts.category, location: facts.area || details.address,
              price: facts.priceLevel, duration: facts.duration,
              description: facts.description || details.description,
              phone: details.phone, website: details.website,
            },
            stops: Array.isArray(details.stops) ? details.stops : [],
          },
          appUrl: sharedCardOneLink(facts.kind, shareId),
          // SHARE-SHORT-URL-BUILDER
          canonicalUrl: `https://usemingla.com/s/${envelope.shortCode}`,
        });
      }
      const { data, error } = await db.from("shared_card_snapshots").select("share_id,snapshot_version,kind,title,cover_url,metadata,stops,attribution,created_at,expires_at,revoked_at").eq("share_id", shareId).maybeSingle();
      if (error || !data) return json({ error: "not_found" }, 404);
      if (data.revoked_at || new Date(data.expires_at).getTime() <= Date.now()) return json({ error: "gone" }, 410);
      return json(publicSnapshotResponse(data));
    }
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const url = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const db = createClient(url, serviceKey, { auth: { persistSession: false } });
    const expectedProxySecret = Deno.env.get("SHARED_CARD_PROXY_SECRET") || "";
    const providedProxySecret = req.headers.get("x-mingla-shared-card-proxy") || "";
    const publicActor = req.headers.get("x-mingla-public-share-actor") || "";
    const serverCreated = Boolean(expectedProxySecret && providedProxySecret && /^[a-f0-9]{64}$/.test(publicActor) &&
      await constantTimeEqualSecret(providedProxySecret, expectedProxySecret));
    const auth = req.headers.get("authorization") || "";
    const jwt = auth.replace(/^Bearer\s+/i, "");
    // #4832 A7(a): read the body while auth resolves. It is not acted on until
    // auth (and, for content shares, the env-only flag and rate limit) pass.
    const [raw, { data: userData }] = await Promise.all([
      req.json().catch(() => null) as Promise<Record<string, unknown> | null>,
      serverCreated ? Promise.resolve({ data: { user: null } }) : db.auth.getUser(jwt),
    ]);
    const user = userData.user;
    logKind = raw?.kind;
    if (!serverCreated && !user) {
      logShareRejection({ op: "create", status: 401, reason: "unauthorized", kind: logKind });
      return json({ error: "unauthorized" }, 401);
    }
    // #4832 A7(b): the env-only rollout flag is checked before any DB call.
    // Stages 1–3 build the authoritative creation dependency while receivers
    // remain intentionally unbuilt. Fail closed until stage 4 deploys /s.
    if (raw?.contract === "content_share_v1" && !resolveRuntimeBoolean(
      "content_share_v1_create_enabled",
      "CONTENT_SHARE_V1_CREATE_ENABLED",
    )) {
      logShareRejection({ op: "create", status: 503, reason: "flag_off", kind: logKind });
      return json({ error: "not_available" }, 503);
    }
    const hash = await actorHash(serviceKey, serverCreated ? `trusted-business-public-create-proxy:${publicActor}` : user!.id);
    const { data: allowed, error: limitError } = await db.rpc(
      "consume_shared_card_rate_limit", contentShareCreateRateLimitArgs(hash, serverCreated),
    );
    if (limitError) throw limitError;
    if (!allowed) {
      logShareRejection({ op: "create", status: 429, reason: "rate_limited", kind: logKind });
      return json({ error: "rate_limited" }, 429);
    }
    if (raw?.contract === "content_share_v1") {
      const created = await createContentShareV1(db, user?.id || null, raw, { serverCreated });
      const messageContext = raw.messageContext && typeof raw.messageContext === "object" && !Array.isArray(raw.messageContext)
        ? raw.messageContext as Record<string, unknown>
        : {};
      if (created.status < 300 && user && messageContext.showSharer === true) {
        const shortCode = typeof created.body?.shortCode === "string" ? created.body.shortCode : "";
        const { data: link, error: linkError } = await db.from("content_share_links").select("id").eq("short_code", shortCode).maybeSingle();
        if (linkError || !link) throw new Error("share_sharer_opt_in_failed");
        const { error: markError } = await db.rpc("issue_3872_mark_content_share_sharer", {
          p_actor: user.id, p_link_id: link.id, p_show_sharer: true,
        });
        if (markError) throw new Error("share_sharer_opt_in_failed");
      }
      // #4969 live check: draw this version's link card now, in the
      // background, so the share sheet's check and a chat app's preview fetch
      // find it cached instead of waiting for it to be drawn.
      if (created.status < 300) warmContentShareCard(created.body?.shortCode, created.body?.version);
      return json(created.body, created.status);
    }
    // The trusted public proxy is authorized only for content_share_v1. Legacy
    // place/curated snapshots remain owner-authenticated and cannot inherit it.
    if (!user) {
      logShareRejection({ op: "create", status: 401, reason: "unauthorized", kind: logKind });
      return json({ error: "unauthorized" }, 401);
    }
    const kind = raw?.kind === "curated" ? "curated" : raw?.kind === "place" ? "place" : null;
    const ids = raw?.sourceIds && typeof raw.sourceIds === "object" && !Array.isArray(raw.sourceIds)
      ? raw.sourceIds as Record<string, unknown> : {};
    if (!kind) {
      logShareRejection({ op: "create", status: 400, reason: "bad_kind" });
      return json({ error: "validation" }, 400);
    }
    let title = ""; let coverUrl: string | null = null; let metadata: Record<string, unknown> = {};
    let stops: Array<Record<string, unknown>> = []; let sourceIds: Record<string, unknown> = {};
    if (kind === "place") {
      const placePoolId = clean(ids.placePoolId, 64);
      const googlePlaceId = clean(ids.googlePlaceId, 256);
      if (!placePoolId && !googlePlaceId) {
        logShareRejection({ op: "create", status: 400, reason: "bad_identity", kind });
        return json({ error: "validation" }, 400);
      }
      let query = db.from("place_pool").select("id,google_place_id,name,address,city,country,primary_type_display_name,primary_type,rating,price_level,photo_collage_url,stored_photo_urls,is_active,is_servable,serving_hold,editorial_summary,generative_summary,opening_hours,google_maps_uri,national_phone_number,website").limit(1);
      query = placePoolId ? query.eq("id", placePoolId) : query.eq("google_place_id", googlePlaceId);
      const { data: place } = await query.maybeSingle();
      if (!place || !isPlaceShareServable(place)) {
        logShareRejection({ op: "create", status: 404, reason: place ? "not_public" : "gone", kind });
        return json({ error: "not_found" }, 404);
      }
      ({ title, coverUrl, metadata, stops, sourceIds } = mapPlaceSnapshot(place));
    } else {
      const savedCardId = clean(ids.savedCardId, 64);
      if (!savedCardId) {
        logShareRejection({ op: "create", status: 400, reason: "bad_identity", kind });
        return json({ error: "validation" }, 400);
      }
      const { data: saved } = await db.from("saved_card").select("id,profile_id,experience_id,title,category,image_url,card_data").eq("id", savedCardId).eq("profile_id", user.id).maybeSingle();
      if (!saved) {
        logShareRejection({ op: "create", status: 404, reason: "gone", kind });
        return json({ error: "not_found" }, 404);
      }
      ({ title, coverUrl, metadata, stops, sourceIds } = mapCuratedSnapshot(saved));
    }
    if (!title) {
      logShareRejection({ op: "create", status: 404, reason: "invalid_required_field", kind, field: "title" });
      return json({ error: "not_found" }, 404);
    }
    const rawAttribution = raw?.attribution && typeof raw.attribution === "object" && !Array.isArray(raw.attribution) ? raw.attribution as Record<string, unknown> : {};
    const attribution = Object.fromEntries([["channel", clean(rawAttribution.channel, 40)], ["referralCode", clean(rawAttribution.referralCode, 80)]].filter(([, value]) => value));
    const { data, error } = await db.from("shared_card_snapshots").insert({
      owner_profile_id: user.id, snapshot_version: 1, kind, title,
      cover_url: coverUrl, metadata, stops, source_ids: sourceIds, attribution,
    }).select("share_id,snapshot_version,kind,title,cover_url,metadata,stops,source_ids,attribution,created_at,expires_at").single();
    if (error) throw error;
    const referral = clean(attribution.referralCode, 80);
    const appUrl = sharedCardOneLink(data.kind, data.share_id, referral);
    return json({ snapshot: data, canonicalUrl: `https://usemingla.com/p/${data.share_id}`, appUrl, s4Url: data.cover_url ? `https://usemingla.com/share/${data.share_id}.png` : null, s5Url: data.cover_url ? `https://usemingla.com/og/share/${data.share_id}.png` : null }, 201);
  } catch {
    logShareRejection({ op, status: 500, reason: "server_error", kind: logKind });
    return json({ error: "server" }, 500);
  }
});
