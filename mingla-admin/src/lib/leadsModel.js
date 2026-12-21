// #4452 A1.8 — the Leads list's pure rules: the filter <-> address mapping,
// row and drawer wording, the selection banner and the CSV. No React, no
// Supabase (the node tests load it directly).
//
// The search text never goes in the address: `q` lives in component state
// only (A1.8). Every other filter is in the hash query, so a link reproduces
// the view.
//
// #4810: the plain-words rules the Calendar's call panel and the Lead drawer
// share (answerView, pageName, sourceLine, phoneDisplay). Nothing they return
// is code: no JSON, no raw path, no slug.
import { formatPhoneHref } from "./claimsPhone.js";
import { SOCIAL_LABELS } from "./inboundLeads.js";

export const LABELS = Object.freeze([
  { value: "host", label: "Host" },
  { value: "creator", label: "Creator" },
  { value: "local", label: "Local" },
  { value: "explorer", label: "Explorer" },
]);
export const SOURCES = Object.freeze([
  { value: "form", label: "Form" },
  { value: "book_a_call", label: "Book a call" },
  { value: "tool", label: "Free tool" },
  { value: "beta", label: "Beta" },
]);
export const EMAIL_STATUS_LABELS = Object.freeze({
  unsubscribed: "Unsubscribed",
  follow_ups_active: "Follow-ups on",
  follow_ups_stopped: "Emails stopped",
  emailed: "Emailed",
  never_emailed: "Not emailed",
});
const LABEL_NAME = Object.fromEntries(LABELS.map((l) => [l.value, l.label]));
const SOURCE_NAME = Object.fromEntries(SOURCES.map((s) => [s.value, s.label]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The server filter from the address (never `q`) plus the search box. */
export function filterFromQuery(search, q = "") {
  const p = new URLSearchParams(typeof search === "string" ? search : "");
  const f = {};
  const label = p.get("label");
  if (label === "stopped") f.email_status = "follow_ups_stopped";
  else if (LABEL_NAME[label]) f.labels = [label];
  // #4452: tool-leads redirected here (its old ?tab=tools address), opening on that source; ?source= is the filter.
  // #4847 M60: the beta programme is retired.
  const legacyTab = { tools: "tool" }[p.get("tab")];
  const source = p.get("source") || legacyTab;
  if (SOURCE_NAME[source]) f.sources = [source];
  const form = p.get("form");
  if (form && UUID.test(form)) f.form_id = form.toLowerCase();
  const page = p.get("page");
  if (page && page.startsWith("/") && page.length <= 300) f.page_path = page;
  for (const k of ["consent", "in_pipeline"]) if (["yes", "no"].includes(p.get(k))) f[k] = p.get(k);
  const status = p.get("email_status");
  if (!f.email_status && EMAIL_STATUS_LABELS[status]) f.email_status = status;
  for (const k of ["from", "to"]) if (DAY.test(p.get(k) || "")) f[k] = p.get(k);
  for (const k of ["utm_source", "utm_campaign"]) {
    const v = (p.get(k) || "").trim();
    if (v && v.length <= 150) f[k] = v;
  }
  if (p.get("test") === "1") f.show_test = true;
  const text = typeof q === "string" ? q.trim() : "";
  if (text.length >= 1 && text.length <= 80) f.q = text;
  return f;
}

/** Set one address key (or clear it), keeping the rest. `q` is refused. */
export function querySet(search, key, value) {
  if (key === "q") throw new Error("the search text never goes in the address");
  const p = new URLSearchParams(typeof search === "string" ? search : "");
  if (value === null || value === undefined || value === "" || value === false) p.delete(key);
  else p.set(key, value === true ? "1" : String(value));
  return p.toString();
}

export const labelName = (v) => LABEL_NAME[v] || "Lead";
export const sourceName = (v) => SOURCE_NAME[v] || "Other";

/** One table row as it reads. */
export function leadRowView(row) {
  const labels = Array.isArray(row?.labels) ? row.labels : [];
  const latest = row?.latest || {};
  const cameFrom = latest.form_name || latest.page_path || sourceName(latest.source);
  const utm = [latest.utm_source, latest.utm_campaign].filter(Boolean).join(" / ");
  return {
    id: row?.id,
    name: (row?.name || "").trim() || "No name",
    email: row?.email || "",
    label: labelName(row?.primary_label),
    moreLabels: Math.max(labels.length - 1, 0),
    source: sourceName(latest.source),
    cameFrom,
    utm: utm || "direct",
    emailStatus: EMAIL_STATUS_LABELS[row?.email_status] || "Not emailed",
    emailStatusKey: row?.email_status || "never_emailed",
    when: row?.last_seen_at || null,
    isTest: row?.is_test === true,
    crm: row?.crm || null,
  };
}

/** The drawer's consent line. */
export function consentLine(lead, formatDate = (d) => d) {
  if (lead?.marketing_consent === true) {
    const parts = [`Agreed to marketing email on ${formatDate(lead.consent_at)}`];
    if (lead.consent_source) parts.push(sourceName(lead.consent_source));
    return parts.join(" · ");
  }
  return "No marketing consent";
}

/** The drawer's ad line: the platform only, never a click id. */
export function adLine(ad) {
  if (ad === "ads_off") return "Ad cookies off";
  if (typeof ad === "string" && ad.endsWith("_click")) {
    const p = ad.replace(/_click$/, "");
    const name = { meta: "Meta", google: "Google", tiktok: "TikTok", snap: "Snapchat", reddit: "Reddit" }[p];
    return name ? `Came from a ${name} ad` : "Came from an ad";
  }
  return "No ad";
}

/**
 * The marketable count of selected rows, by the rules of
 * public.leads_audience_counts (not test, not unsubscribed, consent yes), so
 * the banner and the composer's estimate agree. "Select all matching" and the
 * Email hand-off use the server's own count.
 */
export function marketableOf(rows) {
  return rows.filter((r) => !r.is_test && r.email_status !== "unsubscribed" && r.marketing_consent === true).length;
}

/** The selection banner (design ch. 10, exact copy). */
export function selectionBanner(counts) {
  const n = Number(counts?.selected || 0);
  const ok = Number(counts?.marketable || 0);
  return {
    strong: `${n.toLocaleString()} selected.`,
    rest: `${ok.toLocaleString()} can get a marketing email; ${(n - ok).toLocaleString()} left out (no consent or unsubscribed). One-to-one replies are always allowed.`,
  };
}

export const firstName = (name) => (typeof name === "string" && name.trim() ? name.trim().split(/\s+/)[0] : "them");

/** The pipeline a lead's card goes to: creators for a creator, else hosts. */
export function pipelineFor(lead) {
  return lead?.primary_label === "creator" ? "creators" : "hosts";
}

/** The new pipeline card's fields: the name and the email as a contact detail. */
export function leadCardFields(lead) {
  const fields = { name: (lead?.name || "").trim() || lead?.email || "New lead", source: "inbound" };
  if (lead?.email) {
    fields.identifiers = [{ kind: "email", value: lead.email }];
    fields.channel = "email";
  }
  return fields;
}

function csvCell(v) {
  const s = v === null || v === undefined ? "" : Array.isArray(v) ? v.join("; ") : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Formula injection guard: a cell that starts like a formula is quoted text.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The export as CSV text (columns, then each answer field). */
export function leadsCsv(exported) {
  const cols = Array.isArray(exported?.columns) ? exported.columns : [];
  const answers = Array.isArray(exported?.answer_fields) ? exported.answer_fields : [];
  const head = [...cols, ...answers.map((a) => a.label || a.key)];
  const lines = [head.map(csvCell).join(",")];
  for (const row of Array.isArray(exported?.rows) ? exported.rows : []) {
    const values = cols.map((c) => row?.[c]);
    const ans = row?.answers || {};
    lines.push([...values, ...answers.map((a) => ans[a.key])].map(csvCell).join(","));
  }
  return lines.join("\n");
}

/** The friendly words for the leads errors the server can return. */
export function leadsErrorWords(error) {
  const text = `${error?.code || ""} ${error?.message || ""} ${error?.details || ""}`;
  if (/selection_limit|PT429/.test(text)) return "You've made a lot of selections this hour. Try again in a little while.";
  if (/lead_already_linked/.test(text)) return "This lead is already on a pipeline card.";
  if (/bad_filter/.test(text)) return "One of the filters isn't valid. Clear the filters and try again.";
  if (/42501|forbidden|not allowed/i.test(text)) return "You don't have access to this. Ask an admin.";
  return "The server didn't answer. Check your connection and try again.";
}

// ---------------------------------------------------------------------------
// #4810: plain words for answers, pages and where a lead came from.
// ---------------------------------------------------------------------------

// ITU country calling codes of one and two digits; every other code has three.
const CC1 = new Set(["1", "7"]);
const CC2 = new Set(["20", "27", "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47", "48", "49",
  "51", "52", "53", "54", "55", "56", "57", "58", "60", "61", "62", "63", "64", "65", "66", "81", "82", "84", "86",
  "90", "91", "92", "93", "94", "95", "98"]);

/** The digits of a phone, for comparing two numbers ("" when none). */
export function phoneDigits(phone) {
  return String(phone ?? "").replace(/[^0-9]/g, "");
}

/** A phone as people read it: +234 704 295 0813, +1 415 555 0134, else +CC then the rest. */
export function phoneDisplay(phone) {
  const raw = typeof phone === "string" ? phone.trim() : "";
  if (!raw) return "";
  const compact = raw.replace(/[\s().-]/g, "");
  if (!/^\+\d{7,15}$/.test(compact)) return raw;
  const d = compact.slice(1);
  if (d.startsWith("1") && d.length === 11) return `+1 ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  if (d.startsWith("234") && d.length === 13) return `+234 ${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}`;
  const cc = CC1.has(d[0]) ? d.slice(0, 1) : CC2.has(d.slice(0, 2)) ? d.slice(0, 2) : d.slice(0, 3);
  return `+${cc} ${d.slice(cc.length)}`;
}

const isE164 = (v) => typeof v === "string" && /^\+\d{7,15}$/.test(v.replace(/[\s().-]/g, ""));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SOCIAL_HOSTS = { "instagram.com": "instagram", "tiktok.com": "tiktok", "facebook.com": "facebook", "fb.com": "facebook", "x.com": "x", "twitter.com": "x", "youtube.com": "youtube", "linkedin.com": "linkedin" };

function parseUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
}

/** "instagram.com/jt" from a link: the host and path, never the scheme. */
export function linkWords(url) {
  const u = parseUrl(url);
  if (!u) return typeof url === "string" ? url.trim() : "";
  const host = u.hostname.replace(/^www\./i, "");
  const rest = `${u.pathname}${u.search}`.replace(/\/+$/, "");
  return `${host}${rest === "/" ? "" : rest}`;
}

const httpsOnly = (url) => {
  const u = parseUrl(url);
  return u && u.protocol === "https:" ? u.href : null;
};

const SOCIAL_HOST_START = /^(www\.|(m\.|mobile\.)?(instagram|tiktok|x|twitter|facebook|fb|youtube|linkedin|threads|snapchat)\.[a-z]+)/i;

/** A stored handle that is really a link (full URL, a path, or a bare social host). */
const handleIsLink = (h) => /^https?:\/\//i.test(h) || h.includes("/") || SOCIAL_HOST_START.test(h);

/** The first path segment of a link, without "@", query or hash. */
function segmentOf(link) {
  const u = parseUrl(/^https?:\/\//i.test(link) ? link : `https://${link}`);
  return u ? (u.pathname.split("/").filter(Boolean)[0] || "").replace(/^@+/, "") : "";
}

/** The clean handle (no "@") for a social answer: a link-shaped handle is ignored in favour of the link. */
export function cleanSocialHandle(url, handle) {
  const given = typeof handle === "string" ? handle.trim() : "";
  if (given && !handleIsLink(given)) return given.replace(/^@+/, "");
  const fromUrl = parseUrl(url) ? segmentOf(url.trim()) : "";
  if (fromUrl) return fromUrl;
  return given && handleIsLink(given) ? segmentOf(given) : given.replace(/^@+/, "");
}

/** "Instagram · @handle" for a social link, with the profile link (https only). */
export function socialView(url, platform, handle) {
  const u = parseUrl(url);
  const host = u ? u.hostname.replace(/^www\./i, "").toLowerCase() : "";
  const key = SOCIAL_LABELS[platform] ? platform : SOCIAL_HOSTS[host] || null;
  const name = key ? SOCIAL_LABELS[key] : "Social";
  const bare = cleanSocialHandle(url, handle);
  const who = bare ? `@${bare}` : u ? linkWords(url) : "";
  return { text: who ? `${name} · ${who}` : name, href: httpsOnly(url), kind: "social" };
}

/** The lead id in the address (?lead=<uuid>), or null. Never a server filter. */
export function leadIdFromQuery(search) {
  const v = new URLSearchParams(typeof search === "string" ? search : "").get("lead");
  return v && UUID.test(v) ? v.toLowerCase() : null;
}

function wordsOf(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "string") return parseUrl(v) ? linkWords(v) : v.trim();
  if (Array.isArray(v)) return v.map(wordsOf).filter(Boolean).join(", ");
  if (typeof v === "object") {
    if (typeof v.label === "string" && v.label.trim()) return v.label.trim();
    if (typeof v.from === "string" && v.from) return typeof v.to === "string" && v.to ? `${v.from} to ${v.to}` : v.from;
    return Object.values(v).filter((x) => typeof x === "string" && x.trim()).map((x) => (parseUrl(x) ? linkWords(x) : x.trim())).join(", ");
  }
  return "";
}

/**
 * One form answer ({ key, label, type, value }) as words: { text, href?, kind }.
 * Social -> "Instagram · @handle"; phone -> spaced number and tel:; email ->
 * mailto:; a choice -> its label; a list -> labels joined; yes/no; a link ->
 * host and path. Never JSON.
 */
export function answerView(answer) {
  const type = typeof answer?.type === "string" ? answer.type : "";
  const value = answer?.value;
  if (value && typeof value === "object" && !Array.isArray(value) && (type === "social" || (typeof value.url === "string" && typeof value.platform === "string"))) {
    return socialView(value.url, value.platform, value.handle);
  }
  if (typeof value === "string" && (type === "phone" || isE164(value)) && phoneDigits(value).length >= 7) {
    return { text: phoneDisplay(value), href: formatPhoneHref(value), kind: "phone" };
  }
  if (typeof value === "string" && EMAIL.test(value.trim())) {
    return { text: value.trim(), href: `mailto:${value.trim()}`, kind: "email" };
  }
  if (typeof value === "string" && parseUrl(value)) {
    const href = httpsOnly(value);
    return href ? { text: linkWords(value), href, kind: "link" } : { text: linkWords(value), kind: "text" };
  }
  return { text: wordsOf(value), kind: "text" };
}

const PAGE_NAMES = { "/schedule": "Book a call page", "/schedule/creators": "Creator call page", "/schedule/locals": "Local call page" };

/** The page a lead was on, in words; a form's own name on /apply/<slug>; else "the website". */
export function pageName(path, formName) {
  const p = typeof path === "string" ? path.trim().split(/[?#]/)[0].replace(/\/+$/, "") : "";
  if (PAGE_NAMES[p.toLowerCase()]) return PAGE_NAMES[p.toLowerCase()];
  const name = typeof formName === "string" ? formName.trim() : "";
  if (/^\/apply\/[^/]+/i.test(p) && name) return name;
  return "the website";
}

/** A campaign name as words: underscores and dashes become spaces, first letter capitalised. */
export function campaignWords(campaign) {
  const s = String(campaign ?? "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

const SOURCE_PLATFORMS = { meta: "Meta", facebook: "Facebook", fb: "Facebook", instagram: "Instagram", ig: "Instagram", google: "Google",
  tiktok: "TikTok", snap: "Snapchat", snapchat: "Snapchat", reddit: "Reddit", linkedin: "LinkedIn", x: "X", twitter: "X",
  youtube: "YouTube", whatsapp: "WhatsApp", email: "email", newsletter: "the newsletter" };

/**
 * Where one lead event came from, in words. A click id -> "Came from a Meta
 * ad"; utm only -> "Came from Meta, campaign "Ng host demo""; neither ->
 * "Came straight to the site"; ads off -> "Ad cookies off".
 */
export function sourceLine(event) {
  const ad = event?.ad;
  if (ad === "ads_off") return "Ad cookies off";
  const campaign = campaignWords(event?.utm_campaign);
  const tail = campaign ? `, campaign "${campaign}"` : "";
  if (typeof ad === "string" && ad.endsWith("_click")) return `${adLine(ad)}${tail}`;
  const src = String(event?.utm_source ?? "").trim();
  if (src) return `Came from ${SOURCE_PLATFORMS[src.toLowerCase()] || campaignWords(src)}${tail}`;
  if (campaign) return `Came from the campaign "${campaign}"`;
  return "Came straight to the site";
}

/** The Lead drawer's line under an event: the page, then where they came from. */
export function eventSourceLine(event) {
  const page = pageName(event?.page_path, event?.summary?.form_name);
  return `${page[0].toUpperCase()}${page.slice(1)} · ${sourceLine(event)}`;
}

/** "4 Dec 2026" */
export function shortDate(iso) {
  const d = typeof iso === "string" ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(d);
}

/** The call panel's consent line under Email. */
export function panelConsentLine(lead) {
  if (lead?.marketing_consent === true) {
    const on = shortDate(lead.consent_at);
    return on ? `Agreed to marketing email on ${on}` : "Agreed to marketing email";
  }
  return "No marketing consent. One-to-one replies are fine.";
}
