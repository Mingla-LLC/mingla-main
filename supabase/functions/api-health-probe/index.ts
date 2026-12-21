// ORCH-1201 — Admin API-Health probe (hourly via pg_cron + pg_net).
//
// One HTTP handler per hourly tick. Service-role-Bearer guarded (D0.5). Runs:
//   Layer-A: allSettled poll of vendor statuspage /api/v2/status.json feeds.
//   Layer-B: allSettled authed synthetic probes (cheapest liveness per vendor).
//   Layer-C: reads notification_deliveries (email/sms/push) + webhook freshness
//            tables + api_health_observations (real-traffic from recordApiCall).
// Inserts api_health_checks rows, runs the alert state machine, and — on the
// 13:00-UTC tick — sends the daily digest.
//
// Hard contract: one dead/slow vendor NEVER throws the tick (allSettled +
// per-probe AbortSignal). Alerts go ONLY through sendOpsAlertEmail (D0.6 /
// I-PROPOSED-1201-ALERT-EMAIL-SINGLE-OWNER). Probes are read-only against
// vendors (I-PROPOSED-1201-PROBE-NO-WRITE-SIDE-EFFECTS); the only non-GET vendor
// calls are the Serper search (read-only) + the Stripe/Paystack SDK reads.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { createStripeClientForRole } from "../_shared/stripe.ts";
import { resolveStripeMode } from "../_shared/stripeMode.ts";
import {
  PAYSTACK_BASE_URL,
  resolvePaystackMode,
  resolvePaystackSecretKey,
} from "../_shared/paystack.ts";
import { sendOpsAlertEmail } from "../_shared/stripeOpsAlertEmail.ts";
import { SMS_PRICE_TABLE, smsPriceStalenessAlert } from "../_shared/smsPriceTable.ts";
import { logError, structuredLog } from "../_shared/structuredLog.ts";
// META-ORCH-1270 (Phase 2) — Bunny Stream account usage read for the alarm.
import {
  bunnyFetchLibrarySettings,
  bunnyFetchLibraryUsage,
  bunnyUsagePct,
} from "../_shared/bunnyStream.ts";
import { resolveAlertRecipientValue } from "../_shared/secretBundle.ts";
import { resolveRuntimeConfigValue } from "../_shared/runtimeConfig.ts";
// Issue #4114 Wave 7 — chat media storage early warning (daily tick).
import { runChatMediaStorageCheck } from "./chatMediaStorage.ts";
import { runHostLibraryStorageCheck } from "./hostLibraryStorage.ts";
// Issue #4423 Wave 3 — database pool check (its own 5-minute tick).
import { type PublicRpcTiming, readSnapshot, runDbHealthCheck } from "./dbHealth.ts";
import { runSitesRecoveryWatch } from "./sitesRecoveryWatch.ts";
import {
  UNSELLABLE_EVENTS_SERVICE_KEY,
  unsellableEventsAlertCopy,
  unsellableEventsCheck,
} from "./unsellableEvents.ts";
import {
  bodyVerdict,
  GOOGLE_PROBE_URLS,
  googleAutocompleteProbeOk,
  googleErrorStatusOf,
  googleProbeErrorCode,
  googleGeocodingProbeOk,
  googlePlaceDetailsProbeOk,
  googleStaticProbeOk,
  buildCheckRows,
  CLASS_B_DEPLETION,
  type ClassBHeader,
  type ClassBReactive,
  computeEffectiveStatus,
  // Issue #1647 — the pg_cron watchdog's pure evaluator.
  // #3660 Phase 5 — pg_cron down-alert subject names the failing job.
  type CronJobHealthRow,
  decideAvailabilityTransitions,
  decideBalanceTransition,
  DELIVERY_PROVIDER_TILES,
  type DeliveryLedgerRow,
  type DepletionObs,
  evaluateBalanceForSignal,
  evaluateCronJobHealth,
  // #4943 B1: response health and registry drift join the pg_cron tile.
  combineCronVerdicts,
  type CronRegistryDriftRow,
  type CronResponseHealthRow,
  evaluateCronResponseHealth,
  pgCronDownAlertCopy,
  geminiProbeOk,
  type HealthStatus,
  indicatorToStatus,
  matchClassBDepletion,
  passiveFailRateStatus,
  tallyPassiveObservations,
  type ProbeResult,
  mvRefreshNearLimit,
  serperErrorDetail,
  STATUS_PAGE_URLS,
  tallyDeliveryRows,
  // #3040 — video lane verdict.
  evaluateVideoLaneHealth,
  VIDEO_LANE_SIGNALS,
  VIDEO_LANE_WINDOW_MS,
  type VideoLanePassiveRow,
  type VideoLaneView,
} from "./logic.ts";
// issue #3526 M-2 — the probe must exercise the SAME model production calls.
import {
  GEMINI_API_BASE,
  GEMINI_MODEL_ID,
  GEMINI_THINKING_LEVEL_MINIMAL,
} from "../_shared/geminiModel.ts";

// ORCH-1201-R2 — per-service monitoring class + depletion signal (DB-driven).
type MonitoringClass = "A" | "B" | "C" | "D" | "E" | "F";
interface DepletionSignal {
  status_feed?: string | null;
  balance?: { kind: string; warn: number | null; crit: number | null; unit?: string };
  // issue #3526 — may be a single matcher (every pre-#3526 service) or an
  // ARRAY of them (gemini, which needs 429/403/404 distinguished).
  reactive?: ClassBReactive | ClassBReactive[];
  header?: ClassBHeader & { cache_last_seen?: boolean };
  processor?: { restriction_fields?: string[]; balance_display_only?: boolean };
  synthetic?: boolean;
  reactive_source?: string;
}
interface ServiceRow {
  service_key: string;
  display_name: string;
  monitoring_class: MonitoringClass | null;
  depletion_signal: DepletionSignal | null;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 5000;

// ── low-balance thresholds (env-overridable, §3.5) ──
function num(envVar: string, def: number): number {
  const raw = Deno.env.get(envVar);
  const v = raw == null ? NaN : Number(raw);
  return Number.isFinite(v) ? v : def;
}

function alertRecipients(): string[] {
  const value = resolveAlertRecipientValue("api_health", "API_HEALTH_ALERT_EMAILS");
  if (Array.isArray(value)) return value;
  const raw = value ?? "seth@usemingla.com";
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function adminUrl(): string {
  return Deno.env.get("API_HEALTH_ADMIN_URL") ?? "https://admin.usemingla.com";
}

// A row to be inserted into api_health_checks.
interface CheckRow {
  service_key: string;
  layer: "status_page" | "synthetic" | "passive" | "webhook";
  status: HealthStatus;
  latency_ms: number | null;
  mode: "test" | "live" | null;
  http_status: number | null;
  detail: Record<string, unknown>;
}

// Issue #4423 Wave 3: the cron's body says which check to run. {"mode":"db"}
// runs only the database check; anything else (the hourly tick sends {}) runs
// the full vendor tick as before.
// Issue #4574: the 15-minute Sites recovery watch sends {"mode":"sites_recovery"}
// and may add {"dry_run":true,"as_of":"<iso>"}, so the body is read once.
async function requestedBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

// Issue #4423 Wave 3: one cheap public read through PostgREST with the anon
// key, the path a public page waits on: the supported-currencies list (a
// STABLE public RPC over a handful of rows, read by buyer checkout). A GET,
// so the probe stays read-only.
async function timePublicRpc(supabaseUrl: string): Promise<PublicRpcTiming> {
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const started = performance.now();
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/issue_1384_supported_currencies`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel();
    return { ok: res.ok, ms: performance.now() - started, status: res.status };
  } catch (_err) {
    return { ok: false, ms: performance.now() - started, status: null };
  }
}

async function handleDbHealth(nowMs: number): Promise<Response> {
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const serviceClient = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const outcome = await runDbHealthCheck({
      async snapshot() {
        const { data, error } = await serviceClient.rpc("issue_4423_db_health_snapshot");
        return { data: readSnapshot(data), error: error ? error.message : null };
      },
      timePublicRpc: () => timePublicRpc(SUPABASE_URL),
      async record(high, alerted, snapshot) {
        const { data, error } = await serviceClient.rpc("issue_4423_db_health_record", {
          p_high: high, p_alerted: alerted, p_snapshot: snapshot,
        });
        if (error) logError("db health record failed", error, { fn: "api-health-probe" });
        return { data: error ? null : (data ?? null), error: error ? error.message : null };
      },
      async send(alert) {
        const result = await sendOpsAlertEmail({
          subject: alert.subject,
          paragraphs: alert.paragraphs,
          recipients: alertRecipients(),
          cta: { label: "Open API Health hub", url: `${adminUrl()}/#/api-health` },
        });
        return { succeeded: result.succeeded };
      },
      nowMs: () => nowMs,
    });
    structuredLog(outcome.status === "healthy" ? "info" : "warn", "api_health db check", { fn: "api-health-probe", outcome });
    return jsonResponse({ ok: true, mode: "db", outcome, timestamp: new Date(nowMs).toISOString() });
  } catch (err) {
    logError("api_health db check failed", err, { fn: "api-health-probe" });
    // 200 so pg_cron does not retry-storm, as the hourly tick does.
    return jsonResponse({ ok: false, mode: "db", error: err instanceof Error ? err.message : String(err) });
  }
}

// Issue #4574: the Sites recovery watch. The budget lives only in SQL
// (brand_site_recovery_watch_snapshot reads the gate's own helpers).
async function handleSitesRecovery(nowMs: number, body: Record<string, unknown>): Promise<Response> {
  const dryRun = body.dry_run === true;
  let asOfMs = nowMs;
  if (body.as_of !== undefined) {
    if (!dryRun) return jsonResponse({ ok: false, mode: "sites_recovery", error: "as_of_requires_dry_run" }, 400);
    const parsed = typeof body.as_of === "string" ? Date.parse(body.as_of) : NaN;
    if (!Number.isFinite(parsed)) return jsonResponse({ ok: false, mode: "sites_recovery", error: "as_of_invalid" }, 400);
    asOfMs = parsed;
  }
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const serviceClient = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const outcome = await runSitesRecoveryWatch({
      async snapshot() {
        const { data, error } = await serviceClient.rpc("brand_site_recovery_watch_snapshot");
        return { data: error ? null : data, error: error ? error.message : null };
      },
      async record(entry) {
        const { error } = await serviceClient.rpc("brand_site_recovery_watch_record", {
          p_level: entry.level,
          p_incident_closes_at: entry.incident_closes_at,
          p_sent_level: entry.sent_level,
          p_heartbeat_for: entry.heartbeat_for,
          p_unproven_sent: entry.unproven_sent,
        });
        if (error) logError("sites recovery record failed", error, { fn: "api-health-probe" });
        return { error: error ? error.message : null };
      },
      async send(alert) {
        const result = await sendOpsAlertEmail({
          subject: alert.subject,
          paragraphs: alert.paragraphs,
          recipients: alertRecipients(),
          cta: { label: "Open API Health hub", url: `${adminUrl()}/#/api-health` },
        });
        return { succeeded: result.succeeded };
      },
      async claim(kind, closesAt, heartbeatFor) {
        const { data, error } = await serviceClient.rpc("brand_site_recovery_watch_claim", {
          p_kind: kind, p_closes_at: closesAt, p_heartbeat_for: heartbeatFor,
        });
        if (error) {
          logError("sites recovery claim failed", error, { fn: "api-health-probe" });
          return { claimed: false, prior: null, error: error.message };
        }
        const row = data && typeof data === "object" ? data as Record<string, unknown> : {};
        const prior = row.prior && typeof row.prior === "object" ? row.prior as Record<string, unknown> : {};
        return { claimed: row.claimed === true, prior, error: null };
      },
      async release(kind, closesAt, heartbeatFor, prior) {
        const { error } = await serviceClient.rpc("brand_site_recovery_watch_release", {
          p_kind: kind, p_closes_at: closesAt, p_heartbeat_for: heartbeatFor, p_prior: prior,
        });
        if (error) logError("sites recovery release failed", error, { fn: "api-health-probe" });
        return { error: error ? error.message : null };
      },
      nowMs: () => asOfMs,
    }, { dryRun });
    structuredLog(outcome.level === "ok" || outcome.level === "watch" ? "info" : "warn", "api_health sites recovery watch", { fn: "api-health-probe", outcome });
    return jsonResponse({ ok: true, mode: "sites_recovery", outcome, timestamp: new Date(nowMs).toISOString() });
  } catch (err) {
    logError("api_health sites recovery watch failed", err, { fn: "api-health-probe" });
    // 200 so pg_cron does not retry-storm, as the other lanes do.
    return jsonResponse({ ok: false, mode: "sites_recovery", error: err instanceof Error ? err.message : String(err) });
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ── timed fetch with per-probe abort ──
async function timedFetch(
  url: string,
  init: RequestInit = {},
): Promise<{ res: Response; latencyMs: number }> {
  const t0 = Date.now();
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  return { res, latencyMs: Date.now() - t0 };
}

function httpToStatus(httpStatus: number): HealthStatus {
  if (httpStatus >= 200 && httpStatus < 300) return "healthy";
  if (httpStatus === 429 || httpStatus >= 500) return "degraded";
  return "down"; // 4xx-auth / other
}

// ════════════════════════════════════════════════════════════════════════
// LAYER A — statuspage poll
// ════════════════════════════════════════════════════════════════════════
async function probeStatusPage(serviceKey: string, url: string): Promise<CheckRow> {
  try {
    const { res, latencyMs } = await timedFetch(url, { method: "GET" });
    if (!res.ok) {
      return {
        service_key: serviceKey, layer: "status_page", status: "unknown",
        latency_ms: latencyMs, mode: null, http_status: res.status,
        detail: { error: `status feed http ${res.status}` },
      };
    }
    const json = await res.json().catch(() => null) as
      | { status?: { indicator?: string; description?: string } }
      | null;
    const indicator = json?.status?.indicator ?? null;
    return {
      service_key: serviceKey, layer: "status_page",
      status: indicatorToStatus(indicator),
      latency_ms: latencyMs, mode: null, http_status: res.status,
      detail: { indicator, description: json?.status?.description ?? null },
    };
  } catch (err) {
    return {
      service_key: serviceKey, layer: "status_page", status: "unknown",
      latency_ms: null, mode: null, http_status: null,
      detail: { error: err instanceof Error ? err.message : String(err) },
    };
  }
}

// ════════════════════════════════════════════════════════════════════════
// LAYER B — authed synthetic probes
// ════════════════════════════════════════════════════════════════════════
function synthRow(
  serviceKey: string,
  p: ProbeResult,
  mode: "test" | "live" | null = null,
): CheckRow {
  return {
    service_key: serviceKey, layer: "synthetic", status: p.status,
    latency_ms: p.latencyMs, mode, http_status: p.httpStatus ?? null,
    detail: p.detail,
  };
}

// issue #3526 M-2 — this probe used to call ListModels ONLY:
//   GET /v1beta/models?key=… ; ok = res.ok && Array.isArray(body.models)
// It reported `healthy / 200` at 16:00:10Z on 2026-09-21, TWENTY MINUTES before
// a generation call returned 404 "this model is no longer available to new
// users". A model-list call structurally cannot see a generation-time refusal:
// the list endpoint answers "does this key work", not "can this key call THIS
// model". Four days of outage looked green.
//
// It now issues a real `:generateContent` against the pinned GEMINI_MODEL_ID.
// Cost is negligible — a handful of tokens, hourly, thinking at the floor:
// ≈$0.09/year. The #1620 bodyVerdict discipline is kept: a 200 that cannot show
// the model ran is a FAILURE, never "healthy".
//
// issue #3526 P2-5 — the verdict does NOT depend on maxOutputTokens. A 200 with
// no `candidates` (thinking consumed the budget) is judged on what the response
// SAYS — finishReason MAX_TOKENS, or modelVersion plus usage showing generated
// tokens. See geminiProbeOk in logic.ts for why any finite budget was a guess.
async function probeGemini(): Promise<ProbeResult> {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "GEMINI_API_KEY missing" } };
  try {
    const { res, latencyMs } = await timedFetch(
      `${GEMINI_API_BASE}/${GEMINI_MODEL_ID}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "ping" }] }],
          generationConfig: {
            // issue #3526 P2-5 — 16 rather than 1 so `minimal` thinking usually
            // leaves room for a candidate. That is a CONVENIENCE, not the fix:
            // any finite budget is a guess about Google's thinking floor, so
            // geminiProbeOk no longer depends on one. A candidate-less 200 is
            // judged on the evidence in the response body instead. ≈$0.15/year
            // at hourly cadence; cost is not the constraint here.
            maxOutputTokens: 16,
            temperature: 0,
            thinkingConfig: { thinking_level: GEMINI_THINKING_LEVEL_MINIMAL },
          },
        }),
      },
    );
    const body = await res.json().catch(() => null) as
      | { candidates?: unknown[]; error?: { status?: string; message?: string } }
      | null;
    // The verdict comes from the GENERATION call, not a list call. A 200 that
    // carries no candidate array is a failure (#1620 bodyVerdict discipline).
    const ok = geminiProbeOk(res.ok, body);
    const detail: Record<string, unknown> = {};
    if (!ok) {
      // issue #3526 M-5 — keep the provider's own words next to the status.
      // A bare `404` sends the reader to the wrong place; the sentence beside
      // it names the retired model.
      detail.error_status = body?.error?.status ?? null;
      detail.error_message = (body?.error?.message ?? "").slice(0, 200);
      detail.probed_model = GEMINI_MODEL_ID;
    }
    return { ok, latencyMs, httpStatus: res.status, status: bodyVerdict(ok, res.status), detail };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeOpenAI(): Promise<ProbeResult> {
  const key = Deno.env.get("OPENAI_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "OPENAI_API_KEY missing" } };
  try {
    const { res, latencyMs } = await timedFetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${key}` },
    });
    return { ok: res.ok, latencyMs, httpStatus: res.status, status: httpToStatus(res.status), detail: {} };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

// ORCH-1201-R2 Class-C processor health (fixes D2). Reachability + auth +
// account restriction (charges_enabled/payouts_enabled) + webhook. Balance is
// DISPLAY-ONLY (detail.balance_display_only:true). NEVER a balanceLow signal —
// "balance" here is settled customer funds, not API credit.
async function probeStripe(): Promise<ProbeResult> {
  let mode: "test" | "live" | null = null;
  try {
    mode = resolveStripeMode();
  } catch { /* mode unset — leave null */ }
  const t0 = Date.now();
  try {
    const client = createStripeClientForRole("BALANCES");
    // 1) reachability + auth: balance.retrieve 200 ⇒ reachable + auth ok.
    const bal = await client.balance.retrieve();
    const first = bal?.available?.[0];
    // 2) account restriction (best-effort: BALANCES key may lack account read
    //    scope → leave flags unknown, NEVER fabricate healthy/restricted).
    let chargesEnabled: boolean | null = null;
    let payoutsEnabled: boolean | null = null;
    let disabledReason: string | null = null;
    try {
      const acct = await client.accounts.retrieve();
      chargesEnabled = typeof acct?.charges_enabled === "boolean" ? acct.charges_enabled : null;
      payoutsEnabled = typeof acct?.payouts_enabled === "boolean" ? acct.payouts_enabled : null;
      disabledReason = (acct?.requirements?.disabled_reason as string | null) ?? null;
    } catch { /* restriction read unavailable — flags stay null (unknown) */ }
    // status: charges_enabled===false ⇒ down (cannot take money);
    // payouts_enabled===false but charges ok ⇒ degraded; unknown flags ⇒ healthy (reachable+auth).
    let status: HealthStatus = "healthy";
    if (chargesEnabled === false) status = "down";
    else if (payoutsEnabled === false) status = "degraded";
    return {
      ok: status === "healthy", latencyMs: Date.now() - t0, status,
      detail: {
        mode,
        balance: first ? first.amount : null,
        currency: first ? first.currency : null,
        balance_display_only: true,
        charges_enabled: chargesEnabled,
        payouts_enabled: payoutsEnabled,
        disabled_reason: disabledReason,
      },
    };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - t0, status: "down", detail: { mode, balance_display_only: true, error: e instanceof Error ? e.message : String(e) } };
  }
}

async function probePaystack(): Promise<ProbeResult> {
  let mode: "test" | "live" | null = null;
  try {
    mode = resolvePaystackMode();
  } catch { /* leave null */ }
  let secret: string;
  try {
    secret = resolvePaystackSecretKey();
  } catch (e) {
    return { ok: false, latencyMs: null, status: "unknown", detail: { mode, error: e instanceof Error ? e.message : String(e) } };
  }
  try {
    const { res, latencyMs } = await timedFetch(`${PAYSTACK_BASE_URL}/balance`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    const json = await res.json().catch(() => null) as
      | { status?: boolean; data?: Array<{ balance?: number; currency?: string }> }
      | null;
    // ORCH-1201-R2 Class-C: status:true ⇒ reachable+auth+unrestricted; status:false
    // or non-200 ⇒ restriction signal (Paystack exposes no charges_enabled).
    // Balance is DISPLAY-ONLY; NEVER a balanceLow signal.
    const statusOk = res.ok && json?.status === true;
    const first = json?.data?.[0];
    return {
      ok: statusOk, latencyMs, httpStatus: res.status,
      // #1620: bodyVerdict, NOT httpToStatus. Paystack exposes NO
      // charges_enabled equivalent — a restricted account is signalled ONLY by
      // `{status:false}` inside an HTTP 200. The old 2xx fallback turned that
      // restriction signal green on a live money rail.
      status: bodyVerdict(statusOk, res.status),
      detail: {
        mode,
        balance: first?.balance ?? null,
        currency: first?.currency ?? null,
        balance_display_only: true,
        paystack_status_ok: statusOk,
      },
    };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { mode, error: String(e) } };
  }
}

// #4334 — the four Google endpoints the address proxy, the static-map proxy
// and the coordinate refresh job actually call. Each verdict is a BODY verdict
// (logic.ts google*ProbeOk + bodyVerdict, #1620): Google answers 200 with
// REQUEST_DENIED in the body, and Static Maps answers with an error IMAGE.
// Invariant I-4334-GOOGLE-PROBES-BODY-VERDICT
// (api-health-probe/issue_4334_google_probes.test.ts).
function googleKeyOrUnknown(): string | ProbeResult {
  const key = Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "GOOGLE_MAPS_API_KEY missing" } };
  return key;
}

async function probeGooglePlaces(): Promise<ProbeResult> {
  const key = googleKeyOrUnknown();
  if (typeof key !== "string") return key;
  try {
    const { res, latencyMs } = await timedFetch(GOOGLE_PROBE_URLS.autocomplete, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "suggestions.placePrediction.placeId",
      },
      body: JSON.stringify({ input: "Lagos", languageCode: "en" }),
    });
    const body = await res.json().catch(() => null);
    const ok = googleAutocompleteProbeOk(res.status, body);
    return { ok, latencyMs, httpStatus: res.status, status: bodyVerdict(ok, res.status), detail: { google_status: googleErrorStatusOf(body), provider_code: googleProbeErrorCode(res.status, body) } };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeGooglePlaceDetails(): Promise<ProbeResult> {
  const key = googleKeyOrUnknown();
  if (typeof key !== "string") return key;
  try {
    const { res, latencyMs } = await timedFetch(GOOGLE_PROBE_URLS.placeDetails, {
      method: "GET",
      headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "id,location" },
    });
    const body = await res.json().catch(() => null);
    const ok = googlePlaceDetailsProbeOk(res.status, body);
    return { ok, latencyMs, httpStatus: res.status, status: bodyVerdict(ok, res.status), detail: { google_status: googleErrorStatusOf(body), provider_code: googleProbeErrorCode(res.status, body) } };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeGoogleGeocoding(): Promise<ProbeResult> {
  const key = googleKeyOrUnknown();
  if (typeof key !== "string") return key;
  try {
    const { res, latencyMs } = await timedFetch(
      `${GOOGLE_PROBE_URLS.geocoding}&key=${encodeURIComponent(key)}`,
    );
    const body = await res.json().catch(() => null) as { status?: string } | null;
    const ok = googleGeocodingProbeOk(res.status, body);
    return { ok, latencyMs, httpStatus: res.status, status: bodyVerdict(ok, res.status), detail: { google_status: body?.status ?? null, provider_code: googleProbeErrorCode(res.status, body) } };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeGoogleStaticMaps(): Promise<ProbeResult> {
  const key = googleKeyOrUnknown();
  if (typeof key !== "string") return key;
  try {
    const { res, latencyMs } = await timedFetch(
      `${GOOGLE_PROBE_URLS.staticMap}&key=${encodeURIComponent(key)}`,
    );
    const contentType = res.headers.get("content-type");
    await res.body?.cancel();
    const ok = googleStaticProbeOk(res.status, contentType);
    return { ok, latencyMs, httpStatus: res.status, status: bodyVerdict(ok, res.status), detail: { content_type: contentType, provider_code: ok ? null : googleProbeErrorCode(res.status, null) } };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeTicketmaster(): Promise<ProbeResult> {
  const key = Deno.env.get("TICKETMASTER_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "TICKETMASTER_API_KEY missing" } };
  try {
    const { res, latencyMs } = await timedFetch(
      `https://app.ticketmaster.com/discovery/v2/events.json?size=1&apikey=${key}`,
    );
    // ORCH-1201-R2: cache the remaining-count header (vanishes on 429).
    const remRaw = res.headers.get("Rate-Limit-Available") ?? res.headers.get("rate-limit-available");
    const rem = remRaw != null && Number.isFinite(Number(remRaw)) ? Number(remRaw) : null;
    return {
      ok: res.ok, latencyMs, httpStatus: res.status, status: httpToStatus(res.status),
      detail: { cached_remaining: rem, rate_limit: remRaw ?? null },
    };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeSerper(): Promise<ProbeResult> {
  const key = Deno.env.get("SERPER_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "SERPER_API_KEY missing" } };
  try {
    // Read-only search (no vendor mutation) — I-PROPOSED-1201-PROBE-NO-WRITE-SIDE-EFFECTS exception.
    const { res, latencyMs } = await timedFetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "X-API-KEY": key, "Content-Type": "application/json" },
      body: JSON.stringify({ q: "mingla healthcheck", num: 1 }),
    });
    // #4276 S4: keep the body. It is the only place a provider says why: every
    // Serper check from 6 October was a bare HTTP 400 until someone asked by hand.
    const detail = res.ok ? {} : serperErrorDetail(res.status, await res.text());
    return { ok: res.ok, latencyMs, httpStatus: res.status, status: httpToStatus(res.status), detail };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probePexels(): Promise<ProbeResult> {
  const key = Deno.env.get("PEXELS_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "PEXELS_API_KEY missing" } };
  try {
    const { res, latencyMs } = await timedFetch(
      "https://api.pexels.com/v1/search?query=city&per_page=1",
      { headers: { Authorization: key } },
    );
    // ORCH-1201-R2: cache x-ratelimit-remaining (Pexels drops it on 429).
    const remRaw = res.headers.get("X-Ratelimit-Remaining");
    const rem = remRaw != null && Number.isFinite(Number(remRaw)) ? Number(remRaw) : null;
    return {
      ok: res.ok, latencyMs, httpStatus: res.status, status: httpToStatus(res.status),
      detail: {
        cached_remaining: rem,
        rate_remaining: remRaw,
        rate_reset: res.headers.get("X-Ratelimit-Reset"),
      },
    };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeOneSignal(appIdVar: string, restKeyVar: string): Promise<ProbeResult> {
  const appId = Deno.env.get(appIdVar);
  const restKey = Deno.env.get(restKeyVar);
  if (!appId || !restKey) {
    return { ok: false, latencyMs: null, status: "unknown", detail: { error: `${appIdVar}/${restKeyVar} missing` } };
  }
  try {
    // Auth scheme confirmed = `Key ${restKey}` (push-utils.ts:156).
    const { res, latencyMs } = await timedFetch(`https://api.onesignal.com/apps/${appId}`, {
      headers: { Authorization: `Key ${restKey}` },
    });
    return { ok: res.ok, latencyMs, httpStatus: res.status, status: httpToStatus(res.status), detail: {} };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeResend(): Promise<ProbeResult> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "RESEND_API_KEY missing" } };
  try {
    const { res, latencyMs } = await timedFetch("https://api.resend.com/domains", {
      headers: { Authorization: `Bearer ${key}` },
    });
    return { ok: res.ok, latencyMs, httpStatus: res.status, status: httpToStatus(res.status), detail: {} };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

async function probeTwilio(): Promise<ProbeResult> {
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID");
  const token = Deno.env.get("TWILIO_AUTH_TOKEN");
  if (!sid || !token) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN missing" } };
  const basic = btoa(`${sid}:${token}`);
  try {
    const { res, latencyMs } = await timedFetch(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}.json`,
      { headers: { Authorization: `Basic ${basic}` } },
    );
    if (!res.ok) {
      return { ok: false, latencyMs, httpStatus: res.status, status: httpToStatus(res.status), detail: {} };
    }
    // balance is a separate call; best-effort, never fails the probe.
    let balance: number | null = null;
    let currency: string | null = null;
    try {
      const balRes = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${sid}/Balance.json`,
        { headers: { Authorization: `Basic ${basic}` }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) },
      );
      if (balRes.ok) {
        const b = await balRes.json().catch(() => null) as { balance?: string; currency?: string } | null;
        if (b?.balance != null) balance = Number(b.balance);
        currency = b?.currency ?? null;
      }
    } catch { /* balance optional */ }
    return { ok: true, latencyMs, httpStatus: res.status, status: "healthy", detail: { balance, currency } };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

// META-ORCH-1270 (Phase 2) Class-A — Bunny Stream usage alarm. Reads the
// account-level videolibrary usage (StorageUsage + TrafficUsage bytes) and
// expresses it as a percent of the configured caps (the HIGHER of the two
// ratios). The alarm that ACTUALLY fires:
//   • config ABSENT (any of the account key / library id / caps missing) →
//     status "unknown" (grey), NEVER green, NO alert — the pre-cutover state.
//   • config PRESENT but the usage read fails / is non-numeric → status
//     "degraded" + detail.probe_unreadable=true so the balance eval fires a
//     DISTINCT warn (Vector-D fix: a null usage may NOT resolve to healthy).
//   • readable → healthy, or "down" iff used_percent >= crit.
async function probeBunny(): Promise<ProbeResult> {
  const libraryId = Deno.env.get("BUNNY_STREAM_LIBRARY_ID");
  const accountKey = Deno.env.get("BUNNY_ACCOUNT_API_KEY");
  const storageCap = Number(
    resolveRuntimeConfigValue("bunny_storage_cap_bytes", "BUNNY_STORAGE_CAP_BYTES") ?? 0,
  );
  const trafficCap = Number(
    resolveRuntimeConfigValue("bunny_traffic_cap_bytes", "BUNNY_TRAFFIC_CAP_BYTES") ?? 0,
  );
  if (!libraryId || !accountKey || !(storageCap > 0) || !(trafficCap > 0)) {
    return {
      ok: false, latencyMs: null, status: "unknown",
      detail: { error: "BUNNY_ACCOUNT_API_KEY/BUNNY_STREAM_LIBRARY_ID/BUNNY_STORAGE_CAP_BYTES/BUNNY_TRAFFIC_CAP_BYTES missing" },
    };
  }
  const crit = num("API_HEALTH_BUNNY_CRIT_PCT", 85);
  const t0 = Date.now();
  const usage = await bunnyFetchLibraryUsage(PROBE_TIMEOUT_MS);
  const latencyMs = Date.now() - t0;
  if (!usage.ok) {
    return {
      ok: false, latencyMs, httpStatus: usage.status || undefined, status: "degraded",
      detail: { probe_unreadable: true, used_percent: null, error: usage.reason },
    };
  }
  const pct = bunnyUsagePct({
    storageUsage: usage.usage.storageUsage,
    trafficUsage: usage.usage.trafficUsage,
    storageCapBytes: storageCap,
    trafficCapBytes: trafficCap,
  });
  if (pct === null) {
    return {
      ok: false, latencyMs, status: "degraded",
      detail: { probe_unreadable: true, used_percent: null, error: "usage_pct_uncomputable" },
    };
  }
  const status: HealthStatus = pct.usedPercent >= crit ? "down" : "healthy";
  return {
    ok: status === "healthy", latencyMs, status,
    detail: {
      used_percent: pct.usedPercent,
      storage_pct: pct.storagePct,
      traffic_pct: pct.trafficPct,
      storage_bytes: usage.usage.storageUsage,
      traffic_bytes: usage.usage.trafficUsage,
    },
  };
}

// ORCH-1201-R2 Class-A — ExchangeRate-API quota poll (GET /v6/{key}/quota →
// requests_remaining of 30k/mo). No status feed exists. ASSUMPTION-BUDGET (1):
// thresholds (warn 3000 / crit 500) are %-of-cap, not live-probed.
async function probeExchangeRate(): Promise<ProbeResult> {
  const key = Deno.env.get("EXCHANGERATE_API_KEY") ?? Deno.env.get("EXCHANGE_RATE_API_KEY");
  if (!key) return { ok: false, latencyMs: null, status: "unknown", detail: { error: "EXCHANGERATE_API_KEY missing" } };
  try {
    const { res, latencyMs } = await timedFetch(`https://v6.exchangerate-api.com/v6/${key}/quota`);
    if (!res.ok) return { ok: false, latencyMs, httpStatus: res.status, status: httpToStatus(res.status), detail: {} };
    const b = await res.json().catch(() => null) as
      | { result?: string; requests_remaining?: number; plan_quota?: number }
      | null;
    const remaining = typeof b?.requests_remaining === "number" ? b.requests_remaining : null;
    return {
      ok: b?.result === "success", latencyMs, httpStatus: res.status,
      // #1620: bodyVerdict, NOT httpToStatus — a 200 whose body says
      // `result != "success"` is a failure and must never resolve to "healthy".
      status: bodyVerdict(b?.result === "success", res.status),
      detail: { requests_remaining: remaining, plan_quota: b?.plan_quota ?? null },
    };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

// ORCH-1201-R2 Class-A — Sentry stats_v2 ratio poll. ASSUMPTION-BUDGET (2):
// requires SENTRY_AUTH_TOKEN (admin). ABSENT ⇒ short-circuit to UNKNOWN (grey),
// NEVER green, NEVER alert (constitutional rule 9 — no fabricated health).
async function probeSentryStats(): Promise<ProbeResult> {
  const token = Deno.env.get("SENTRY_AUTH_TOKEN");
  const org = Deno.env.get("SENTRY_ORG_SLUG") ?? Deno.env.get("SENTRY_ORG");
  if (!token || !org) {
    return { ok: false, latencyMs: null, status: "unknown", detail: { error: "SENTRY_AUTH_TOKEN/SENTRY_ORG_SLUG missing — Sentry stats grey (ASSUMPTION-BUDGET 2)" } };
  }
  try {
    const { res, latencyMs } = await timedFetch(
      `https://sentry.io/api/0/organizations/${org}/stats_v2/?field=sum(quantity)&groupBy=outcome&statsPeriod=24h`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return { ok: false, latencyMs, httpStatus: res.status, status: httpToStatus(res.status), detail: {} };
    const b = await res.json().catch(() => null) as
      | { groups?: Array<{ by?: { outcome?: string }; totals?: Record<string, number> }> }
      | null;
    let accepted = 0, rateLimited = 0;
    for (const g of b?.groups ?? []) {
      const total = Object.values(g?.totals ?? {})[0] ?? 0;
      if (g?.by?.outcome === "accepted") accepted += total;
      if (g?.by?.outcome === "rate_limited") rateLimited += total;
    }
    const ratio = accepted > 0 ? rateLimited / accepted : 0;
    return {
      ok: true, latencyMs, httpStatus: res.status, status: "healthy",
      detail: { accepted, rate_limited: rateLimited, rate_limited_ratio: ratio },
    };
  } catch (e) {
    return { ok: false, latencyMs: null, status: "down", detail: { error: String(e) } };
  }
}

// ════════════════════════════════════════════════════════════════════════
// ALERT STATE MACHINE
// ════════════════════════════════════════════════════════════════════════
interface AlertStateRow {
  service_key: string;
  current_state: "ok" | "alerting";
  consecutive_failures: number;
  last_alert_at: string | null;
  last_recovery_at: string | null;
  last_balance_alert_at: string | null;
  last_balance_state: "ok" | "low" | "unknown";
}

interface ServiceTickContext {
  serviceKey: string;
  displayName: string;
  effectiveStatus: HealthStatus;
  failedTick: boolean;
  failingLayer: string | null;
  failingDetail: Record<string, unknown> | null;
  mode: string | null;
  // balance evaluation
  balanceLow: boolean | null; // null = no balance signal
  balanceText: string | null;
  monitoringClass: MonitoringClass | null; // ORCH-1201-R2: digest labeling
}

// deno-lint-ignore no-explicit-any
async function runAlertStateMachine(
  contexts: ServiceTickContext[],
  // deno-lint-ignore no-explicit-any
  serviceClient: any,
  nowMs: number,
): Promise<number> {
  let alertsSent = 0;
  const recipients = alertRecipients();
  const sentKeys = new Set<string>();
  const hourBucket = new Date(nowMs).toISOString().slice(0, 13); // YYYY-MM-DDTHH

  // Load all state rows once.
  const { data: stateRows } = await serviceClient
    .from("api_health_alert_state")
    .select("*");
  const stateByKey = new Map<string, AlertStateRow>();
  for (const r of (stateRows ?? []) as AlertStateRow[]) stateByKey.set(r.service_key, r);

  for (const ctx of contexts) {
    const prev = stateByKey.get(ctx.serviceKey);
    if (!prev) continue; // no seeded state row → skip (should not happen)

    // ── availability transitions (pure decision) ──
    const decision = decideAvailabilityTransitions({
      currentState: prev.current_state,
      consecutiveFailures: prev.consecutive_failures,
      lastAlertAt: prev.last_alert_at,
      failedTick: ctx.failedTick,
      nowMs,
      cooldownMs: SIX_HOURS_MS,
    });

    // ── balance transition (pure decision) ──
    const balDecision = decideBalanceTransition({
      balanceLow: ctx.balanceLow,
      lastBalanceState: prev.last_balance_state,
      lastBalanceAlertAt: prev.last_balance_alert_at,
      nowMs,
      cooldownMs: 24 * 60 * 60 * 1000,
    });

    // ── persist new state ──
    const patch: Partial<AlertStateRow> & { updated_at: string } = {
      current_state: decision.nextState,
      consecutive_failures: decision.nextConsecutiveFailures,
      last_balance_state: balDecision.nextBalanceState,
      updated_at: new Date(nowMs).toISOString(),
    };
    if (decision.setLastAlertAt) patch.last_alert_at = new Date(nowMs).toISOString();
    if (decision.setLastRecoveryAt) patch.last_recovery_at = new Date(nowMs).toISOString();
    if (balDecision.setLastBalanceAlertAt) patch.last_balance_alert_at = new Date(nowMs).toISOString();

    await serviceClient
      .from("api_health_alert_state")
      .update(patch)
      .eq("service_key", ctx.serviceKey);

    // ── send emails (idempotency: one per service per state per hour bucket) ──
    const trySend = async (kind: string, subject: string, paragraphs: string[]) => {
      const idemKey = `api-health:${ctx.serviceKey}:${kind}:${hourBucket}`;
      if (sentKeys.has(idemKey)) return;
      sentKeys.add(idemKey);
      await sendOpsAlertEmail({
        subject,
        paragraphs,
        recipients,
        cta: { label: "Open API Health hub", url: `${adminUrl()}/#/api-health` },
      });
      alertsSent += 1;
    };

    if (decision.sendDownAlert) {
      // ORCH-1201-R2: class-aware subject + lead line.
      const d = ctx.failingDetail ?? {};
      let subject = `⚠️ [API HEALTH] ${ctx.displayName} is DOWN`;
      let lead = `${ctx.displayName} failed ${decision.nextConsecutiveFailures} consecutive health checks.`;
      if (ctx.monitoringClass === "B" && d.depleted === true) {
        subject = `🚫 [API HEALTH] ${ctx.displayName} quota EXHAUSTED`;
        lead = `${ctx.displayName} quota EXHAUSTED — ${(d.error_code as string) ?? "depleted"}: ${(d.error_text as string) ?? "see admin hub"}.`;
      } else if (ctx.monitoringClass === "C" && d.charges_enabled === false) {
        subject = `🔒 [API HEALTH] ${ctx.displayName} account restricted`;
        lead = `${ctx.displayName} account restricted — charges_enabled=false${d.disabled_reason ? ` (${d.disabled_reason})` : ""}.`;
      } else if (ctx.serviceKey === "pg_cron") {
        // #3660 Phase 5 — name the failing job(s); do not imply the scheduler
        // extension itself is dead.
        const copy = pgCronDownAlertCopy(d);
        subject = copy.subject;
        lead = copy.lead;
      }
      // #3281 — "<n> event(s) can't be bought", each event named in plain words.
      if (ctx.serviceKey === UNSELLABLE_EVENTS_SERVICE_KEY) {
        const copy = unsellableEventsAlertCopy(d);
        await trySend("alerting", copy.subject, copy.paragraphs);
      } else {
        await trySend(
          "alerting",
          subject,
          [
            lead,
            `Layer: ${ctx.failingLayer ?? "n/a"}. Last error: ${
              (d.error as string) || (d.description as string) || (d.error_text as string) ||
              (typeof d.summary === "string" ? d.summary : null) ||
              "see admin hub"
            }.`,
            `Active mode: ${ctx.mode ?? "n/a"}.`,
            `Checked at ${new Date(nowMs).toISOString()} UTC.`,
          ],
        );
      }
    }
    if (decision.sendRecoveryAlert) {
      const downSpan = prev.last_alert_at
        ? `${Math.round((nowMs - new Date(prev.last_alert_at).getTime()) / 60000)} min`
        : "unknown duration";
      await trySend(
        "recovered",
        `✅ [API HEALTH] ${ctx.displayName} recovered`,
        [`${ctx.displayName} is healthy again after ${downSpan} of alerting.`],
      );
    }
    if (balDecision.sendLowBalanceAlert) {
      await trySend(
        "balance_low",
        `💳 [API HEALTH] ${ctx.displayName} balance low`,
        [`${ctx.displayName} balance is low: ${ctx.balanceText ?? "below threshold"}.`],
      );
    }
  }

  return alertsSent;
}

// ════════════════════════════════════════════════════════════════════════
// DAILY DIGEST (hour == 13 UTC)
// ════════════════════════════════════════════════════════════════════════
// deno-lint-ignore no-explicit-any
async function maybeSendDigest(serviceClient: any, contexts: ServiceTickContext[], nowMs: number): Promise<boolean> {
  // Gate on api_health_meta.last_digest_at (skip if sent within 20h).
  const { data: metaRow } = await serviceClient
    .from("api_health_meta")
    .select("value")
    .eq("key", "last_digest_at")
    .maybeSingle();
  const lastRaw = metaRow?.value;
  const lastMs = typeof lastRaw === "string" ? new Date(lastRaw).getTime() : (lastRaw == null ? NaN : NaN);
  if (Number.isFinite(lastMs) && nowMs - lastMs < 20 * 60 * 60 * 1000) {
    return false; // already sent within 20h
  }

  const lines: string[] = [];
  const incidents: string[] = [];
  for (const ctx of contexts) {
    // ORCH-1201-R2: label the signal correctly by class.
    let label = "";
    if (ctx.balanceText) {
      const prefix = ctx.monitoringClass === "B"
        ? "depleted"
        : ctx.monitoringClass === "A"
          ? (ctx.balanceLow ? "balance low" : "balance")
          : "";
      label = ` · ${prefix ? `${prefix}: ` : ""}${ctx.balanceText}`;
    }
    lines.push(`${ctx.displayName}: ${ctx.effectiveStatus}${label}`);
    if (ctx.effectiveStatus === "down" || ctx.effectiveStatus === "degraded") {
      incidents.push(`${ctx.displayName} (${ctx.effectiveStatus})`);
    }
  }
  const date = new Date(nowMs).toISOString().slice(0, 10);
  const paragraphs = [
    "Daily API health summary:",
    ...lines,
  ];
  if (incidents.length > 0) {
    paragraphs.push(`Recent incidents (24h): ${incidents.join(", ")}.`);
  } else {
    paragraphs.push("No incidents in the last 24h.");
  }

  await sendOpsAlertEmail({
    subject: `📊 [API HEALTH] Daily digest — ${date}`,
    paragraphs,
    recipients: alertRecipients(),
    cta: { label: "Open API Health hub", url: `${adminUrl()}/#/api-health` },
  });

  await serviceClient
    .from("api_health_meta")
    .update({ value: JSON.stringify(new Date(nowMs).toISOString()), updated_at: new Date(nowMs).toISOString() })
    .eq("key", "last_digest_at");
  return true;
}

// ════════════════════════════════════════════════════════════════════════
// HANDLER
// ════════════════════════════════════════════════════════════════════════
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const authHeader = req.headers.get("authorization") ?? "";
  if (authHeader !== `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  const nowMs = Date.now();
  const body = await requestedBody(req);
  // #4423 Wave 3: the 5-minute database check runs alone.
  if (body.mode === "db") {
    return await handleDbHealth(nowMs);
  }
  // #4574: the 15-minute Sites recovery watch runs alone.
  if (body.mode === "sites_recovery") {
    return await handleSitesRecovery(nowMs, body);
  }
  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const serviceClient = createClient(SUPABASE_URL, SERVICE_KEY);

    // #4423 Wave 3: tell the 5-minute database cron that this deploy
    // understands {"mode":"db"}. The cron posts only once this row exists, so
    // an older deploy (which ignores the body and would run this full vendor
    // tick) is never called every 5 minutes. Inserts the one row if missing;
    // never touches an existing row (streak and last alert time stay).
    const { error: readyError } = await serviceClient
      .from("issue_4423_db_health_state")
      .upsert({ id: true }, { onConflict: "id", ignoreDuplicates: true });
    if (readyError) logError("db health ready mark failed", readyError, { fn: "api-health-probe" });
    // #4574: the same ready mark for the 15-minute Sites recovery watch, whose
    // cron posts only once this row exists (so an older deploy never runs this
    // full vendor tick every 15 minutes).
    const { error: sitesReadyError } = await serviceClient
      .from("brand_site_recovery_watch_state")
      .upsert({ id: true }, { onConflict: "id", ignoreDuplicates: true });
    if (sitesReadyError) logError("sites recovery ready mark failed", sitesReadyError, { fn: "api-health-probe" });

    const checkRows: CheckRow[] = [];

    // ── ORCH-1201-R2: load the registry WITH monitoring_class + depletion_signal ──
    // The DB is the single owner of feeds + thresholds; STATUS_PAGE_URLS is only a
    // typed fallback used when the DB status_feed is absent.
    const { data: serviceRows } = await serviceClient
      .from("api_health_services")
      .select("service_key,display_name,monitoring_class,depletion_signal");
    const services = (serviceRows ?? []) as ServiceRow[];
    // #1537 — api_health_checks.service_key is FK-constrained to
    // api_health_services and every row this tick is inserted in ONE batch, so a
    // tile that is not a registered service would fail the entire insert. Layer C
    // checks emitted tiles against this set.
    const registeredServiceKeys = new Set(services.map((s) => s.service_key));
    const classByKey = new Map<string, MonitoringClass | null>();
    const signalByKey = new Map<string, DepletionSignal>();
    const feedByKey = new Map<string, string>();
    for (const s of services) {
      classByKey.set(s.service_key, s.monitoring_class ?? null);
      const sig = (s.depletion_signal ?? {}) as DepletionSignal;
      signalByKey.set(s.service_key, sig);
      const feed = typeof sig.status_feed === "string" && sig.status_feed.length > 0
        ? sig.status_feed
        : STATUS_PAGE_URLS[s.service_key];
      if (feed) feedByKey.set(s.service_key, feed);
    }
    // Fallback: if the registry read returned nothing (cold/migration not yet
    // applied), drive Layer A from the typed mirror so the probe still runs.
    if (feedByKey.size === 0) {
      for (const [k, u] of Object.entries(STATUS_PAGE_URLS)) feedByKey.set(k, u);
    }

    // ── LAYER A — status feeds, DB-driven (allSettled isolation preserved) ──
    const feedEntries = [...feedByKey.entries()];
    const aResults = await Promise.allSettled(
      feedEntries.map(([k, u]) => probeStatusPage(k, u)),
    );
    for (const r of aResults) {
      if (r.status === "fulfilled") checkRows.push(r.value);
    }

    // ── LAYER B ──
    const bProbes: Array<[string, () => Promise<ProbeResult>, "test" | "live" | null]> = [
      ["gemini", probeGemini, null],
      ["openai", probeOpenAI, null],
      ["stripe", probeStripe, null],
      ["paystack", probePaystack, null],
      ["google_places", probeGooglePlaces, null],
      ["google_place_details", probeGooglePlaceDetails, null],
      ["google_geocoding", probeGoogleGeocoding, null],
      ["google_static_maps", probeGoogleStaticMaps, null],
      ["ticketmaster", probeTicketmaster, null],
      ["serper", probeSerper, null],
      ["pexels", probePexels, null],
      ["onesignal_consumer", () => probeOneSignal("ONESIGNAL_APP_ID", "ONESIGNAL_REST_API_KEY"), null],
      ["onesignal_business", () => probeOneSignal("ONESIGNAL_BUSINESS_APP_ID", "ONESIGNAL_BUSINESS_REST_API_KEY"), null],
      ["resend", probeResend, null],
      ["twilio", probeTwilio, null],
      // META-ORCH-1270 (Phase 2) — Bunny Stream usage alarm (Class-A):
      ["bunny", probeBunny, null],
      // ORCH-1201-R2 Class-A pollers (real-number reads):
      ["exchangerate", probeExchangeRate, null],
      ["sentry", probeSentryStats, null],
    ];
    const bResults = await Promise.allSettled(
      bProbes.map(async ([key, fn]) => {
        const p = await fn();
        const mode = (p.detail?.mode as "test" | "live" | undefined) ?? null;
        return synthRow(key, p, mode);
      }),
    );
    for (const r of bResults) {
      if (r.status === "fulfilled") checkRows.push(r.value);
    }
    // supabase self-probe (cheap select 1 equivalent)
    {
      const t0 = Date.now();
      try {
        const { error } = await serviceClient.from("api_health_services").select("service_key").limit(1);
        checkRows.push({
          service_key: "supabase", layer: "synthetic",
          status: error ? "down" : "healthy", latency_ms: Date.now() - t0,
          mode: null, http_status: null, detail: error ? { error: error.message } : {},
        });
      } catch (e) {
        checkRows.push({
          service_key: "supabase", layer: "synthetic", status: "down",
          latency_ms: Date.now() - t0, mode: null, http_status: null, detail: { error: String(e) },
        });
      }
    }

    // ── ISSUE #1647: pg_cron job health ────────────────────────────────────
    // `refresh_admin_place_pool_mv` failed every ten minutes for sixty-six days
    // and nothing told anyone. Nobody reads cron.job_run_details, so a scheduled
    // job can be 100% dead indefinitely and the only symptom is a screen quietly
    // showing old numbers. This tile puts that on the rail that already emails:
    // two consecutive failed hourly ticks -> ops alert, 6h cooldown re-alert,
    // recovery stand-down. Had it existed on 2026-05-31, Seth would have known
    // within two hours.
    //
    // GATED ON REGISTRATION — api_health_checks.service_key is FK-constrained and
    // every row this tick is inserted in ONE batch, so an unregistered key would
    // fail the WHOLE insert, every service, every layer (#1537's lesson). This
    // keeps the function safe to deploy before OR after migration
    // 20270222001648, in either order.
    if (registeredServiceKeys.has("pg_cron")) {
      const t0 = Date.now();
      try {
        // `cron` is not a PostgREST-exposed schema; the RPC is the only route.
        const { data, error } = await serviceClient.rpc("issue_1647_cron_job_health", {
          p_window_hours: 6,
        });
        if (error) {
          // NOT "healthy". A watchdog that cannot read reports that it cannot
          // read — reporting green on a failed read is the exact shape of the
          // silence this tile exists to end.
          checkRows.push({
            service_key: "pg_cron", layer: "passive", status: "unknown",
            latency_ms: Date.now() - t0, mode: null, http_status: null,
            detail: { error: error.message, hint: "issue_1647_cron_job_health() missing or not granted to service_role" },
          });
        } else {
          const runVerdict = evaluateCronJobHealth((data ?? []) as CronJobHealthRow[]);
          // #4943 B1: "succeeded" only means the HTTP call was queued. Read what each
          // job's call got back, and whether the live job list matches the registry.
          // A failed read is DOWN inside the evaluator, never "fine".
          const { data: respRows, error: respErr } = await serviceClient.rpc(
            "issue_4943_cron_response_health", { p_window_hours: 6 },
          );
          const { data: driftRows, error: driftErr } = await serviceClient.rpc("issue_4943_cron_registry_drift");
          const verdict = combineCronVerdicts(
            runVerdict,
            evaluateCronResponseHealth(
              respErr ? null : (respRows ?? []) as CronResponseHealthRow[],
              respErr ? respErr.message : null,
              driftErr ? null : (driftRows ?? []) as CronRegistryDriftRow[],
              driftErr ? driftErr.message : null,
            ),
          );
          // #4276 M3: warn before the refresh outgrows its cron, through the same tile
          // and alert. A failed read is reported in the detail, not read as fine.
          const { data: mvHealth, error: mvErr } = await serviceClient.rpc("city_pipeline_mv_refresh_health");
          const mvNearLimit = !mvErr && mvRefreshNearLimit(mvHealth);
          checkRows.push({
            service_key: "pg_cron", layer: "passive",
            status: mvNearLimit && verdict.status === "healthy" ? "degraded" : verdict.status,
            latency_ms: Date.now() - t0, mode: null, http_status: null,
            detail: {
              ...verdict.detail,
              mv_refresh: mvErr ? { error: mvErr.message } : mvHealth,
              mv_refresh_near_limit: mvNearLimit,
            },
          });
        }
      } catch (e) {
        checkRows.push({
          service_key: "pg_cron", layer: "passive", status: "unknown",
          latency_ms: Date.now() - t0, mode: null, http_status: null,
          detail: { error: String(e) },
        });
      }
    } else {
      structuredLog(
        "warn",
        "api_health: pg_cron tile is not a registered api_health_services key — the scheduled-job "
          + "watchdog is NOT reporting. Apply migration 20270222001648 (issue #1647).",
        { fn: "api-health-probe" },
      );
    }

    // ── ISSUE #3281: on-sale events buyers can't buy ───────────────────────
    // Gated on registration like pg_cron: an unregistered key would fail the
    // whole batch insert. A failed read is `unknown`, never "all clear".
    if (registeredServiceKeys.has(UNSELLABLE_EVENTS_SERVICE_KEY)) {
      const t0 = Date.now();
      try {
        const { data, error } = await serviceClient.rpc("ops_unsellable_published_events");
        const check = unsellableEventsCheck(data, error ? error.message : null);
        checkRows.push({
          service_key: UNSELLABLE_EVENTS_SERVICE_KEY, layer: "passive", status: check.status,
          latency_ms: Date.now() - t0, mode: null, http_status: null, detail: check.detail,
        });
      } catch (e) {
        checkRows.push({
          service_key: UNSELLABLE_EVENTS_SERVICE_KEY, layer: "passive", status: "unknown",
          latency_ms: Date.now() - t0, mode: null, http_status: null, detail: { error: String(e) },
        });
      }
    }

    // ── ORCH-1201-R2 §3.4: cached-header carry-forward (Pexels/Ticketmaster) ──
    // The remaining-count header VANISHES on a 429. For header Class-B services
    // whose synthetic probe this tick has no cached_remaining, carry forward the
    // last value from the most recent prior api_health_checks synthetic row and
    // mark it stale, so the threshold compare uses the freshest available value.
    for (const s of services) {
      const signal = signalByKey.get(s.service_key);
      if ((s.monitoring_class ?? null) !== "B" || !signal?.header) continue;
      const synth = checkRows.find((r) => r.service_key === s.service_key && r.layer === "synthetic");
      if (!synth) continue;
      const cur = synth.detail.cached_remaining;
      if (typeof cur === "number" && Number.isFinite(cur)) continue; // fresh header present
      try {
        const { data: prior } = await serviceClient
          .from("api_health_checks")
          .select("detail")
          .eq("service_key", s.service_key)
          .eq("layer", "synthetic")
          .order("checked_at", { ascending: false })
          .limit(5);
        for (const p of (prior ?? []) as Array<{ detail: Record<string, unknown> }>) {
          const v = p.detail?.cached_remaining;
          if (typeof v === "number" && Number.isFinite(v)) {
            synth.detail.cached_remaining = v;
            synth.detail.cached_remaining_stale = true;
            break;
          }
        }
      } catch (e) {
        structuredLog("warn", "api_health cached-header carry-forward failed", { fn: "api-health-probe", service: s.service_key, err: String(e) });
      }
    }

    // ── LAYER C: notification_deliveries (email/sms/push) ──
    try {
      const { data: deliv } = await serviceClient
        .from("notification_deliveries")
        .select("provider,status")
        .gt("attempt_at", new Date(nowMs - 24 * 60 * 60 * 1000).toISOString());
      // #1537 — provider → tile mapping, EXTRACTED to logic.ts so it can be
      // executed by a test. It previously sat inline here, and because this file
      // calls serve() unguarded at module scope it could not be imported at all;
      // that untestability is why the `termii` gap shipped unnoticed.
      const { tally, unmappedProviders } = tallyDeliveryRows(
        (deliv ?? []) as DeliveryLedgerRow[],
      );
      // #1537 — LOUD, not silent. The old ladder ended in a bare `: []`, so a
      // provider nobody mapped vanished from the tally without a trace — the
      // same unfalsifiable-default shape as the bug #1537 fixed. An unmapped
      // provider now means the ledger is carrying traffic this probe cannot
      // see, and it says so.
      if (unmappedProviders.length > 0) {
        structuredLog(
          "warn",
          "api_health layer-c: delivery ledger carries provider(s) no health tile maps — these rows are NOT counted",
          {
            fn: "api-health-probe",
            unmapped_providers: unmappedProviders,
            known_providers: Object.keys(DELIVERY_PROVIDER_TILES),
          },
        );
      }
      for (const [tile, t] of tally) {
        // #1537 — api_health_checks.service_key is FK-constrained to
        // api_health_services, and every check row for this tick is inserted in
        // ONE batch below. An unregistered tile would therefore fail the WHOLE
        // insert — every service, every layer — not just its own row. Skipping
        // it keeps the tick's other data, and saying so keeps the omission
        // visible: this fires if the function is deployed before migration
        // 20270212001538 registers `termii`.
        if (!registeredServiceKeys.has(tile)) {
          structuredLog(
            "warn",
            "api_health layer-c: tile is not a registered api_health_services key — row skipped to protect the batch insert",
            { fn: "api-health-probe", tile },
          );
          continue;
        }
        const failRate = t.total > 0 ? t.failure / t.total : 0;
        let status: HealthStatus;
        if (t.total < 5) status = "unknown";
        else if (failRate > 0.5) status = "down";
        else if (failRate >= 0.25) status = "degraded";
        else status = "healthy";
        const detail: Record<string, unknown> = { success: t.total - t.failure, failure: t.failure, total: t.total };
        // #1537 P2-4 — `total` counts only attempts that reached a provider, so
        // a deliberately dark market lands on total=0 and the existing
        // `total < 5 ⇒ unknown` branch above reports it honestly instead of
        // "healthy". Surface the non-attempts rather than dropping them: the
        // operator needs to see that sends WERE requested and held back, which
        // is the difference between "nothing to send" and "not sending".
        if (t.skipped > 0) {
          detail.skipped = t.skipped;
          detail.note_skipped =
            "not counted toward health — no provider I/O occurred (kill switch, no contact, or policy suppression)";
        }
        if (tile === "onesignal_consumer") detail.note = "deliveries has no per-app split; attributed to consumer";
        checkRows.push({
          service_key: tile, layer: "passive", status,
          latency_ms: null, mode: null, http_status: null, detail,
        });
      }
    } catch (e) {
      structuredLog("warn", "api_health layer-c deliveries read failed", { fn: "api-health-probe", err: String(e) });
    }

    // ── LAYER C: api_health_observations (real-traffic from recordApiCall) ──
    // ORCH-1201-R2: now reads error_code/error_text so the Class-B depletion pass
    // (below) can disambiguate true quota exhaustion from transient rate-limits.
    try {
      const { data: obs } = await serviceClient
        .from("api_health_observations")
        .select("service_key,ok,http_status,error_code,error_text,observed_at")
        .gt("observed_at", new Date(nowMs - 24 * 60 * 60 * 1000).toISOString());
      const allObs = (obs ?? []) as Array<
        { service_key: string; ok: boolean; http_status: number | null; error_code: string | null; error_text: string | null; observed_at: string }
      >;
      // #4599 W1 rework (P2-1): Ari's own cut-offs never count as failures.
      const tally = tallyPassiveObservations(allObs);
      const obsByService = new Map<string, DepletionObs[]>();
      for (const row of allObs) {
        const arr = obsByService.get(row.service_key) ?? [];
        arr.push({ http_status: row.http_status, error_code: row.error_code, error_text: row.error_text, observed_at: row.observed_at });
        obsByService.set(row.service_key, arr);
      }
      for (const [key, t] of tally) {
        const cls = classByKey.get(key) ?? null;
        const signal = signalByKey.get(key);

        // ── Class-B reactive depletion: an explicit depletion fingerprint ⇒ down
        //    immediately (no 5-sample floor). Transient rate-limits do NOT match.
        if (cls === "B" && signal && (signal.reactive || signal.header)) {
          // cached_remaining for header services comes from the synthetic probe
          // detail this tick, with carry-forward handled in §3.4 below.
          const synthDetail = checkRows.find((r) => r.service_key === key && r.layer === "synthetic")?.detail ?? {};
          const cached = typeof synthDetail.cached_remaining === "number" ? synthDetail.cached_remaining as number : null;
          const dep = matchClassBDepletion(
            { reactive: signal.reactive, header: signal.header },
            obsByService.get(key) ?? [],
            cached,
          );
          if (dep.depleted) {
            // issue #3526 — a retirement or a refusal is NOT a depletion.
            // Reporting `depleted: true` for a 404 would send the next reader
            // to check billing instead of the model pin.
            const kind = dep.kind ?? "depletion";
            checkRows.push({
              service_key: key, layer: "passive", status: "down",
              latency_ms: null, mode: null, http_status: null,
              detail: {
                depleted: kind === "depletion",
                signal_kind: kind,
                error_code: dep.lastErrorCode,
                error_text: dep.lastErrorText,
                source: `class_b_${kind}`,
              },
            });
            continue; // the matched signal owns this service's passive status
          }
        }

        // ── generic fail-rate passive (all other cases) ──
        const status: HealthStatus = passiveFailRateStatus(t);
        checkRows.push({
          service_key: key, layer: "passive", status,
          latency_ms: null, mode: null, http_status: null,
          detail: { success: t.total - t.failure, failure: t.failure, total: t.total, source: "recordApiCall" },
        });
      }

      // ── Class-B header-only depletion with NO observations this window ──
      // (e.g. Pexels/Ticketmaster threshold tripped via the synthetic probe's
      // cached_remaining even when no recordApiCall traffic landed).
      for (const s of services) {
        if ((s.monitoring_class ?? null) !== "B") continue;
        if (tally.has(s.service_key)) continue; // already handled above
        const signal = signalByKey.get(s.service_key);
        if (!signal?.header) continue;
        const synthDetail = checkRows.find((r) => r.service_key === s.service_key && r.layer === "synthetic")?.detail ?? {};
        const cached = typeof synthDetail.cached_remaining === "number" ? synthDetail.cached_remaining as number : null;
        const dep = matchClassBDepletion({ header: signal.header }, [], cached);
        if (dep.depleted) {
          checkRows.push({
            service_key: s.service_key, layer: "passive", status: "down",
            latency_ms: null, mode: null, http_status: null,
            detail: { depleted: true, error_code: dep.lastErrorCode, error_text: dep.lastErrorText, source: "class_b_header" },
          });
        }
      }
    } catch (e) {
      structuredLog("warn", "api_health layer-c observations read failed", { fn: "api-health-probe", err: String(e) });
    }

    // ── LAYER C: webhook freshness ──
    const webhookFreshness = async (
      serviceKey: string,
      table: string,
      tsCol: string,
      alertOnSilence: boolean,
    ) => {
      try {
        const { data } = await serviceClient
          .from(table)
          .select(tsCol)
          .order(tsCol, { ascending: false })
          .limit(1)
          .maybeSingle();
        const row = (data ?? null) as Record<string, string> | null;
        const latest = row?.[tsCol] ? new Date(row[tsCol]).getTime() : null;
        let status: HealthStatus;
        if (latest == null) status = "unknown";
        else if (alertOnSilence && nowMs - latest > SIX_HOURS_MS) status = "degraded";
        else status = "healthy";
        checkRows.push({
          service_key: serviceKey, layer: "webhook", status,
          latency_ms: null, mode: null, http_status: null,
          detail: { last_received: latest ? new Date(latest).toISOString() : null, alert_on_silence: alertOnSilence },
        });
      } catch (e) {
        structuredLog("warn", "api_health webhook freshness failed", { fn: "api-health-probe", table, err: String(e) });
      }
    };
    // ORCH-1213: stripe + paystack share payment_webhook_events. In a low/zero-traffic
    // env webhook silence carries NO actionable signal (zero connected NG brands → zero
    // webhooks), so it is INFORMATIONAL only — same class as cloudinary/twilio below.
    // last_received is still recorded + displayed; silence NEVER drives failedTick/alerting.
    // A genuine API/auth outage still pages via the synthetic probeStripe/probePaystack.
    await webhookFreshness("stripe", "payment_webhook_events", "created_at", false);
    await webhookFreshness("paystack", "payment_webhook_events", "created_at", false);
    // META-ORCH-1270 (Phase 2) — bunny cover-video webhook freshness (informational,
    // low volume — never drives failedTick/alerting; the usage alarm is the pager).
    await webhookFreshness("bunny", "event_cover_video_jobs", "created_at", false);
    await webhookFreshness("twilio", "twilio_message_status_events", "received_at", false);

    // ── #3040 VIDEO LANE (passive) ──
    // Reads what the reaper and the SLO ledger record, the lane health view and
    // the Bunny library settings, and emits ONE passive Bunny verdict row. A
    // degraded verdict opts into the alert path (alert_on_degraded). Gated on
    // registration like every other tile so the batch insert stays safe.
    if (registeredServiceKeys.has("bunny")) {
      try {
        const since = new Date(nowMs - VIDEO_LANE_WINDOW_MS).toISOString();
        const { data: laneRows, error: laneRowsError } = await serviceClient
          .from("api_health_checks")
          .select("detail,checked_at")
          .eq("service_key", "bunny")
          .eq("layer", "passive")
          .gt("checked_at", since)
          .limit(500);
        const { data: laneView, error: laneViewError } = await serviceClient
          .from("cover_video_lane_health_v")
          .select("*")
          .maybeSingle();
        const settings = await bunnyFetchLibrarySettings(PROBE_TIMEOUT_MS);
        const verdict = evaluateVideoLaneHealth({
          passiveRows: laneRowsError
            ? []
            : ((laneRows ?? []) as VideoLanePassiveRow[]).filter((row) =>
              (VIDEO_LANE_SIGNALS as readonly string[]).includes(String(row.detail?.signal ?? ""))
            ),
          laneView: laneViewError ? null : (laneView as VideoLaneView | null),
          librarySettings: settings.ok
            ? { ok: true, settings: settings.settings }
            : settings.reason === "bunny_settings_not_configured"
            ? null
            : { ok: false, reason: settings.reason },
          nowMs,
        });
        if (laneRowsError || laneViewError) {
          structuredLog("warn", "api_health video lane read failed", {
            fn: "api-health-probe",
            rows_error: laneRowsError?.message ?? null,
            view_error: laneViewError?.message ?? null,
          });
        }
        checkRows.push({
          service_key: "bunny", layer: "passive", status: verdict.status,
          latency_ms: null, mode: null, http_status: null, detail: verdict.detail,
        });
      } catch (e) {
        structuredLog("warn", "api_health video lane verdict failed", { fn: "api-health-probe", err: String(e) });
      }
    }

    // ── BULK INSERT ──
    if (checkRows.length > 0) {
      const { error: insErr } = await serviceClient.from("api_health_checks").insert(checkRows);
      if (insErr) {
        logError("api_health_checks insert failed", insErr, { fn: "api-health-probe" });
      }
    }

    // ── Build per-service tick contexts for the state machine ──
    // Reuse the registry loaded at handler start (display + class + signal).
    const displayByKey = new Map<string, string>();
    for (const s of services) displayByKey.set(s.service_key, s.display_name);

    // group checkRows by service
    const byService = new Map<string, CheckRow[]>();
    for (const row of checkRows) {
      const arr = byService.get(row.service_key) ?? [];
      arr.push(row);
      byService.set(row.service_key, arr);
    }

    const contexts: ServiceTickContext[] = [];
    for (const [serviceKey, displayName] of displayByKey) {
      const rows = byService.get(serviceKey) ?? [];
      const { effectiveStatus, failedTick, failingLayer, failingDetail, mode } =
        computeEffectiveStatus(rows);
      // ORCH-1201-R2: class-aware balance evaluation (DB-driven thresholds;
      // processors ALWAYS return {balanceLow:null}).
      const { balanceLow, balanceText } = evaluateBalance(serviceKey, rows, signalByKey.get(serviceKey));
      contexts.push({
        serviceKey, displayName, effectiveStatus, failedTick,
        failingLayer, failingDetail, mode, balanceLow, balanceText,
        monitoringClass: classByKey.get(serviceKey) ?? null,
      });
    }

    const alertsSent = await runAlertStateMachine(contexts, serviceClient, nowMs);

    let digestSent = false;
    let chatMediaStorage: string | null = null;
    let hostLibraryStorage: string | null = null;
    if (new Date(nowMs).getUTCHours() === 13) {
      digestSent = await maybeSendDigest(serviceClient, contexts, nowMs);
      // Issue #4114 Wave 7: once a day, alert when chat media passes 5, 10 or
      // 20 GB (each threshold once). Its own try so it can never fail the tick.
      try {
        const outcome = await runChatMediaStorageCheck({
          async due(thresholdsGb) {
            const { data, error } = await serviceClient.rpc("issue_4114_chat_media_storage_due", {
              p_thresholds_gb: thresholdsGb,
            });
            const row = Array.isArray(data) ? data[0] : data;
            return { data: row ?? null, error: error ? error.message : null };
          },
          async send(alert) {
            const result = await sendOpsAlertEmail({
              subject: alert.subject,
              paragraphs: alert.paragraphs,
              recipients: alertRecipients(),
              cta: { label: "Open API Health hub", url: `${adminUrl()}/#/api-health` },
            });
            return { succeeded: result.succeeded };
          },
          async markAlerted(thresholdsGb, totalBytes) {
            const { error } = await serviceClient.rpc("issue_4114_chat_media_storage_mark_alerted", {
              p_thresholds_gb: thresholdsGb,
              p_total_bytes: totalBytes,
            });
            return { error: error ? error.message : null };
          },
        });
        chatMediaStorage = outcome.status;
        if (outcome.status === "error" || outcome.status === "send_failed") {
          structuredLog("warn", "chat media storage check did not complete", { fn: "api-health-probe", outcome });
        }
      } catch (err) {
        chatMediaStorage = "error";
        logError("chat media storage check failed", err, { fn: "api-health-probe" });
      }
      // Issue #4847: once a day, warn when the host library passes its alert
      // line (40 GB of 60 GB by default). Warning only; its own try.
      try {
        const outcome = await runHostLibraryStorageCheck({
          async due() {
            const { data, error } = await serviceClient.rpc("host_library_storage_due");
            const row = Array.isArray(data) ? data[0] : data;
            return { data: row ?? null, error: error ? error.message : null };
          },
          async send(alert) {
            const result = await sendOpsAlertEmail({
              subject: alert.subject,
              paragraphs: alert.paragraphs,
              recipients: alertRecipients(),
              cta: { label: "Open Work › Library", url: `${adminUrl()}/#/work-board?view=library` },
            });
            return { succeeded: result.succeeded };
          },
          async markAlerted(usedBytes) {
            const { error } = await serviceClient.rpc("host_library_storage_mark_alerted", {
              p_used_bytes: usedBytes,
            });
            return { error: error ? error.message : null };
          },
        });
        hostLibraryStorage = outcome.status;
        if (outcome.status === "error" || outcome.status === "send_failed") {
          structuredLog("warn", "host library storage check did not complete", { fn: "api-health-probe", outcome });
        }
      } catch (err) {
        hostLibraryStorage = "error";
        logError("host library storage check failed", err, { fn: "api-health-probe" });
      }
    }

    // #4273 item 10 — once a day, warn when an automatic SMS price has not
    // refreshed for 7 days (quotes keep the last good price meanwhile).
    // Its own try so it can never fail the tick.
    let smsPriceStaleness: string | null = null;
    if (new Date(nowMs).getUTCHours() === 13) {
      try {
        const { data, error } = await serviceClient
          .from(SMS_PRICE_TABLE)
          .select("country, source, fetched_at");
        const alert = smsPriceStalenessAlert(new Date(nowMs), error ? null : (data ?? []));
        if (alert === null) {
          smsPriceStaleness = "quiet";
        } else {
          const result = await sendOpsAlertEmail({
            subject: alert.subject,
            paragraphs: alert.paragraphs,
            recipients: alertRecipients(),
            cta: { label: "Open API Health hub", url: `${adminUrl()}/#/api-health` },
          });
          smsPriceStaleness = result.succeeded > 0 ? "alerted" : "send_failed";
        }
      } catch (err) {
        smsPriceStaleness = "error";
        logError("sms price staleness check failed", err, { fn: "api-health-probe" });
      }
    }

    structuredLog("info", "api_health_probe tick", {
      fn: "api-health-probe",
      ticks: checkRows.length,
      alertsSent,
      digestSent,
    });

    return jsonResponse({
      ok: true,
      ticks: checkRows.length,
      alerts_sent: alertsSent,
      digest_sent: digestSent,
      chat_media_storage: chatMediaStorage,
      host_library_storage: hostLibraryStorage,
      sms_price_staleness: smsPriceStaleness,
      timestamp: new Date(nowMs).toISOString(),
    });
  } catch (err) {
    logError("api_health_probe failed", err, { fn: "api-health-probe" });
    // Return 200 so pg_cron does not retry-storm.
    return jsonResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

// ── ORCH-1201-R2: Class-A-ONLY balance evaluation (fixes D2 + D4) ──
// Thin wrapper over the pure evaluateBalanceForSignal: extracts the synthetic
// detail + applies env-override fallback ONLY when the DB warn is null, then
// delegates. Processors ALWAYS return {balanceLow:null} (enforced by
// I-PROPOSED-1201R2-PROCESSOR-NO-BALANCE-ALERT).
function evaluateBalance(
  serviceKey: string,
  rows: CheckRow[],
  signal?: DepletionSignal,
): { balanceLow: boolean | null; balanceText: string | null } {
  if (serviceKey === "stripe" || serviceKey === "paystack") {
    return { balanceLow: null, balanceText: null };
  }
  const bal = signal?.balance;
  if (!bal || !bal.kind) return { balanceLow: null, balanceText: null };
  const synth = rows.find((r) => r.layer === "synthetic");
  if (!synth) return { balanceLow: null, balanceText: null };

  // Env fallback ONLY when the DB warn is null (DB value wins).
  let warn = typeof bal.warn === "number" ? bal.warn : null;
  let crit = typeof bal.crit === "number" ? bal.crit : null;
  if (warn == null) {
    if (bal.kind === "twilio_balance") warn = num("API_HEALTH_TWILIO_MIN_BALANCE", 25);
    // META-ORCH-1270 (Phase 2) — Bunny usage %: env-overridable warn 60 / crit 85.
    else if (bal.kind === "bunny_usage_pct") { warn = num("API_HEALTH_BUNNY_WARN_PCT", 60); if (crit == null) crit = num("API_HEALTH_BUNNY_CRIT_PCT", 85); }
  }
  const evalResult = evaluateBalanceForSignal(serviceKey, synth.detail, { kind: bal.kind, warn, crit, unit: bal.unit });
  return { balanceLow: evalResult.balanceLow, balanceText: evalResult.balanceText };
}

// re-export buildCheckRows so it's not tree-shaken out of the test surface
export { buildCheckRows };
