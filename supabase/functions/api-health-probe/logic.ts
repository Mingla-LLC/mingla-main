// ORCH-1201 — Pure logic for the API-health probe, extracted so it is unit
// testable without Deno.serve / network / env. The handler (index.ts) composes
// these with the live probes + Supabase writes.

import { isApiKeyRejection } from "../_shared/googleKeyRejection.ts";

export type HealthStatus = "healthy" | "degraded" | "down" | "unknown";

// ORCH-1201 — Safe numeric coercion for EXTERNALLY-SOURCED values. Vendor APIs
// (Twilio Balance.json returns balance as a STRING "14.53455") and HTTP headers
// (x-ratelimit-remaining, rate-limit-available) are ALWAYS strings. A bare
// `typeof x === "number"` guard silently drops these → false-healthy. Accept a
// number OR a numeric-string; return a FINITE number or null. Guards NaN, empty
// string, whitespace-only, booleans, and non-numeric junk (no crash).
export function toNum(x: unknown): number | null {
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  if (typeof x === "string") {
    const t = x.trim();
    if (t === "") return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export interface ProbeResult {
  ok: boolean;
  latencyMs: number | null;
  httpStatus?: number;
  status: HealthStatus;
  detail: Record<string, unknown>;
}

// ORCH-1201-R2 — Layer-A statuspage feeds (Atlassian /api/v2/status.json).
// CORRECTED to CONFIRMED feeds only (verified by curl 2026-06-22):
//   • DROPPED paystack (status.paystack.com → 404, not Atlassian — Class C, no feed),
//   • DROPPED posthog (status.posthog.com 301→posthogstatus.com HTML, not status.json),
//   • DROPPED giphy (has a feed but is Class F / synthetic per the class contract),
//   • DROPPED stripe (status.stripe.com/api/v2/status.json → 404, not Atlassian;
//       Stripe health comes from its Class-C reachability/auth/webhook probe, not a feed).
// The AUTHORITATIVE source at runtime is api_health_services.depletion_signal.status_feed
// loaded from the DB; this map is a typed FALLBACK mirror used only when the DB
// value is absent. The DB value WINS (feeds editable without a redeploy).
export const STATUS_PAGE_URLS: Record<string, string> = {
  openai: "https://status.openai.com/api/v2/status.json",
  twilio: "https://status.twilio.com/api/v2/status.json",
  sentry: "https://status.sentry.io/api/v2/status.json",
  supabase: "https://status.supabase.com/api/v2/status.json",
  vercel: "https://www.vercel-status.com/api/v2/status.json",
  revenuecat: "https://status.revenuecat.com/api/v2/status.json",
  mixpanel: "https://www.mixpanelstatus.com/api/v2/status.json",
  appsflyer: "https://status.appsflyer.com/api/v2/status.json",
  resend: "https://resend-status.com/api/v2/status.json", // verified Atlassian schema 2026-06-22
  onesignal_consumer: "https://status.onesignal.com/api/v2/status.json",
  onesignal_business: "https://status.onesignal.com/api/v2/status.json",
  // google_places handled separately (incidents.json, not Atlassian status.json)
};

// ORCH-1201-R2 — Class-B depletion matcher contract (SPEC §5.3). The SINGLE
// source for the reactive disambiguation. Mirrors api_health_services.depletion_signal
// for the unit tests + the matcher below. `http` is the status (int or array) the
// depletion arrives on; `field` selects which observation column carries the match
// token: 'type' → error_code; 'body'/'status_text' → error_text. `match` is a
// case-insensitive substring. THE LOAD-BEARING RULE: openai 'insufficient_quota'
// is depletion; 'rate_limit_exceeded' (also 429) is NOT.
export interface ClassBReactive {
  http: number | number[];
  field: "type" | "body" | "status_text";
  match: string;
  // issue #3526 — a 429 means we ran out of quota, a 403 means we are being
  // refused, a 404 on a model means the model is GONE. Labelling all three
  // "depleted" sends the next reader to check billing instead of the model pin.
  // Optional: absent means "depletion", preserving every pre-#3526 signal.
  kind?: ClassBSignalKind;
}
export type ClassBSignalKind = "depletion" | "refusal" | "retirement";
export interface ClassBHeader {
  name: string;
  warn: number;
}
export const CLASS_B_DEPLETION: Record<
  string,
  { reactive?: ClassBReactive | ClassBReactive[]; header?: ClassBHeader }
> = {
  openai: { reactive: { http: 429, field: "type", match: "insufficient_quota" } },
  // issue #3526 — mirrors the widened DB row (migration
  // 20270713023526_issue_3526_gemini_depletion_signal_widen.sql). The single
  // 429 matcher made the 17-Sep 403 and the 21-Sep 404 invisible BY
  // CONFIGURATION.
  gemini: {
    reactive: [
      { http: 429, field: "type", match: "RESOURCE_EXHAUSTED", kind: "depletion" },
      { http: 403, field: "type", match: "PERMISSION_DENIED", kind: "refusal" },
      { http: 404, field: "type", match: "NOT_FOUND", kind: "retirement" },
    ],
  },
  serper: { reactive: { http: [400, 401, 402, 403, 429], field: "body", match: "Not enough credits" } },
  resend: { reactive: { http: 429, field: "type", match: "quota_exceeded" } },
  // #4334 — the Google services the address proxy, static-map proxy and
  // coordinate refresh job record (recordApiCall error_code = the proxy's
  // provider_* code). Places (New) refuses with HTTP 403 / 429; the Geocoding
  // API refuses INSIDE an HTTP 200 body, so its matchers key on the code.
  google_places: {
    reactive: [
      { http: [429], field: "status_text", match: "RESOURCE_EXHAUSTED", kind: "depletion" },
      { http: [403], field: "type", match: "provider_denied", kind: "refusal" },
    ],
  },
  google_place_details: {
    reactive: [
      { http: [429], field: "type", match: "provider_quota", kind: "depletion" },
      { http: [403], field: "type", match: "provider_denied", kind: "refusal" },
    ],
  },
  google_geocoding: {
    reactive: [
      { http: [200, 429], field: "type", match: "provider_quota", kind: "depletion" },
      { http: [200, 403], field: "type", match: "provider_denied", kind: "refusal" },
    ],
  },
  google_static_maps: {
    reactive: [
      { http: [403], field: "type", match: "map_unavailable", kind: "refusal" },
      { http: [429], field: "type", match: "map_unavailable", kind: "depletion" },
    ],
  },
  google_place_refresh: {
    reactive: [
      { http: [429], field: "type", match: "provider_quota", kind: "depletion" },
      { http: [403], field: "type", match: "provider_denied", kind: "refusal" },
    ],
  },
  pexels: { header: { name: "x-ratelimit-remaining", warn: 2500 } },
  ticketmaster: { header: { name: "rate-limit-available", warn: 500 } },
};

// ── issue #3526 M-2 — Gemini probe verdict (pure) ──
//
// The old probe called ListModels ONLY and passed when the body held a `models`
// array. It reported healthy/200 at 16:00:10Z on 2026-09-21, TWENTY MINUTES
// before a real generation call returned 404 "this model is no longer available
// to new users". A list call answers "does this key work", never "can this key
// call THIS model".
//
// issue #3526 P2-5 — THE VERDICT NO LONGER DEPENDS ON A TOKEN BUDGET.
//
// The first version was `httpOk && Array.isArray(body.candidates)`. On Gemini
// 2.5/3 thinking tokens count AGAINST maxOutputTokens, so when the budget is
// consumed by thinking the API returns HTTP 200 with NO `candidates` key at all
// — just `usageMetadata` and `modelVersion`. That read as DOWN, which would
// have turned the tile red hourly on a perfectly healthy API. Raising
// maxOutputTokens narrows that window and cannot close it: any finite value is
// a guess about Google's thinking floor, and an alarm that is sometimes wrong
// for a reason nobody can see is worse than the blindness this probe replaced.
//
// So a candidate-less 200 is judged on WHAT THE RESPONSE SAYS:
//   - `finishReason: "MAX_TOKENS"` — the model ran and hit the output ceiling.
//     Healthy. This is exactly the fallback the implementation comment named.
//   - `modelVersion` plus `usageMetadata` showing tokens beyond the prompt —
//     positive evidence the model generated something, even if the budget left
//     no room to return it. Healthy.
//   - anything else — no evidence the model ran. NOT healthy.
//
// Never on absence, always on positive evidence: #1620's bodyVerdict discipline
// says a 200 that cannot show it worked is a failure. And a ListModels-shaped
// body is rejected FIRST, whatever else it carries, because that is the exact
// false green this probe exists to end.
export interface GeminiProbeBody {
  models?: unknown;
  candidates?: Array<{ finishReason?: string }> | unknown;
  finishReason?: string;
  modelVersion?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
}

export function geminiProbeOk(
  httpOk: boolean,
  body: GeminiProbeBody | null | undefined,
): boolean {
  if (httpOk !== true || !body || typeof body !== "object") return false;

  // A model LIST is never a generation verdict, whatever else is attached.
  if (Array.isArray(body.models)) return false;

  const candidates = Array.isArray(body.candidates) ? body.candidates : null;
  if (candidates && candidates.length > 0) return true;

  // ── candidate-less 200: positive evidence only ──
  const finishReason = candidates?.[0]?.finishReason ?? body.finishReason;
  if (finishReason === "MAX_TOKENS") return true;

  const usage = body.usageMetadata;
  if (typeof body.modelVersion !== "string" || body.modelVersion.length === 0) {
    return false;
  }
  if (!usage || typeof usage !== "object") return false;
  const prompt = Number(usage.promptTokenCount ?? 0);
  const generated = Number(usage.candidatesTokenCount ?? 0) +
    Number(usage.thoughtsTokenCount ?? 0);
  const total = Number(usage.totalTokenCount ?? 0);
  // Either the usage block itself names generated tokens, or the total exceeds
  // the prompt — both mean the model produced something.
  return generated > 0 || (Number.isFinite(total) && total > prompt);
}

// ── Class-B reactive depletion matcher (pure) ──
// Scans real-traffic observations (api_health_observations) for the documented
// depletion fingerprint. Returns depleted=true on the FIRST matching row (quota
// exhaustion does not recover within a tick — one insufficient_quota is enough).
// A transient rate_limit_exceeded (429 but NOT matching the token) does NOT count.
export interface DepletionObs {
  http_status: number | null;
  error_code: string | null;
  error_text: string | null;
  observed_at: string;
}
export interface DepletionResult {
  depleted: boolean;
  lastErrorCode: string | null;
  lastErrorText: string | null;
  // issue #3526 — WHICH kind of failure matched. null when nothing matched.
  // A caller that only reads `depleted` behaves exactly as it did before.
  kind?: ClassBSignalKind | null;
}
export function matchClassBDepletion(
  signal:
    | { reactive?: ClassBReactive | ClassBReactive[]; header?: ClassBHeader }
    | null
    | undefined,
  rows: DepletionObs[],
  cachedRemaining?: number | string | null,
): DepletionResult {
  const none: DepletionResult = {
    depleted: false,
    lastErrorCode: null,
    lastErrorText: null,
    kind: null,
  };
  if (!signal) return none;

  // header signal: depleted when the freshest cached remaining <= warn.
  // ORCH-1201: HTTP rate-limit headers (x-ratelimit-remaining, rate-limit-available)
  // are ALWAYS strings on the wire — accept a numeric-string too so a low remaining
  // count is never silently dropped by a `typeof === "number"`-only guard.
  if (signal.header) {
    const rem = toNum(cachedRemaining);
    if (rem != null && rem <= signal.header.warn) {
      return {
        depleted: true,
        lastErrorCode: "header_remaining",
        lastErrorText: `${rem} <= ${signal.header.warn}`,
        kind: "depletion",
      };
    }
    return none;
  }

  // issue #3526 — `reactive` may now be an ARRAY of matchers. A single object
  // is still accepted verbatim so every pre-#3526 service (openai, serper,
  // resend) keeps working with no data change.
  if (!signal.reactive) return none;
  const matchers: ClassBReactive[] = Array.isArray(signal.reactive)
    ? signal.reactive
    : [signal.reactive];
  if (matchers.length === 0) return none;
  // newest-first scan so lastError* is the most recent match.
  const sorted = [...rows].sort((a, b) =>
    new Date(b.observed_at).getTime() - new Date(a.observed_at).getTime());
  for (const row of sorted) {
    for (const r of matchers) {
      const httpSet = Array.isArray(r.http) ? new Set(r.http) : new Set([r.http]);
      if (row.http_status == null || !httpSet.has(row.http_status)) continue;
      const hay = (r.field === "type" ? row.error_code : row.error_text) ?? "";
      if (hay.toLowerCase().includes(r.match.toLowerCase())) {
        return {
          depleted: true,
          lastErrorCode: row.error_code,
          lastErrorText: row.error_text,
          kind: r.kind ?? "depletion",
        };
      }
    }
  }
  return none;
}

// Atlassian Statuspage indicator → our status. Anything else / missing → unknown
// (constitutional rule 9: never fabricate green).
export function indicatorToStatus(indicator: string | null | undefined): HealthStatus {
  switch (indicator) {
    case "none":
      return "healthy";
    case "minor":
      return "degraded";
    case "major":
    case "critical":
      return "down";
    default:
      return "unknown";
  }
}

interface MinimalCheckRow {
  layer: "status_page" | "synthetic" | "passive" | "webhook";
  status: HealthStatus;
  detail: Record<string, unknown>;
  mode?: "test" | "live" | null;
}

// Worst-of-layers rollup for a service this tick. `unknown` never counts as a
// failure. `down` worst, then `degraded`, then `healthy`. A webhook layer with
// detail.alert_on_silence===true STILL counts as a failedTick — but ORCH-1213
// made ALL current payment/info webhook callers (stripe/paystack/cloudinary/twilio)
// pass alertOnSilence=false, so this branch is now dormant. It is kept as a
// generic guard for any FUTURE webhook service intentionally registered with
// alertOnSilence=true. No code change to the branch below (lines ~196-208).
export function computeEffectiveStatus(rows: MinimalCheckRow[]): {
  effectiveStatus: HealthStatus;
  failedTick: boolean;
  failingLayer: string | null;
  failingDetail: Record<string, unknown> | null;
  mode: string | null;
} {
  const rank: Record<HealthStatus, number> = { healthy: 1, degraded: 2, down: 3, unknown: 0 };
  let worst: HealthStatus = "unknown";
  let failingLayer: string | null = null;
  let failingDetail: Record<string, unknown> | null = null;
  let mode: string | null = null;

  for (const r of rows) {
    if (r.mode) mode = r.mode;
    if (r.status === "unknown") continue;
    if (rank[r.status] > rank[worst] || worst === "unknown") {
      worst = r.status;
      failingLayer = r.layer;
      failingDetail = r.detail;
    }
  }

  // failedTick: only `down` drives alerting, EXCEPT a webhook-silence `degraded`
  // row that opted in via detail.alert_on_silence===true. Post-ORCH-1213 no
  // current caller opts in (all pass alertOnSilence=false), so the else branch
  // is dormant — kept only as a generic guard for a future opt-in caller.
  let failedTick = false;
  if (worst === "down") {
    failedTick = true;
  } else {
    // webhook-silence degraded on a webhook layer counts as failed ONLY when the
    // row carries detail.alert_on_silence===true (no current caller — dormant guard).
    const silentWebhook = rows.find(
      (r) => r.layer === "webhook" && r.status === "degraded" && r.detail?.alert_on_silence === true,
    );
    if (silentWebhook) {
      // worst is guaranteed not "down" in this branch — attribute the failure
      // to the silent webhook so the alert email points at the right layer.
      failedTick = true;
      failingLayer = "webhook";
      failingDetail = silentWebhook.detail;
    }
  }

  // #3040 — the video lane verdict is a passive `degraded` that must reach the
  // existing alert path (a degraded lane is never paged by `down`). It opts in
  // explicitly with detail.alert_on_degraded===true; nothing else does.
  if (!failedTick) {
    const lane = rows.find(
      (r) => r.layer === "passive" && r.status === "degraded" && r.detail?.alert_on_degraded === true,
    );
    if (lane) {
      failedTick = true;
      failingLayer = "passive";
      failingDetail = lane.detail;
    }
  }

  return { effectiveStatus: worst, failedTick, failingLayer, failingDetail, mode };
}

// ── #3040 video lane health (pure) ──
// The reaper and the SLO ledger write passive Bunny rows; until #3040 nothing
// read them. This verdict turns them, the lane health view and the Bunny
// library settings into ONE passive Bunny row that reaches the alert rail.
// Invariant I-VIDEO-LANE-OBSERVED (declared in supabase/functions/api-health-probe/issue3040_video_lane_signals.test.ts): SLO breaches, ready-unclaimed jobs, reaper step failures and Bunny library config drift reach the existing alert rail
export const VIDEO_LANE_SIGNALS = [
  "cover_video_processing_slo_breach",
  "cover_video_ready_unclaimed",
  "cover_video_reaper_step_failed",
] as const;
export const VIDEO_LANE_WINDOW_MS = 10 * 60 * 1000;
export const VIDEO_LANE_SLO_BREACH_LIMIT = 2;

export interface VideoLanePassiveRow {
  checked_at: string | null;
  detail: Record<string, unknown> | null;
}
export interface VideoLaneView {
  ready_unclaimed_count?: number | string | null;
  stuck_nonterminal_count?: number | string | null;
  slo_breaches_1h?: number | string | null;
  oldest_ready_age_s?: number | string | null;
}
export type VideoLaneLibrarySettings =
  | { ok: true; settings: { enabledResolutions: string[]; mp4Fallback: boolean } }
  | { ok: false; reason: string };

export function evaluateVideoLaneHealth(input: {
  passiveRows: VideoLanePassiveRow[];
  laneView: VideoLaneView | null;
  librarySettings: VideoLaneLibrarySettings | null;
  nowMs: number;
}): { status: HealthStatus; reasons: string[]; detail: Record<string, unknown> } {
  const since = input.nowMs - VIDEO_LANE_WINDOW_MS;
  // A ready venue-draft video is client-owned and kept in the host's local
  // draft (I-VENUE-DRAFT-VIDEO-RETAINED): it is never "unclaimed", so a row
  // naming one never raises the alert, whoever wrote it.
  const count = (signal: string) =>
    input.passiveRows.filter((row) => {
      const at = Date.parse(String(row.checked_at ?? ""));
      return Number.isFinite(at) && at > since && row.detail?.signal === signal &&
        !(signal === "cover_video_ready_unclaimed" &&
          row.detail?.target_kind === "venue_draft");
    }).length;
  const n = (value: unknown): number => {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const sloBreaches = count("cover_video_processing_slo_breach");
  const readyAlerts = count("cover_video_ready_unclaimed");
  const stepFailures = count("cover_video_reaper_step_failed");
  const readyUnclaimed = n(input.laneView?.ready_unclaimed_count);
  const stuck = n(input.laneView?.stuck_nonterminal_count);
  const reasons: string[] = [];
  if (readyAlerts > 0 || readyUnclaimed > 0) reasons.push("cover_video_ready_unclaimed");
  if (stepFailures > 0) reasons.push("cover_video_reaper_step_failed");
  if (sloBreaches > VIDEO_LANE_SLO_BREACH_LIMIT) reasons.push("cover_video_processing_slo_breach");
  if (stuck > 0) reasons.push("cover_video_stuck_past_bound");
  let library: string = "not_read";
  if (input.librarySettings?.ok) {
    const { enabledResolutions, mp4Fallback } = input.librarySettings.settings;
    const has1080 = enabledResolutions.map((r) => r.toLowerCase()).includes("1080p");
    library = mp4Fallback && has1080 ? "ok" : "drift";
    if (library === "drift") reasons.push("bunny_library_config_drift");
  } else if (input.librarySettings && !input.librarySettings.ok) {
    library = `unreadable:${input.librarySettings.reason}`;
  }
  const status: HealthStatus = reasons.length > 0 ? "degraded" : "healthy";
  return {
    status,
    reasons,
    detail: {
      signal: "cover_video_lane_verdict",
      reasons,
      alert_on_degraded: status === "degraded",
      slo_breaches_10m: sloBreaches,
      ready_unclaimed_alerts_10m: readyAlerts,
      reaper_step_failures_10m: stepFailures,
      ready_unclaimed_count: readyUnclaimed,
      stuck_nonterminal_count: stuck,
      slo_breaches_1h: n(input.laneView?.slo_breaches_1h),
      oldest_ready_age_s: input.laneView?.oldest_ready_age_s ?? null,
      library_config: library,
    },
  };
}

// ── availability state-machine decision (pure) ──
export interface AvailabilityInput {
  currentState: "ok" | "alerting";
  consecutiveFailures: number;
  lastAlertAt: string | null;
  failedTick: boolean;
  nowMs: number;
  cooldownMs: number;
}
export interface AvailabilityDecision {
  nextState: "ok" | "alerting";
  nextConsecutiveFailures: number;
  setLastAlertAt: boolean;
  setLastRecoveryAt: boolean;
  sendDownAlert: boolean;
  sendRecoveryAlert: boolean;
}

export function decideAvailabilityTransitions(input: AvailabilityInput): AvailabilityDecision {
  const { currentState, failedTick, lastAlertAt, nowMs, cooldownMs } = input;
  const nextConsecutiveFailures = failedTick ? input.consecutiveFailures + 1 : 0;

  let nextState = currentState;
  let setLastAlertAt = false;
  let setLastRecoveryAt = false;
  let sendDownAlert = false;
  let sendRecoveryAlert = false;

  if (currentState === "ok") {
    // Entry to alerting after N=2 consecutive failed ticks.
    if (nextConsecutiveFailures >= 2) {
      nextState = "alerting";
      setLastAlertAt = true;
      sendDownAlert = true;
    }
  } else {
    // currently alerting
    if (failedTick) {
      // cooldown re-alert (6h)
      const elapsed = lastAlertAt ? nowMs - new Date(lastAlertAt).getTime() : Infinity;
      if (elapsed >= cooldownMs) {
        setLastAlertAt = true;
        sendDownAlert = true;
      }
    } else {
      // recovery
      nextState = "ok";
      setLastRecoveryAt = true;
      sendRecoveryAlert = true;
    }
  }

  return {
    nextState,
    nextConsecutiveFailures,
    setLastAlertAt,
    setLastRecoveryAt,
    sendDownAlert,
    sendRecoveryAlert,
  };
}

// ── low-balance state-machine decision (pure) ──
export interface BalanceInput {
  balanceLow: boolean | null; // null = no balance signal this tick
  lastBalanceState: "ok" | "low" | "unknown";
  lastBalanceAlertAt: string | null;
  nowMs: number;
  cooldownMs: number;
}
export interface BalanceDecision {
  nextBalanceState: "ok" | "low" | "unknown";
  setLastBalanceAlertAt: boolean;
  sendLowBalanceAlert: boolean;
}

export function decideBalanceTransition(input: BalanceInput): BalanceDecision {
  const { balanceLow, lastBalanceState, lastBalanceAlertAt, nowMs, cooldownMs } = input;
  if (balanceLow === null) {
    // no signal — preserve prior state, never alert
    return { nextBalanceState: lastBalanceState, setLastBalanceAlertAt: false, sendLowBalanceAlert: false };
  }
  if (balanceLow) {
    if (lastBalanceState !== "low") {
      // ok/unknown → low: one-shot alert
      return { nextBalanceState: "low", setLastBalanceAlertAt: true, sendLowBalanceAlert: true };
    }
    // already low: re-alert at most once per cooldown (24h)
    const elapsed = lastBalanceAlertAt ? nowMs - new Date(lastBalanceAlertAt).getTime() : Infinity;
    if (elapsed >= cooldownMs) {
      return { nextBalanceState: "low", setLastBalanceAlertAt: true, sendLowBalanceAlert: true };
    }
    return { nextBalanceState: "low", setLastBalanceAlertAt: false, sendLowBalanceAlert: false };
  }
  // recovered above threshold
  return { nextBalanceState: "ok", setLastBalanceAlertAt: false, sendLowBalanceAlert: false };
}

// ── ORCH-1201-R2: pure Class-A balance evaluation (testable, no Deno env) ──
// Processors ALWAYS return {balanceLow:null}. Otherwise driven by the balance
// `kind` + warn/crit. Direction encoded by kind, never guessed. `severity` is
// 'crit' when a crit threshold is breached (drives a red dot), else 'warn'.
export interface BalanceSignal {
  kind: string;
  warn: number | null;
  crit?: number | null;
  unit?: string;
}
export interface BalanceEval {
  balanceLow: boolean | null;
  balanceText: string | null;
  severity: "warn" | "crit" | null;
}
export function evaluateBalanceForSignal(
  serviceKey: string,
  detail: Record<string, unknown>,
  balance: BalanceSignal | null | undefined,
): BalanceEval {
  // Processors: NEVER a balance alert (incl. balance 0).
  if (serviceKey === "stripe" || serviceKey === "paystack") {
    return { balanceLow: null, balanceText: null, severity: null };
  }
  if (!balance || !balance.kind) return { balanceLow: null, balanceText: null, severity: null };
  const warn = typeof balance.warn === "number" ? balance.warn : null;
  const crit = typeof balance.crit === "number" ? balance.crit : null;

  switch (balance.kind) {
    case "twilio_balance": {
      // ORCH-1201: Twilio Balance.json returns `balance` as a STRING ("14.53455").
      // A `typeof === "number"`-only guard dropped it → false-healthy at $14.53.
      const v = toNum(detail.balance);
      if (v == null || warn == null) return { balanceLow: null, balanceText: null, severity: null };
      const low = v <= warn;
      const sev = low && crit != null && v <= crit ? "crit" : (low ? "warn" : null);
      return { balanceLow: low, balanceText: `$${v} ${detail.currency ?? "USD"} (warn ≤ $${warn})`, severity: sev };
    }
    case "bunny_usage_pct": {
      // META-ORCH-1270 (Phase 2) — Bunny storage/traffic usage %.
      // VECTOR-D ROOT-CAUSE FIX: a config-present-but-unreadable usage read
      // (probeBunny sets detail.probe_unreadable=true when the account API is
      // reachable-in-principle but returns non-numeric / errors) must FIRE a
      // DISTINCT warn — it may NOT fall through to {balanceLow:null} and silently
      // resolve to green (the exact way the Cloudinary alarm went blind). A
      // config-ABSENT probe carries neither used_percent nor probe_unreadable,
      // so it still returns {balanceLow:null} (grey, pre-cutover — no alert).
      if (detail.probe_unreadable === true) {
        return {
          balanceLow: true,
          balanceText: "usage read unavailable (probe_unreadable) — alarm is blind, investigate",
          severity: "warn",
        };
      }
      const used = toNum(detail.used_percent);
      if (used == null || warn == null) return { balanceLow: null, balanceText: null, severity: null };
      const isCrit = crit != null && used >= crit;
      const low = used >= warn;
      const sevTxt = isCrit ? `crit ≥ ${crit}%` : `warn ≥ ${warn}%`;
      return { balanceLow: low, balanceText: `${used.toFixed(2)}% used (${sevTxt})`, severity: isCrit ? "crit" : (low ? "warn" : null) };
    }
    case "exchangerate_quota": {
      const rem = toNum(detail.requests_remaining);
      if (rem == null || warn == null) return { balanceLow: null, balanceText: null, severity: null };
      const low = rem <= warn;
      const sev = low && crit != null && rem <= crit ? "crit" : (low ? "warn" : null);
      return { balanceLow: low, balanceText: `${rem} requests remaining (warn ≤ ${warn})`, severity: sev };
    }
    case "sentry_stats": {
      const ratio = toNum(detail.rate_limited_ratio);
      if (ratio == null || warn == null) return { balanceLow: null, balanceText: null, severity: null };
      const low = ratio >= warn;
      const sev = low && crit != null && ratio >= crit ? "crit" : (low ? "warn" : null);
      return { balanceLow: low, balanceText: `rate_limited/accepted ${ratio.toFixed(3)} (warn ≥ ${warn})`, severity: sev };
    }
    default:
      return { balanceLow: null, balanceText: null, severity: null };
  }
}

// Helper retained for the test surface: assemble a check row tuple shape.
export function buildCheckRows<T>(rows: T[]): T[] {
  return rows;
}

// ═══════════════════════════════════════════════════════════════════════════
// Issue #1537 — LAYER-C DELIVERY-LEDGER PROVIDER → TILE MAPPING.
// ═══════════════════════════════════════════════════════════════════════════
// EXTRACTED from index.ts, where it sat inline inside the request handler. That
// file calls `serve()` unguarded at module scope, so nothing in it could be
// imported by a test — the mapping was structurally untestable, which is why the
// bug below shipped unnoticed. It lives here now so it can be executed by a test.
//
// WHAT WAS BROKEN: the ladder had `onesignal` / `resend` / `twilio` arms and a
// bare `: []` fallback. #1537 made the delivery ledger record `termii` for
// Nigerian SMS instead of the previously hardcoded `twilio` — and `termii` fell
// straight through to `[]`, so the `for (const tile of tiles)` loop iterated
// ZERO times and every Nigerian row was discarded from the health tally.
//
// The regression that created: BEFORE #1537 those rows were mislabelled `twilio`
// and were still COUNTED (under the wrong tile). AFTER #1537 they are labelled
// honestly and counted NOWHERE. Nigerian SMS health went from wrong-but-visible
// to invisible, at exactly the moment Nigeria switches on.
//
// THE SHAPE OF THE BUG IS THE POINT. A silent `: []` default is the same
// unfalsifiable-default family as #1529's `?? "US"` and #1537's own hardcoded
// provider: a value nobody mapped disappears instead of raising. So this
// function does NOT return an empty array for an unrecognised provider — it
// returns `null`, a distinguishable "nobody mapped this" that the caller is
// obliged to handle, and `tallyDeliveryRows` collects those provider names so
// the handler can log them LOUDLY. A new provider must surface, never vanish.

/** A row as selected by the Layer-C read: `select("provider,status")`. */
export interface DeliveryLedgerRow {
  provider: string | null;
  status: string;
}

export interface DeliveryTallyEntry {
  /**
   * ATTEMPTS THAT REACHED A PROVIDER. #1537 P2-4: this deliberately EXCLUDES
   * `skipped` and `suppressed`, because neither performed any provider I/O —
   * a kill-switch skip returns before the HTTP call and a `can_send` denial
   * never gets that far. Counting a non-attempt here made a deliberately dark
   * market read as `healthy` (see DELIVERY_NON_ATTEMPT_STATUSES).
   */
  total: number;
  /** Of `total`: attempts the provider reported as failed/undelivered. */
  failure: number;
  /**
   * Rows that never reached a provider. Kept — NOT discarded — so a dark market
   * is reported as "nothing attempted", not as an absence of data. Discarding
   * them would recreate the invisibility P1-1 fixed, one layer up.
   */
  skipped: number;
}

export interface DeliveryTallyResult {
  /** tile service_key → counts. */
  tally: Map<string, DeliveryTallyEntry>;
  /**
   * Providers seen in the ledger that no arm maps, DISTINCT and sorted. Non-empty
   * means the ledger is carrying traffic this probe cannot see — the caller MUST
   * surface it. This is the loud replacement for the old silent `: []`.
   */
  unmappedProviders: string[];
  /** Rows whose provider was null/blank — already skipped before #1537. */
  nullProviderRows: number;
}

/**
 * The ONE provider → health-tile mapping.
 *
 * Every value here MUST exist as an `api_health_services.service_key`, because
 * `api_health_checks.service_key` is FK-constrained to that table and the probe
 * inserts its rows in ONE batch — an unregistered key would fail the entire
 * tick's insert, not just its own row. `termii` is registered by migration
 * 20270212001538.
 */
export const DELIVERY_PROVIDER_TILES: Record<string, readonly string[]> = {
  // No per-app split in deliveries → attribute to consumer (pre-existing limitation).
  onesignal: ["onesignal_consumer"],
  resend: ["resend"],
  twilio: ["twilio"],
  // #1537 — Nigerian SMS. Its OWN tile, deliberately not folded into `twilio`:
  // merging them would recreate exactly the mislabelling #1537 removed, and a
  // Termii outage would then read as a Twilio outage.
  termii: ["termii"],
};

/** Delivery statuses that count as a failure for the tile's failure rate. */
export const DELIVERY_FAIL_STATUSES: ReadonlySet<string> = new Set([
  "failed",
  "undelivered",
]);

// ═══════════════════════════════════════════════════════════════════════════
// #1537 P2-4 — A SKIP IS NOT EVIDENCE OF PROVIDER HEALTH IN EITHER DIRECTION.
// ═══════════════════════════════════════════════════════════════════════════
// These statuses mean NO PROVIDER I/O HAPPENED:
//   • `skipped`    — the per-market kill switch returned before the HTTP call
//                    (`provider_kill_switch_off`), or there was no usable
//                    contact for the channel (`no_contact`).
//   • `suppressed` — the `can_send` policy chokepoint denied the send.
//
// They used to increment a tile's `total` while never incrementing `failure`,
// so they were arithmetically indistinguishable from successful deliveries.
// Applying the handler's own thresholds (total<5 ⇒ unknown, failRate>0.5 ⇒
// down, ≥0.25 ⇒ degraded, else healthy), six kill-switch skips — which is
// EXACTLY what a dark Nigeria produces — made the termii tile report HEALTHY
// while not one message had been delivered.
//
// That is a POSITIVE FALSE CLAIM, and it is worse than the invisibility P1-1
// fixed: invisibility prompts the question "why is there no data?", whereas
// "healthy" stops anyone asking. It is also a Constitution rule 9 violation
// (no fabricated data, no lying states) and the same swallow-the-value shape as
// #1529's `?? "US"`, #1537's hardcoded provider, and the `: []` tile fallback.
//
// Excluding them needs NO new health state and NO threshold change: a tile with
// only skips lands on `total === 0`, which the handler's existing
// `total < 5 ⇒ "unknown"` branch already reports honestly. `unknown` is the
// truthful answer — nothing was attempted, so nothing is known.
export const DELIVERY_NON_ATTEMPT_STATUSES: ReadonlySet<string> = new Set([
  "skipped",
  "suppressed",
  // #2218 — `deferred` is the third no-provider-io outcome: the Nigerian
  // `generic` operator embargo returns before any HTTP, exactly like the kill
  // switch does. Counting it as an attempt would recreate this function's
  // founding bug one status later — a Nigerian night of held messages would
  // tally as six clean successes and paint the termii tile HEALTHY while not
  // one text had reached a network.
  "deferred",
]);

/**
 * Tiles for a ledger provider, or `null` when NOTHING maps it.
 *
 * `null` rather than `[]` is deliberate and load-bearing: `[]` is silently
 * indistinguishable from "mapped to nothing on purpose", and iterating it drops
 * the row without a trace. `null` forces the caller to decide, which is what
 * makes the omission surfaceable.
 */
export function deliveryProviderTiles(
  provider: string,
): readonly string[] | null {
  return Object.hasOwn(DELIVERY_PROVIDER_TILES, provider)
    ? DELIVERY_PROVIDER_TILES[provider]
    : null;
}

/**
 * Fold Layer-C ledger rows into per-tile totals, reporting anything unmapped.
 *
 * Pure: no clock, no env, no I/O. The handler keeps ownership of the status
 * thresholds and the DB write.
 */
export function tallyDeliveryRows(
  rows: readonly DeliveryLedgerRow[],
): DeliveryTallyResult {
  const tally = new Map<string, DeliveryTallyEntry>();
  const unmapped = new Set<string>();
  let nullProviderRows = 0;

  for (const row of rows) {
    const provider = row.provider?.trim();
    if (!provider) {
      // Pre-#1537 behaviour, preserved: an inapp row carries no provider. This
      // is a legitimate absence, not an unmapped provider, so it is counted
      // separately and never reported as a gap.
      nullProviderRows += 1;
      continue;
    }
    const tiles = deliveryProviderTiles(provider);
    if (tiles === null) {
      unmapped.add(provider);
      continue;
    }
    for (const tile of tiles) {
      const entry = tally.get(tile) ?? { total: 0, failure: 0, skipped: 0 };
      // #1537 P2-4 — a non-attempt is recorded, but NOT as an attempt. The tile
      // is still created, so "6 requested, 0 attempted" stays reportable rather
      // than the market vanishing from the probe entirely.
      if (DELIVERY_NON_ATTEMPT_STATUSES.has(row.status)) {
        entry.skipped += 1;
      } else {
        entry.total += 1;
        if (DELIVERY_FAIL_STATUSES.has(row.status)) entry.failure += 1;
      }
      tally.set(tile, entry);
    }
  }

  return {
    tally,
    unmappedProviders: [...unmapped].sort(),
    nullProviderRows,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Issue #1620 — verdict for a probe whose `ok` is derived from the RESPONSE BODY.
//
// THE BUG THIS EXISTS TO KILL: five probes computed `ok` correctly from the body
// and then threw it away:
//
//   status: ok ? "healthy" : httpToStatus(res.status)   // httpToStatus(200) === "healthy"
//
// Providers routinely answer HTTP 200 with the failure INSIDE the body — Google
// Places `{status:"REQUEST_DENIED"}`, Paystack `{status:false}` (its ONLY
// account-restriction signal). The 2xx fallback converted every one of those to
// green: `google_places` logged 500 consecutive `status='healthy'` rows each
// carrying `detail->>'google_status'='REQUEST_DENIED'` (2026-06-22 → 2026-08-05).
// The monitor was structurally incapable of reporting failure.
//
// RULE: once `ok` is false, the transport status may only choose HOW BAD, never
// whether it failed. `healthy` is unreachable when `ok` is false — that is the
// whole invariant, and the reason this is a named function rather than an inline
// ternary that the next edit can quietly reintroduce.
//
// Mirrors the shape already used correctly by probeStripe / probeBunny.
// Constitution rule 3 (no silent failures) + rule 9 (no fabricated health).
export function bodyVerdict(ok: boolean, httpStatus: number | null | undefined): HealthStatus {
  if (ok) return "healthy";
  // Retryable/transient transport → degraded; anything else (incl. a 2xx that
  // carried a body-level error) → down. NEVER "healthy".
  if (httpStatus === 429 || (typeof httpStatus === "number" && httpStatus >= 500)) {
    return "degraded";
  }
  return "down";
}

// ═══════════════════════════════════════════════════════════════════════════
// #4334 — Google probe verdicts (pure). Each one is a BODY verdict.
// ═══════════════════════════════════════════════════════════════════════════

/** Google's own sample place id (Googleplex), from the Place Details docs. */
export const GOOGLE_PROBE_PLACE_ID = "ChIJj61dQgK6j4AR4GeTYWZsKWw";

export const GOOGLE_PROBE_URLS = {
  autocomplete: "https://places.googleapis.com/v1/places:autocomplete",
  placeDetails: `https://places.googleapis.com/v1/places/${GOOGLE_PROBE_PLACE_ID}?languageCode=en`,
  geocoding: "https://maps.googleapis.com/maps/api/geocode/json?address=Lagos&language=en",
  staticMap: "https://maps.googleapis.com/maps/api/staticmap?center=6.45,3.39&zoom=10&size=1x1",
} as const;

/** Places (New) error bodies carry `{ error: { status } }`. */
export function googleErrorStatusOf(body: unknown): string | null {
  const status = (body as { error?: { status?: unknown } } | null)?.error?.status;
  return typeof status === "string" ? status : null;
}

/**
 * #4334 F-6 — the provider code a failed Google probe reports in its detail:
 * a rejected key is provider_denied whether Google says 401/403, 400
 * API_KEY_INVALID (Places New) or 200 REQUEST_DENIED (Geocoding).
 */
export function googleProbeErrorCode(httpStatus: number, body: unknown): string | null {
  if (httpStatus === 401 || httpStatus === 403) return "provider_denied";
  if (httpStatus === 400 && isApiKeyRejection(body)) return "provider_denied";
  if (httpStatus === 429) return "provider_quota";
  const geocodingStatus = (body as { status?: unknown } | null)?.status;
  if (httpStatus === 200 && geocodingStatus === "REQUEST_DENIED") return "provider_denied";
  if (httpStatus === 200 && (geocodingStatus === "OVER_QUERY_LIMIT" || geocodingStatus === "OVER_DAILY_LIMIT")) {
    return "provider_quota";
  }
  if (httpStatus === 400) return "provider_invalid_request";
  if (httpStatus >= 500) return "provider_unavailable";
  return null;
}

export function googleAutocompleteProbeOk(httpStatus: number, body: unknown): boolean {
  const suggestions = (body as { suggestions?: unknown } | null)?.suggestions;
  return httpStatus === 200 && Array.isArray(suggestions) && suggestions.length > 0;
}

export function googlePlaceDetailsProbeOk(httpStatus: number, body: unknown): boolean {
  const loc = (body as { location?: { latitude?: unknown; longitude?: unknown } } | null)
    ?.location;
  return httpStatus === 200 &&
    typeof loc?.latitude === "number" && Number.isFinite(loc.latitude) &&
    typeof loc?.longitude === "number" && Number.isFinite(loc.longitude);
}

export function googleGeocodingProbeOk(httpStatus: number, body: unknown): boolean {
  return httpStatus === 200 && (body as { status?: unknown } | null)?.status === "OK";
}

export function googleStaticProbeOk(httpStatus: number, contentType: string | null): boolean {
  return httpStatus === 200 &&
    typeof contentType === "string" && contentType.toLowerCase().startsWith("image/");
}

// ═══════════════════════════════════════════════════════════════════════════
// Issue #1647 — pg_cron JOB HEALTH.
// ═══════════════════════════════════════════════════════════════════════════
// `refresh_admin_place_pool_mv` failed 4,320 of 4,320 runs over 66 days and
// NOTHING told anyone. The timeout was the bug; the silence was the defect. This
// is the evaluator that turns the DB's own run history into a tile status, so the
// alert state machine already running in this function emails ops after two
// consecutive failed hourly ticks instead of never.
//
// It lives HERE, not inline in index.ts, for the reason #1537 documents above:
// index.ts calls serve() unguarded at module scope, so nothing in it can be
// imported by a test. A watchdog that cannot itself be tested is the same shape
// as the thing it is watching for.

export interface CronJobHealthRow {
  jobid: number;
  jobname: string;
  schedule: string;
  runs: number;
  successes: number;
  failures: number;
  consecutive_failures: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_error: string | null;
  hours_since_success: number | null;
}

export interface CronHealthThresholds {
  /** consecutive trailing failures at which a job is DOWN. */
  downStreak: number;
  /** consecutive trailing failures at which a job is DEGRADED. */
  degradedStreak: number;
}

export const CRON_HEALTH_DEFAULTS: CronHealthThresholds = {
  downStreak: 3,
  degradedStreak: 1,
};

/**
 * Reduce the per-job rows to ONE tile status.
 *
 * `unknown` when there is nothing to judge — an empty read is never reported as
 * healthy (constitutional rule 9: no fabricated health). That distinction is the
 * whole point: a probe that reports green when it learned nothing is how a dead
 * job stays invisible.
 */
export function evaluateCronJobHealth(
  rows: CronJobHealthRow[] | null | undefined,
  thresholds: CronHealthThresholds = CRON_HEALTH_DEFAULTS,
): { status: HealthStatus; detail: Record<string, unknown> } {
  if (rows == null) {
    return {
      status: "unknown",
      detail: { error: "cron health could not be read", jobs: null },
    };
  }
  if (rows.length === 0) {
    return {
      status: "unknown",
      detail: { error: "no active pg_cron jobs reported", jobs: 0 },
    };
  }

  const failing = rows
    .filter((r) => (r.consecutive_failures ?? 0) >= thresholds.downStreak)
    .sort((a, b) => (b.consecutive_failures ?? 0) - (a.consecutive_failures ?? 0));
  const wobbling = rows.filter(
    (r) =>
      (r.consecutive_failures ?? 0) >= thresholds.degradedStreak &&
      (r.consecutive_failures ?? 0) < thresholds.downStreak,
  );

  const describe = (r: CronJobHealthRow) => ({
    job: r.jobname,
    jobid: r.jobid,
    schedule: r.schedule,
    consecutive_failures: r.consecutive_failures,
    runs: r.runs,
    failures: r.failures,
    // The number that would have made #1647 obvious on sight.
    last_success_at: r.last_success_at,
    hours_since_success: r.hours_since_success,
    last_error: r.last_error,
  });

  const detail: Record<string, unknown> = {
    jobs: rows.length,
    failing: failing.map(describe),
    degraded: wobbling.map(describe),
  };

  if (failing.length > 0) {
    const worst = failing[0];
    const named = failing.map((r) => r.jobname).join(", ");
    detail.summary = failing.length === 1
      ? `${worst.jobname} has failed its last ${worst.consecutive_failures} runs` +
        (worst.hours_since_success == null
          ? " and has never succeeded"
          : ` — last success ${Math.round(worst.hours_since_success / 24)} day(s) ago`)
      : `${failing.length} scheduled jobs failing (${named}); worst: ${worst.jobname} (${worst.consecutive_failures} consecutive)`;
    return { status: "down", detail };
  }
  if (wobbling.length > 0) {
    detail.summary = `${wobbling.length} scheduled job(s) failed their most recent run`;
    return { status: "degraded", detail };
  }
  detail.summary = `all ${rows.length} active scheduled jobs are succeeding`;
  return { status: "healthy", detail };
}

/**
 * #3660 Phase 5 — email subject/lead when the pg_cron tile is DOWN.
 * Names failing job(s); never implies the scheduler extension itself is dead.
 */
export function pgCronDownAlertCopy(
  detail: Record<string, unknown>,
): { subject: string; lead: string } {
  const summary = typeof detail.summary === "string" ? detail.summary : "";
  const failingJobs = Array.isArray(detail.failing)
    ? (detail.failing as Array<{ job?: unknown }>)
      .map((f) => (typeof f.job === "string" ? f.job : null))
      .filter((j): j is string => j !== null)
    : [];
  // Subject: bound length (alert clients truncate). Full names stay in lead/summary.
  const SUBJECT_JOB_CAP = 2;
  const SUBJECT_CHAR_CAP = 96;
  let jobLabel: string;
  if (failingJobs.length > 0) {
    const shown = failingJobs.slice(0, SUBJECT_JOB_CAP);
    const more = failingJobs.length - shown.length;
    jobLabel = shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
  } else {
    jobLabel = summary.length > 0 ? summary : "unknown job";
  }
  if (jobLabel.length > SUBJECT_CHAR_CAP) {
    jobLabel = `${jobLabel.slice(0, SUBJECT_CHAR_CAP - 1)}…`;
  }
  const fullList = failingJobs.length > 0
    ? failingJobs.join(", ")
    : jobLabel;
  return {
    subject: `⚠️ [API HEALTH] Scheduled job failing: ${jobLabel}`,
    lead: summary.length > 0
      ? summary
      : `Scheduled job(s) failing: ${fullList}`,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Issue #4943 B1 — what each scheduled job's HTTP call actually got back, and
// whether the live job list still matches the registry.
// ═══════════════════════════════════════════════════════════════════════════
// cron.job_run_details says "succeeded" once net.http_post has QUEUED a request.
// notify-calendar-reminder-hourly got HTTP 400 on every run from March to
// December 2026 and every run read green. These evaluators read
// issue_4943_cron_response_health() and issue_4943_cron_registry_drift(), and
// their verdict joins the pg_cron tile, so the existing alert rail (two
// consecutive bad ticks -> ops email, 6 h cooldown) covers them too.

export interface CronResponseHealthRow {
  jobname: string;
  source: string; // 'cron' | 'other'
  target: string;
  requests: number;
  responded: number;
  bad: number;
  consecutive_bad: number;
  last_status: number | null;
  last_error: string | null;
  last_at: string | null;
}

export interface CronRegistryDriftRow {
  jobname: string;
  problem: string; // unregistered | missing | schedule_mismatch | active_mismatch
  live_schedule: string | null;
  registry_schedule: string | null;
  live_active: boolean | null;
  registry_active: boolean | null;
}

/** Bad responses in a row (per job and target) at which a job is DOWN. */
export const CRON_RESPONSE_DOWN_STREAK = 2;
/** A job whose calls got NO response at all is DOWN once its latest call is this old (pg_net worker stalled). */
export const CRON_NO_RESPONSE_MINUTES = 15;

type Verdict = { status: HealthStatus; detail: Record<string, unknown> };

/**
 * One verdict from the response-health and registry-drift reads.
 * A read that failed (`error` set, or rows null) is DOWN, never healthy: the
 * whole point is that "we could not tell" must not look like "all fine".
 * No tracked cron requests at all is also DOWN: production runs dozens of HTTP
 * jobs an hour, so an empty window means tracking itself broke.
 */
export function evaluateCronResponseHealth(
  responses: CronResponseHealthRow[] | null | undefined,
  responseError: string | null,
  drift: CronRegistryDriftRow[] | null | undefined,
  driftError: string | null,
  now: Date = new Date(),
): Verdict {
  const problems: string[] = [];
  const failing: Array<Record<string, unknown>> = [];
  const degraded: Array<Record<string, unknown>> = [];
  let status: HealthStatus = "healthy";

  if (responseError !== null || responses == null) {
    status = "down";
    problems.push(`cron response health could not be read${responseError ? `: ${responseError}` : ""}`);
  } else {
    const cronRows = responses.filter((r) => r.source === "cron");
    if (cronRows.length === 0) {
      status = "down";
      problems.push("no cron HTTP requests were recorded in the window; response tracking is not working");
    }
    for (const r of cronRows) {
      const streak = Number(r.consecutive_bad ?? 0);
      const row = {
        job: r.jobname,
        target: r.target,
        consecutive_bad_responses: streak,
        bad: r.bad,
        responded: r.responded,
        last_status: r.last_status,
        last_error: r.last_error,
      };
      const lastAtMs = r.last_at ? Date.parse(r.last_at) : NaN;
      const silentFor = Number.isFinite(lastAtMs) ? (now.getTime() - lastAtMs) / 60000 : Infinity;
      if (Number(r.requests ?? 0) > 0 && Number(r.responded ?? 0) === 0 && silentFor >= CRON_NO_RESPONSE_MINUTES) {
        // Calls went out and nothing came back: the pg_net worker is stalled or dead.
        failing.push({ ...row, no_response: true, requests: r.requests });
      } else if (streak >= CRON_RESPONSE_DOWN_STREAK) failing.push(row);
      else if (streak >= 1) degraded.push(row);
    }
    if (failing.length > 0) {
      status = "down";
      const silent = failing.filter((f) => f.no_response === true);
      problems.push(
        silent.length === failing.length && silent.length > 0
          ? `${silent.length} scheduled job(s) sent HTTP calls that got no response at all (${silent.map((f) => f.job).join(", ")}); the pg_net worker may be stalled`
          : failing.length === 1
          ? `${failing[0].job} got ${failing[0].consecutive_bad_responses} bad responses in a row (last HTTP ${failing[0].last_status ?? "none"})`
          : `${failing.length} scheduled jobs got bad or no responses (${failing.map((f) => f.job).join(", ")})`,
      );
    } else if (degraded.length > 0 && status === "healthy") {
      status = "degraded";
      problems.push(`${degraded.length} scheduled job(s) got a bad response on their last call`);
    }
  }

  const driftList = (drift ?? []).map((d) => ({
    job: d.jobname,
    problem: d.problem,
    live_schedule: d.live_schedule,
    registry_schedule: d.registry_schedule,
    live_active: d.live_active,
    registry_active: d.registry_active,
  }));
  if (driftError !== null || drift == null) {
    status = "down";
    problems.push(`cron registry drift could not be read${driftError ? `: ${driftError}` : ""}`);
  } else if (driftList.length > 0) {
    status = "down";
    problems.push(
      `${driftList.length} scheduled job(s) differ from the registry (${driftList.map((d) => `${d.job}: ${d.problem}`).join(", ")})`,
    );
    for (const d of driftList) failing.push({ job: d.job, problem: d.problem });
  }

  return {
    status,
    detail: {
      response_failing: failing,
      response_degraded: degraded,
      registry_drift: driftList,
      summary: problems.length > 0 ? problems.join("; ") : "every scheduled HTTP job got good responses and the registry matches",
    },
  };
}

const STATUS_RANK: Record<HealthStatus, number> = { healthy: 0, unknown: 1, degraded: 2, down: 3 };

/**
 * Fold the #4943 response/registry verdict into the #1647 run-status verdict
 * for the single pg_cron tile. Worst status wins; the jobs named by both end up
 * in `failing`, so pgCronDownAlertCopy names them in the alert subject.
 */
export function combineCronVerdicts(base: Verdict, extra: Verdict): Verdict {
  const status = STATUS_RANK[extra.status] > STATUS_RANK[base.status] ? extra.status : base.status;
  const baseFailing = Array.isArray(base.detail.failing) ? base.detail.failing as unknown[] : [];
  const extraFailing = Array.isArray(extra.detail.response_failing) ? extra.detail.response_failing as unknown[] : [];
  const summaries = [base.detail.summary, extra.status !== "healthy" ? extra.detail.summary : null]
    .filter((s): s is string => typeof s === "string" && s.length > 0 && !(status !== "healthy" && /^all \d+ active scheduled jobs are succeeding$/.test(s)));
  return {
    status,
    detail: {
      ...base.detail,
      failing: [...baseFailing, ...extraFailing],
      responses: extra.detail,
      summary: summaries.join("; "),
    },
  };
}

// ── issue #4276 S4 — what Serper said when a health check failed (pure) ──
export function serperErrorDetail(
  status: number,
  body: string,
): { error_body: string; http_status: number; not_enough_credits: boolean } {
  return {
    error_body: body.slice(0, 500),
    http_status: status,
    not_enough_credits: /not enough credits/i.test(body),
  };
}

// ── issue #4276 M3 — the materialized view refresh against its 10-minute cron (pure) ──
// Half the interval is the warning: it gives time to act before refreshes overlap.
export const MV_REFRESH_WARN_FRACTION = 0.5;

export function mvRefreshNearLimit(
  health: { max_seconds?: number | null; interval_seconds?: number | null } | null,
): boolean {
  if (typeof health?.max_seconds !== "number" || typeof health?.interval_seconds !== "number") {
    return false;
  }
  return health.max_seconds >= health.interval_seconds * MV_REFRESH_WARN_FRACTION;
}

// ── #4599 (W1 rework P2-1, W2): Ari's cut-off model attempts are not outages ──
// agent-chat records every Ari model attempt it cut off itself (Gemini,
// Ergo, OpenAI or Claude: its time share ran out, "timeout"; the job's budget
// ran out, "deadline"; the host pressed Stop, "aborted") as ok=false with the
// marker ARI_CUTOFF_HEALTH_MARKER in error_text (_shared/ariModelDeadline.ts).
// Those rows say Ari stopped waiting, not that the provider failed, so they
// never count toward the generic fail rate. Rows without the marker (the
// growth tools' own Gemini timeouts, HTTP errors, 5xx, depletion) keep
// counting exactly as before, and every row still reaches
// matchClassBDepletion unchanged.
export const ARI_CUTOFF_HEALTH_MARKER = "ari_cutoff";
export const ARI_CUT_OFF_CODES: ReadonlySet<string> = new Set([
  "timeout",
  "deadline",
  "aborted",
]);

export interface PassiveObservation {
  service_key: string;
  ok: boolean;
  http_status: number | null;
  error_code: string | null;
  error_text?: string | null;
}

export function isAriCutOffObservation(row: PassiveObservation): boolean {
  return !row.ok && ARI_CUT_OFF_CODES.has(row.error_code ?? "") &&
    (row.error_text ?? "").split(/\s+/).includes(ARI_CUTOFF_HEALTH_MARKER);
}

/** Success/failure tallies per service for the generic passive fail rate. */
export function tallyPassiveObservations(
  rows: readonly PassiveObservation[],
): Map<string, { total: number; failure: number }> {
  const tally = new Map<string, { total: number; failure: number }>();
  for (const row of rows) {
    if (isAriCutOffObservation(row)) continue;
    const t = tally.get(row.service_key) ?? { total: 0, failure: 0 };
    t.total += 1;
    if (!row.ok) t.failure += 1;
    tally.set(row.service_key, t);
  }
  return tally;
}

/** The generic passive status: under 5 rows unknown, over 50% failed down. */
export function passiveFailRateStatus(
  t: { total: number; failure: number },
): HealthStatus {
  const failRate = t.total > 0 ? t.failure / t.total : 0;
  if (t.total < 5) return "unknown";
  if (failRate > 0.5) return "down";
  if (failRate >= 0.25) return "degraded";
  return "healthy";
}
