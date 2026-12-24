// #4959 Admin texts — the Text channel of Admin's Email screen (spec §6.2–§6.4, decisions D1–D16).
//
// This module owns every text action; index.ts only dispatches to handleTextAction and, in process_due, to
// processDueTextCampaign. The email send loop is not touched: the email drain never claims a text campaign
// (claim_due_admin_email_campaign filters channel = 'email', migration 20290307004959).
//
// Actions (all need an active teammate, checked in index.ts before dispatch):
//   text_estimate          who can be texted, who is left out and why, who is held, segments, cost, senders.
//   create_campaign        with channel 'text' or 'both' — full admins only (D3, I-ADMIN-TEXT-ADMIN-ONLY-SEND).
//   list_messages          the Emails tab with the All · Email · Text filter (D16).
//   text_campaign_detail   one text campaign: its words, its delivery summary and its pair.
//   text_optouts           the Unsubscribes tab's Text list (full admins).
//   update_scheduled_campaign on a text: refused (a scheduled text is cancelled and written again).
//
// Money rules: a text is only ever handed to the SMS adapter once per number per campaign (the unique constraint and
// a batch claim that never re-sends a row whose send may already have reached the provider:
// I-ADMIN-TEXT-ONCE-PER-CAMPAIGN), only to marketing 'yes' people (I-ADMIN-TEXT-CONSENT-YES), only on the route the
// country switches give (I-ADMIN-TEXT-ROUTE-FROM-SWITCHES), at any hour. Only a Nigerian number waits, from 8 PM
// to 8 AM when its networks drop texts: held, then sent at 8 AM (I-ADMIN-TEXT-HOLD-NOT-SKIP).

import {
  type SmsAdapterResult,
  smsAdapter,
  type SmsSendInput,
} from "../_shared/adapters/smsAdapter.ts";
import { normalizeE164, smsMarketingCountry } from "../_shared/e164Country.ts";
import { dbSmsFxConverter, type SmsFxConverter } from "../_shared/marketingSmsFx.ts";
import { allocateSmsCosts, smsRateForPhone } from "../_shared/smsPriceBook.ts";
import { loadSmsRates, type SmsRateV1 } from "../_shared/smsPriceTable.ts";
import {
  loadSmsCountrySwitches,
  marketingServiceSidFor,
  type SmsCountrySwitchesSnapshot,
  smsCountryTextableFrom,
  smsMarketingRouteFromSwitches,
} from "../_shared/smsCountrySwitches.ts";
import { applyDirectoryFilters } from "./audience.ts";
import { installSmsFetchObserver, observeCall } from "./providerObserver.ts";
import {
  type AudienceDefinition,
  campaignState,
  type ExpandedAudience,
  type FilterObject,
  normalizeAudience,
  normalizedValidEmail,
  subjectSearchPattern,
} from "./model.ts";
import {
  costConfirmationError,
  costTickNeeded,
  finalTextFor,
  heldUntilFor,
  NATIONAL_LENGTHS,
  newOptOutCode,
  optOutLinkFor,
  personalizeTextBody,
  routeTakesStop,
  validTextNumber,
  sendsAsRows,
  TEXT_MAX_SEGMENTS,
  type TextPersonRow,
  type TextReach,
  textReachFor,
  type TextSuppressions,
  textCostMinor,
  textOutcome,
  validateTextBody,
} from "./textRules.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

export const TEXT_BATCH_SIZE = 40;
export const TEXT_DRAIN_BUDGET_MS = 30_000;
const STALE_CLAIM_MS = 10 * 60_000;
const PAGE = 1000;
/** Everyone, or more than 1,000 people, needs the exact count ticked (I-4959-COUNT-TICK, unchanged for text). */
const TEXT_AUDIENCE_MODES = new Set(["everyone", "segment", "people", "audience"]);
const TEXT_COLUMNS = "person_key,user_id,email,first_name,display_name,name,phone_e164,marketing_consent,is_internal";
export const TEXT_LIST_PAGE_SIZE = 20;

/** What index.ts lends this module (its own exported helpers, so nothing is copied). */
export interface TextDeps {
  expandAudience: (db: Db, audience: AudienceDefinition) => Promise<{
    expanded: ExpandedAudience;
    audienceId: string | null;
    audienceRevision: number | null;
    listRevisions: Record<string, number>;
    name: string;
  }>;
  assertCountConfirmed: (audience: AudienceDefinition, willReceive: number, confirmed: unknown) => void;
  isAdminCaller: (userClient: Db) => Promise<boolean>;
  createEmailCampaign: (raw: Record<string, unknown>) => Promise<{ id: string; will_receive?: number; status?: string }>;
  goalReachedAmong: (db: Db, goal: FilterObject, emails: string[]) => Promise<Set<string>>;
  campaignGoal: (stored: unknown) => FilterObject | null;
  scheduleBackground: (promise: Promise<unknown>) => void;
  /** Tests inject these; production uses the real ones. */
  send?: (input: SmsSendInput) => Promise<SmsAdapterResult>;
  now?: () => Date;
  loadSwitches?: (db: Db) => Promise<SmsCountrySwitchesSnapshot | null>;
  loadRates?: (db: Db) => Promise<SmsRateV1[]>;
  fx?: (db: Db) => SmsFxConverter;
  newCode?: () => string;
  /** D6: person_key → marketing_consent now (tests inject; production reads People). */
  readConsent?: (db: Db, personKeys: string[]) => Promise<Map<string, string>>;
  /** Send test: the caller's own phone and whether it is verified (tests inject; production reads Auth). */
  authPhone?: (db: Db, userId: string) => Promise<{ phone: string | null; verified: boolean }>;
}

export interface TextActionContext {
  supabase: Db;
  userClient: Db;
  user: { id: string; email: string | null };
  deps: TextDeps;
}

/** An error whose response carries extra fields (count_changed, cost_changed). */
export class TextError extends Error {
  details: Record<string, unknown>;
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "TextError";
    this.details = details;
  }
}

/** The HTTP status for a text action's error. */
export function textErrorStatus(message: string): number {
  if (/^text_admin_only$|^email_admin_only$/.test(message)) return 403;
  if (/^test_send_limit$/.test(message)) return 429;
  if (/_failed(:|$)/.test(message) && !/^text_test_failed$/.test(message)) return 500;
  if (/^(audience_changed|count_changed|cost_changed)$/.test(message)) return 409;
  if (/^cost_unavailable|^sms_switches_unavailable$/.test(message)) return 503;
  if (/required|invalid|unsupported|too_long|not_found|no_eligible|not_a_text|text_|audience_/.test(message)) return 400;
  return 500;
}

const nowOf = (deps: TextDeps) => (deps.now ? deps.now() : new Date());

// ─── Reading people, opt-outs, switches and prices ──────────────────────────

/** The audience's People rows with their phone (the same reads the email audiences use, plus phone_e164). */
export async function loadTextRows(db: Db, audience: AudienceDefinition): Promise<TextPersonRow[]> {
  if (!TEXT_AUDIENCE_MODES.has(audience.mode)) throw new Error("text_audience_unsupported");
  const rows: TextPersonRow[] = [];
  const audienceMode = audience.mode === "audience";
  if (audienceMode && !audience.expanded) throw new Error("audience_not_expanded");
  for (let offset = 0;; offset += PAGE) {
    let query = (audienceMode
      ? db.rpc("admin_audience_resolve", { p_def: audience.expanded })
      : audience.mode === "people"
      ? db.rpc("admin_people_filter", { p_filters: audience.people ?? {} })
      : db.rpc("admin_people_directory"))
      .select(audienceMode ? `${TEXT_COLUMNS},goal_reached` : TEXT_COLUMNS)
      .order("person_key", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (audience.mode === "segment" || audience.mode === "everyone") query = applyDirectoryFilters(query, audience);
    const { data, error } = await query;
    if (error) throw new Error(`audience_query_failed:${error.message}`);
    const page = (data ?? []) as TextPersonRow[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

/** D6: each person's marketing consent in People right now, by person_key. Throws when People can't be read. */
export async function readConsentNow(db: Db, personKeys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const keys = [...new Set(personKeys)];
  for (let i = 0; i < keys.length; i += 100) {
    const { data, error } = await db.rpc("admin_people_directory")
      .select("person_key,marketing_consent")
      .in("person_key", keys.slice(i, i + 100));
    if (error) throw new Error(`consent_read_failed:${error.message}`);
    for (const row of (data ?? []) as Array<{ person_key?: string | null; marketing_consent?: string | null }>) {
      if (row.person_key) out.set(row.person_key, String(row.marketing_consent ?? ""));
    }
  }
  return out;
}

/** Numbers and accounts opted out of marketing texts (channel 'sms', scope marketing or all; SC-3). */
export async function loadTextSuppressions(db: Db): Promise<TextSuppressions> {
  const phones = new Set<string>();
  const userIds = new Set<string>();
  for (let offset = 0;; offset += PAGE) {
    const { data, error } = await db.from("channel_suppressions")
      .select("contact,user_id")
      .eq("channel", "sms")
      .in("scope", ["marketing", "all"])
      .order("created_at", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`optout_channel_suppressions_failed:${error.message}`);
    const page = (data ?? []) as Array<{ contact?: string | null; user_id?: string | null }>;
    for (const row of page) {
      const phone = normalizeE164(row.contact ?? null);
      if (phone) phones.add(phone);
      if (typeof row.user_id === "string" && row.user_id) userIds.add(row.user_id);
    }
    if (page.length < PAGE) break;
  }
  for (let offset = 0;; offset += PAGE) {
    const { data, error } = await db.from("marketing_unsubscribes")
      .select("contact_phone")
      .not("contact_phone", "is", null)
      .range(offset, offset + PAGE - 1);
    if (error) {
      if (/does not exist|relation/i.test(error.message ?? "")) break;
      throw new Error(`optout_marketing_unsubscribes_failed:${error.message}`);
    }
    const page = (data ?? []) as Array<{ contact_phone?: string | null }>;
    for (const row of page) {
      const phone = normalizeE164(row.contact_phone ?? null);
      if (phone) phones.add(phone);
    }
    if (page.length < PAGE) break;
  }
  return { phones, userIds };
}

const switchesOf = (deps: TextDeps, db: Db) => (deps.loadSwitches ?? ((d: Db) => loadSmsCountrySwitches(d)))(db);
const ratesOf = (deps: TextDeps, db: Db) => (deps.loadRates ?? loadSmsRates)(db);

// ─── The plan: who, how much, ticks ─────────────────────────────────────────

export interface TextPlan {
  body: string;
  audience: AudienceDefinition;
  expansion: Awaited<ReturnType<TextDeps["expandAudience"]>> | null;
  reach: TextReach;
  subtotals: Array<{ currency: string; minor: number }>;
  usdMinor: number;
  currencies: string[];
  unpriced: number;
  quotedAt: string;
}

/** The one estimate both the composer line and create use (SC-2: the line equals the server's numbers). */
export async function buildTextPlan(ctx: TextActionContext, raw: Record<string, unknown>): Promise<TextPlan> {
  const { supabase: db, deps } = ctx;
  const body = validateTextBody(raw.textBody ?? raw.text_body);
  let audience = normalizeAudience(raw.audience);
  if (!TEXT_AUDIENCE_MODES.has(audience.mode)) throw new Error("text_audience_unsupported");
  let expansion: TextPlan["expansion"] = null;
  if (audience.mode === "audience") {
    expansion = await deps.expandAudience(db, audience);
    audience = { ...audience, expanded: expansion.expanded };
  }
  const now = nowOf(deps);
  const [rows, suppressions, switches] = await Promise.all([
    loadTextRows(db, audience),
    loadTextSuppressions(db),
    switchesOf(deps, db),
  ]);
  if (switches === null) throw new Error("sms_switches_unavailable");
  const onlyWithoutEmail = raw.channel === "both" && raw.textOnlyWithoutEmail === true;
  const reach = textReachFor(rows, {
    body,
    switches,
    suppressions,
    now,
    onlyWithoutEmail,
    hasEmail: (row) => normalizedValidEmail(row.email) !== null,
  });
  // Prices: every reachable person priced on their own route; a country with no price cannot be texted.
  const rates = await ratesOf(deps, db);
  const priced = allocateSmsCosts(
    reach.recipients.map((r) => ({ key: r.person_key, normalizedPhone: r.recipient_phone, segments: r.segments, target: r })),
    now,
    rates,
    smsCountryTextableFrom(switches),
  );
  if (priced.unpriced.length) {
    const unpricedKeys = new Set(priced.unpriced.map((u) => u.key));
    for (const u of priced.unpriced) {
      reach.reasons.country_off += 1;
      reach.countryOff[u.target.country] = (reach.countryOff[u.target.country] ?? 0) + 1;
    }
    reach.recipients = reach.recipients.filter((r) => !unpricedKeys.has(r.person_key));
    reach.held = reach.recipients.filter((r) => r.held_until !== null).length;
    reach.byCountry = reach.byCountry
      .map((entry) => {
        const left = reach.recipients.filter((r) => r.country === entry.country);
        return { ...entry, can_text: left.length, held: left.filter((r) => r.held_until !== null).length };
      })
      .filter((entry) => entry.can_text > 0);
    reach.maxSegments = reach.recipients.reduce((max, r) => Math.max(max, r.segments), 0);
  }
  const subtotals = priced.subtotals.map((s) => ({ currency: s.currency, minor: s.estimatedCostMinor }));
  let usdMinor = 0;
  if (subtotals.length) {
    const converted = await (deps.fx ?? dbSmsFxConverter)(db).convert({
      subtotals: priced.subtotals,
      targetCurrency: "USD",
      at: now,
    });
    usdMinor = converted.converted.reduce((sum, c) => sum + c.convertedCostMinor, 0);
  }
  return {
    body,
    audience,
    expansion,
    reach,
    subtotals,
    usdMinor,
    currencies: subtotals.map((s) => s.currency).sort(),
    unpriced: priced.unpriced.length,
    quotedAt: now.toISOString(),
  };
}

function countTickNeeded(audience: AudienceDefinition, willReceive: number): boolean {
  return audience.mode === "everyone" || willReceive > 1000;
}

/** What the composer and review show (§5.3, §5.4). */
export function estimateResponse(plan: TextPlan) {
  const leftOut = Object.values(plan.reach.reasons).reduce((sum, n) => sum + n, 0);
  return {
    matched: plan.reach.matched,
    can_text: plan.reach.recipients.length,
    left_out: leftOut,
    reasons: plan.reach.reasons,
    country_off: plan.reach.countryOff,
    held: plan.reach.held,
    by_country: plan.reach.byCountry,
    sends_as: sendsAsRows(plan.reach.byCountry),
    max_segments: plan.reach.maxSegments,
    encoding: plan.reach.encoding,
    too_long: plan.reach.maxSegments > TEXT_MAX_SEGMENTS,
    cost: { subtotals: plan.subtotals, usd_minor: plan.usdMinor, currencies: plan.currencies, quoted_at: plan.quotedAt },
    count_tick: countTickNeeded(plan.audience, plan.reach.recipients.length),
    cost_tick: costTickNeeded(plan.usdMinor, plan.reach.maxSegments),
    audience_revision: plan.expansion?.audienceRevision ?? null,
    list_revisions: plan.expansion?.listRevisions ?? null,
    audience_name: plan.expansion?.name ?? null,
  };
}

// ─── Create ─────────────────────────────────────────────────────────────────

function parseSchedule(raw: Record<string, unknown>, now: Date) {
  const scheduledFor = typeof raw.scheduledFor === "string" && raw.scheduledFor ? new Date(raw.scheduledFor) : null;
  if (scheduledFor && Number.isNaN(scheduledFor.getTime())) throw new Error("scheduled_time_invalid");
  const timezone = typeof raw.timezone === "string" && raw.timezone.trim() ? raw.timezone.trim() : "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format(now);
  } catch {
    throw new Error("scheduled_timezone_invalid");
  }
  const status = scheduledFor && scheduledFor.getTime() > now.getTime() ? "scheduled" : "queued";
  return { scheduledFor, timezone, status: status as "scheduled" | "queued" };
}

/**
 * create_campaign with channel 'text' or 'both'. Full admins only (D3). The server re-runs the estimate, checks
 * the count tick and the cost tick against its own numbers, and stores the campaign and every recipient in one
 * transaction (admin_text_campaign_create). "Both" also creates the email through index.ts's own create, unchanged;
 * the text waits as a draft until the email exists, so a failed email never leaves a text going out on its own.
 */
export async function createTextCampaign(ctx: TextActionContext, raw: Record<string, unknown>) {
  const { supabase: db, deps } = ctx;
  if (!(await deps.isAdminCaller(ctx.userClient))) throw new TextError("text_admin_only");
  const channel = raw.channel === "both" ? "both" : "text";
  // D5: one reviewed send carries one client key; the same key again returns the first campaign, never a second.
  const clientKey = typeof raw.clientKey === "string" ? raw.clientKey.trim() : "";
  if (!/^[A-Za-z0-9-]{8,100}$/.test(clientKey)) throw new TextError("text_client_key_required");
  const prior = await db.from("admin_email_log").select("id,status,recipient_count,held_count,pair_id").eq("client_key", clientKey).maybeSingle();
  if (prior.error) throw new Error(`text_campaign_read_failed:${prior.error.message}`);
  if (prior.data) return await replayedCampaign(db, prior.data);
  const now = nowOf(deps);
  const plan = await buildTextPlan(ctx, raw);
  if (plan.reach.maxSegments > TEXT_MAX_SEGMENTS) {
    throw new TextError("text_too_long", { max_segments: plan.reach.maxSegments });
  }
  const recipients = plan.reach.recipients;
  if (recipients.length < 1) throw new TextError("audience_has_no_eligible_recipients");
  deps.assertCountConfirmed(plan.audience, recipients.length, channel === "both" ? raw.confirmedTextCount : raw.confirmedCount);
  const costError = costConfirmationError(
    costTickNeeded(plan.usdMinor, plan.reach.maxSegments),
    { usdMinor: plan.usdMinor, currencies: plan.currencies },
    { usdMinor: raw.confirmedCostUsdMinor, currencies: raw.confirmedCurrencies },
  );
  if (costError) {
    throw new TextError(costError, { usd_minor: plan.usdMinor, currencies: plan.currencies, can_text: recipients.length });
  }
  const { scheduledFor, timezone, status } = parseSchedule(raw, now);
  const pairId = channel === "both" ? crypto.randomUUID() : null;
  const newCode = deps.newCode ?? (() => newOptOutCode());
  const storedAudience = plan.audience.mode === "audience" && plan.expansion
    ? { mode: "audience", base: plan.audience.base, rules: plan.audience.rules ?? [], expanded: plan.expansion.expanded, name: plan.expansion.name }
    : plan.audience;
  const reasons = plan.reach.reasons;
  const campaign = {
    text_body: plan.body,
    text_max_segments: Math.max(plan.reach.maxSegments, 1),
    text_encoding: plan.reach.encoding,
    pair_id: pairId,
    cost_estimate: { subtotals: plan.subtotals, usd_minor: plan.usdMinor, quoted_at: plan.quotedAt },
    audience: storedAudience,
    segment_filter: plan.audience.mode === "segment" ? plan.audience.filters ?? null : null,
    audience_id: plan.expansion?.audienceId ?? null,
    audience_revision: plan.expansion?.audienceRevision ?? null,
    list_revisions: plan.expansion ? plan.expansion.listRevisions : null,
    matched_count: plan.reach.matched,
    goal_reached_count: reasons.goal_reached,
    skipped_count: reasons.opted_out,
    no_contact_count: reasons.no_phone + reasons.number_wrong,
    duplicate_count: reasons.duplicate,
    no_consent_count: reasons.no_consent,
    internal_excluded_count: reasons.internal,
    status: channel === "both" ? "draft" : status,
    scheduled_for: scheduledFor?.toISOString() ?? null,
    timezone,
    sent_by: ctx.user.id,
    client_key: clientKey,
  };
  const rows = recipients.map((r) => ({
    person_key: r.person_key,
    profile_id: r.profile_id,
    recipient_phone: r.recipient_phone,
    country: r.country,
    route: r.route,
    personalization: r.personalization,
    segments: r.segments,
    // A scheduled text is checked against the window when it starts; one sent now is held up front.
    held_until: status === "queued" ? r.held_until : null,
    optout_code: routeTakesStop(r.route) ? null : newCode(),
  }));
  const { data: created, error } = await db.rpc("admin_text_campaign_create", { p_campaign: campaign, p_recipients: rows });
  if (error || !created?.id) throw new Error(`text_campaign_create_failed:${error?.message ?? "unknown"}`);
  if (created.replayed === true) {
    return await replayedCampaign(db, { id: created.id, status: created.status, recipient_count: created.recipient_count, held_count: created.held, pair_id: created.pair_id });
  }
  const textId = String(created.id);
  let email: { id: string; will_receive?: number; status?: string } | null = null;
  if (channel === "both") {
    try {
      const emailRaw = { ...raw };
      delete emailRaw.channel;
      email = await deps.createEmailCampaign(emailRaw);
    } catch (emailError) {
      await db.from("admin_email_log").delete().eq("id", textId).eq("status", "draft");
      throw emailError;
    }
    const linkEmail = await db.from("admin_email_log").update({ pair_id: pairId }).eq("id", email.id);
    if (linkEmail.error) console.error("[admin-send-email] text: pairing the email failed", linkEmail.error.message);
    const release = await db.from("admin_email_log").update({ status }).eq("id", textId).eq("status", "draft");
    if (release.error) throw new Error(`text_campaign_release_failed:${release.error.message}`);
  }
  if (status === "queued") deps.scheduleBackground(processTextCampaignById(db, textId, deps));
  return {
    id: textId,
    channel: "text",
    status,
    recipient_count: Number(created.recipient_count ?? rows.length),
    held: Number(created.held ?? 0),
    pair_id: pairId,
    email,
    cost: { subtotals: plan.subtotals, usd_minor: plan.usdMinor },
  };
}

/** D5: the campaign a repeated request already made (and its email, for "Both"). Nothing new is created. */
async function replayedCampaign(db: Db, row: { id: unknown; status?: unknown; recipient_count?: unknown; held_count?: unknown; pair_id?: unknown }) {
  let email: { id: string; status?: string } | null = null;
  if (typeof row.pair_id === "string" && row.pair_id) {
    const { data } = await db.from("admin_email_log").select("id,status").eq("pair_id", row.pair_id).neq("id", row.id).maybeSingle();
    if (data) email = { id: String(data.id), status: String(data.status ?? "") };
  }
  return {
    id: String(row.id),
    channel: "text",
    status: String(row.status ?? ""),
    recipient_count: Number(row.recipient_count ?? 0),
    held: Number(row.held_count ?? 0),
    pair_id: typeof row.pair_id === "string" ? row.pair_id : null,
    email,
    replayed: true,
  };
}

// ─── The drain ──────────────────────────────────────────────────────────────

async function countTexts(db: Db, campaignId: string, statuses: string[]): Promise<number> {
  const { count, error } = await db.from("admin_text_recipient_deliveries")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaignId)
    .in("status", statuses);
  if (error) throw new Error(`text_count_failed:${error.message}`);
  return Number(count ?? 0);
}

async function updateRow(db: Db, id: unknown, patch: Record<string, unknown>) {
  const { error } = await db.from("admin_text_recipient_deliveries")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(`text_delivery_update_failed:${error.message}`);
}

async function suppressPhone(db: Db, phone: string) {
  const { data: existing } = await db.from("channel_suppressions")
    .select("id").eq("contact", phone).eq("channel", "sms").eq("scope", "marketing").is("brand_id", null).maybeSingle();
  if (existing) return;
  const { error } = await db.from("channel_suppressions").insert({
    contact: phone,
    channel: "sms",
    scope: "marketing",
    reason: "twilio_blacklist",
  });
  if (error) console.warn("[admin-send-email] text: suppression note", error.message);
}

type TextCampaignRow = Record<string, unknown> & { id: string; text_body?: string | null; audience?: unknown; started_at?: string | null };

/** One batch of one claimed text campaign, then its status (held keeps it sending, parked until the earliest hold). */
export async function processClaimedTextCampaign(db: Db, campaign: TextCampaignRow, deps: TextDeps) {
  const started = Date.now();
  const deadline = started + TEXT_DRAIN_BUDGET_MS;
  if (!deps.send) installSmsFetchObserver();
  const send = deps.send ?? ((input: SmsSendInput) => smsAdapter.send(input));
  const body = typeof campaign.text_body === "string" ? campaign.text_body : "";
  if (!body) {
    await db.from("admin_email_log").update({
      status: "failed", last_error: "text_body_missing", completed_at: new Date().toISOString(), processing_started_at: null,
    }).eq("id", campaign.id);
    return { campaign_id: campaign.id, ok: false, error: "text_body_missing" };
  }
  const switches = await switchesOf(deps, db);
  if (switches === null) {
    // Fail closed: nothing is texted while the switches cannot be read. The claim goes stale and is retried.
    return { campaign_id: campaign.id, ok: false, retry: true, error: "sms_switches_unavailable" };
  }
  let rates: SmsRateV1[] = [];
  try {
    rates = await ratesOf(deps, db);
  } catch (error) {
    console.warn("[admin-send-email] text: prices unreadable; the actual cost is not recorded this batch", error);
  }
  const live = smsCountryTextableFrom(switches);
  const { data: claimedRaw, error: claimError } = await db.rpc("claim_admin_text_delivery_batch", {
    p_campaign_id: campaign.id,
    p_limit: TEXT_BATCH_SIZE,
  });
  if (claimError) throw new Error(`text_claim_failed:${claimError.message}`);
  const claimed = (claimedRaw ?? []) as Array<Record<string, unknown>>;
  const settled = new Set<unknown>();
  const releaseUnsent = async () => {
    for (const row of claimed) {
      if (settled.has(row.id)) continue;
      await db.from("admin_text_recipient_deliveries").update({ status: "pending", updated_at: new Date().toISOString() })
        .eq("id", row.id).eq("status", "sending");
    }
  };
  try {
    const suppressions = await loadTextSuppressions(db);
    // People who reached the goal since the campaign was made are skipped right before their batch (as email).
    let goalReached = new Set<string>();
    const goal = deps.campaignGoal(campaign.audience);
    if (goal && claimed.length) {
      const emails = claimed
        .map((row) => String((row.personalization as { email?: unknown } | null)?.email ?? "").toLowerCase().trim())
        .filter(Boolean);
      try {
        goalReached = emails.length ? await deps.goalReachedAmong(db, goal, emails) : new Set();
      } catch (error) {
        console.error("[admin-send-email] text: goal check failed; batch released", error);
        return { campaign_id: campaign.id, ok: false, retry: true, error: "goal_check_failed" };
      }
    }
    // Pass 1: opt-outs, goal, switch and network hours, with no read of People.
    type Ready = { row: Record<string, unknown>; phone: string; country: string; route: NonNullable<ReturnType<typeof smsMarketingRouteFromSwitches>>; now: Date; personalization: { first_name?: string | null; email?: string | null } };
    const ready: Ready[] = [];
    for (const row of claimed) {
      if (Date.now() >= deadline) break;
      const phone = String(row.recipient_phone);
      const country = String(row.country);
      const personalization = (row.personalization ?? {}) as { first_name?: string | null; email?: string | null };
      const profileId = typeof row.profile_id === "string" ? row.profile_id : null;
      if (suppressions.phones.has(phone) || (profileId !== null && suppressions.userIds.has(profileId))) {
        settled.add(row.id);
        await updateRow(db, row.id, { status: "skipped_opt_out", failed_reason: null });
        continue;
      }
      if (personalization.email && goalReached.has(String(personalization.email).toLowerCase())) {
        settled.add(row.id);
        await updateRow(db, row.id, { status: "skipped_goal", failed_reason: null });
        continue;
      }
      // The route is the switches' answer now, never one sent by the caller (I-ADMIN-TEXT-ROUTE-FROM-SWITCHES).
      const route = smsMarketingRouteFromSwitches(country, switches);
      if (route === null) {
        settled.add(row.id);
        await updateRow(db, row.id, { status: "skipped_switch_off", failed_reason: "country_switched_off" });
        continue;
      }
      const now = nowOf(deps);
      const heldUntil = heldUntilFor(country, now);
      if (heldUntil !== null) {
        settled.add(row.id);
        await updateRow(db, row.id, { status: "held", held_until: heldUntil, next_attempt_at: heldUntil, failed_reason: null });
        continue;
      }
      ready.push({ row, phone, country, route, now, personalization });
    }
    // D6: consent is read again (a held or scheduled row can wait hours), once per drain run and only for the people
    // about to be texted: a run that only holds or skips reads nothing. If it can't be read, nobody here is texted;
    // they go back to pending for the next run.
    let consentNow = new Map<string, string>();
    if (ready.length) {
      try {
        consentNow = await (deps.readConsent ?? readConsentNow)(db, ready.map((item) => String(item.row.person_key ?? "")).filter(Boolean));
      } catch (error) {
        console.error("[admin-send-email] text: consent check failed; batch released", error);
        return { campaign_id: campaign.id, ok: false, retry: true, error: "consent_check_failed" };
      }
    }
    // Pass 2: send.
    for (const { row, phone, country, route, now, personalization } of ready) {
      if (Date.now() >= deadline) break;
      settled.add(row.id);
      if (consentNow.get(String(row.person_key ?? "")) !== "yes") {
        await updateRow(db, row.id, { status: "skipped_opt_out", failed_reason: "consent_withdrawn" });
        continue;
      }
      let code = typeof row.optout_code === "string" && row.optout_code ? row.optout_code : null;
      if (!routeTakesStop(route) && code === null) {
        code = (deps.newCode ?? (() => newOptOutCode()))();
        await updateRow(db, row.id, { optout_code: code });
      }
      const attemptsUsed = Number(row.attempts ?? 0) + 1;
      const { result, observation } = await observeCall(() => send({
        to: phone,
        brandName: "Mingla",
        message: personalizeTextBody(body, personalization.first_name ?? null),
        messageType: "marketing",
        marketingRoute: route,
        messagingServiceSid: marketingServiceSidFor(country, switches),
        stopFooterOwnLine: true,
        ...(routeTakesStop(route) || code === null ? {} : { optOutLink: optOutLinkFor(code) }),
        now,
        // Recorded before any provider call, so a run cut off mid-send never sends this number again.
        beforeProviderIo: async () => {
          await updateRow(db, row.id, { attempts: attemptsUsed, provider_attempted_at: new Date().toISOString() });
        },
      }));
      const outcome = textOutcome(result, attemptsUsed, observation);
      switch (outcome.kind) {
        case "accepted": {
          const rate = smsRateForPhone(phone, rates, live);
          const segments = outcome.segments ?? Number(row.segments ?? 1);
          await updateRow(db, row.id, {
            status: "accepted",
            provider: outcome.provider,
            provider_message_id: outcome.providerMessageId,
            segments: Math.min(Math.max(segments, 1), 3),
            cost_minor: rate ? textCostMinor(segments, rate) : null,
            currency: rate ? rate.currency : null,
            accepted_at: new Date().toISOString(),
            failed_reason: null,
          });
          break;
        }
        case "held":
          await updateRow(db, row.id, { status: "held", held_until: outcome.until, next_attempt_at: outcome.until, failed_reason: null });
          break;
        case "skipped_switch_off":
          await updateRow(db, row.id, { status: "skipped_switch_off", failed_reason: outcome.reason });
          break;
        case "retry":
          await updateRow(db, row.id, {
            status: "retrying",
            provider_attempted_at: null,
            next_attempt_at: new Date(Date.now() + Math.pow(2, attemptsUsed) * 60_000).toISOString(),
            failed_reason: outcome.reason,
          });
          break;
        case "failed":
          await updateRow(db, row.id, { status: "failed", provider_attempted_at: null, failed_reason: outcome.reason });
          if (outcome.suppress) await suppressPhone(db, phone);
          break;
      }
    }
  } finally {
    await releaseUnsent();
  }
  return await settleTextCampaign(db, campaign.id, nowOf(deps));
}

/** The campaign's status from its rows: held or pending keep it sending (parked until the earliest is due). */
export async function settleTextCampaign(db: Db, campaignId: string, now: Date = new Date()) {
  const [sent, failed, skipped, unfinished, held] = await Promise.all([
    countTexts(db, campaignId, ["accepted", "delivered"]),
    countTexts(db, campaignId, ["failed"]),
    countTexts(db, campaignId, ["skipped_opt_out", "skipped_goal", "skipped_switch_off"]),
    countTexts(db, campaignId, ["pending", "sending", "retrying", "held"]),
    countTexts(db, campaignId, ["held"]),
  ]);
  if (unfinished > 0) {
    const { data: dueRows, error } = await db.from("admin_text_recipient_deliveries")
      .select("next_attempt_at")
      .eq("campaign_id", campaignId)
      .in("status", ["pending", "sending", "retrying", "held"])
      .order("next_attempt_at", { ascending: true })
      .limit(1);
    if (error) throw new Error(`text_due_read_failed:${error.message}`);
    // One clock for the whole drain: the same "now" that held the rows decides whether they are parked.
    const earliest = Date.parse(String((dueRows ?? [])[0]?.next_attempt_at ?? "")) || now.getTime();
    const parked = earliest > now.getTime();
    await db.from("admin_email_log").update({
      status: parked ? "sending" : "queued",
      sent_count: sent,
      failed_count: failed,
      skipped_count: skipped,
      held_count: held,
      processing_started_at: parked ? new Date(earliest - STALE_CLAIM_MS).toISOString() : null,
    }).eq("id", campaignId);
    return { campaign_id: campaignId, sent, failed, skipped, held, pending: unfinished };
  }
  const finalStatus = failed === 0 ? "completed" : sent === 0 ? "failed" : "partial";
  await db.from("admin_email_log").update({
    status: finalStatus,
    sent_count: sent,
    failed_count: failed,
    skipped_count: skipped,
    held_count: 0,
    completed_at: new Date().toISOString(),
    processing_started_at: null,
  }).eq("id", campaignId);
  return { campaign_id: campaignId, status: finalStatus, sent, failed, skipped, held: 0, pending: 0 };
}

async function processTextCampaignById(db: Db, campaignId: string, deps: TextDeps) {
  const at = new Date().toISOString();
  const { data } = await db.from("admin_email_log")
    .update({ status: "sending", started_at: at, processing_started_at: at })
    .eq("id", campaignId)
    .eq("channel", "text")
    .eq("status", "queued")
    .select("*")
    .maybeSingle();
  return data ? await processClaimedTextCampaign(db, data as TextCampaignRow, deps) : { campaign_id: campaignId, claimed: false };
}

/** process_due: one text campaign per run (the email drain is unchanged and never claims a text). */
export async function processDueTextCampaign(db: Db, deps: TextDeps) {
  const { data: campaignId, error } = await db.rpc("claim_due_admin_text_campaign");
  if (error) throw new Error(`text_campaign_claim_failed:${error.message}`);
  if (!campaignId) return { claimed: false };
  const { data: campaign, error: fetchError } = await db.from("admin_email_log").select("*").eq("id", campaignId).single();
  if (fetchError || !campaign) throw new Error(`text_campaign_fetch_failed:${fetchError?.message ?? "unknown"}`);
  return await processClaimedTextCampaign(db, campaign as TextCampaignRow, deps);
}

// ─── Send test to me (§5.5): the sending admin's own verified phone only ─────

export const TEXT_TEST_LIMIT_PER_HOUR = 5;
/** An opt-out code no delivery has: the test's link opens "This link isn't valid", never someone's opt-out. */
const TEST_OPTOUT_CODE = "00000000";

async function authPhoneNow(db: Db, userId: string): Promise<{ phone: string | null; verified: boolean }> {
  const { data, error } = await db.auth.admin.getUserById(userId);
  if (error) throw new Error(`text_test_phone_read_failed:${error.message}`);
  const user = data?.user ?? {};
  const raw = typeof user.phone === "string" && user.phone ? (user.phone.startsWith("+") ? user.phone : `+${user.phone}`) : null;
  return { phone: raw, verified: Boolean(user.phone_confirmed_at) };
}

/**
 * One test of a text campaign, to the person asking (full admins), at their own verified phone, through the same
 * adapter and route as a real send, marked [Test]. It shares the hourly test limit with email tests (the same
 * reserve row), and nothing is written to the campaign's ledger.
 */
export async function sendTextTest(ctx: TextActionContext, raw: Record<string, unknown>) {
  const { supabase: db, deps } = ctx;
  if (!(await deps.isAdminCaller(ctx.userClient))) throw new TextError("text_admin_only");
  const id = typeof raw.campaignId === "string" ? raw.campaignId.trim() : "";
  if (!UUID.test(id)) throw new Error("campaign_id_invalid");
  const { data: row, error } = await db.from("admin_email_log").select("id,channel,text_body").eq("id", id).maybeSingle();
  if (error) throw new Error(`campaign_read_failed:${error.message}`);
  if (!row) throw new Error("campaign_not_found");
  if (row.channel !== "text") throw new Error("not_a_text");
  const mine = await (deps.authPhone ?? authPhoneNow)(db, ctx.user.id);
  if (!mine.phone || !mine.verified) throw new TextError("text_test_phone_missing");
  const number = validTextNumber(mine.phone);
  if (!number.ok) throw new TextError("text_test_phone_missing");
  const switches = await switchesOf(deps, db);
  const route = smsMarketingRouteFromSwitches(number.country, switches);
  if (route === null) throw new TextError("text_test_country_off", { country: number.country });
  const { data: reservation, error: reserveError } = await db.rpc("issue_4419_admin_email_test_send_reserve", {
    p_actor: ctx.user.id,
    p_actor_email: ctx.user.email,
    p_campaign: id,
    p_limit: TEXT_TEST_LIMIT_PER_HOUR,
    p_from_snapshot: false,
  });
  if (reserveError) throw new Error(`test_send_count_failed:${reserveError.message}`);
  if (!reservation) throw new TextError("test_send_limit");
  if (!deps.send) installSmsFetchObserver();
  const send = deps.send ?? ((input: SmsSendInput) => smsAdapter.send(input));
  const result = await send({
    to: number.phone,
    brandName: "Mingla",
    message: `[Test] ${personalizeTextBody(String(row.text_body ?? ""), null)}`,
    messageType: "marketing",
    marketingRoute: route,
    messagingServiceSid: marketingServiceSidFor(number.country, switches),
    stopFooterOwnLine: true,
    // The test's opt-out line is labelled a sample: its code belongs to no delivery.
    ...(routeTakesStop(route) ? {} : { optOutLink: `${optOutLinkFor(TEST_OPTOUT_CODE)} (sample link in this test)` }),
    now: nowOf(deps),
  });
  if (result.status === "sent") return { sent: true, to: maskPhone(number.phone) };
  if (result.status === "deferred") return { sent: false, held_until: result.retryAfter ?? null, to: maskPhone(number.phone) };
  throw new TextError(`text_test_failed`, { reason: result.error ?? result.status });
}

// ─── Emails tab: list, detail, opt-outs ─────────────────────────────────────

const LIST_FILTERS = new Set(["all", "scheduled", "sending", "sent", "attention", "cancelled"]);
const CHANNELS = new Set(["all", "email", "text"]);

/** The Emails tab with the channel filter: the same read as list_campaigns, plus channel and text counts. */
export async function listMessages(db: Db, raw: Record<string, unknown>, ctx: { isAdmin: boolean }) {
  const filter = typeof raw.filter === "string" && LIST_FILTERS.has(raw.filter) ? raw.filter : "all";
  const channel = typeof raw.channel === "string" && CHANNELS.has(raw.channel) ? raw.channel : "all";
  const pageRaw = Number(raw.page ?? 0);
  const page = Number.isInteger(pageRaw) && pageRaw >= 0 && pageRaw <= 10_000 ? pageRaw : 0;
  const { data, error } = await db.rpc("issue_4419_admin_email_list", {
    p_filter: filter,
    p_query: subjectSearchPattern(raw.query),
    p_admin: ctx.isAdmin,
    p_limit: TEXT_LIST_PAGE_SIZE,
    p_offset: page * TEXT_LIST_PAGE_SIZE,
    p_channel: channel,
  });
  if (error) throw new Error(`campaign_list_failed:${error.message}`);
  const result = (data ?? {}) as { rows?: Array<Record<string, unknown>>; counts?: Record<string, number>; total?: number };
  const sourceRows = Array.isArray(result.rows) ? result.rows : [];
  const emailIds = sourceRows.filter((row) => row.channel !== "text").map((row) => String(row.id));
  const engagement = new Map<string, { delivered: number; opened_unique: number }>();
  if (emailIds.length) {
    const read = await db.rpc("issue_4419_admin_email_engagement_counts", { p_campaign_ids: emailIds });
    if (read.error) console.error("[admin-send-email] engagement counts failed", read.error.message);
    for (const row of (Array.isArray(read.data) ? read.data : []) as Array<Record<string, unknown>>) {
      engagement.set(String(row.campaign_id), { delivered: Number(row.delivered ?? 0), opened_unique: Number(row.opened_unique ?? 0) });
    }
  }
  const rows = sourceRows.map((row) => {
    const { state, label } = campaignState({ status: String(row.status ?? ""), started_at: (row.started_at as string | null) ?? null });
    const recipientCount = Number(row.recipient_count ?? 0);
    const skipped = Number(row.skipped_count ?? 0);
    const counts = engagement.get(String(row.id));
    const isText = row.channel === "text";
    return {
      id: row.id,
      channel: isText ? "text" : "email",
      pair_id: row.pair_id ?? null,
      subject: isText ? (row.text_preview ?? row.subject) : row.subject,
      preheader: isText ? null : row.preheader ?? null,
      thumb_url: isText ? null : row.thumb_url ?? null,
      audience: row.audience ?? null,
      segment_filter: row.segment_filter ?? null,
      recipient_type: row.recipient_type,
      to_label: null,
      by_name: row.by_name ?? null,
      state,
      state_label: label,
      scheduled_for: row.scheduled_for ?? null,
      timezone: row.timezone ?? "UTC",
      created_at: row.created_at ?? null,
      started_at: row.started_at ?? null,
      completed_at: row.completed_at ?? null,
      matched: Number(row.matched ?? 0),
      will_receive: isText ? recipientCount : Math.max(recipientCount - skipped, 0),
      accepted: Number(row.accepted ?? 0),
      failed: Number(row.failed ?? 0),
      has_snapshot: row.has_snapshot === true,
      delivered: isText ? null : counts?.delivered ?? null,
      opened_unique: isText ? null : counts?.opened_unique ?? null,
      text_max_segments: isText ? Number(row.text_max_segments ?? 1) : null,
      text_counts: isText ? row.text_counts ?? null : null,
    };
  });
  return {
    rows,
    counts: {
      all: Number(result.counts?.all ?? 0),
      scheduled: Number(result.counts?.scheduled ?? 0),
      sending: Number(result.counts?.sending ?? 0),
      sent: Number(result.counts?.sent ?? 0),
      attention: Number(result.counts?.attention ?? 0),
      cancelled: Number(result.counts?.cancelled ?? 0),
    },
    total: Number(result.total ?? 0),
    page,
    page_size: TEXT_LIST_PAGE_SIZE,
    channel,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** One text campaign's page (SC-12). Admins see every text; teammates only scheduled ones (as email). */
export async function textCampaignDetail(db: Db, raw: Record<string, unknown>, ctx: { isAdmin: boolean }) {
  const id = typeof raw.campaignId === "string" ? raw.campaignId.trim() : "";
  if (!UUID.test(id)) throw new Error("campaign_id_invalid");
  const { data: row, error } = await db.from("admin_email_log")
    .select("id,channel,text_body,text_max_segments,text_encoding,status,audience,pair_id,cost_estimate,held_count,recipient_count,matched_count,goal_reached_count,skipped_count,no_contact_count,duplicate_count,no_consent_count,internal_excluded_count,sent_count,failed_count,sent_by,created_at,scheduled_for,timezone,started_at,completed_at,last_error")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`campaign_read_failed:${error.message}`);
  if (!row) throw new Error("campaign_not_found");
  if (row.channel !== "text") throw new Error("not_a_text");
  if (!ctx.isAdmin && row.status !== "scheduled") throw new TextError("email_admin_only");
  const [summary, partner, byName] = await Promise.all([
    db.rpc("admin_text_delivery_summary", { p_campaign_id: id }),
    row.pair_id
      ? db.from("admin_email_log").select("id,channel,subject,status").eq("pair_id", row.pair_id).neq("id", id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    db.rpc("issue_4383_person_label", { p_user_id: row.sent_by }),
  ]);
  if (summary.error) throw new Error(`text_summary_failed:${summary.error.message}`);
  const { state, label } = campaignState({ status: String(row.status ?? ""), started_at: row.started_at ?? null });
  return {
    campaign: { ...row, state, state_label: label, by_name: byName.error ? null : byName.data ?? null },
    delivery: summary.data,
    partner: partner.data ?? null,
    sample: { nigeria: finalTextFor(String(row.text_body ?? ""), "Maya", "termii"), toll_free: finalTextFor(String(row.text_body ?? ""), "Maya", "toll_free") },
  };
}

const HOW_WORDS: Record<string, string> = {
  admin_text_link: "Opt-out link",
  stop_keyword: "Replied STOP",
  twilio_blacklist: "Network said DND",
  manual: "Added by the team",
  unsubscribe: "Opt-out page",
  complaint: "Complaint",
  bounce: "Number not reachable",
};

/** "+234 803 ••• 4412": calling code, first three, last four. */
export function maskPhone(phone: string): string {
  const e164 = normalizeE164(phone);
  if (!e164) return "•••";
  const country = smsMarketingCountry(e164);
  const cc = (country && NATIONAL_LENGTHS[country]?.cc) || e164.slice(1, e164.length > 12 ? 3 : 2);
  const national = e164.slice(1 + cc.length);
  return `+${cc} ${national.slice(0, 3)} ••• ${national.slice(-4)}`;
}

/** The Unsubscribes tab's Text list (read-only in v1, §5.7). Full admins only. */
export async function listTextOptOuts(db: Db, raw: Record<string, unknown>) {
  const pageRaw = Number(raw.page ?? 0);
  const page = Number.isInteger(pageRaw) && pageRaw >= 0 && pageRaw <= 10_000 ? pageRaw : 0;
  const size = 50;
  const digits = typeof raw.query === "string" ? raw.query.replace(/[^0-9]/g, "").slice(0, 15) : "";
  let query = db.from("channel_suppressions")
    .select("id,contact,user_id,scope,reason,created_at", { count: "exact" })
    .eq("channel", "sms")
    .order("created_at", { ascending: false })
    .range(page * size, page * size + size - 1);
  if (digits) query = query.ilike("contact", `%${digits}%`);
  const { data, error, count } = await query;
  if (error) throw new Error(`text_optouts_failed:${error.message}`);
  const rows = (data ?? []) as Array<{ id: string; contact?: string | null; user_id?: string | null; scope: string; reason: string; created_at: string }>;
  const ids = rows.map((r) => r.user_id).filter((v): v is string => typeof v === "string");
  const phones = rows.map((r) => normalizeE164(r.contact ?? null)).filter((v): v is string => v !== null);
  const names = new Map<string, string>();
  if (ids.length || phones.length) {
    const filters = [ids.length ? `id.in.(${ids.join(",")})` : "", phones.length ? `phone.in.(${phones.map((p) => `"${p}"`).join(",")})` : ""].filter(Boolean).join(",");
    const { data: people } = await db.from("profiles").select("id,phone,display_name").or(filters);
    for (const person of (people ?? []) as Array<{ id: string; phone?: string | null; display_name?: string | null }>) {
      if (person.display_name) {
        names.set(person.id, person.display_name);
        if (person.phone) names.set(person.phone, person.display_name);
      }
    }
  }
  const { count: total } = await db.from("channel_suppressions").select("id", { count: "exact", head: true }).eq("channel", "sms");
  return {
    rows: rows.map((r) => {
      const phone = normalizeE164(r.contact ?? null);
      return {
        id: r.id,
        name: (r.user_id && names.get(r.user_id)) || (phone && names.get(phone)) || null,
        number: phone ? maskPhone(phone) : null,
        country: phone ? smsMarketingCountry(phone) : null,
        how: HOW_WORDS[r.reason] ?? r.reason,
        scope: r.scope === "all" ? "All texts" : r.scope === "marketing" ? "Marketing texts" : "Service texts",
        when: r.created_at,
      };
    }),
    total: Number(count ?? 0),
    opted_out: Number(total ?? 0),
    page,
    page_size: size,
  };
}

// ─── Dispatch ───────────────────────────────────────────────────────────────

/** index.ts hands every request here first; null means "not a text action". */
export async function handleTextAction(
  action: string,
  body: Record<string, unknown>,
  ctx: TextActionContext,
): Promise<{ status: number; json: unknown } | null> {
  const isTextCreate = action === "create_campaign" && (body.channel === "text" || body.channel === "both");
  const known = isTextCreate || ["text_estimate", "list_messages", "text_campaign_detail", "text_optouts", "text_send_test"].includes(action) ||
    action === "update_scheduled_campaign";
  if (!known) return null;
  try {
    if (action === "update_scheduled_campaign") {
      const id = typeof body.campaignId === "string" ? body.campaignId.trim() : "";
      if (!UUID.test(id)) return null;
      const { data } = await ctx.supabase.from("admin_email_log").select("channel").eq("id", id).maybeSingle();
      if (data?.channel !== "text") return null;
      throw new TextError("text_edit_cancel_instead");
    }
    if (action === "text_estimate") {
      return { status: 200, json: estimateResponse(await buildTextPlan(ctx, body)) };
    }
    if (isTextCreate) {
      return { status: 201, json: { campaign: await createTextCampaign(ctx, body) } };
    }
    if (action === "text_send_test") return { status: 200, json: await sendTextTest(ctx, body) };
    const isAdmin = await ctx.deps.isAdminCaller(ctx.userClient);
    if (action === "list_messages") return { status: 200, json: await listMessages(ctx.supabase, body, { isAdmin }) };
    if (action === "text_campaign_detail") return { status: 200, json: await textCampaignDetail(ctx.supabase, body, { isAdmin }) };
    if (!isAdmin) throw new TextError("text_admin_only");
    return { status: 200, json: await listTextOptOuts(ctx.supabase, body) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const details = (error as { details?: unknown })?.details;
    const extra = details && typeof details === "object" ? details as Record<string, unknown> : {};
    return { status: textErrorStatus(message), json: { ...extra, error: message } };
  }
}
