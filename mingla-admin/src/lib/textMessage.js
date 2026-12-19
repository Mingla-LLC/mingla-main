// Issue #4959 — Admin texts: the words, counts and rules the Text composer shows (spec §5.3–§5.4).
//
// The server decides who is texted, the route, the real segments per person and the cost
// (admin-send-email text_estimate); this file only draws them, plus the live meter while typing. The meter's
// segment maths is the provider encoder's, the same as computeSegments in
// supabase/functions/_shared/adapters/smsAdapter.ts, held to the shared case table
// supabase/functions/__tests__/fixtures/issue4273_sms_segment_cases.json by
// src/__tests__/issue_4959_admin_texts.implementor.test.js.

// The GSM-7 default and extended alphabet (characters outside it force UCS-2), as in smsAdapter.ts.
const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€\f";

export const TEXT_BRAND_PREFIX = "Mingla:";
export const FIRST_NAME_TOKEN = "{first_name}";
/** In the meter a first name counts as 10 characters; the server counts each person's real name. */
export const FIRST_NAME_METER_CHARS = 10;
export const STOP_FOOTER = "Reply STOP to opt out.";
/** The opt-out line for routes that can't take a STOP reply (D10); the code is 8 characters. */
export const LINK_FOOTER = "Stop: usemingla.com/u/xxxxxxxx";
export const LINK_FOOTER_SHOWN = "Stop: usemingla.com/u/•••••";
export const TEXT_MAX_SEGMENTS = 3;
export const TEXT_BODY_MAX = 1000;
export const SAMPLE_FIRST_NAME = "Maya";

/** Same mapping as sanitizeGsm7 in smsAdapter.ts (curly quotes, dashes, ellipsis, odd spaces, bullets). */
export function sanitizeGsm7(input) {
  return String(input ?? "")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–—―]/g, "-")
    .replace(/…/g, "...")
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/[•]/g, "-");
}

export function isGsm7(text) {
  for (const ch of String(text ?? "")) {
    if (GSM7_BASIC.indexOf(ch) === -1 && GSM7_EXT.indexOf(ch) === -1) return false;
  }
  return true;
}

/** The provider's segment count (greedy packing; an escape pair or surrogate pair is never split). */
export function computeSegments(text) {
  const value = String(text ?? "");
  if (value.length === 0) return 0;
  const gsm7 = isGsm7(value);
  const single = gsm7 ? 160 : 70;
  const perSegment = gsm7 ? 153 : 67;
  const size = (ch) => (gsm7 ? (GSM7_EXT.indexOf(ch) !== -1 ? 2 : 1) : ch.length);
  let total = 0;
  for (const ch of value) total += size(ch);
  if (total <= single) return 1;
  let segments = 1;
  let used = 0;
  for (const ch of value) {
    const cost = size(ch);
    if (used + cost > perSegment) {
      segments += 1;
      used = 0;
    }
    used += cost;
  }
  return segments;
}

/** Units the encoder counts (septets for GSM-7, UTF-16 units for UCS-2). */
export function encodedLength(text) {
  const value = String(text ?? "");
  const gsm7 = isGsm7(value);
  let total = 0;
  for (const ch of value) total += gsm7 ? (GSM7_EXT.indexOf(ch) !== -1 ? 2 : 1) : ch.length;
  return total;
}

/** The footer a route's text ends with: Reply STOP for the toll-free number, the link everywhere else. */
export function footerFor(route) {
  return route === "toll_free" ? STOP_FOOTER : LINK_FOOTER;
}

/** The meter counts the longest footer among the countries reached; with no estimate yet, the link (longer). */
export function longestFooter(routes) {
  const list = Array.isArray(routes) ? routes.filter(Boolean) : [];
  if (list.length && list.every((r) => r === "toll_free")) return STOP_FOOTER;
  return LINK_FOOTER;
}

/** The text as the meter counts it: {first_name} as 10 characters, the footer on its own line, sanitised. */
export function meteredText(body, routes) {
  const trimmed = String(body ?? "").trim();
  const named = trimmed.split(FIRST_NAME_TOKEN).join("x".repeat(FIRST_NAME_METER_CHARS));
  return sanitizeGsm7(`${named}\n\n${longestFooter(routes)}`);
}

/** The text one person sees (the preview): their first name, the footer for their route. */
export function previewText(body, route, firstName = SAMPLE_FIRST_NAME) {
  const trimmed = String(body ?? "").trim();
  const named = trimmed.split(FIRST_NAME_TOKEN).join(firstName || "there");
  // The footer is added after the fix so the shown link keeps its dots (the real code is 8 letters and digits).
  return `${sanitizeGsm7(named)}\n\n${route === "toll_free" ? STOP_FOOTER : LINK_FOOTER_SHOWN}`;
}

const fmtInt = (n) => Number(n || 0).toLocaleString("en-US");

/**
 * The meter (§5.3.2): "142/160 · 1 text". state ok (1 text), warn (2–3 texts: cost doubles), block (more than 3).
 */
export function textMeter(body, routes) {
  const text = meteredText(body, routes);
  const gsm7 = isGsm7(text);
  const length = encodedLength(text);
  const segments = String(body ?? "").trim() ? computeSegments(text) : 0;
  const limit = segments <= 1 ? (gsm7 ? 160 : 70) : (gsm7 ? 153 : 67) * segments;
  const state = segments > TEXT_MAX_SEGMENTS ? "block" : segments >= 2 ? "warn" : "ok";
  const texts = segments === 1 ? "1 text" : `${segments} texts`;
  const note = state === "block"
    ? `Too long: ${TEXT_MAX_SEGMENTS} texts max`
    : state === "warn"
      ? `${segments} texts each · cost ${segments === 2 ? "doubles" : "triples"}`
      : null;
  return { length, limit, segments, encoding: gsm7 ? "gsm7" : "ucs2", state, label: `${fmtInt(length)}/${fmtInt(limit)} · ${texts}`, note };
}

/** Does the text start with "Mingla:" (brand in the body)? */
export function startsWithBrand(body) {
  return String(body ?? "").trim().startsWith(TEXT_BRAND_PREFIX);
}

/** "Add it": puts "Mingla: " in front, once. */
export function addBrand(body) {
  const value = String(body ?? "");
  if (startsWithBrand(value)) return value;
  return `${TEXT_BRAND_PREFIX} ${value.replace(/^\s+/, "")}`;
}

/** Tokens a text cannot carry (only {first_name}). */
export function unsupportedTokens(body) {
  return [...new Set((String(body ?? "").match(/\{[a-z_]+\}/g) || []).filter((t) => t !== FIRST_NAME_TOKEN))];
}

/** Characters the GSM-7 fix can't change (emoji and the like): they keep the text at 70 per part. */
export function unfixableChars(body) {
  const out = [];
  for (const ch of sanitizeGsm7(body)) {
    if (GSM7_BASIC.indexOf(ch) === -1 && GSM7_EXT.indexOf(ch) === -1 && !out.includes(ch)) out.push(ch);
  }
  return out;
}

/** Links longer than 40 characters, with their length (they are sent as typed). */
export function longLinks(body) {
  return (String(body ?? "").match(/(https?:\/\/|www\.)\S+/gi) || []).filter((link) => link.length > 40)
    .map((link) => ({ link, length: link.length }));
}

const CURRENCY_DIGITS = { NGN: 2, USD: 2, GBP: 2, EUR: 2, CAD: 2 };
/** "₦7,010", "$1.18" — minor units in their own currency, never converted. */
export function formatMinor(currency, minor) {
  const digits = CURRENCY_DIGITS[currency] ?? 2;
  const value = Number(minor || 0) / 10 ** digits;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: currency === "NGN" && Number.isInteger(value) ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(digits)}`;
  }
}

/** "About ₦7,010 + $1.18" (per currency, joined only by "+"). */
export function costLine(cost) {
  const subtotals = Array.isArray(cost?.subtotals) ? cost.subtotals : [];
  if (!subtotals.length) return "About $0.00";
  return `About ${subtotals.map((s) => formatMinor(s.currency, s.minor)).join(" + ")}`;
}

/** "$6.07" — the US-dollar total the review shows (D8). */
export function usdTotal(cost) {
  return formatMinor("USD", Number(cost?.usd_minor || 0));
}

/** The left-out reasons in the order the server counts them (§5.3.4). */
export const TEXT_REASON_LABELS = [
  ["no_phone", "No phone number"],
  ["number_wrong", "Number looks wrong"],
  ["no_consent", "Didn't agree to marketing"],
  ["opted_out", "Opted out of texts"],
  ["internal", "Staff and test"],
  ["country_off", "Country not switched on"],
  ["goal_reached", "Reached the goal"],
  ["duplicate", "Same number twice"],
  ["has_email", "Gets the email instead"],
];

const COUNTRY_NAMES = {
  NG: "Nigeria", US: "United States", CA: "Canada", GB: "United Kingdom", IE: "Ireland", FR: "France", DE: "Germany",
  NL: "Netherlands", BE: "Belgium", LU: "Luxembourg", ES: "Spain", PT: "Portugal", IT: "Italy", CH: "Switzerland",
  AT: "Austria", LI: "Liechtenstein", DK: "Denmark", SE: "Sweden", NO: "Norway", FI: "Finland", IS: "Iceland",
  PL: "Poland", CZ: "Czechia", SK: "Slovakia", HU: "Hungary", RO: "Romania", BG: "Bulgaria", GR: "Greece",
  HR: "Croatia", SI: "Slovenia", EE: "Estonia", LV: "Latvia", LT: "Lithuania", MT: "Malta", CY: "Cyprus",
  other: "Other countries", ZA: "South Africa",
};
export function countryName(code) {
  return COUNTRY_NAMES[code] || code || "Unknown";
}

/** "Nigeria: from 08:00 Lagos" style hold words for one country. */
export function heldWords(entry, timeZone = undefined) {
  if (!entry?.held_until) return null;
  const when = new Date(entry.held_until);
  if (Number.isNaN(when.getTime())) return null;
  const zone = entry.country === "NG" ? "Africa/Lagos" : timeZone;
  const time = when.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });
  return `${countryName(entry.country)}: from ${time}${entry.country === "NG" ? " Lagos" : ""}`;
}

/** The reasons with a count, in order, for the "why" popover and the review. */
export function textLeftOutLines(estimate) {
  const reasons = estimate?.reasons || {};
  return TEXT_REASON_LABELS.filter(([key]) => Number(reasons[key] || 0) > 0)
    .map(([key, label]) => ({ key, label, count: Number(reasons[key] || 0) }));
}

/** "UK 0 · Canada 2 · South Africa 1" under Country not switched on. */
export function countryOffLine(estimate) {
  const off = estimate?.country_off || {};
  const parts = Object.entries(off).filter(([, n]) => Number(n) > 0).map(([code, n]) => `${countryName(code)} ${fmtInt(n)}`);
  return parts.length ? parts.join(" · ") : null;
}

/** Row 1's count line for the channel (§5.3 row 1). */
export function countLine(channel, { email, text } = {}) {
  if (channel === "email") return email ? { main: `${fmtInt(email.will_receive)} will receive`, extra: `${fmtInt(Math.max(Number(email.matched || 0) - Number(email.will_receive || 0), 0))} left out`, held: null } : null;
  if (channel === "text") {
    if (!text) return null;
    return {
      main: Number(text.can_text) === 0 ? "0 can be texted" : `${fmtInt(text.can_text)} can be texted`,
      extra: Number(text.can_text) === 0 ? "everyone is left out" : `${fmtInt(text.left_out)} left out`,
      held: Number(text.held) > 0 ? `${fmtInt(text.held)} held` : null,
    };
  }
  if (!email || !text) return null;
  return { main: `${fmtInt(email.will_receive)} emails · ${fmtInt(text.can_text)} texts`, extra: null, held: null };
}

/** Which ticks the review needs (§5.4 item 6): count (Everyone or > 1,000), cost ($25+ or 2+ texts each). */
export function textTicks(estimate) {
  const count = estimate?.count_tick === true;
  // The server decides the cost tick ($25 or more, or 2+ texts each: D7, D8); the screen draws what it is told.
  const cost = estimate?.cost_tick === true || Number(estimate?.max_segments || 0) >= 2;
  if (!count && !cost) return { count, cost, needed: false, label: null };
  const n = fmtInt(estimate?.can_text);
  const label = count && cost
    ? `I checked: send ${n} texts, about ${usdTotal(estimate?.cost)}.`
    : count
      ? `I checked the count: send ${n} texts.`
      : `I checked the cost: about ${usdTotal(estimate?.cost)}.`;
  return { count, cost, needed: true, label };
}

/** What create_campaign gets for the ticks (the server compares them with its own numbers). */
export function textConfirmFields(estimate, ticked, channel) {
  const ticks = textTicks(estimate);
  const out = {};
  if (ticked && ticks.count) out[channel === "both" ? "confirmedTextCount" : "confirmedCount"] = Number(estimate?.can_text || 0);
  if (ticked && ticks.cost) {
    out.confirmedCostUsdMinor = Number(estimate?.cost?.usd_minor || 0);
    out.confirmedCurrencies = Array.isArray(estimate?.cost?.currencies) ? estimate.cost.currencies : [];
  }
  return out;
}

/**
 * Why Review is blocked for the text, or null (§5.3.2, §5.9). Order: empty, brand, tokens, too long, prices,
 * nobody to text.
 */
export function textBlocker(body, estimate, { estimateError = null } = {}) {
  const value = String(body ?? "").trim();
  if (!value) return "Add the text";
  if (!startsWithBrand(value)) return "Texts start with “Mingla:” so people know who it's from.";
  if (unsupportedTokens(value).length) return "Texts can only use the first name. Remove the other codes.";
  if (value.length > TEXT_BODY_MAX) return "Too long: 1,000 characters max.";
  const meter = textMeter(value, (estimate?.by_country || []).map((c) => c.route));
  if (meter.state === "block" || estimate?.too_long) return `Too long: ${TEXT_MAX_SEGMENTS} texts max`;
  if (estimateError) return textErrorMessage(estimateError);
  if (!estimate) return "Counting…";
  if (Number(estimate.can_text) === 0) return "Nobody in this audience can be texted.";
  return null;
}

const ERROR_WORDS = {
  text_admin_only: "Only full admins send texts. Save it and mark it Ready for review.",
  text_body_required: "Add the text.",
  text_brand_prefix_required: "Texts start with “Mingla:” so people know who it's from.",
  text_token_unsupported: "Texts can only use the first name.",
  text_body_too_long: "Too long: 1,000 characters max.",
  text_too_long: `Too long: ${TEXT_MAX_SEGMENTS} texts max.`,
  text_audience_unsupported: "Texts go to audiences, plays, lists and People filters only.",
  text_edit_cancel_instead: "A scheduled text can't be edited. Cancel it and write a new one.",
  cost_confirmation_required: "Tick the cost to send these texts.",
  cost_changed: "The cost changed. Check it again.",
  count_confirmation_required: "Tick the count to send.",
  count_changed: "The count changed. Check it again.",
  sms_switches_unavailable: "Couldn't read the SMS countries. Try again in a minute.",
  audience_has_no_eligible_recipients: "Nobody in this audience can be texted.",
};
/** Plain words for a text error (a code from the server, or an Error carrying one). */
export function textErrorMessage(error) {
  const code = typeof error === "string" ? error : error?.message || "";
  if (ERROR_WORDS[code]) return ERROR_WORDS[code];
  if (/^cost_unavailable/.test(code)) return "Prices couldn't load. Try again in a minute.";
  if (/^audience_changed/.test(code)) return "The audience changed. Pick it again.";
  return "Couldn't count the texts. Try again.";
}

/** "Text · 1 text each · Nigeria, UK" — the Emails list's second line for a text. */
export function textListLine(row) {
  const countries = Array.isArray(row?.text_counts?.countries) ? row.text_counts.countries : [];
  const n = Number(row?.text_max_segments || 1);
  const names = countries.slice(0, 3).map((c) => (c === "GB" ? "UK" : countryName(c)));
  const more = countries.length > 3 ? ` +${countries.length - 3}` : "";
  return `Text · ${n === 1 ? "1 text" : `${n} texts`} each${names.length ? ` · ${names.join(", ")}${more}` : ""}`;
}

/** The Emails list's count for a text: "1,376 sent / 1,402 · 26 held · 9 failed". */
export function textListCount(row) {
  const c = row?.text_counts || {};
  if (row?.state === "scheduled" || row?.state === "cancelled") {
    return { big: fmtInt(row?.will_receive), words: row?.state === "cancelled" ? "would have got it" : "will get it", small: `${fmtInt(row?.matched)} matched` };
  }
  const parts = [`/ ${fmtInt(c.total ?? row?.will_receive)}`];
  if (Number(c.held) > 0) parts.push(`${fmtInt(c.held)} held`);
  if (Number(c.failed) > 0) parts.push(`${fmtInt(c.failed)} failed`);
  return { big: fmtInt(c.sent), words: "sent", small: parts.join(" · ") };
}

/** Plain words for a failed text's reason (the detail's Failed list). */
export function textFailedWords(reason) {
  const map = {
    route_not_set_up: "Network refused (route not set up)",
    invalid_recipient: "Number not reachable",
    recipient_opted_out: "Opted out at the network",
    provider_unavailable: "Provider error",
    provider_config_missing: "Provider not set up",
    provider_protocol_error: "Provider error",
    outcome_unknown: "Provider didn't answer",
  };
  if (map[reason]) return map[reason];
  if (/^twilio_|^termii_/.test(String(reason || ""))) return `Network said: ${String(reason).replace(/^(twilio|termii)_/, "")}`;
  return "Provider error";
}

/** The rows "Export counts" writes: totals, each failed reason, and each country. */
export function textExportRows(detail) {
  const d = detail?.delivery || {};
  const rows = [
    ["Matched", detail?.campaign?.matched_count], ["Sent", d.sent], ["Delivered", d.delivered], ["Not confirmed", d.not_confirmed],
    ["Held", d.held], ["Failed", d.failed], ["Opted out after", d.opted_out_after],
  ].map(([measure, count]) => ({ measure, count: Number(count || 0) }));
  for (const r of d.failed_reasons || []) rows.push({ measure: `Failed: ${textFailedWords(r.reason)}`, count: Number(r.count || 0) });
  for (const c of d.by_country || []) {
    rows.push({ measure: `${countryName(c.country)}: sent`, count: Number(c.sent || 0) });
    rows.push({ measure: `${countryName(c.country)}: delivered`, count: Number(c.delivered || 0) });
    rows.push({ measure: `${countryName(c.country)}: failed`, count: Number(c.failed || 0) });
    rows.push({ measure: `${countryName(c.country)}: held`, count: Number(c.held || 0) });
  }
  for (const x of d.cost_actual || []) rows.push({ measure: `Cost (${x.currency}, minor units)`, count: Number(x.minor || 0) });
  return rows;
}
