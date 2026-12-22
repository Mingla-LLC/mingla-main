// Issue #4962 — Email health in Mingla Admin: every word and rule the page uses, in one pure module
// (no React, no Supabase) so a plain node test runs it. The server decides everything; this file only
// words it, orders it and checks that a reason is long enough before a button lights up.
//
//   status chips: Healthy / Warned / Held / Probation (a dashed "Would warn / hold" chip is what the
//   rules WOULD do while a mode is in Shadow; the host sees nothing yet)
//   reasons: lift hold, place hold, let one campaign go, move a sending address by hand = 20+ characters;
//   a setting change, lifting one suppression, promoting shadow suppressions = 10+ characters.

export const REASON_MIN = Object.freeze({
  liftHold: 20,
  placeHold: 20,
  exemptCampaign: 20,
  moveTier: 20,
  setting: 10,
  liftSuppression: 10,
  promoteSuppressions: 10,
});

/** Characters counted the way the server counts them (btrim). */
export function reasonLength(text) {
  return typeof text === "string" ? text.trim().length : 0;
}

export function reasonOk(kind, text) {
  const min = REASON_MIN[kind];
  return typeof min === "number" && reasonLength(text) >= min;
}

/** "0 of 20 characters minimum" / "20 of 20 characters minimum". */
export function reasonCounter(kind, text) {
  const min = REASON_MIN[kind] ?? 0;
  return `${Math.min(reasonLength(text), 999)} of ${min} characters minimum`;
}

// ── Modes (Off, Shadow, On) ───────────────────────────────────────────────────

export const MODE_SETTINGS = Object.freeze([
  Object.freeze({
    key: "pacing_mode",
    title: "Pacing",
    hint: "Big sends wait for room per mailbox company and per brand.",
    modes: Object.freeze(["off", "shadow", "on"]),
  }),
  Object.freeze({
    key: "engagement_order_mode",
    title: "Engaged guests first",
    hint: "Inside a paced send, recent buyers, RSVPs and clickers go first. Opens are never used.",
    modes: Object.freeze(["off", "shadow", "on"]),
  }),
  Object.freeze({
    key: "reputation_mode",
    title: "Health holds",
    hint: "Warn only shows hosts the warning but never pauses them.",
    modes: Object.freeze(["off", "shadow", "warn_only", "on"]),
  }),
  Object.freeze({
    key: "suppression_mode",
    title: "List cleaning",
    hint: "Hard bounces and spam reports blocked Mingla-wide; 3 soft bounces pause an address for 30 days.",
    modes: Object.freeze(["off", "shadow", "on"]),
  }),
  Object.freeze({
    key: "sending_tiers_mode",
    title: "Sending addresses for hosts",
    hint: "New and probation brands send from updates., everyone else from campaigns.",
    modes: Object.freeze(["off", "shadow", "on"]),
  }),
  Object.freeze({
    key: "news_domain_mode",
    title: "Mingla's own campaigns on news.",
    hint: "Admin campaigns send from news.usemingla.com instead of campaigns.usemingla.com.",
    modes: Object.freeze(["off", "on"]),
  }),
]);

const MODE_LABEL = Object.freeze({ off: "Off", shadow: "Shadow", warn_only: "Warn only", on: "On" });
export const modeLabel = (mode) => MODE_LABEL[mode] || "Off";

/** The mode a setting holds now, from the list RPC's rows ({key, value}) or the config object. */
export function currentMode(settings, key) {
  const rows = Array.isArray(settings) ? settings : [];
  const hit = rows.find((row) => row && row.key === key);
  const value = hit ? hit.value : undefined;
  return typeof value === "string" ? value : "off";
}

/** The audit line for a setting change. */
export function settingChangeLine(entry) {
  if (!entry) return "";
  const from = typeof entry.old_value === "string" ? modeLabel(entry.old_value) : JSON.stringify(entry.old_value);
  const to = typeof entry.new_value === "string" ? modeLabel(entry.new_value) : JSON.stringify(entry.new_value);
  return `${entry.key}: ${from} → ${to}`;
}

// ── Status chips ──────────────────────────────────────────────────────────────

const STATE_LABEL = Object.freeze({ healthy: "Healthy", warned: "Warned", held: "Held", probation: "Probation" });

/**
 * The chip for one brand row. Worst real state wins; probation shows while the lifted brand is still
 * inside it. `would` is what the rules would do in Shadow (a dashed chip), never shown as the real state.
 */
export function brandStatus(row, nowMs = Date.now()) {
  const state = row && row.state;
  const probationUntil = row && row.probation_until ? new Date(row.probation_until).getTime() : null;
  const onProbation = probationUntil !== null && !Number.isNaN(probationUntil) && probationUntil > nowMs;
  let id = "healthy";
  if (state === "held") id = "held";
  else if (state === "warning") id = "warned";
  else if (onProbation) id = "probation";
  const shadow = row && row.shadow_state;
  const would = id === "healthy" && (shadow === "warning" || shadow === "held")
    ? (shadow === "held" ? "Would hold" : "Would warn")
    : null;
  const daysLeft = onProbation ? Math.max(1, Math.ceil((probationUntil - nowMs) / 86400000)) : null;
  return {
    id,
    label: STATE_LABEL[id],
    // Badge variants in components/ui/Badge.jsx: live = green, stop = amber, error = red, sched = blue.
    variant: id === "held" ? "error" : id === "warned" ? "stop" : id === "probation" ? "sched" : "live",
    would,
    daysLeft,
    triggerMetric: row && row.trigger_metric ? row.trigger_metric : null,
  };
}

/** Held first, then warned, then the rest, each by its worst rate (the server already orders; this keeps a re-sort stable). */
export function sortBrands(rows) {
  const rank = (row) => (row.state === "held" ? 0 : row.state === "warning" ? 1 : 2);
  const worst = (row) => Math.max(Number(row.unsubscribe_rate) || 0, Number(row.bounce_rate) || 0, Number(row.fatigue_rate) || 0);
  return [...(Array.isArray(rows) ? rows : [])].sort((a, b) => rank(a) - rank(b) || worst(b) - worst(a));
}

const METRIC_WORDS = Object.freeze({
  unsubscribe: "unsubscribes",
  bounce: "bounces",
  complaint: "spam reports",
  fatigue: "list fatigue",
  manual: "a staff hold",
});
export const metricWords = (metric) => METRIC_WORDS[metric] || "its rates";

// ── Rates ─────────────────────────────────────────────────────────────────────

/** A rate (0.013) as "1.3%". Under its minimum evidence the server sends no rate: shown "—". */
export function pct(rate, digits = 1) {
  if (rate === null || rate === undefined || rate === "" || Number.isNaN(Number(rate))) return "—";
  return `${(Number(rate) * 100).toFixed(digits)}%`;
}

/** "ok" | "near" | "over": against a warn line and a hold line (both fractions). */
export function rateTone(rate, warn, hold) {
  // null / undefined / "" are "no line", never 0.
  const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
  const value = num(rate);
  if (!Number.isFinite(value)) return "ok";
  if (Number.isFinite(num(hold)) && value >= num(hold)) return "over";
  if (Number.isFinite(num(warn)) && value >= num(warn)) return "near";
  return "ok";
}

/** The lines (warn / hold per metric) from the reputation_thresholds setting, or null per metric. */
export function thresholdLines(settings) {
  const rows = Array.isArray(settings) ? settings : [];
  const hit = rows.find((row) => row && row.key === "reputation_thresholds");
  const value = hit && hit.value && typeof hit.value === "object" ? hit.value : {};
  const line = (metric) => {
    const t = value[metric];
    return t && typeof t === "object" ? { warn: Number(t.warn), hold: Number(t.hold) } : { warn: null, hold: null };
  };
  return { bounce: line("bounce"), complaint: line("complaint"), unsubscribe: line("unsubscribe"), fatigue: line("fatigue") };
}

// ── #4972 probation, the let-go form and the audit list (brand detail) ───────

function settingNumber(settings, key) {
  const rows = Array.isArray(settings) ? settings : [];
  const hit = rows.find((row) => row && row.key === key);
  const n = hit ? Number(hit.value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The probation the server applies on a lift: its length (probation_days) and the brand's daily
 *  allowance while on it (pacing_brand_daily_floor), read from the settings, never typed here. */
export function probationTerms(settings) {
  return { days: settingNumber(settings, "probation_days"), dailyLimit: settingNumber(settings, "pacing_brand_daily_floor") };
}

export function probationLabel(terms) {
  return terms?.days ? `Probation for ${terms.days} ${terms.days === 1 ? "day" : "days"}` : "Probation";
}

export function probationDetail(terms) {
  const limit = terms?.dailyLimit
    ? `Daily limit stays at ${terms.dailyLimit.toLocaleString("en-US")}`
    : "Daily limit stays at the lowest setting";
  return `${limit} and guests with no recent interest are skipped. Untick only if you are sure.`;
}

/** The let-go form names the campaign it is for. */
export function exemptFormHelp(campaignName) {
  const name = typeof campaignName === "string" && campaignName.trim().length > 0 ? `"${campaignName.trim()}"` : "This campaign";
  return `${name} goes out while the brand stays held. Saved to the audit list.`;
}

/** One audit line. A let-go row says which campaign went (by the name the server recorded, or the
 *  campaign list's), never "held → held". */
export function auditEventText(e, campaignNames = {}) {
  const who = e.mode === "staff" ? "Staff" : e.mode === "shadow" ? "Shadow" : "Evaluator";
  const reason = e.reason ? ` · ${e.reason}` : "";
  const exemptId = e.metrics && typeof e.metrics === "object" ? e.metrics.exempt_campaign_id : null;
  if (exemptId) {
    const name = e.metrics.exempt_campaign_name || campaignNames[exemptId] || null;
    return `${who}: let ${name ? `"${name}"` : "one campaign"} go while the brand stays held${reason}`;
  }
  return `${who}: ${e.from_state} → ${e.to_state}${e.metric ? ` (${metricWords(e.metric)})` : ""}${reason}`;
}

// ── 7-day trend (brand detail) ───────────────────────────────────────────────

export const TREND_METRICS = Object.freeze([
  { id: "unsubscribe", label: "Unsubscribe", key: "unsubscribe_rate", digits: 1 },
  { id: "fatigue", label: "Fatigue", key: "fatigue_rate", digits: 1 },
  { id: "bounce", label: "Bounce", key: "bounce_rate", digits: 1 },
  { id: "complaint", label: "Spam", key: "complaint_rate", digits: 2 },
]);

/** The metric the chart opens on: the one that tripped the brand, else unsubscribe. */
export function trendMetricFor(triggerMetric) {
  return TREND_METRICS.some((m) => m.id === triggerMetric) ? triggerMetric : "unsubscribe";
}

/** [{day, rate, sent}] oldest first from the server's trend; a day with no sends has rate null. */
export function trendPoints(trend, metricId) {
  const metric = TREND_METRICS.find((m) => m.id === metricId) || TREND_METRICS[0];
  return (Array.isArray(trend) ? trend : []).map((d) => {
    const sent = Number(d && d.sent) || 0;
    const rate = Number(d && d[metric.key]);
    return { day: String((d && d.day) || ""), sent, rate: sent > 0 && Number.isFinite(rate) ? rate : null };
  });
}

/** "Dec 16" from "2026-12-16" (UTC day, no time zone shift). */
export function trendDayLabel(day) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms)) return day;
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** The chart's text label: which day the rate first crossed the warn and the hold line. */
export function trendSummary(points, line, label) {
  const first = (limit) => {
    if (limit === null || limit === undefined || !Number.isFinite(Number(limit))) return null;
    const hit = points.find((p) => p.rate !== null && p.rate >= Number(limit));
    return hit ? trendDayLabel(hit.day) : null;
  };
  const warn = first(line && line.warn);
  const hold = first(line && line.hold);
  const head = `${label} rate over 7 days`;
  if (points.every((p) => p.rate === null)) return `${head}: no sends`;
  if (warn === null) return `${head}, under the warn line every day`;
  return hold === null
    ? `${head}, crossing the warn line on ${warn}`
    : `${head}, crossing the warn line on ${warn} and the hold line on ${hold}`;
}

// ── Sending addresses ─────────────────────────────────────────────────────────

export const ADDRESS_USED_FOR = Object.freeze({
  "campaigns.usemingla.com": "Established brands",
  "updates.usemingla.com": "New brands, probation",
  "news.usemingla.com": "Mingla Admin campaigns",
});

/** "3,120 of 4,800" for a domain row; news. is counted, never paced, so over its ramp it reads "never waits". */
export function addressRampLabel(row) {
  const sent = Number(row && row.sent_today) || 0;
  const allowance = Number(row && row.daily_allowance) || 0;
  const base = `${sent.toLocaleString()} of ${allowance.toLocaleString()}`;
  if (row && row.domain === "news.usemingla.com" && sent > allowance) return `${base} · never waits`;
  return base;
}

/** Sends-from reason words, staff only. Hosts never see a tier. */
const TIER_REASON = Object.freeze({
  new_brand: { label: "New brand", variant: "sched", why: "New brands start here. Moves to campaigns. once it meets the bar below." },
  established: { label: "Established", variant: "live", why: "Has a clean sending history, so it sends from campaigns." },
  grandfathered: { label: "Grandfathered", variant: "live", why: "Was already sending when sending addresses switched on, so it stays on campaigns." },
  probation: { label: "Probation", variant: "sched", why: "Back from a pause: sends from updates. for a while." },
  probation_extended: { label: "Probation extended", variant: "stop", why: "Probation was extended; it needs a fresh clean run before moving back." },
  staff: { label: "Moved by staff", variant: "error", why: "Staff set this by hand. The health check will not move this brand until you hand it back." },
});
export function tierReason(reason) {
  return TIER_REASON[reason] || { label: "—", variant: "default", why: "" };
}
export const tierAddress = (tier) => (tier === "updates" ? "updates.usemingla.com" : "campaigns.usemingla.com");
/** The button that moves the brand the other way. */
export const tierMoveLabel = (tier) => (tier === "updates" ? "Move to campaigns." : "Move to updates.");
export const tierMoveTarget = (tier) => (tier === "updates" ? "campaigns" : "updates");

/** The graduation bar rows ("Campaigns 2 of 3"). */
export function graduationRows(g) {
  if (!g || typeof g !== "object") return [];
  const n = (v) => (v === null || v === undefined ? "—" : Number(v).toLocaleString());
  return [
    { id: "campaigns", label: "Campaigns", value: `${n(g.campaigns)} of ${n(g.min_campaigns)}`, met: Number(g.campaigns) >= Number(g.min_campaigns) },
    { id: "days", label: "Days", value: `${n(g.days_since_first)} of ${n(g.min_days_since_first)}`, met: Number(g.days_since_first) >= Number(g.min_days_since_first) },
    { id: "delivered", label: "Delivered", value: `${n(g.delivered)} of ${n(g.min_delivered)}`, met: Number(g.delivered) >= Number(g.min_delivered) },
    { id: "bounce", label: `Bounce <${pct(g.max_bounce_rate, 0)}`, value: pct(g.bounce_rate), met: Number(g.bounce_rate) < Number(g.max_bounce_rate) },
    { id: "unsub", label: `Unsub <${pct(g.max_unsub_rate)}`, value: pct(g.unsubscribe_rate), met: Number(g.unsubscribe_rate) < Number(g.max_unsub_rate) },
    { id: "warning", label: "No warning (days)", value: g.warning_free ? "clear" : "warned recently", met: g.warning_free === true },
  ];
}

// ── Suppressions ──────────────────────────────────────────────────────────────

const SUPPRESSION_REASON = Object.freeze({
  hard_bounce: "Hard bounce",
  provider_suppressed: "Blocked by the email provider",
  soft_bounce_repeat: "Repeated soft bounces",
  complaint: "Spam report",
});
export const suppressionReasonLabel = (reason) => SUPPRESSION_REASON[reason] || String(reason || "—");

export function isEmailLike(text) {
  return typeof text === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim());
}

/** The words for a server error the page can name; anything else is "Something went wrong". */
export function emailHealthErrorMessage(error) {
  const message = String((error && error.message) || "");
  if (/reason_required/.test(message)) return "Add a longer reason first.";
  if (/brand_not_held/.test(message)) return "This brand is not held any more.";
  if (/brand_already_held/.test(message)) return "This brand is already held.";
  if (/tier_not_staff/.test(message)) return "This brand's sending address is not set by staff.";
  if (/suppression_mode_not_on/.test(message)) return "List cleaning has to be On before shadow blocks can be promoted.";
  if (/suppression_not_active/.test(message)) return "That block is already lifted.";
  if (/42501|not allowed|not_authorized|permission/i.test(message)) return "Only full admins can do this.";
  return "Something went wrong. Try again in a moment.";
}
