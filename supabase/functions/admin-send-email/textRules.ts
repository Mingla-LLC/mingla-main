// #4959 Admin texts — the pure rules (spec §6.2, §5.3). No I/O, no env: every input is passed in, so each rule is
// tested on its own (issue_4959_admin_texts.implementor.test.ts) and the estimate and the send can never disagree.
//
//   validTextNumber   E.164 AND the country's length (R3: a +234 number must be +234 and 10 digits).
//   textReachFor      who can be texted, who is left out and why (one reason each, in the order Admin shows), who is
//                     held until daytime, and each person's route, footer and segments.
//   validateTextBody  "Mingla:" first, only {first_name}, at most 1,000 characters.
//   personalizeTextBody / textFooterFor / optOutLinkFor / newOptOutCode.
//
// The route comes only from public.sms_country_switches through smsMarketingRouteFromSwitches
// (I-ADMIN-TEXT-ROUTE-FROM-SWITCHES; it reuses I-4273-MARKETING-ROUTE-ONE-RULE): a request never names a sender.

import {
  composeSmsBody,
  computeSegments,
  sanitizeGsm7,
} from "../_shared/adapters/smsAdapter.ts";
import { normalizeE164, smsMarketingCountry } from "../_shared/e164Country.ts";
import {
  isWithinSmsWindow,
  msUntilSmsWindowOpens,
  smsLocalZones,
} from "../_shared/smsCountries.ts";
import {
  type SmsCountrySwitchesSnapshot,
  type SmsMarketingRoute,
  smsMarketingRouteFromSwitches,
} from "../_shared/smsCountrySwitches.ts";

/** D7: two texts each need the cost tick; more than three are refused. */
export const TEXT_MAX_SEGMENTS = 3;
export const TEXT_BODY_MAX = 1000;
export const TEXT_BRAND_PREFIX = "Mingla:";
/** The opt-out page (mingla-marketing /u/[code]); written without the scheme to save characters. */
export const TEXT_OPTOUT_HOST = "usemingla.com/u/";
export const OPTOUT_CODE_LENGTH = 8;
/** In the meter {first_name} counts as 10 characters; on the server each person's real name is counted. */
export const FIRST_NAME_TOKEN = "{first_name}";
export const FIRST_NAME_FALLBACK = "there";

/**
 * The left-out reasons, in the order Admin shows them (§5.3.4). The first rule a person fails is their one reason.
 * "has_email" only applies to "Both" with "Text only people without email" (D11).
 */
export const TEXT_REASONS = [
  "no_phone",
  "number_wrong",
  "no_consent",
  "opted_out",
  "internal",
  "country_off",
  "goal_reached",
  "duplicate",
  "has_email",
] as const;
export type TextReason = typeof TEXT_REASONS[number];

/**
 * National significant number lengths (digits after the calling code) for the 35 countries Mingla can text.
 * libphonenumber-free on purpose: a small table that errs towards refusing (a refused number is "Number looks
 * wrong", never a send to a handset that does not exist).
 */
export const NATIONAL_LENGTHS: Readonly<Record<string, { cc: string; min: number; max: number }>> = {
  NG: { cc: "234", min: 10, max: 10 },
  US: { cc: "1", min: 10, max: 10 },
  CA: { cc: "1", min: 10, max: 10 },
  GB: { cc: "44", min: 10, max: 10 },
  IE: { cc: "353", min: 9, max: 9 },
  FR: { cc: "33", min: 9, max: 9 },
  DE: { cc: "49", min: 10, max: 11 },
  NL: { cc: "31", min: 9, max: 9 },
  BE: { cc: "32", min: 9, max: 9 },
  LU: { cc: "352", min: 8, max: 11 },
  ES: { cc: "34", min: 9, max: 9 },
  PT: { cc: "351", min: 9, max: 9 },
  IT: { cc: "39", min: 9, max: 10 },
  CH: { cc: "41", min: 9, max: 9 },
  AT: { cc: "43", min: 10, max: 13 },
  LI: { cc: "423", min: 7, max: 9 },
  DK: { cc: "45", min: 8, max: 8 },
  SE: { cc: "46", min: 7, max: 9 },
  NO: { cc: "47", min: 8, max: 8 },
  FI: { cc: "358", min: 6, max: 10 },
  IS: { cc: "354", min: 7, max: 7 },
  PL: { cc: "48", min: 9, max: 9 },
  CZ: { cc: "420", min: 9, max: 9 },
  SK: { cc: "421", min: 9, max: 9 },
  HU: { cc: "36", min: 9, max: 9 },
  RO: { cc: "40", min: 9, max: 9 },
  BG: { cc: "359", min: 8, max: 9 },
  GR: { cc: "30", min: 10, max: 10 },
  HR: { cc: "385", min: 8, max: 9 },
  SI: { cc: "386", min: 8, max: 8 },
  EE: { cc: "372", min: 7, max: 8 },
  LV: { cc: "371", min: 8, max: 8 },
  LT: { cc: "370", min: 8, max: 8 },
  MT: { cc: "356", min: 8, max: 8 },
  CY: { cc: "357", min: 8, max: 8 },
};

export type NumberCheck =
  | { ok: true; phone: string; country: string }
  | { ok: false; reason: "no_phone" | "number_wrong" | "country_off"; phone: string | null; country: string | null };

/**
 * R3 — a number Mingla may hand to the SMS adapter: strict E.164, a country Mingla can text, and that country's
 * length (NANP: a real area code and exchange, never 0 or 1 first). A well-formed number in a country Mingla cannot
 * text is "Country not switched on", not "Number looks wrong".
 */
export function validTextNumber(raw: unknown): NumberCheck {
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, reason: "no_phone", phone: null, country: null };
  const phone = normalizeE164(raw);
  if (phone === null) return { ok: false, reason: "number_wrong", phone: null, country: null };
  const country = smsMarketingCountry(phone);
  if (country === null) return { ok: false, reason: "country_off", phone, country: null };
  const rule = NATIONAL_LENGTHS[country];
  if (!rule) return { ok: false, reason: "country_off", phone, country };
  const digits = phone.slice(1);
  if (!digits.startsWith(rule.cc)) return { ok: false, reason: "number_wrong", phone, country };
  const national = digits.slice(rule.cc.length);
  if (national.length < rule.min || national.length > rule.max) {
    return { ok: false, reason: "number_wrong", phone, country };
  }
  if (rule.cc === "1" && !/^[2-9][0-9]{2}[2-9][0-9]{6}$/.test(national)) {
    return { ok: false, reason: "number_wrong", phone, country };
  }
  if (national.startsWith("0")) return { ok: false, reason: "number_wrong", phone, country };
  return { ok: true, phone, country };
}

/** The opt-out line's link for one person (D10). */
export function optOutLinkFor(code: string): string {
  return `${TEXT_OPTOUT_HOST}${code}`;
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** An 8-character random base62 code (crypto random, rejection-sampled so every character is equally likely). */
export function newOptOutCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let out = "";
  while (out.length < OPTOUT_CODE_LENGTH) {
    for (const byte of random(16)) {
      if (byte < 248 && out.length < OPTOUT_CODE_LENGTH) out += BASE62[byte % 62];
    }
  }
  return out;
}

/** A placeholder of the link's real length, for counting before a code exists. */
export const OPTOUT_LINK_SAMPLE = optOutLinkFor("x".repeat(OPTOUT_CODE_LENGTH));

/** Does this route's sender take a STOP reply? Only the US/CA toll-free number does (R1: Termii's "Mingla" is one-way). */
export function routeTakesStop(route: SmsMarketingRoute): boolean {
  return route === "toll_free";
}

/** {first_name} → the person's first name, else "there". The only token a text may carry. */
export function personalizeTextBody(body: string, firstName: string | null | undefined): string {
  const name = typeof firstName === "string" && firstName.trim() ? firstName.trim().split(/\s+/)[0] : FIRST_NAME_FALLBACK;
  return body.split(FIRST_NAME_TOKEN).join(name);
}

/** The exact text one person gets (body + opt-out line), as the adapter composes it. */
export function finalTextFor(body: string, firstName: string | null | undefined, route: SmsMarketingRoute, optOutLink?: string): string {
  return composeSmsBody(personalizeTextBody(body, firstName), true, routeTakesStop(route) ? undefined : optOutLink ?? OPTOUT_LINK_SAMPLE);
}

const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€\f";
/** "gsm7" unless a character outside the GSM-7 alphabet (after the sanitiser) forces UCS-2. */
export function textEncoding(text: string): "gsm7" | "ucs2" {
  for (const ch of sanitizeGsm7(text)) {
    if (GSM7_BASIC.indexOf(ch) === -1 && GSM7_EXT.indexOf(ch) === -1) return "ucs2";
  }
  return "gsm7";
}

/** Validate the composed text. Throws a code Admin turns into words. */
export function validateTextBody(raw: unknown): string {
  const body = typeof raw === "string" ? raw.replace(/\r\n/g, "\n").trim() : "";
  if (!body) throw new Error("text_body_required");
  if (body.length > TEXT_BODY_MAX) throw new Error("text_body_too_long");
  if (!body.startsWith(TEXT_BRAND_PREFIX)) throw new Error("text_brand_prefix_required");
  const tokens = body.match(/\{[a-z_]+\}/g) ?? [];
  if (tokens.some((token) => token !== FIRST_NAME_TOKEN)) throw new Error("text_token_unsupported");
  return body;
}

export interface TextPersonRow {
  person_key?: string | null;
  user_id?: string | null;
  email?: string | null;
  first_name?: string | null;
  display_name?: string | null;
  name?: string | null;
  phone_e164?: string | null;
  marketing_consent?: string | null;
  is_internal?: boolean | null;
  goal_reached?: boolean | null;
}

export interface TextSuppressions {
  phones: Set<string>;
  userIds: Set<string>;
}

export interface TextRecipient {
  person_key: string;
  profile_id: string | null;
  recipient_phone: string;
  country: string;
  route: SmsMarketingRoute;
  held_until: string | null;
  segments: number;
  personalization: { first_name: string | null; email: string | null };
}

export interface TextReach {
  matched: number;
  reasons: Record<TextReason, number>;
  /** People per country that cannot be texted because the country is not switched on (§5.3.4 sub-line). */
  countryOff: Record<string, number>;
  recipients: TextRecipient[];
  held: number;
  byCountry: Array<{ country: string; route: SmsMarketingRoute; can_text: number; held: number; held_until: string | null }>;
  maxSegments: number;
  encoding: "gsm7" | "ucs2";
}

/**
 * When a number outside its country's daytime window may be texted (I-ADMIN-TEXT-HOLD-NOT-SKIP): the ISO instant
 * the window next opens, or null to send now. A number with no known local time (a US area code missing from the
 * table) has no window to hold it to and is sent now, exactly as marketing-send does (#4892).
 */
export function heldUntilFor(phone: string, country: string, now: Date): string | null {
  const zones = smsLocalZones(phone, country);
  if (zones === null || zones.length === 0) return null;
  if (isWithinSmsWindow(phone, country, now)) return null;
  const ms = msUntilSmsWindowOpens(phone, country, now);
  // A window that never opens in 8 days (no allowed day) is checked again in a day; it is never sent outside it.
  return new Date(now.getTime() + (ms ?? 24 * 3_600_000)).toISOString();
}

function emptyReasons(): Record<TextReason, number> {
  return Object.fromEntries(TEXT_REASONS.map((reason) => [reason, 0])) as Record<TextReason, number>;
}

/**
 * Who a text reaches (SC-2..SC-6, D4, D5, D11). Every person is counted once: the first rule they fail is their
 * reason, in TEXT_REASONS order. Consent 'yes' is required for everyone, whatever their app status (D4).
 */
export function textReachFor(
  rows: TextPersonRow[],
  options: {
    body: string;
    switches: SmsCountrySwitchesSnapshot | null;
    suppressions: TextSuppressions;
    now: Date;
    /** D11: "Text only people without email". */
    onlyWithoutEmail?: boolean;
    hasEmail?: (row: TextPersonRow) => boolean;
  },
): TextReach {
  const reasons = emptyReasons();
  const countryOff: Record<string, number> = {};
  const seen = new Set<string>();
  const recipients: TextRecipient[] = [];
  const countries = new Map<string, { route: SmsMarketingRoute; can_text: number; held: number; held_until: string | null }>();
  let maxSegments = 0;
  let encoding: "gsm7" | "ucs2" = "gsm7";
  for (const row of rows) {
    const number = validTextNumber(row.phone_e164);
    if (!number.ok && number.reason !== "country_off") {
      reasons[number.reason] += 1;
      continue;
    }
    if (row.marketing_consent !== "yes") {
      reasons.no_consent += 1;
      continue;
    }
    const phone = number.phone as string;
    const userId = typeof row.user_id === "string" ? row.user_id : null;
    if (options.suppressions.phones.has(phone) || (userId !== null && options.suppressions.userIds.has(userId))) {
      reasons.opted_out += 1;
      continue;
    }
    if (row.is_internal === true) {
      reasons.internal += 1;
      continue;
    }
    const route = number.ok ? smsMarketingRouteFromSwitches(number.country, options.switches) : null;
    if (!number.ok || route === null) {
      reasons.country_off += 1;
      const key = number.country ?? "other";
      countryOff[key] = (countryOff[key] ?? 0) + 1;
      continue;
    }
    if (row.goal_reached === true) {
      reasons.goal_reached += 1;
      continue;
    }
    if (seen.has(phone)) {
      reasons.duplicate += 1;
      continue;
    }
    if (options.onlyWithoutEmail && options.hasEmail?.(row)) {
      reasons.has_email += 1;
      continue;
    }
    seen.add(phone);
    const text = finalTextFor(options.body, row.first_name, route);
    const segments = computeSegments(text);
    if (textEncoding(text) === "ucs2") encoding = "ucs2";
    maxSegments = Math.max(maxSegments, segments);
    const heldUntil = heldUntilFor(phone, number.country, options.now);
    const personKey = typeof row.person_key === "string" && row.person_key ? row.person_key : `p:${phone}`;
    recipients.push({
      person_key: personKey,
      profile_id: userId,
      recipient_phone: phone,
      country: number.country,
      route,
      held_until: heldUntil,
      segments,
      personalization: {
        first_name: typeof row.first_name === "string" && row.first_name.trim() ? row.first_name.trim() : null,
        email: typeof row.email === "string" ? row.email.toLowerCase().trim() || null : null,
      },
    });
    const entry = countries.get(number.country) ?? { route, can_text: 0, held: 0, held_until: null };
    entry.can_text += 1;
    if (heldUntil !== null) {
      entry.held += 1;
      if (entry.held_until === null || heldUntil < entry.held_until) entry.held_until = heldUntil;
    }
    countries.set(number.country, entry);
  }
  const byCountry = [...countries.entries()]
    .map(([country, entry]) => ({ country, ...entry }))
    .sort((a, b) => b.can_text - a.can_text || a.country.localeCompare(b.country));
  return {
    matched: rows.length,
    reasons,
    countryOff,
    recipients,
    held: recipients.filter((r) => r.held_until !== null).length,
    byCountry,
    maxSegments,
    encoding,
  };
}

/** The "Sends as" rows (§5.3.3): one per reached country, from the switches only. */
export function sendsAsRows(byCountry: TextReach["byCountry"]): Array<{ country: string; sender: string; via: string; opt_out: "link" | "stop"; people: number }> {
  return byCountry.map((entry) => ({
    country: entry.country,
    sender: "Mingla",
    via: entry.route === "termii" ? "Termii" : entry.route === "toll_free" ? "Toll-free number" : "Mingla Marketing",
    opt_out: routeTakesStop(entry.route) ? "stop" : "link",
    people: entry.can_text,
  }));
}

/** D8 / D7: the cost tick is needed at $25 or more (USD equivalent) or at 2+ texts each. */
export const COST_TICK_USD_MINOR = 2500;
export function costTickNeeded(usdMinor: number | null, maxSegments: number): boolean {
  return maxSegments >= 2 || usdMinor === null || usdMinor >= COST_TICK_USD_MINOR;
}

/**
 * The cost tick as the server checks it (SC-10). Missing when needed → cost_confirmation_required. A confirmed amount
 * more than 5% away from the server's, or a currency the reviewer did not see → cost_changed.
 */
export function costConfirmationError(
  needed: boolean,
  server: { usdMinor: number | null; currencies: string[] },
  confirmed: { usdMinor: unknown; currencies: unknown },
): "cost_confirmation_required" | "cost_changed" | null {
  if (!needed) return null;
  if (confirmed.usdMinor === undefined || confirmed.usdMinor === null || confirmed.usdMinor === "") {
    return "cost_confirmation_required";
  }
  const amount = Number(confirmed.usdMinor);
  if (!Number.isFinite(amount) || amount < 0 || server.usdMinor === null) return "cost_changed";
  if (Math.abs(server.usdMinor - amount) > Math.max(amount, 1) * 0.05) return "cost_changed";
  const seen = Array.isArray(confirmed.currencies) ? confirmed.currencies.map(String) : [];
  if (server.currencies.some((currency) => !seen.includes(currency))) return "cost_changed";
  return null;
}

/** The per-person cost of an accepted text: ceil(segments × rate), in the rate's minor units. */
export function textCostMinor(segments: number, rate: { minorNumerator: number; minorDenominator: number }): number {
  return Math.ceil((segments * rate.minorNumerator) / rate.minorDenominator);
}

/** Adapter outcome → what the ledger row becomes (branch on status, never on ok: #1541). */
export type TextOutcome =
  | { kind: "accepted"; providerMessageId: string | null; segments: number | null; provider: string | null }
  | { kind: "held"; until: string; reason: string }
  | { kind: "skipped_switch_off"; reason: string }
  | { kind: "retry"; reason: string }
  | { kind: "failed"; reason: string; suppress: boolean };

/**
 * D3 / D4 — what a provider failure means, from what the provider answered (providerObserver.ts). A retry is
 * allowed only when the provider clearly did not take the text: a connection that never opened, or an HTTP 429 /
 * 5xx answer. Anything where it may have accepted (a call that broke after the request left, a 200 with no message
 * id, an answer we never saw) is outcome_unknown and final, so a number is never texted twice. A 4xx is a refusal
 * that would repeat: final, as route_not_set_up when Termii says the route is not configured, else provider_refused.
 */
export function classifyProviderFailure(
  error: string,
  observation: { kind: "threw"; message: string } | { kind: "http"; status: number; body: string } | null,
): { retry: boolean; reason: string } {
  if (error === "provider_protocol_error") return { retry: false, reason: "outcome_unknown" };
  if (error === "provider_config_missing") return { retry: false, reason: "provider_config_missing" };
  if (error !== "provider_unavailable") return { retry: false, reason: error };
  if (observation === null) return { retry: false, reason: "outcome_unknown" };
  if (observation.kind === "threw") {
    return /connection refused|econnrefused|dns error|failed to lookup|name or service not known|no such host/i.test(observation.message)
      ? { retry: true, reason: "provider_unreachable" }
      : { retry: false, reason: "outcome_unknown" };
  }
  const { status, body } = observation;
  if (status >= 200 && status < 300) return { retry: false, reason: "outcome_unknown" };
  if (/route/i.test(body) && /not (been )?(configured|set ?up|activated|available)|inactive/i.test(body)) {
    return { retry: false, reason: "route_not_set_up" };
  }
  if (status === 429 || status >= 500) return { retry: true, reason: `provider_http_${status}` };
  return { retry: false, reason: "provider_refused" };
}

export function textOutcome(
  result: { status: string; providerMessageId?: string | null; segments?: number; provider?: string | null; error?: string; retryAfter?: string },
  attemptsUsed: number,
  observation: { kind: "threw"; message: string } | { kind: "http"; status: number; body: string } | null = null,
): TextOutcome {
  switch (result.status) {
    case "sent":
      return { kind: "accepted", providerMessageId: result.providerMessageId ?? null, segments: result.segments ?? null, provider: result.provider ?? null };
    case "deferred":
      return { kind: "held", until: result.retryAfter ?? new Date(Date.now() + 3_600_000).toISOString(), reason: result.error ?? "deferred" };
    case "skipped":
      return { kind: "skipped_switch_off", reason: result.error ?? "skipped" };
    case "failed": {
      const error = result.error ?? "provider_unavailable";
      if (error === "recipient_opted_out") return { kind: "failed", reason: error, suppress: true };
      if (error === "invalid_recipient") return { kind: "failed", reason: error, suppress: false };
      const verdict = classifyProviderFailure(error, observation);
      // A clear refusal is tried again, at most 3 tries in all; everything else is final.
      return verdict.retry && attemptsUsed < 3 ? { kind: "retry", reason: verdict.reason } : { kind: "failed", reason: verdict.reason, suppress: false };
    }
    default:
      return { kind: "failed", reason: `unknown_status:${result.status}`, suppress: false };
  }
}
