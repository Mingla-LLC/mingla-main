// Issue #4130 (Wave 4b) — the words and decisions behind Place pool, Ads,
// Team and roles, Platform health, Feature flags and Settings.
//
// Pure module: no React, no Supabase. The pages read it and a plain node test
// runs it (src/__tests__/issue_4130_wave4b_system.implementor.test.js).

// ── Tabs held in the address (#/page?tab=…) ──────────────────────────────────

// #4276: Place pool's tabs, in the order of the approved design: the pipeline is a tab
// like the others, and Browse and the map are one tab with a List / Map switch.
export const PLACE_POOL_TABS = Object.freeze([
  Object.freeze({ id: "overview", label: "Overview" }),
  Object.freeze({ id: "cities", label: "Cities" }),
  Object.freeze({ id: "pipeline", label: "Pipeline" }),
  Object.freeze({ id: "browse", label: "Browse and map" }),
  Object.freeze({ id: "excluded", label: "Excluded" }),
]);

/** The address that names the pipeline itself (#/placepool?tab=pipeline). */
export const PLACE_POOL_PIPELINE_ADDRESS = "pipeline";

/** #/placepool?tab=map opens Browse and map on the map. */
export const PLACE_POOL_MAP_ADDRESS = "map";

// Older tab names that still arrive in links: the Wave 0 hub's "places" tab, the
// retired Deck tuner (now an action on a place in Browse) and the old Map tab.
const PLACE_POOL_TAB_ALIASES = Object.freeze({ places: "browse", "deck-tuner": "browse", map: "browse" });

export const TEAM_TABS = Object.freeze([
  Object.freeze({ id: "team", label: "People", hosts: "admin" }),
  Object.freeze({ id: "invited", label: "Invited", hosts: "admin" }),
  Object.freeze({ id: "removed", label: "Removed", hosts: "admin" }),
]);

// Platform health and Settings are one page each; a tab in a link names the
// section to scroll to (old addresses: #/stripe-mode -> tab=stripe, …).
export const PLATFORM_HEALTH_SECTIONS = Object.freeze(["problems", "providers", "stripe", "city-report", "queue"]);
export const SETTINGS_SECTIONS = Object.freeze([
  "automatic-steps",
  "appearance",
  "app-config",
  "competitor-watch",
  "danger-zone",
]);

// #4130 (integration): Settings' Competitor watch is Competitor Ops from the
// old Tool leads page; it opens for whoever could open that page.
export const COMPETITOR_WATCH_FROM = "tool-leads";

/** The tab a link asks for, or the first tab when it names none we know. */
export function tabFor(tabs, requested, aliases = {}) {
  const id = typeof requested === "string" && Object.hasOwn(aliases, requested) ? aliases[requested] : requested;
  return tabs.find((t) => t.id === id) ? id : tabs[0].id;
}

export function placePoolTabFor(requested) {
  return tabFor(PLACE_POOL_TABS, requested, PLACE_POOL_TAB_ALIASES);
}

/** A section a link names, or "" when it names none on this page. */
export function sectionFor(sections, requested) {
  return typeof requested === "string" && sections.includes(requested) ? requested : "";
}

// ── Numbers ──────────────────────────────────────────────────────────────────

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** done as a whole-number share of total; null when there is nothing to share. */
export function shareOf(done, total) {
  const d = count(done);
  const t = count(total);
  if (d === null || t === null || t === 0) return null;
  return Math.round((Math.min(d, t) / t) * 100);
}

// ── Platform health ──────────────────────────────────────────────────────────

// Payment processors report their balance in the smallest unit (kobo, cents).
const MINOR_UNIT_PROVIDERS = new Set(["paystack", "stripe"]);

function money(amount, currency) {
  const code = String(currency || "").toUpperCase();
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code, currencyDisplay: "narrowSymbol", maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount.toLocaleString()} ${code}`;
  }
}

/**
 * A provider's balance or usage against its own alert line, from the
 * monitored-service registry (depletion_signal.balance: { warn, crit, unit }).
 * Returns null when the provider reports none.
 *   { text, line, low, critical }
 */
export function providerBalance(svc) {
  const detail = svc?.layers?.synthetic?.detail || {};
  const rule = svc?.depletion_signal?.balance || null;
  const key = svc?.service_key;

  if (MINOR_UNIT_PROVIDERS.has(key) && detail.balance != null && Number.isFinite(Number(detail.balance))) {
    const major = Number(detail.balance) / 100;
    return { text: money(major, detail.currency || (key === "paystack" ? "NGN" : "USD")), line: null, low: false, critical: false };
  }
  if (!rule) return null;

  if (rule.unit === "USD" && detail.balance != null && Number.isFinite(Number(detail.balance))) {
    const amount = Number(detail.balance);
    const warn = count(rule.warn);
    const crit = count(rule.crit);
    return {
      text: money(amount, detail.currency || "USD"),
      line: warn === null ? null : money(warn, "USD"),
      low: warn !== null && amount < warn,
      critical: crit !== null && amount < crit,
    };
  }
  if (rule.unit === "pct_used") {
    const used = Number(detail.used_percent ?? detail.usage_percent);
    if (!Number.isFinite(used)) return null;
    const warn = count(rule.warn);
    const crit = count(rule.crit);
    return {
      text: `${used.toFixed(1)}% used`,
      line: warn === null ? null : `${warn}%`,
      low: warn !== null && used >= warn,
      critical: crit !== null && used >= crit,
    };
  }
  if (rule.unit === "requests") {
    const left = Number(detail.requests_remaining);
    if (!Number.isFinite(left)) return null;
    const warn = count(rule.warn);
    const crit = count(rule.crit);
    return {
      text: `${left.toLocaleString()} requests left`,
      line: warn === null ? null : `${warn.toLocaleString()}`,
      low: warn !== null && left <= warn,
      critical: crit !== null && left <= crit,
    };
  }
  return null;
}

function worstStatus(layers) {
  const order = { healthy: 1, degraded: 2, down: 3 };
  let worst = null;
  for (const layer of Object.values(layers || {})) {
    const s = layer?.status;
    if (!Object.hasOwn(order, s)) continue;
    if (worst === null || order[s] > order[worst]) worst = s;
  }
  return worst;
}

/**
 * Issue #3281 — the "Events buyers can't buy" tile reports events, not a
 * provider: "All clear", or "<n> event(s)" with the events named. Null for
 * every other service.
 */
export const UNSELLABLE_EVENTS_SERVICE_KEY = "unsellable_events";

export function unsellableEventsTile(svc) {
  if (svc?.service_key !== UNSELLABLE_EVENTS_SERVICE_KEY) return null;
  const detail = svc?.layers?.passive?.detail;
  const status = svc?.layers?.passive?.status;
  if (status !== "healthy" && status !== "down") return { count: null, label: null, events: [] };
  const events = Array.isArray(detail?.events)
    ? detail.events
        .filter((e) => e && typeof e.id === "string")
        .map((e) => ({ id: e.id, title: typeof e.title === "string" && e.title ? e.title : "Untitled event" }))
    : [];
  const count = status === "healthy" ? 0 : Math.max(events.length, Number(detail?.count) || 0);
  return {
    count,
    label: count === 0 ? "All clear" : `${count} event${count === 1 ? "" : "s"}`,
    events,
  };
}

/** One status per provider, worst first: down, low balance, slow, unknown, OK. */
export function providerStatus(svc) {
  const tile = unsellableEventsTile(svc);
  if (tile?.label) {
    return tile.count === 0
      ? { key: "ok", label: tile.label, variant: "success", rank: 5 }
      : { key: "down", label: tile.label, variant: "error", rank: 0 };
  }
  const worst = worstStatus(svc?.layers);
  const balance = providerBalance(svc);
  if (svc?.alert_state === "alerting" || worst === "down") return { key: "down", label: "Down", variant: "error", rank: 0 };
  if (balance?.critical) return { key: "low", label: "Almost out", variant: "error", rank: 1 };
  if (balance?.low) return { key: "low", label: "Low balance", variant: "warning", rank: 2 };
  if (worst === "degraded") return { key: "degraded", label: "Slow or failing", variant: "warning", rank: 3 };
  if (worst === null) {
    // #3281 — a check that ran and could not read is "Unknown", not "Never
    // checked": the second hides a failed read behind a check that is still due.
    // The watch for events nobody can buy is a warning when it can't read:
    // an unsellable event may be hiding behind it.
    return lastCheckedAt(svc) !== null
      ? {
          key: "unreadable",
          label: "Unknown",
          variant: svc?.service_key === UNSELLABLE_EVENTS_SERVICE_KEY ? "warning" : "default",
          rank: svc?.service_key === UNSELLABLE_EVENTS_SERVICE_KEY ? 3.5 : 4,
        }
      : { key: "unknown", label: "Never checked", variant: "default", rank: 4 };
  }
  return { key: "ok", label: "OK", variant: "success", rank: 5 };
}

/** The latest time any check on this provider ran, or null. */
export function lastCheckedAt(svc) {
  let max = null;
  for (const layer of Object.values(svc?.layers || {})) {
    const t = Date.parse(layer?.checked_at ?? "");
    if (Number.isFinite(t) && (max === null || t > max)) max = t;
  }
  return max === null ? null : new Date(max).toISOString();
}

/** Providers sorted so problems come first, then by the registry's order. */
export function sortProviders(services) {
  return [...(services || [])].sort(
    (a, b) => providerStatus(a).rank - providerStatus(b).rank || (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)
  );
}

/**
 * Was this error "the database function does not exist"? (PostgREST answers
 * PGRST202, Postgres 42883.) Queue health uses it to say "not set up in
 * production yet" instead of a raw error.
 */
export function isMissingFunctionError(error) {
  if (!error) return false;
  const code = String(error.code || "");
  if (code === "PGRST202" || code === "42883") return true;
  return /could not find the function|function .* does not exist/i.test(String(error.message || ""));
}

/**
 * Stripe mode, honest: "aligned" only when every signal is confirmed and all
 * agree. signals: [{ status: "ok" | "error" | "unverifiable" | …, mode }]
 *   { state: "aligned" | "unconfirmed" | "misaligned" | "unknown", confirmed, total, mode, title }
 */
export function stripeModeVerdict(signals) {
  const list = Array.isArray(signals) ? signals : [];
  const total = list.length;
  const confirmed = list.filter((s) => s?.status === "ok");
  const modes = new Set(confirmed.map((s) => s.mode).filter(Boolean));
  const mode = modes.size === 1 ? [...modes][0] : null;
  if (list.some((s) => s?.status === "error") || modes.size > 1) {
    return { state: "misaligned", confirmed: confirmed.length, total, mode, title: "Stripe mode needs a look" };
  }
  if (confirmed.length === 0) {
    return { state: "unknown", confirmed: 0, total, mode: null, title: "Stripe mode could not be checked" };
  }
  const modeWord = mode === "live" ? "Live mode" : mode === "test" ? "Test mode" : "Mode";
  if (confirmed.length === total) {
    return { state: "aligned", confirmed: confirmed.length, total, mode, title: `${modeWord} · all ${total} checks agree` };
  }
  return {
    state: "unconfirmed",
    confirmed: confirmed.length,
    total,
    mode,
    title: `${modeWord} · ${confirmed.length} of ${total} checks confirmed`,
  };
}

/**
 * The problems that lead Platform health, worst first.
 *   services: admin_get_api_health().services
 *   queue:    { missing, error, verdict }   stripe: stripeModeVerdict(...)
 */
export function platformProblems({ services = [], queue = null, stripe = null } = {}) {
  const out = [];
  if (queue?.missing) {
    out.push({ key: "queue", tone: "error", badge: "Not set up", title: "Queue health", detail: "Its database function is not in production yet." });
  } else if (queue?.error) {
    out.push({ key: "queue", tone: "error", badge: "Error", title: "Queue health", detail: "Couldn't load. Try again." });
  } else if (queue?.stalled) {
    out.push({ key: "queue", tone: "error", badge: "Stalled", title: "Queue health", detail: "Buyers are waiting and nobody is being let in." });
  }
  for (const svc of sortProviders(services)) {
    const status = providerStatus(svc);
    const name = svc.display_name || svc.service_key;
    if (status.key === "down") out.push({ key: svc.service_key, tone: "error", badge: "Down", title: name, detail: "Its last check failed." });
    else if (status.key === "low") {
      const b = providerBalance(svc);
      out.push({
        key: svc.service_key,
        tone: status.variant === "error" ? "error" : "warning",
        badge: status.label,
        title: `${name} ${b?.text ?? ""}`.trim(),
        detail: b?.line ? `Below the ${b.line} warning line.` : "Below its warning line.",
      });
    } else if (status.key === "degraded") out.push({ key: svc.service_key, tone: "warning", badge: "Slow", title: name, detail: "Some checks are slow or failing." });
  }
  // #3281 — checks that ran and could not read are named on their own line.
  const unreadable = (services || []).filter((svc) => providerStatus(svc).key === "unreadable");
  if (unreadable.length > 0) {
    const names = unreadable.map((svc) => svc.display_name || svc.service_key);
    out.push({
      key: "unreadable",
      tone: unreadable.some((svc) => providerStatus(svc).variant === "warning") ? "warning" : "default",
      badge: "Unknown",
      title: `${names.join(", ")} ${names.length === 1 ? "was" : "were"} checked but gave no answer`,
      detail: "The last check ran and couldn't tell, so this is not an all clear.",
    });
  }
  const never = (services || []).filter((svc) => providerStatus(svc).key === "unknown");
  if (never.length > 0) {
    const names = never.map((svc) => svc.display_name || svc.service_key);
    out.push({
      key: "never-checked",
      tone: "default",
      badge: "Unknown",
      title: `${names.join(", ")} ${names.length === 1 ? "has" : "have"} never been checked`,
      detail: "",
    });
  }
  if (stripe && stripe.state !== "aligned") {
    out.push({
      key: "stripe",
      tone: stripe.state === "misaligned" || stripe.state === "unknown" ? "error" : "info",
      badge: "Stripe",
      title: stripe.title,
      detail: stripe.state === "unconfirmed" ? "The app and business-app checks can't be confirmed from here yet." : "",
    });
  }
  return out;
}

// ── Feature flags ────────────────────────────────────────────────────────────

/** The issue a flag's description names (#1234), or "" when it names none. */
export function flagIssue(row) {
  if (row?.issue) return String(row.issue);
  const m = String(row?.description ?? "").match(/#(\d+)/);
  return m ? m[1] : "";
}

/** "Turn off…" / "Turn on…" and the confirmation words for a flag change. */
export function flagChange(row) {
  const on = !!row?.is_enabled;
  return {
    next: !on,
    button: on ? "Turn off…" : "Turn on…",
    title: on ? `Turn off ${row?.flag_key}?` : `Turn on ${row?.flag_key}?`,
    confirm: on ? "Turn it off" : "Turn it on",
  };
}

/** Can this flag change go ahead? A reason is required. */
export function canChangeFlag(reason) {
  return typeof reason === "string" && reason.trim().length > 0;
}

export const RESTART_WORD = "RESTART";

/** The danger-zone button unlocks only on the exact word and a reason. */
export function canRestartTour(typed, reason) {
  return typed === RESTART_WORD && typeof reason === "string" && reason.trim().length > 0;
}

// ── Team and roles ───────────────────────────────────────────────────────────

/** "now", "5m ago", "today", "3d ago", a date, or "–" when never. */
export function lastActiveLabel(value, now = Date.now()) {
  const t = Date.parse(value ?? "");
  if (!Number.isFinite(t)) return "–";
  const mins = Math.floor((now - t) / 60000);
  if (mins < 5) return "now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** Team rows split into the tabs: People (with access), Invited, Removed. */
export function teamGroups(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    team: list.filter((r) => r.status === "active"),
    invited: list.filter((r) => r.status === "invited"),
    removed: list.filter((r) => r.status === "revoked"),
  };
}

// ── Ads ──────────────────────────────────────────────────────────────────────

/** When something was last seen, in words: a date, or "never". */
export function seenLabel(value) {
  const t = Date.parse(value ?? "");
  return Number.isFinite(t) ? new Date(t).toLocaleString() : "never";
}

// Results are credited to ads by Mingla's own attribution. Until that is
// proven ad-specific, the page labels them as not proven.
export const ADS_RESULTS_PROVEN = false;
export const ADS_RESULTS_CAVEAT =
  "Not proven: these may include purchases that did not come from an ad. They stay labelled until attribution is checked against each ad.";

/**
 * #4130: one app_config row in the page's words. The table's columns are
 * config_key and config_value (there is no key or value column).
 */
export function appConfigRow(row) {
  return {
    id: row?.id ?? null,
    key: typeof row?.config_key === "string" ? row.config_key : "",
    value: row?.config_value == null ? "" : String(row.config_value),
    value_type: row?.value_type || "string",
    description: typeof row?.description === "string" ? row.description : "",
  };
}

/**
 * #4130: app_config keys Settings shows but never writes. Global Plus changes
 * only through admin_set_global_plus on Subscriptions (reason + audit); the
 * server refuses a direct table write to it as well.
 */
export const READ_ONLY_APP_CONFIG = Object.freeze({
  global_plus_access: Object.freeze({ href: "#/subscriptions", label: "Change it in Subscriptions" }),
});
export const appConfigLock = (key) =>
  Object.prototype.hasOwnProperty.call(READ_ONLY_APP_CONFIG, key) ? READ_ONLY_APP_CONFIG[key] : null;

// #4130: why a Competitor watch source or check stopped, in plain words.
const SAFE_REASON_WORDS = Object.freeze({
  rollout_disabled: "Not switched on yet",
  meta_not_ready: "Waiting for Instagram access from Meta",
  link_only: "Can only be linked, not checked",
  provider_disabled: "This source is paused",
  rate_limited: "The site asked us to slow down",
  unreachable: "Couldn't reach the site",
  model_usage_missing: "The check ran but its cost wasn't recorded",
  output_budget_exceeded: "The check ran over its size limit",
  insufficient_source_facts: "Not enough on the page to compare",
  provider_error: "The source returned an error",
});
export function safeReasonWords(code) {
  if (code == null || code === "") return "";
  const key = String(code);
  if (Object.prototype.hasOwnProperty.call(SAFE_REASON_WORDS, key)) return SAFE_REASON_WORDS[key];
  const words = key.replaceAll("_", " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "";
}

// #4130: the Ads pages never show supabase-js's generic edge error.
export const ADS_SERVICE_DOWN = "The ads service didn't answer. Try again in a minute.";
export function adsErrorWords(message, emptyFallback = ADS_SERVICE_DOWN) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) return emptyFallback;
  if (/non-2xx status code/i.test(text) || /^Failed to send a request to the Edge Function/i.test(text)) return ADS_SERVICE_DOWN;
  return text;
}
/**
 * #4130: the message parseEdgeError hands every Ads caller. The generic
 * supabase-js edge text becomes ADS_SERVICE_DOWN; a real reason, an empty or
 * missing message and a non-text detail pass through so each caller's own
 * fallback still applies.
 */
export function adsEdgeMessage(raw) {
  return typeof raw === "string" && raw.trim() ? adsErrorWords(raw, raw) : raw;
}

// #4130: Competitor watch in plain words. The values stay the server's.
export const OPS_STATE_WORDS = Object.freeze({
  due: "Waiting to run", leased: "Running now", retry_wait: "Will try again", succeeded: "Checked",
  partial: "Partly checked", no_change: "Checked, nothing new", failed_terminal: "Failed", budget_deferred: "Waiting for budget", cancelled: "Cancelled",
});
export const opsStateWords = (v) => OPS_STATE_WORDS[v] || String(v || "").replaceAll("_", " ");
const centsWords = (c) => `$${(Number(c || 0) / 100).toFixed(2)}`;
/** This week's checking spend in words, never "¢" or "reserved". */
export function weeklySpendWords(row) {
  const spent = row?.weekly_actual_cents == null ? "spend not measured yet" : `${centsWords(row.weekly_actual_cents)} spent`;
  return `${spent} · ${centsWords(row?.weekly_reserved_cents)} set aside · ${centsWords(row?.weekly_remaining_cents)} left`;
}
const PROVIDER_WORDS = { website: "Website", instagram: "Instagram", tiktok: "TikTok" };
export const providerWords = (v) => PROVIDER_WORDS[v] || v || "Source";
