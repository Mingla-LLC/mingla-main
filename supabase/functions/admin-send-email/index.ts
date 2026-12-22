import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  createClient,
  type SupabaseClient,
} from "https://esm.sh/@supabase/supabase-js@2";
import {
  assertNotResendSandbox,
  formatSenderHeader,
  renderTransactionalEmail,
  type SenderIdentity,
} from "../_shared/email/index.ts";
import { signUnsubscribeToken } from "../_shared/marketingTokens.ts";
import {
  BlogPostBlockError,
  listBlogPostOptions,
  resolveBlogPostBlocks,
  snapshotsFromResolved,
} from "../_shared/email/blogPostBlock.ts";
import {
  assertSupportedPersonalization,
  type AudienceBase,
  type AudienceDefinition,
  type ExpandedAudience,
  campaignFailureCode,
  campaignState,
  documentPlainText,
  fallbackPersonalization,
  legacyBodyDocument,
  type FilterObject,
  normalizeAudience,
  normalizeAudienceFilter,
  normalizedValidEmail,
  personalizeDocument,
  maskEmail,
  personalizeText,
  rebuildFromStoredSnapshots,
  type RecipientProfile,
  SAMPLE_RECIPIENT,
  snapshotAudience,
  storedRenderedDocument,
  subjectSearchPattern,
  validateDocument,
  versionedDocument,
} from "./model.ts";
import type { EmailContentBlock } from "../_shared/email/types.ts";
import {
  type CardSendDeps,
  handleCardPreview,
  handleCardEmailHtml,
  handleCardSignatures,
  handleCardSend,
} from "./cardSend.ts";
import { makeGmailApi, type SenderChoices } from "./gmailSend.ts";
import {
  enqueueDeliverabilityAlert,
  guardBlocked,
  hourKey,
  loadDeliverabilityConfig,
} from "../marketing-send/deliverability.ts";
import {
  CAMPAIGN_SENDER_DOMAIN,
  isCampaignSenderDomain,
  NEWS_SENDER_DOMAIN,
} from "../_shared/email/brandCampaignSender.ts";
import { parseDriveCredentialBundle } from "../brand-group-files/drive.ts";
import {
  adminCampaignDomain,
  type AdminCampaignDomain,
  type CampaignSenderOption,
  campaignSenderOptions,
  DEFAULT_SENDER_KEY,
  MANAGE_SENDERS_HREF,
  resolveCampaignSender,
  senderNeedsFacts,
  senderStillAllowed,
} from "./senderChoice.ts";
import {
  applyDirectoryFilters,
  appStatusLabel,
  DIRECTORY_COLUMNS,
  type DirectoryRow,
  directoryRowToRecipient,
  isLeadsAudience,
  leadsAuditAudience,
  leadsLimitError,
  loadLeadRecipients,
  requiresMarketingConsent,
} from "./audience.ts";
// #4959 Admin texts: every text action lives in ./text.ts; this file only dispatches to it.
import { handleTextAction, processDueTextCampaign, type TextDeps } from "./text.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";

// #4419 (Seth, 13 Nov): Admin campaigns send from campaigns.usemingla.com,
// the domain whose open tracking already works, so delivered / opened /
// clicked come back for them. Ticket and system email keep usemingla.com
// (_shared/email/senders.ts); no provider setting changes here.
export const ADMIN_SENDER: SenderIdentity = {
  name: "Mingla",
  address: "hello@campaigns.usemingla.com",
};
const ADMIN_REPLY_TO = "noreply@usemingla.com";
const ADMIN_BLAST_BRAND_ID = "00000000-0000-4000-8000-372000000002";
const BRANDED_UNSUBSCRIBE_LINK_ORIGIN = "https://usemingla.com/unsubscribe";
const RECIPIENT_PAGE_SIZE = 1000;
const DELIVERY_BATCH_SIZE = 40;

// #4419 follow-up: Resend allows this account 10 requests a second across
// EVERYTHING that sends from it (host marketing, ticket email, Admin email).
// A drain of 40 in groups of 5 with no spacing burst past that and Resend
// answered 429 "too many requests" to 313 people. Admin email takes half the
// allowance, one request at a time, spaced so it can never exceed it.
export const RESEND_ACCOUNT_LIMIT_PER_SECOND = 10;
export const ADMIN_SEND_REQUESTS_PER_SECOND = 5;
export const ADMIN_SEND_MIN_INTERVAL_MS = Math.ceil(
  1000 / ADMIN_SEND_REQUESTS_PER_SECOND,
);
/** A 429 is retried in this run twice (1s, 3s, or Resend's Retry-After). */
const RATE_LIMIT_INLINE_BACKOFF_MS = [1000, 3000];
/**
 * A 429 never fails a person for rate alone; after this long since sending of
 * THEIR campaign began (campaign.started_at, never the time it was created or
 * scheduled for) it does.
 */
const RATE_LIMIT_GIVE_UP_MS = 24 * 3_600_000;
/**
 * One drain run must end well inside the cron minute and Supabase's limits
 * (150 s idle, 400 s wall clock): stop starting sends after this long, and cap
 * one provider call so a run always returns by about 50 s. Every 429 wait is
 * counted against it; a wait longer than what is left defers the person.
 */
export const DRAIN_BUDGET_MS = 40_000;
const PROVIDER_CALL_TIMEOUT_MS = 8_000;
/** claim_due_admin_email_campaign re-claims a "sending" campaign this long after processing_started_at. */
const STALE_CLAIM_MS = 10 * 60_000;
const RATE_LIMIT_MIN_DEFER_SECONDS = 60;
/** Unreadable saved copy: this many tries, 10 minutes more apart each time. */
export const SNAPSHOT_MAX_ATTEMPTS = 5;
const SNAPSHOT_RETRY_STEP_MS = 10 * 60_000;

/** Clock and sleep the pacer uses; tests replace them to prove the math. */
export const pacing = {
  now: (): number => Date.now(),
  sleep: (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms)),
  minIntervalMs: ADMIN_SEND_MIN_INTERVAL_MS,
};
// Pacing is per isolate on purpose. One drain is one campaign, finishes inside
// DRAIN_BUDGET_MS (so before the next cron tick), and the drain RPC only
// hands out one campaign per tick, so two drains overlap only when an admin's
// "send now" runs beside a tick. Worst case that is two isolates at 5/s = the
// account's 10/s, and a 429 there is deferred, never failed.
let nextSendAt = 0;
/** Reserve the next send slot and wait for it: sends start >= minIntervalMs apart. */
export async function paceSend(): Promise<void> {
  const now = pacing.now();
  const start = Math.max(now, nextSendAt);
  nextSendAt = start + pacing.minIntervalMs;
  if (start > now) await pacing.sleep(start - now);
}
export function resetSendPacer(): void {
  nextSendAt = 0;
}

/** Resend's Retry-After in seconds, bounded to something a drain can hold. */
export function boundedRetryAfterSeconds(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(Math.max(Math.ceil(n), 1), 21_600);
}
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type ServiceClient = SupabaseClient;
interface CampaignRecord {
  id: string;
  subject: string;
  body: string;
  body_document: unknown;
  /** #4419: set once, when the first batch saved the exact copy. */
  rendered_at?: string | null;
  rendered_document?: unknown;
  /** Provider-accepted so far (updated after every batch). */
  sent_count?: number | null;
  /** How many times the saved copy could not be read; capped at SNAPSHOT_MAX_ATTEMPTS. */
  snapshot_attempts?: number | null;
  /** When sending of this campaign began (set by the first claim). */
  started_at?: string | null;
  /** #4452: the stored audience; a lead reply honours only a full opt-out. */
  audience?: unknown;
  /** #4959: the sender chosen and reviewed (null on campaigns made before #4959: ADMIN_SENDER). */
  from_key?: string | null;
  from_name?: string | null;
  from_email?: string | null;
  reply_to?: string | null;
  sent_by?: string | null;
}

/** #4959: the sender a campaign row goes out from: what it stored, else (older rows) ADMIN_SENDER. */
export function campaignSender(row: { from_key?: unknown; from_name?: unknown; from_email?: unknown; reply_to?: unknown }): {
  sender: SenderIdentity;
  replyTo: string;
} {
  const email = typeof row.from_email === "string" ? row.from_email.trim() : "";
  const stored = typeof row.from_key === "string" && row.from_key && email;
  if (!stored) return { sender: ADMIN_SENDER, replyTo: ADMIN_REPLY_TO };
  const name = typeof row.from_name === "string" && row.from_name.trim() ? row.from_name.trim() : ADMIN_SENDER.name;
  const replyTo = typeof row.reply_to === "string" && row.reply_to.trim() ? row.reply_to.trim() : ADMIN_REPLY_TO;
  return { sender: { name, address: email }, replyTo };
}

/** #4959: an error whose response carries extra fields (audience_changed, count_changed). */
export class DetailedError extends Error {
  details: Record<string, unknown>;
  constructor(message: string, details: Record<string, unknown>) {
    super(message);
    this.name = "DetailedError";
    this.details = details;
  }
}

/**
 * #4419 (tester P2-1) — a copy problem is final only when it can't get
 * better: the first save was refused (D7: send nothing) or the stored copy is
 * unreadable. A failed read of a copy that exists is a blip: the campaign is
 * handed back to the drain to retry, never failed halfway.
 */
class SnapshotError extends Error {
  retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "SnapshotError";
    this.retryable = retryable;
  }
}

/** Legacy API segment names retained only for compatibility; unknown values fail closed. */
const SUPPORTED_SEGMENT_TYPES = new Set([
  "all",
  "country",
  "onboarding",
  "status",
]);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getUnsubscribeOrigin(): string {
  const override = Deno.env.get("MINGLA_UNSUBSCRIBE_LINK_ORIGIN");
  return override?.trim()
    ? override.replace(/\/+$/, "")
    : BRANDED_UNSUBSCRIBE_LINK_ORIGIN;
}

function assertSupportedSegment(
  segment: { type?: string } | null | undefined,
): string | null {
  const type = segment?.type ?? "all";
  return SUPPORTED_SEGMENT_TYPES.has(type)
    ? null
    : `unsupported_segment:${type}`;
}

function legacySegmentAudience(
  segment: Record<string, unknown> | null | undefined,
): AudienceDefinition {
  const type = typeof segment?.type === "string" ? segment.type : "all";
  if (type === "all") return { mode: "everyone", filters: {} };
  if (type === "country") {
    return {
      mode: "segment",
      filters: { country: String(segment?.country ?? "all") },
    };
  }
  if (type === "onboarding") {
    return {
      mode: "segment",
      filters: {
        onboarding: segment?.onboarding === "completed"
          ? "completed"
          : "incomplete",
      },
    };
  }
  if (type === "status") {
    return {
      mode: "segment",
      filters: {
        accountStatus: segment?.status === "active" ? "active" : "inactive",
      },
    };
  }
  throw new Error(`unsupported_segment:${type}`);
}

/**
 * #4226 — every audience reads the admin-only people list
 * (admin_people_directory), the one the People page uses, so Explorer / Host
 * mean the same thing here as there and ticket buyers and host contacts with
 * no account can be reached. Everyone is the whole list. Filters live in
 * ./audience.ts.
 */
export async function loadDirectoryRows(
  supabase: ServiceClient,
  audience: AudienceDefinition | null,
): Promise<DirectoryRow[]> {
  const rows: DirectoryRow[] = [];
  for (let offset = 0;; offset += RECIPIENT_PAGE_SIZE) {
    // #4226 Phase 2: a People filter reads the one shared filter function.
    const peopleFilter = audience?.mode === "people";
    // #4959: a play, saved audience or list reads admin_audience_resolve with the server-expanded definition
    // (same columns, order and paging), each row flagged goal_reached.
    const audienceMode = audience?.mode === "audience";
    if (audienceMode && !audience?.expanded) throw new Error("audience_not_expanded");
    let query = (audienceMode
      ? supabase.rpc("admin_audience_resolve", { p_def: audience?.expanded })
      : peopleFilter
      ? supabase.rpc("admin_people_filter", { p_filters: audience?.people ?? {} })
      : supabase.rpc("admin_people_directory"))
      .select(audienceMode
        ? `${DIRECTORY_COLUMNS},goal_reached,from_list`
        : peopleFilter
        ? `${DIRECTORY_COLUMNS},from_list`
        : DIRECTORY_COLUMNS)
      .order("person_key", { ascending: true })
      .range(offset, offset + RECIPIENT_PAGE_SIZE - 1);
    if (audience && !peopleFilter && !audienceMode) query = applyDirectoryFilters(query, audience);
    const { data, error } = await query;
    if (error) throw new Error(`audience_query_failed:${error.message}`);
    const page = (data ?? []) as DirectoryRow[];
    rows.push(...page);
    if (page.length < RECIPIENT_PAGE_SIZE) break;
  }
  return rows;
}

/** #4452: the caller's own client and id, needed only by the leads modes. */
export type LeadsContext = { actorId: string; caller: ServiceClient };

async function loadAudienceProfiles(
  supabase: ServiceClient,
  audience: AudienceDefinition,
  leads?: LeadsContext,
): Promise<{ recipients: RecipientProfile[]; goalReached: number }> {
  if (isLeadsAudience(audience)) {
    if (!leads) throw new Error("leads_access_denied");
    return { recipients: await loadLeadRecipients(supabase, audience, leads.actorId, leads.caller), goalReached: 0 };
  }
  const rows = await loadDirectoryRows(supabase, audience);
  // #4959: people who already reached the goal are left out before the snapshot and counted by that reason.
  const kept = rows.filter((row) => (row as { goal_reached?: unknown }).goal_reached !== true);
  return { recipients: kept.map(directoryRowToRecipient), goalReached: rows.length - kept.length };
}

// ─── #4959: saved audiences, plays and lists ─────────────────────────────────

type AudienceListRow = { id: string; name?: string | null; revision: number; archived_at?: string | null };
type SavedRow = {
  id: string;
  kind: string;
  name: string;
  revision: number;
  archived_at?: string | null;
  updated_by?: string | null;
  updated_at?: string | null;
  definition?: { lists?: string[]; exclude_lists?: string[]; rules?: FilterObject[] } | null;
  goal?: FilterObject | null;
};

export interface Expansion {
  expanded: ExpandedAudience;
  audienceId: string | null;
  audienceRevision: number | null;
  listRevisions: Record<string, number>;
  name: string;
}

async function readLists(supabase: ServiceClient, ids: string[]): Promise<Map<string, AudienceListRow>> {
  const out = new Map<string, AudienceListRow>();
  if (!ids.length) return out;
  const { data, error } = await supabase.from("admin_audience_lists").select("id,name,revision,archived_at").in("id", ids);
  if (error) throw new Error(`audience_read_failed:${error.message}`);
  for (const row of (data ?? []) as AudienceListRow[]) out.set(String(row.id), row);
  return out;
}

/**
 * #4959 §6.1 — turn the composer's { base, rules } into what the database resolves, reading the saved audience or
 * list with the service client. A revision that is no longer current is audience_changed (409), so a count and a
 * send never use different audiences.
 */
export async function expandAudience(supabase: ServiceClient, audience: AudienceDefinition): Promise<Expansion> {
  const base = audience.base as AudienceBase;
  const added = audience.rules ?? [];
  if (base.kind === "list") {
    const lists = await readLists(supabase, [base.id]);
    const list = lists.get(base.id);
    if (!list || list.archived_at) throw new Error("audience_not_found");
    if (Number(list.revision) !== base.revision) {
      throw new DetailedError("audience_changed", { current_revision: Number(list.revision), kind: "list" });
    }
    return {
      expanded: { lists: [{ id: base.id, revision: base.revision }], exclude_lists: [], rules: added, goal: null },
      audienceId: null,
      audienceRevision: null,
      listRevisions: { [base.id]: base.revision },
      name: String(list.name ?? "List"),
    };
  }
  const { data, error } = await supabase.from("admin_audiences")
    .select("id,kind,name,revision,archived_at,updated_by,updated_at,definition,goal")
    .eq("id", base.id)
    .maybeSingle();
  if (error) throw new Error(`audience_read_failed:${error.message}`);
  const saved = data as SavedRow | null;
  if (!saved || saved.archived_at) throw new Error("audience_not_found");
  if (Number(saved.revision) !== base.revision) {
    throw new DetailedError("audience_changed", {
      current_revision: Number(saved.revision),
      updated_by: saved.updated_by ?? null,
      updated_at: saved.updated_at ?? null,
      kind: saved.kind,
    });
  }
  const includeIds = (saved.definition?.lists ?? []).map(String);
  const excludeIds = (saved.definition?.exclude_lists ?? []).map(String);
  const lists = await readLists(supabase, [...new Set([...includeIds, ...excludeIds])]);
  const at = (id: string) => {
    const list = lists.get(id);
    if (!list || list.archived_at) throw new Error("audience_definition_invalid:list_archived");
    return { id, revision: Number(list.revision) };
  };
  const expanded: ExpandedAudience = {
    lists: includeIds.map(at),
    exclude_lists: excludeIds.map(at),
    rules: [...(saved.definition?.rules ?? []), ...added],
    goal: saved.goal && Object.keys(saved.goal).length ? saved.goal : null,
  };
  const listRevisions: Record<string, number> = {};
  for (const ref of [...expanded.lists, ...expanded.exclude_lists]) listRevisions[ref.id] = ref.revision;
  return {
    expanded,
    audienceId: saved.id,
    audienceRevision: Number(saved.revision),
    listRevisions,
    name: saved.name,
  };
}

/** The audience with its server expansion attached (mode "audience" only; others pass through). */
async function withExpansion(
  supabase: ServiceClient,
  audience: AudienceDefinition,
): Promise<{ audience: AudienceDefinition; expansion: Expansion | null }> {
  if (audience.mode !== "audience") return { audience, expansion: null };
  const expansion = await expandAudience(supabase, audience);
  return { audience: { ...audience, expanded: expansion.expanded }, expansion };
}

/** #4959: list rows never sent (not in People, invalid) for the included lists. */
async function listRowStats(
  supabase: ServiceClient,
  expansion: Expansion | null,
): Promise<{ notInPeople: number; invalidRows: number }> {
  const included = expansion?.expanded.lists ?? [];
  if (!included.length) return { notInPeople: 0, invalidRows: 0 };
  const revisions = Object.fromEntries(included.map((ref) => [ref.id, ref.revision]));
  const { data, error } = await supabase.rpc("admin_audience_list_stats", { p_list_revisions: revisions });
  if (error) throw new Error(`audience_list_stats_failed:${error.message}`);
  let notInPeople = 0;
  let invalidRows = 0;
  for (const value of Object.values((data ?? {}) as Record<string, { not_found?: number; invalid?: number }>)) {
    notInPeople += Number(value?.not_found ?? 0);
    invalidRows += Number(value?.invalid ?? 0);
  }
  return { notInPeople, invalidRows };
}

/**
 * #4959 §6.3 — the picker's numbers: { "<id>": { matched, goal_reached } } for every live audience and list, in
 * one admin_audience_match_counts call (one read of People).
 */
export async function audienceCounts(supabase: ServiceClient, draft?: unknown) {
  const [audiencesRead, listsRead] = await Promise.all([
    supabase.from("admin_audiences").select("id,definition,goal").is("archived_at", null),
    supabase.from("admin_audience_lists").select("id,revision").is("archived_at", null),
  ]);
  if (audiencesRead.error) throw new Error(`audience_read_failed:${audiencesRead.error.message}`);
  if (listsRead.error) throw new Error(`audience_read_failed:${listsRead.error.message}`);
  const lists = new Map(((listsRead.data ?? []) as AudienceListRow[]).map((row) => [String(row.id), Number(row.revision)]));
  const defs: Record<string, ExpandedAudience> = {};
  for (const list of lists.entries()) {
    defs[list[0]] = { lists: [{ id: list[0], revision: list[1] }], exclude_lists: [], rules: [], goal: null };
  }
  for (const row of (audiencesRead.data ?? []) as SavedRow[]) {
    const refs = (ids: string[] | undefined) =>
      (ids ?? []).filter((id) => lists.has(id)).map((id) => ({ id, revision: lists.get(id) as number }));
    const def: ExpandedAudience = {
      lists: refs(row.definition?.lists),
      exclude_lists: refs(row.definition?.exclude_lists),
      rules: row.definition?.rules ?? [],
      goal: row.goal && Object.keys(row.goal).length ? row.goal : null,
    };
    if (!def.lists.length && !def.rules.length) continue;
    defs[row.id] = def;
  }
  // #4959 §8.4: the play sheet's live line counts the definition being edited (key "draft"). Its filters are
  // checked like any audience's; its lists are read at their current revisions.
  const draftDef = draftDefinition(draft, lists);
  if (draftDef) defs.draft = draftDef;
  const keys = Object.keys(defs);
  const counts: Record<string, { matched: number; goal_reached: number }> = {};
  for (let i = 0; i < keys.length; i += 80) {
    const chunk = Object.fromEntries(keys.slice(i, i + 80).map((key) => [key, defs[key]]));
    const { data, error } = await supabase.rpc("admin_audience_match_counts", { p_defs: chunk });
    if (error) throw new Error(`audience_counts_failed:${error.message}`);
    Object.assign(counts, (data ?? {}) as typeof counts);
  }
  return { counts };
}

/** The sheet's unsaved { definition, goal } as an expanded definition, or null when it has nothing in it. */
export function draftDefinition(draft: unknown, liveLists: Map<string, number>): ExpandedAudience | null {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) return null;
  const raw = draft as { definition?: { lists?: unknown; exclude_lists?: unknown; rules?: unknown }; goal?: unknown };
  const ids = (value: unknown) =>
    (Array.isArray(value) ? value : []).slice(0, 20).map((id) => String(id).toLowerCase()).filter((id) => liveLists.has(id));
  const rawRules = Array.isArray(raw.definition?.rules) ? raw.definition?.rules as unknown[] : [];
  if (rawRules.length > 5) throw new Error("audience_definition_invalid:rules");
  const rules = rawRules.map(normalizeAudienceFilter).filter((rule) => Object.keys(rule).length > 0);
  const goal = raw.goal && typeof raw.goal === "object" ? normalizeAudienceFilter(raw.goal) : {};
  const lists = ids(raw.definition?.lists).map((id) => ({ id, revision: liveLists.get(id) as number }));
  const excludeLists = ids(raw.definition?.exclude_lists).map((id) => ({ id, revision: liveLists.get(id) as number }));
  if (!lists.length && !rules.length) return null;
  return { lists, exclude_lists: excludeLists, rules, goal: Object.keys(goal).length ? goal : null };
}

// ─── #4959: sender choice ───────────────────────────────────────────────────

/** The caller's sender options (§9.2). Own/shared read as the caller; a refusal leaves the five named ones. */
export async function loadSenderOptions(
  caller: { rpc: (fn: string) => PromiseLike<{ data: unknown; error: { message?: string } | null }> } | null,
  callerEmail: string | null,
  /** #4962 (Q3) — news. when news_domain_mode is on (adminSendingDomain), else campaigns. */
  domain: AdminCampaignDomain = adminCampaignDomain(false),
): Promise<CampaignSenderOption[]> {
  let choices: SenderChoices | null = null;
  if (caller) {
    try {
      const { data, error } = await caller.rpc("outreach_email_senders");
      if (error) console.error("[admin-send-email] sender options: own and shared unavailable", error.message);
      else choices = data as SenderChoices;
    } catch (error) {
      console.error("[admin-send-email] sender options: own and shared unavailable", error);
    }
  }
  return campaignSenderOptions({ callerEmail, choices, domain });
}

/**
 * #4962 (Q3) — the domain new Admin campaigns are offered on: news. when news_domain_mode is on,
 * else campaigns. (today). An unreadable setting reads off (today's domain), logged.
 */
export async function adminSendingDomain(supabase: ServiceClient): Promise<AdminCampaignDomain> {
  const read = await loadDeliverabilityConfig(supabase);
  if (read.error !== null) console.error("[admin-send-email] deliverability_config_unreadable");
  return adminCampaignDomain(read.config.news_domain_mode === "on");
}

/** §9.3 facts about the campaign's creator: their address and the shared addresses still switched on. */
async function senderFacts(supabase: ServiceClient, sentBy: string | null | undefined) {
  let senderEmail: string | null = null;
  if (sentBy && UUID_PATTERN.test(sentBy)) {
    const { data, error } = await supabase.auth.admin.getUserById(sentBy);
    if (error) throw new Error(`sender_check_failed:${error.message}`);
    senderEmail = data?.user?.email ?? null;
  }
  const { data: shared, error: sharedError } = await supabase.from("outreach_email_senders").select("address,enabled");
  if (sharedError) throw new Error(`sender_check_failed:${sharedError.message}`);
  const enabledShared = new Set(
    ((shared ?? []) as Array<{ address?: string; enabled?: boolean }>)
      .filter((row) => row.enabled === true && typeof row.address === "string")
      .map((row) => String(row.address).trim().toLowerCase()),
  );
  return { senderEmail, enabledShared };
}

/** Is the campaign's stored sender still allowed for its creator? Reads only when the key needs it. */
export async function campaignSenderAllowed(supabase: ServiceClient, campaign: CampaignRecord): Promise<boolean> {
  if (!senderNeedsFacts(campaign.from_key)) {
    return senderStillAllowed(campaign, { senderEmail: null, enabledShared: new Set() });
  }
  return senderStillAllowed(campaign, await senderFacts(supabase, campaign.sent_by));
}

/** I-4959-COUNT-TICK: Everyone, or more than 1,000 people, needs the exact count ticked in review. */
export const COUNT_TICK_THRESHOLD = 1000;
export function assertCountConfirmed(audience: AudienceDefinition, willReceive: number, confirmed: unknown) {
  if (audience.mode !== "everyone" && willReceive <= COUNT_TICK_THRESHOLD) return;
  if (confirmed === undefined || confirmed === null || confirmed === "") {
    throw new DetailedError("count_confirmation_required", { will_receive: willReceive });
  }
  if (typeof confirmed !== "number" || !Number.isInteger(confirmed) || confirmed !== willReceive) {
    throw new DetailedError("count_changed", { will_receive: willReceive });
  }
}

/** The estimate (counts by reason, by group, and for #4959 goal and list rows) for one audience. */
export async function estimateAudience(
  supabase: ServiceClient,
  requested: AudienceDefinition,
  leads: LeadsContext,
) {
  const { audience, expansion } = await withExpansion(supabase, requested);
  await assertLeadsAccess(leads.caller, audience);
  const { recipients, goalReached } = await loadAudienceProfiles(supabase, audience, leads);
  const blockedOnly = new Set<string>();
  const suppressed = await loadSuppressedEmails(supabase, sendSuppression(audience, blockedOnly));
  const snapshot = snapshotFor(recipients, suppressed, audience);
  const blocked = countBlocked(snapshot.deliveries, blockedOnly);
  const listStats = await listRowStats(supabase, expansion);
  return {
    // #4959: matched counts everyone the audience reached, goal reached included (they are a left-out reason).
    goal_reached: goalReached,
    not_in_people: listStats.notInPeople,
    invalid_rows: listStats.invalidRows,
    audience_revision: expansion?.audienceRevision ?? null,
    list_revisions: expansion?.listRevisions ?? null,
    audience_name: expansion?.name ?? null,
    matched: snapshot.matched + goalReached,
    total: snapshot.matched + goalReached,
    // #4959: unsubscribed or suppressed, and apart from them Do not contact / Warm intro only / bounced / complained.
    opted_out: snapshot.skippedOptOut - blocked,
    blocked,
    no_contact: snapshot.noContact,
    duplicate: snapshot.duplicate,
    // #4226: left out, by reason.
    no_consent: snapshot.noConsent,
    internal: snapshot.internalExcluded,
    will_receive: snapshot.willReceive,
    // #4226: who will receive, by group (explorer, host, both,
    // incomplete, ticket_buyer_no_app, host_contact_no_app).
    groups: snapshot.byGroup,
  };
}

/** #4452 A1.5: both leads modes need leads_can_view as the caller, else 403. */
export async function assertLeadsAccess(caller: ServiceClient, audience: AudienceDefinition) {
  if (!isLeadsAudience(audience)) return;
  const { data, error } = await caller.rpc("leads_can_view");
  if (error || data !== true) throw new Error("leads_access_denied");
}

/** #4452: leads campaigns in 24 h, or lead replies in the last hour, by this actor. */
async function recentLeadsSends(supabase: ServiceClient, audience: AudienceDefinition, actorId: string): Promise<number> {
  const since = new Date(Date.now() - (audience.mode === "leads" ? 24 : 1) * 3_600_000).toISOString();
  const { count, error } = await supabase.from("admin_email_log")
    .select("id", { count: "exact", head: true })
    .eq("sent_by", actorId)
    .eq("audience->>mode", audience.mode)
    .gte("created_at", since);
  if (error) throw new Error(`leads_limit_check_failed:${error.message}`);
  return Number(count ?? 0);
}

/** #4226: staff/test out of bulk sends; ticket buyers need marketing consent. */
function snapshotFor(
  recipients: RecipientProfile[],
  suppressed: Set<string>,
  audience: AudienceDefinition,
) {
  return snapshotAudience(recipients, suppressed, {
    // A one-to-one send (a person, or a #4452 lead reply) never drops staff/test.
    excludeInternal: audience.mode !== "person" && audience.mode !== "lead_reply",
    requireConsent: (profile) => requiresMarketingConsent(audience, profile),
  });
}

/**
 * #4959: what a send skips besides opt-outs. Every send skips past permanent bounces and spam complaints; a bulk send
 * also skips cards marked Do not contact or Warm intro only. A one-to-one send (one person, a lead reply) does not.
 */
export function sendSuppression(
  audience: Pick<AudienceDefinition, "mode">,
  blockedOnly?: Set<string>,
): SuppressionOptions {
  const oneToOne = audience.mode === "person" || audience.mode === "lead_reply";
  return { allOnly: audience.mode === "lead_reply", oneToOne, blockedOnly };
}

export type SuppressionOptions = {
  /** #4452: a lead reply honours only a full opt-out (scope 'all'). */
  allOnly?: boolean;
  /** #4959: one person: contact rules on cards do not apply; bounces and complaints still do. */
  oneToOne?: boolean;
  /** #4959: filled with the addresses skipped only because they are blocked (not unsubscribed), to count them. */
  blockedOnly?: Set<string>;
};

/** #4959: the deliveries skipped only because their address is blocked (Do not contact, bounced...). */
export function countBlocked(
  deliveries: Array<{ recipient_email: string; status: string; personalization: { marketing_consent?: string | null } }>,
  blockedOnly: Set<string>,
): number {
  return deliveries.filter((d) =>
    d.status === "skipped_opt_out" && blockedOnly.has(d.recipient_email) &&
    d.personalization?.marketing_consent !== "unsubscribed"
  ).length;
}

/**
 * #4959: addresses no Admin send may reach (admin_email_blocked_emails, service role). A failed read fails the send:
 * nothing goes out on a list we could not check (I-4959-SEND-SKIPS-BLOCKED).
 */
export async function loadBlockedEmails(
  supabase: ServiceClient,
  options: { oneToOne?: boolean } = {},
): Promise<Set<string>> {
  const blocked = new Set<string>();
  const { data, error } = await supabase.rpc("admin_email_blocked_emails");
  if (error) throw new Error(`blocked_emails_failed:${error.message}`);
  for (const row of (data ?? []) as Array<{ email?: unknown; reason?: unknown }>) {
    const email = typeof row.email === "string" ? row.email.toLowerCase().trim() : "";
    if (!email) continue;
    const reason = String(row.reason ?? "");
    if (options.oneToOne && (reason === "do_not_contact" || reason === "warm_intro_only")) continue;
    blocked.add(email);
  }
  return blocked;
}

/**
 * Lowercased emails suppressed for marketing/all email channel. #4452: a lead
 * reply (`allOnly`) is blocked only by a full opt-out (scope 'all'); a
 * marketing-only unsubscribe does not block a one-to-one reply. #4959: every
 * send also skips the addresses admin_email_blocked_emails returns.
 */
async function loadSuppressedEmails(
  supabase: ServiceClient,
  options: SuppressionOptions = {},
): Promise<Set<string>> {
  const suppressed = new Set<string>();
  const blocked = await loadBlockedEmails(supabase, { oneToOne: options.oneToOne });
  const { data: channelRows, error: channelError } = await supabase
    .from("channel_suppressions")
    .select("contact")
    .eq("channel", "email")
    .in("scope", options.allOnly ? ["all"] : ["marketing", "all"])
    .not("contact", "is", null);
  if (channelError) {
    throw new Error(
      `optout_channel_suppressions_failed:${channelError.message}`,
    );
  }
  for (const row of channelRows ?? []) {
    const email = typeof row.contact === "string"
      ? row.contact.toLowerCase().trim()
      : "";
    if (email) suppressed.add(email);
  }
  if (options.allOnly) return withBlocked(suppressed, blocked, options.blockedOnly);

  const { data: legacyRows, error: legacyError } = await supabase
    .from("marketing_unsubscribes")
    .select("contact_email")
    .not("contact_email", "is", null);
  if (legacyError && !/does not exist|relation/i.test(legacyError.message)) {
    throw new Error(
      `optout_marketing_unsubscribes_failed:${legacyError.message}`,
    );
  }
  for (const row of legacyRows ?? []) {
    const email = typeof row.contact_email === "string"
      ? row.contact_email.toLowerCase().trim()
      : "";
    if (email) suppressed.add(email);
  }
  return withBlocked(suppressed, blocked, options.blockedOnly);
}

function withBlocked(suppressed: Set<string>, blocked: Set<string>, blockedOnly?: Set<string>): Set<string> {
  for (const email of blocked) {
    if (!suppressed.has(email)) blockedOnly?.add(email);
    suppressed.add(email);
  }
  return suppressed;
}

async function buildUnsubscribeHeaders(
  campaignId: string,
  recipientEmail: string,
) {
  const token = await signUnsubscribeToken({
    campaign_id: campaignId,
    recipient_email: recipientEmail.toLowerCase().trim(),
    brand_id: ADMIN_BLAST_BRAND_ID,
  });
  const url = `${getUnsubscribeOrigin()}/${token}?scope=global`;
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/**
 * #4419 — the one render of an Admin email for one person. The composer
 * preview, the exact copy saved at send start, every send, the Rebuilt view
 * and a test send all go through here, so they cannot drift.
 */
export function renderCampaignEmail(
  subject: string,
  resolvedDocument: EmailContentBlock[],
  profile: RecipientProfile,
  to?: string,
  sender: SenderIdentity = ADMIN_SENDER,
) {
  const rendered = renderTransactionalEmail({
    variant: "admin_compose",
    recipient: {
      name: profile.first_name ?? null,
      email: to ?? profile.email ?? SAMPLE_RECIPIENT.email ?? "member@example.com",
    },
    body: {
      variant: "admin_compose",
      title: personalizeText(subject, profile),
      paragraphs: [],
      document: personalizeDocument(resolvedDocument, profile),
    },
    sender,
  });
  return {
    subject: rendered.subject,
    preheader: rendered.preheader ?? "",
    html: rendered.html,
    text: rendered.text,
    from: rendered.from,
  };
}

async function sendViaResend(input: {
  deliveryId: string;
  campaignId: string;
  to: string;
  subject: string;
  document: EmailContentBlock[];
  profile: RecipientProfile;
  /** pacing.now() value after which this run may not wait or start sends. */
  deadline?: number;
  /** #4959: the campaign's own sender and Reply-To (default: ADMIN_SENDER / ADMIN_REPLY_TO). */
  sender?: SenderIdentity;
  replyTo?: string;
}): Promise<{
  ok: boolean;
  id?: string;
  error?: string;
  /** Resend said 429: the person is fine, the send is only too fast. */
  rateLimited?: boolean;
  retryAfterSeconds?: number | null;
}> {
  try {
    const sender = input.sender ?? ADMIN_SENDER;
    assertNotResendSandbox(sender);
    const rendered = renderCampaignEmail(
      input.subject,
      input.document,
      input.profile,
      input.to,
      sender,
    );
    const marketingHeaders = await buildUnsubscribeHeaders(
      input.campaignId,
      input.to,
    );
    const payload = JSON.stringify({
      from: formatSenderHeader(rendered.from),
      reply_to: input.replyTo ?? ADMIN_REPLY_TO,
      to: [input.to],
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      headers: marketingHeaders,
    });
    let response!: Response;
    let retryAfter: number | null = null;
    let responseBody = "";
    for (let attempt = 0; attempt <= RATE_LIMIT_INLINE_BACKOFF_MS.length; attempt++) {
      await paceSend();
      // no-attachment: Admin campaigns embed approved image/GIF URLs in HTML; this composer does not send file attachments.
      response = await fetch("https://api.resend.com/emails", {
        signal: AbortSignal.timeout(PROVIDER_CALL_TIMEOUT_MS),
        method: "POST",
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `admin-email-${input.deliveryId}`,
        },
        body: payload,
      });
      responseBody = await response.text();
      if (response.status !== 429) break;
      retryAfter = boundedRetryAfterSeconds(response.headers.get("retry-after"));
      const backoff = RATE_LIMIT_INLINE_BACKOFF_MS[attempt];
      if (backoff === undefined) break;
      const wait = retryAfter !== null ? retryAfter * 1000 : backoff;
      // A wait longer than 10 s, or than the run has left, is not slept: the
      // person is deferred (next_attempt_at) instead.
      const left = input.deadline === undefined ? Infinity : input.deadline - pacing.now();
      if (wait > Math.min(10_000, left)) break;
      await pacing.sleep(wait);
    }
    if (!response.ok) {
      return {
        ok: false,
        error: `Resend ${response.status}: ${responseBody}`,
        rateLimited: response.status === 429,
        retryAfterSeconds: response.status === 429 ? retryAfter : undefined,
      };
    }
    let id: string | undefined;
    try {
      const parsed = JSON.parse(responseBody);
      if (typeof parsed?.id === "string") id = parsed.id;
    } catch {
      // A successful provider response without JSON still counts as accepted.
    }
    return { ok: true, id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// The subject and document checks every campaign's words pass, whether new
// (createCampaign) or a scheduled one being edited (#4383
// updateScheduledCampaign): one set of checks, one owner.
export async function prepareCampaignContent(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
) {
  const subject = typeof raw.subject === "string" ? raw.subject.trim() : "";
  if (!subject || subject.length > 998 || /[\r\n]/.test(subject)) {
    throw new Error("email_subject_invalid");
  }
  const document = validateDocument(
    raw.document ?? legacyBodyDocument(String(raw.body ?? "")),
  );
  const resolvedBlog = await resolveBlogPostBlocks(
    supabase,
    document,
    SUPABASE_URL,
  );
  if (resolvedBlog.missing.length) {
    throw new Error(
      `email_block_blog_post_not_published:${resolvedBlog.missing[0]}`,
    );
  }
  const storedDocument = snapshotsFromResolved(document, resolvedBlog.document);
  const assetPrefix = `${
    SUPABASE_URL.replace(/\/+$/, "")
  }/storage/v1/object/public/admin-email-assets/`;
  if (
    document.some((block) =>
      block.type === "image" && !block.url.startsWith(assetPrefix)
    )
  ) {
    throw new Error("email_image_asset_bucket_required");
  }
  assertSupportedPersonalization(subject, document);
  if (!documentPlainText(resolvedBlog.document).replace(/─/g, "").trim()) {
    throw new Error("email_document_empty");
  }
  return {
    subject,
    storedDocument,
    plainBody: documentPlainText(resolvedBlog.document),
  };
}

export async function createCampaign(
  supabase: ServiceClient,
  userId: string,
  raw: Record<string, unknown>,
  leads?: LeadsContext & { actorEmail?: string | null },
  /** #4959: the caller's sender options (from loadSenderOptions); absent: the named team senders only. */
  senderOptions?: CampaignSenderOption[],
) {
  if (!RESEND_API_KEY) throw new Error("NO_PROVIDER");
  if (!raw.audience || typeof raw.audience !== "object") {
    throw new Error("audience_required");
  }
  const { subject, storedDocument, plainBody } = await prepareCampaignContent(supabase, raw);
  const { audience, expansion } = await withExpansion(supabase, normalizeAudience(raw.audience));
  // #4959 §9: the From is one of the server's options for this caller, or nothing is created.
  const sender = resolveCampaignSender(
    raw.fromKey,
    senderOptions ?? campaignSenderOptions({
      callerEmail: null,
      choices: null,
      domain: await adminSendingDomain(supabase),
    }),
  );
  const scheduledFor = typeof raw.scheduledFor === "string" && raw.scheduledFor
    ? new Date(raw.scheduledFor)
    : null;
  if (scheduledFor && Number.isNaN(scheduledFor.getTime())) {
    throw new Error("scheduled_time_invalid");
  }
  const timezone = typeof raw.timezone === "string" && raw.timezone.trim()
    ? raw.timezone.trim()
    : "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format(new Date());
  } catch {
    throw new Error("scheduled_timezone_invalid");
  }

  if (isLeadsAudience(audience)) {
    if (!leads) throw new Error("leads_access_denied");
    await assertLeadsAccess(leads.caller, audience);
  }
  const { recipients, goalReached } = await loadAudienceProfiles(supabase, audience, leads);
  const suppressed = await loadSuppressedEmails(supabase, sendSuppression(audience));
  const snapshot = snapshotFor(recipients, suppressed, audience);
  if (audience.mode === "lead_reply" && snapshot.skippedOptOut > 0) {
    throw new Error("lead_reply_blocked");
  }
  if (snapshot.willReceive < 1) {
    throw new Error("audience_has_no_eligible_recipients");
  }
  // #4959 (Seth decision 2): Everyone, or over 1,000 people, needs the exact count ticked in review; the server
  // checks the tick against its own count. Every mode, old ones included.
  assertCountConfirmed(audience, snapshot.willReceive, raw.confirmedCount);
  let storedAudience: Record<string, unknown> = audience as unknown as Record<string, unknown>;
  if (audience.mode === "audience" && expansion) {
    // The expanded definition is stored, so the send path and the detail page never re-read a later revision.
    storedAudience = { mode: "audience", base: audience.base, rules: audience.rules ?? [], expanded: expansion.expanded, name: expansion.name };
  }
  if (isLeadsAudience(audience)) {
    const limit = leadsLimitError(audience, {
      willReceive: snapshot.willReceive,
      recentSends: await recentLeadsSends(supabase, audience, userId),
    });
    if (limit) throw new Error(limit);
    let selection: { filter?: Record<string, unknown> | null } | null = null;
    if (audience.mode === "leads") {
      const { data } = await supabase.from("lead_audience_selections").select("filter").eq("id", audience.selectionId).maybeSingle();
      selection = (data as { filter?: Record<string, unknown> | null } | null) ?? null;
    }
    storedAudience = leadsAuditAudience(audience, selection, snapshot.matched);
  }
  const oneToOne = audience.mode === "person" || audience.mode === "lead_reply";

  const status = scheduledFor && scheduledFor.getTime() > Date.now()
    ? "scheduled"
    : "queued";
  const { data: campaign, error: campaignError } = await supabase
    .from("admin_email_log")
    .insert({
      subject,
      body: plainBody,
      body_document: versionedDocument(storedDocument),
      from_key: sender.key,
      from_name: sender.from_name,
      from_email: sender.from_email,
      reply_to: sender.reply_to,
      audience_id: expansion?.audienceId ?? null,
      audience_revision: expansion?.audienceRevision ?? null,
      list_revisions: expansion ? expansion.listRevisions : null,
      recipient_type: oneToOne ? "individual" : "bulk",
      recipient_email: oneToOne
        ? snapshot.deliveries[0]?.recipient_email ?? null
        : null,
      segment_filter: audience.mode === "segment" ? audience.filters : null,
      audience: storedAudience,
      recipient_count: snapshot.deliveries.length,
      // #4959: people who reached the goal were matched and left out for that reason (counted on their own).
      matched_count: snapshot.matched + goalReached,
      goal_reached_count: goalReached,
      skipped_count: snapshot.skippedOptOut,
      no_contact_count: snapshot.noContact,
      duplicate_count: snapshot.duplicate,
      no_consent_count: snapshot.noConsent,
      internal_excluded_count: snapshot.internalExcluded,
      status,
      scheduled_for: scheduledFor?.toISOString() ?? null,
      timezone,
      sent_by: userId,
    })
    .select("id,status,scheduled_for,recipient_count,skipped_count")
    .single();
  if (campaignError || !campaign) {
    throw new Error(
      `campaign_create_failed:${campaignError?.message ?? "unknown"}`,
    );
  }

  for (let offset = 0; offset < snapshot.deliveries.length; offset += 500) {
    const page = snapshot.deliveries.slice(offset, offset + 500).map((row) => ({
      ...row,
      campaign_id: campaign.id,
    }));
    const { error } = await supabase.from("admin_email_recipient_deliveries")
      .insert(page);
    if (error) {
      await supabase.from("admin_email_log").update({
        status: "failed",
        last_error: error.message,
      }).eq("id", campaign.id);
      throw new Error(`campaign_recipient_snapshot_failed:${error.message}`);
    }
  }

  if (audience.mode === "leads") {
    // #4452 A1.5: one audit row with the counts (never an email address).
    await auditCampaignChange(supabase, { id: userId, email: leads?.actorEmail ?? null }, "email_campaign_leads_audience", campaign.id, {
      selection_id: audience.selectionId,
      selected: snapshot.matched,
      will_receive: snapshot.willReceive,
      no_consent: snapshot.noConsent,
      opted_out: snapshot.skippedOptOut,
      internal: snapshot.internalExcluded,
      duplicate: snapshot.duplicate,
    });
  }

  if (status === "queued") {
    scheduleBackground(processCampaignById(supabase, campaign.id));
  }
  return {
    ...campaign,
    matched: snapshot.matched + goalReached,
    will_receive: snapshot.willReceive,
    skipped_opt_out: snapshot.skippedOptOut,
    no_contact: snapshot.noContact,
    duplicate: snapshot.duplicate,
    no_consent: snapshot.noConsent,
    internal: snapshot.internalExcluded,
    goal_reached: goalReached,
    from_key: sender.key,
  };
}

// #4383 — a scheduled email can change its time or its words until the
// sender starts it. Both writes are conditional on status 'scheduled' and no
// processing_started_at, so a campaign the drain has claimed is never
// changed (campaign_not_reschedulable). Who gets it is fixed: the audience
// was counted when it was scheduled (D8); a new audience is a new email.
const SCHEDULED_GUARD_COLUMNS = "id,status,subject,scheduled_for,timezone";

// #4383 (tester P3-2): who changed a scheduled email, and how, is recorded.
// A failed audit write is logged loudly but never undoes the change it records.
export type CampaignActor = { id: string; email: string | null };

async function auditCampaignChange(
  supabase: ServiceClient,
  actor: CampaignActor | null,
  action:
    | "email_campaign_rescheduled"
    | "email_campaign_edited"
    | "email_campaign_cancelled"
    | "email_campaign_test_sent"
    | "email_campaign_leads_audience",
  campaignId: string,
  metadata: Record<string, unknown>,
) {
  if (!actor) return;
  try {
    const { error } = await supabase.from("admin_audit_log").insert({
      admin_email: actor.email ?? actor.id,
      action,
      target_type: "admin_email_log",
      target_id: campaignId,
      metadata: { ...metadata, actor_user_id: actor.id },
    });
    if (error) console.error(`[admin-send-email] audit ${action} failed`, error.message);
  } catch (error) {
    console.error(`[admin-send-email] audit ${action} failed`, error);
  }
}

function campaignIdFrom(raw: Record<string, unknown>): string {
  const campaignId = typeof raw.campaignId === "string" ? raw.campaignId.trim() : "";
  if (!UUID_PATTERN.test(campaignId)) throw new Error("campaign_id_invalid");
  return campaignId;
}

/** The new send time: a real instant at least a minute ahead, in a real zone. */
export function rescheduleInput(raw: Record<string, unknown>, now = Date.now()) {
  const scheduledFor = typeof raw.scheduledFor === "string" && raw.scheduledFor
    ? new Date(raw.scheduledFor)
    : null;
  if (!scheduledFor || Number.isNaN(scheduledFor.getTime())) {
    throw new Error("scheduled_time_invalid");
  }
  if (scheduledFor.getTime() <= now + 60_000) {
    throw new Error("scheduled_time_past");
  }
  const timezone = typeof raw.timezone === "string" ? raw.timezone.trim() : "";
  try {
    if (!timezone) throw new Error("empty");
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format(new Date());
  } catch {
    throw new Error("scheduled_timezone_invalid");
  }
  return { scheduledFor, timezone };
}

export async function rescheduleCampaign(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
  now = Date.now(),
  actor: CampaignActor | null = null,
) {
  const campaignId = campaignIdFrom(raw);
  const { scheduledFor, timezone } = rescheduleInput(raw, now);
  const { data, error } = await supabase
    .from("admin_email_log")
    .update({ scheduled_for: scheduledFor.toISOString(), timezone })
    .eq("id", campaignId)
    .eq("status", "scheduled")
    .is("processing_started_at", null)
    .select(SCHEDULED_GUARD_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(`campaign_reschedule_failed:${error.message}`);
  if (!data) throw new Error("campaign_not_reschedulable");
  await auditCampaignChange(supabase, actor, "email_campaign_rescheduled", campaignId, {
    scheduled_for: scheduledFor.toISOString(),
    timezone,
  });
  return data;
}

export async function updateScheduledCampaign(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
  actor: CampaignActor | null = null,
) {
  const campaignId = campaignIdFrom(raw);
  const { subject, storedDocument, plainBody } = await prepareCampaignContent(supabase, raw);
  const { data, error } = await supabase
    .from("admin_email_log")
    .update({ subject, body: plainBody, body_document: versionedDocument(storedDocument) })
    .eq("id", campaignId)
    .eq("status", "scheduled")
    .is("processing_started_at", null)
    .select(SCHEDULED_GUARD_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(`campaign_update_failed:${error.message}`);
  if (!data) throw new Error("campaign_not_reschedulable");
  await auditCampaignChange(supabase, actor, "email_campaign_edited", campaignId, { subject });
  return data;
}

/** A scheduled email's words, for the composer's edit mode. */
export async function getScheduledCampaign(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
) {
  const campaignId = campaignIdFrom(raw);
  const { data, error } = await supabase
    .from("admin_email_log")
    .select("id,status,subject,body,body_document,scheduled_for,timezone,processing_started_at")
    .eq("id", campaignId)
    .maybeSingle();
  if (error) throw new Error(`campaign_read_failed:${error.message}`);
  if (!data || data.status !== "scheduled" || data.processing_started_at) {
    throw new Error("campaign_not_reschedulable");
  }
  const stored = data.body_document as { blocks?: unknown } | null;
  return {
    id: data.id,
    subject: data.subject,
    document: validateDocument(stored?.blocks ?? stored ?? legacyBodyDocument(String(data.body ?? ""))),
    scheduled_for: data.scheduled_for,
    timezone: data.timezone,
  };
}

function scheduleBackground(promise: Promise<unknown>) {
  const runtime = (globalThis as unknown as {
    EdgeRuntime?: { waitUntil: (value: Promise<unknown>) => void };
  }).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(promise);
  else {promise.catch((error) =>
      console.error("[admin-send-email] background failure", error)
    );}
}

async function claimCampaignById(
  supabase: ServiceClient,
  campaignId: string,
) {
  const now = new Date().toISOString();
  const { data: scheduled } = await supabase.from("admin_email_log")
    .update({ status: "sending", started_at: now, processing_started_at: now })
    .eq("id", campaignId)
    .eq("status", "scheduled")
    .lte("scheduled_for", now)
    .select("*")
    .maybeSingle();
  if (scheduled) return scheduled;
  const { data: queued } = await supabase.from("admin_email_log")
    .update({ status: "sending", started_at: now, processing_started_at: now })
    .eq("id", campaignId)
    .eq("status", "queued")
    .select("*")
    .maybeSingle();
  return queued;
}

// INVARIANT I-4419-EMAIL-ONE-DOCUMENT-PER-CAMPAIGN: every batch of a campaign
// sends admin_email_log.rendered_document, saved once by the first batch.
// A blog edit after that changes nothing anyone receives. Enforced here;
// tested by issue_4419_email_snapshot.implementor.test.ts (blog edit case).
async function frozenCampaignDocument(
  supabase: ServiceClient,
  campaign: CampaignRecord,
  resolved: EmailContentBlock[],
): Promise<EmailContentBlock[]> {
  if (!campaign.rendered_at) {
    const { sender } = campaignSender(campaign);
    const copy = renderCampaignEmail(campaign.subject, resolved, SAMPLE_RECIPIENT, undefined, sender);
    const { error } = await supabase.from("admin_email_log").update({
      rendered_subject: copy.subject,
      rendered_preheader: copy.preheader,
      rendered_html: copy.html,
      rendered_text: copy.text,
      rendered_document: versionedDocument(resolved),
      render_sample: { ...SAMPLE_RECIPIENT },
      rendered_at: new Date().toISOString(),
      // #4419 (tester P3-5): the row names the sender this copy goes out from (#4959: its own, chosen sender).
      from_name: sender.name,
      from_email: sender.address,
    }).eq("id", campaign.id).is("rendered_at", null);
    if (error) throw new SnapshotError(`email_snapshot_failed:${error.message}`, false);
  }
  // Read the stored document back: another run may have saved it first, and
  // the stored one is the one that goes out.
  const { data, error } = await supabase.from("admin_email_log")
    .select("rendered_at,rendered_document")
    .eq("id", campaign.id)
    .maybeSingle();
  if (error) throw new SnapshotError(`email_snapshot_read_failed:${error.message}`, true);
  if (!data?.rendered_at || !data.rendered_document) {
    throw new SnapshotError("email_snapshot_read_failed:copy_missing", true);
  }
  try {
    return storedRenderedDocument(data.rendered_document);
  } catch (error) {
    throw new SnapshotError(
      `email_snapshot_failed:${error instanceof Error ? error.message : String(error)}`,
      false,
    );
  }
}

async function countDeliveries(
  supabase: ServiceClient,
  campaignId: string,
  statuses: string[],
): Promise<number> {
  const { count, error } = await supabase
    .from("admin_email_recipient_deliveries")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaignId)
    .in("status", statuses);
  if (error) throw new Error(`delivery_count_failed:${error.message}`);
  return count ?? 0;
}

/**
 * The copy can't be used (refused, unreadable, or out of retries). The final
 * status comes from the deliveries the provider accepted, never from the
 * counter on the campaign row, which can be stale: some people got it means
 * partial, nobody means failed.
 */
async function endUnreadableCopy(
  supabase: ServiceClient,
  campaign: CampaignRecord,
  message: string,
  attempts: number | null,
) {
  const accepted = await countDeliveries(supabase, campaign.id, ["accepted"]);
  const failed = await countDeliveries(supabase, campaign.id, ["failed"]);
  await supabase.from("admin_email_log").update({
    status: accepted > 0 ? "partial" : "failed",
    sent_count: accepted,
    failed_count: failed,
    last_error: message.slice(0, 2000),
    completed_at: new Date().toISOString(),
    processing_started_at: null,
    ...(attempts === null ? {} : { snapshot_attempts: attempts }),
  }).eq("id", campaign.id);
  return { ok: false, error: message };
}

/** #4959: the goal a stored audience campaign carries, or null. */
export function campaignGoal(stored: unknown): FilterObject | null {
  const audience = stored as { mode?: unknown; expanded?: { goal?: unknown } } | null | undefined;
  if (audience?.mode !== "audience") return null;
  const goal = audience.expanded?.goal;
  return goal && typeof goal === "object" && !Array.isArray(goal) && Object.keys(goal).length
    ? goal as FilterObject
    : null;
}

/** #4959: which of these addresses belong to people who now match the goal. Throws when it can't tell. */
export async function goalReachedAmong(
  supabase: ServiceClient,
  goal: FilterObject,
  emails: string[],
): Promise<Set<string>> {
  const { data, error } = await supabase.rpc("admin_audience_resolve", {
    p_def: { lists: [], exclude_lists: [], rules: [goal], goal: null },
    p_emails: emails,
  }).select("email");
  if (error) throw new Error(`goal_check_failed:${error.message}`);
  return new Set(
    ((data ?? []) as Array<{ email?: string | null }>)
      .map((row) => String(row.email ?? "").toLowerCase().trim())
      .filter(Boolean),
  );
}

export async function processClaimedCampaign(
  supabase: ServiceClient,
  campaign: CampaignRecord,
) {
  // #4959 §6.6 / §9.3: the sender this campaign was reviewed with must still be allowed for its creator. If not,
  // nothing is sent and the campaign fails; it never falls back to another sender. (I-4959-CAMPAIGN-DOMAIN)
  if (!(await campaignSenderAllowed(supabase, campaign))) {
    await supabase.from("admin_email_log").update({
      status: "failed",
      last_error: "sender_no_longer_allowed",
      completed_at: new Date().toISOString(),
      processing_started_at: null,
    }).eq("id", campaign.id);
    return { ok: false, error: "sender_no_longer_allowed" };
  }
  const { sender: campaignFrom, replyTo: campaignReplyTo } = campaignSender(campaign);
  const references = validateDocument(
    campaign.body_document ?? legacyBodyDocument(campaign.body),
  );
  const resolvedBlog = await resolveBlogPostBlocks(
    supabase,
    references,
    SUPABASE_URL,
  );
  if (resolvedBlog.missing.length) {
    await supabase.from("admin_email_log").update({
      status: "failed",
      last_error: `blog_post_not_published:${resolvedBlog.missing[0]}`,
      completed_at: new Date().toISOString(),
    }).eq("id", campaign.id);
    return {
      ok: false,
      error: `blog_post_not_published:${resolvedBlog.missing[0]}`,
    };
  }
  // #4419 D6/D7: the blog post is frozen when sending starts. The first batch
  // saves the exact copy and the resolved document; every batch (this one and
  // each one after) sends that stored document. If the copy can't be saved,
  // nothing is sent.
  let document: EmailContentBlock[];
  try {
    document = await frozenCampaignDocument(
      supabase,
      campaign,
      resolvedBlog.document,
    );
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    if (error instanceof SnapshotError && error.retryable) {
      const attempts = Number(campaign.snapshot_attempts ?? 0) + 1;
      if (attempts < SNAPSHOT_MAX_ATTEMPTS) {
        // Not claimed or sent this run. Keep it "sending" with a claim that
        // goes stale later (10 minutes plus 10 more per try), so the drain
        // comes back to it after the newer emails instead of jumping ahead
        // every minute. If even this write fails, the stale-claim recovery
        // picks it up in 10 minutes.
        await supabase.from("admin_email_log").update({
          status: "sending",
          snapshot_attempts: attempts,
          processing_started_at: new Date(
            pacing.now() + (attempts - 1) * SNAPSHOT_RETRY_STEP_MS,
          ).toISOString(),
        }).eq("id", campaign.id);
        return { ok: false, retry: true, error: raw };
      }
      return await endUnreadableCopy(
        supabase,
        campaign,
        `The saved copy of this email could not be read after ${SNAPSHOT_MAX_ATTEMPTS} tries, so nothing more was sent. (${raw})`,
        attempts,
      );
    }
    const message = raw.startsWith("email_snapshot_failed")
      ? raw
      : `email_snapshot_failed:${raw}`;
    return await endUnreadableCopy(supabase, campaign, message, null);
  }
  if (Number(campaign.snapshot_attempts ?? 0) > 0) {
    // The copy read fine: only CONSECUTIVE failures count toward the cap.
    await supabase.from("admin_email_log").update({ snapshot_attempts: 0 }).eq("id", campaign.id);
  }
  const deadline = pacing.now() + DRAIN_BUDGET_MS;
  const { data: deliveries, error: claimError } = await supabase.rpc(
    "claim_admin_email_delivery_batch",
    {
      p_campaign_id: campaign.id,
      p_limit: DELIVERY_BATCH_SIZE,
    },
  );
  if (claimError) {
    throw new Error(`delivery_claim_failed:${claimError.message}`);
  }
  // #4452: re-read right before each batch; a lead reply honours only a full opt-out.
  const liveSuppressed = await loadSuppressedEmails(
    supabase,
    sendSuppression({ mode: String((campaign.audience as { mode?: unknown } | null | undefined)?.mode ?? "") } as AudienceDefinition),
  );
  // #4959 (Seth decision 7): people who reached the goal since the campaign was created are skipped right before
  // their batch. If the goal can't be read, this batch is not sent (fail closed): it is released for the next run.
  // Invariant I-4959-GOAL-AT-SEND (declared in issue_4959_email_audiences.implementor.test.ts).
  let goalReachedEmails = new Set<string>();
  const claimedForGoal = (deliveries ?? []) as Array<Record<string, unknown>>;
  const storedGoal = campaignGoal(campaign.audience);
  if (storedGoal && claimedForGoal.length) {
    try {
      goalReachedEmails = await goalReachedAmong(
        supabase,
        storedGoal,
        claimedForGoal.map((d) => String(d.recipient_email ?? "").toLowerCase().trim()).filter(Boolean),
      );
    } catch (error) {
      console.error("[admin-send-email] goal check failed; batch released", error);
      for (const d of claimedForGoal) {
        await supabase.from("admin_email_recipient_deliveries").update({
          status: "pending",
          attempts: Math.max(Number(d.attempts ?? 1) - 1, 0),
          updated_at: new Date().toISOString(),
        }).eq("id", d.id);
      }
      await supabase.from("admin_email_log").update({ status: "queued", processing_started_at: null }).eq("id", campaign.id);
      return { ok: false, retry: true, error: "goal_check_failed" };
    }
  }

  // #4962 — the deliverability send-time guard (consent is liveSuppressed above): an address that
  // hard-bounced, complained or keeps soft-bouncing is not sent (D2, Mingla-wide). A read failure
  // releases the batch for the next run (never sent unchecked). Off: nothing read (today).
  const dlv = (await loadDeliverabilityConfig(supabase)).config;
  let undeliverable = new Set<string>();
  if (dlv.suppression_mode !== "off" && claimedForGoal.length) {
    // Shadow never changes a send: a read failure there sends as main (named log). On: the batch is
    // released for the next run (never sent unchecked) and ops are alerted once an hour.
    const guard = await guardBlocked(
      supabase,
      dlv.suppression_mode,
      ADMIN_BLAST_BRAND_ID,
      claimedForGoal.map((d) => String(d.recipient_email ?? "").toLowerCase().trim()).filter(Boolean),
      "admin_campaign",
    );
    if (guard.failed) {
      console.error("[admin-send-email] suppression check failed; batch released");
      await enqueueDeliverabilityAlert(
        supabase,
        "suppression_check_failed",
        `suppression_check_failed:admin:${hourKey(Date.now())}`,
        null,
        null,
      );
      for (const d of claimedForGoal) {
        await supabase.from("admin_email_recipient_deliveries").update({
          status: "pending",
          attempts: Math.max(Number(d.attempts ?? 1) - 1, 0),
          updated_at: new Date().toISOString(),
        }).eq("id", d.id);
      }
      await supabase.from("admin_email_log").update({ status: "queued", processing_started_at: null }).eq("id", campaign.id);
      return { ok: false, retry: true, error: "suppression_check_failed" };
    }
    const hits = new Set([...guard.blocked.entries()].filter(([, r]) => r === "undeliverable").map(([e]) => e));
    if (dlv.suppression_mode === "on") undeliverable = hits;
    else if (hits.size > 0) console.warn(JSON.stringify({ event: "deliverability_guard_shadow", source: "admin_campaign", would_skip: hits.size }));
  }
  const acceptedEmails: string[] = [];

  // One send at a time, each waiting for its slot (paceSend), so the whole
  // drain stays under the share of Resend's rate limit Admin email may use.
  const claimed = (deliveries ?? []) as Array<Record<string, unknown>>;
  const settled = new Set<unknown>();
  // Anything claimed but not sent when the run ends (time budget, or a throw)
  // goes back to pending at once, so a cut-off run never leaves a campaign
  // stuck behind a 10-minute stale claim.
  const releaseUnsent = async () => {
    for (const d of claimed) {
      if (settled.has(d.id)) continue;
      await supabase.from("admin_email_recipient_deliveries").update({
        status: "pending",
        attempts: Math.max(Number(d.attempts ?? 1) - 1, 0),
        updated_at: new Date().toISOString(),
      }).eq("id", d.id);
    }
  };
  try {
  for (const delivery of claimed) {
    if (pacing.now() >= deadline) break;
    settled.add(delivery.id);
    {
      const recipientEmail = String(delivery.recipient_email).toLowerCase()
        .trim();
      if (liveSuppressed.has(recipientEmail)) {
        await supabase.from("admin_email_recipient_deliveries").update({
          status: "skipped_opt_out",
          last_error: null,
          updated_at: new Date().toISOString(),
        }).eq("id", delivery.id);
        continue;
      }
      if (goalReachedEmails.has(recipientEmail)) {
        await supabase.from("admin_email_recipient_deliveries").update({
          status: "skipped_goal",
          last_error: null,
          updated_at: new Date().toISOString(),
        }).eq("id", delivery.id);
        continue;
      }
      if (undeliverable.has(recipientEmail)) {
        // #4962 — not sent, final, with its reason named (never retried).
        await supabase.from("admin_email_recipient_deliveries").update({
          status: "failed",
          last_error: "undeliverable_suppressed",
          updated_at: new Date().toISOString(),
        }).eq("id", delivery.id);
        continue;
      }
      const result = await sendViaResend({
        deliveryId: String(delivery.id),
        campaignId: String(campaign.id),
        to: recipientEmail,
        subject: campaign.subject,
        document,
        profile: delivery.personalization as RecipientProfile,
        deadline,
        sender: campaignFrom,
        replyTo: campaignReplyTo,
      });
      if (result.ok) {
        acceptedEmails.push(recipientEmail);
        await supabase.from("admin_email_recipient_deliveries").update({
          status: "accepted",
          provider_message_id: result.id ?? null,
          accepted_at: new Date().toISOString(),
          last_error: null,
          updated_at: new Date().toISOString(),
        }).eq("id", delivery.id);
      } else if (
        result.rateLimited &&
        Date.now() - new Date(String(campaign.started_at ?? Date.now())).getTime() <
          RATE_LIMIT_GIVE_UP_MS
      ) {
        // Too many requests is not the person's fault: try again later and
        // give the try back, so a busy minute never burns the three tries.
        const attempts = Number(delivery.attempts ?? 1);
        const waitSeconds = Math.max(
          result.retryAfterSeconds ?? 0,
          RATE_LIMIT_MIN_DEFER_SECONDS,
        );
        await supabase.from("admin_email_recipient_deliveries").update({
          status: "retrying",
          attempts: Math.max(attempts - 1, 0),
          next_attempt_at: new Date(Date.now() + waitSeconds * 1000).toISOString(),
          last_error: result.error?.slice(0, 2000) ?? "rate_limited",
          updated_at: new Date().toISOString(),
        }).eq("id", delivery.id);
      } else {
        const attempts = Number(delivery.attempts ?? 1);
        await supabase.from("admin_email_recipient_deliveries").update({
          status: attempts >= 3 || result.rateLimited ? "failed" : "retrying",
          next_attempt_at: new Date(Date.now() + Math.pow(2, attempts) * 60_000)
            .toISOString(),
          last_error: result.error?.slice(0, 2000) ?? "provider_error",
          updated_at: new Date().toISOString(),
        }).eq("id", delivery.id);
      }
    }
  }
  } finally {
    await releaseUnsent();
  }
  // #4962 (D3) — Admin campaigns are counted for pacing, never paced: the domain's totals stay honest.
  if (dlv.pacing_mode !== "off" && acceptedEmails.length > 0) {
    const fromDomain = String(campaignFrom.address ?? "").split("@")[1]?.toLowerCase() ?? "";
    const { error: recordError } = await supabase.rpc("mkt_pacing_record_v1", {
      p_source: "admin_campaign",
      p_brand_id: null,
      p_emails: acceptedEmails,
      p_sending_domain: fromDomain === NEWS_SENDER_DOMAIN || isCampaignSenderDomain(fromDomain)
        ? fromDomain
        : CAMPAIGN_SENDER_DOMAIN,
    });
    if (recordError) console.error("[admin-send-email] pacing record failed", recordError.message);
  }

  const countStatuses = (statuses: string[]) =>
    countDeliveries(supabase, campaign.id, statuses);
  const [accepted, failed, skipped, unfinished] = await Promise.all([
    countStatuses(["accepted"]),
    countStatuses(["failed"]),
    countStatuses(["skipped_opt_out", "skipped_goal"]),
    countStatuses(["pending", "sending", "retrying"]),
  ]);

  if (unfinished > 0) {
    // When is the earliest person due again? If that is later than now (a
    // 429 storm, or a retry backoff) the campaign is PARKED until then, not
    // put back at the front of the queue: it stays "sending" with a claim
    // time set so the drain's stale-claim rule (10 minutes) releases it
    // exactly at that moment, and newer due campaigns run in between.
    const { data: dueRows, error: dueError } = await supabase
      .from("admin_email_recipient_deliveries")
      .select("next_attempt_at")
      .eq("campaign_id", campaign.id)
      .in("status", ["pending", "sending", "retrying"])
      .order("next_attempt_at", { ascending: true })
      .limit(1);
    if (dueError) throw new Error(`delivery_due_read_failed:${dueError.message}`);
    const times = ((dueRows ?? []) as Array<{ next_attempt_at?: string | null }>)
      .map((r) => Date.parse(String(r.next_attempt_at ?? "")))
      .filter((t) => Number.isFinite(t));
    const earliest = times.length ? Math.min(...times) : Date.now();
    const parked = earliest > Date.now();
    await supabase.from("admin_email_log").update({
      status: parked ? "sending" : "queued",
      sent_count: accepted,
      failed_count: failed,
      skipped_count: skipped,
      processing_started_at: parked
        ? new Date(earliest - STALE_CLAIM_MS).toISOString()
        : null,
    }).eq("id", campaign.id);
    return {
      campaign_id: campaign.id,
      accepted,
      failed,
      skipped_opt_out: skipped,
      pending: unfinished,
    };
  }

  const finalStatus = failed === 0
    ? "completed"
    : accepted === 0
    ? "failed"
    : "partial";
  await supabase.from("admin_email_log").update({
    status: finalStatus,
    sent_count: accepted,
    failed_count: failed,
    skipped_count: skipped,
    completed_at: new Date().toISOString(),
    processing_started_at: null,
  }).eq("id", campaign.id);
  return {
    campaign_id: campaign.id,
    status: finalStatus,
    accepted,
    failed,
    skipped_opt_out: skipped,
    pending: 0,
  };
}

async function processCampaignById(
  supabase: ServiceClient,
  campaignId: string,
) {
  const campaign = await claimCampaignById(supabase, campaignId);
  return campaign
    ? await processClaimedCampaign(supabase, campaign)
    : { campaign_id: campaignId, claimed: false };
}

async function processDueCampaign(supabase: ServiceClient) {
  const { data: campaignId, error } = await supabase.rpc(
    "claim_due_admin_email_campaign",
  );
  if (error) throw new Error(`campaign_claim_failed:${error.message}`);
  if (!campaignId) return { claimed: false };
  const { data: campaign, error: fetchError } = await supabase.from(
    "admin_email_log",
  ).select("*").eq("id", campaignId).single();
  if (fetchError || !campaign) {
    throw new Error(
      `campaign_fetch_failed:${fetchError?.message ?? "unknown"}`,
    );
  }
  return await processClaimedCampaign(supabase, campaign);
}

// ─── #4419: cancel, the Emails list, one email's page, a test to yourself ───

/** Is the caller an Admin admin (admin_users, active)? Fails closed. */
export async function isAdminCaller(
  userClient: { rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }> },
): Promise<boolean> {
  try {
    const { data, error } = await userClient.rpc("is_admin_user");
    return !error && data === true;
  } catch (_err) {
    return false;
  }
}

/**
 * #4419 — Cancel only before the first batch. Between batches a sending
 * campaign is `queued` with no processing_started_at, so started_at is the
 * guard that keeps Cancel from stopping a send halfway (campaign_not_cancellable).
 * Who cancelled is stored and audited.
 */
export async function cancelCampaign(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
  actor: CampaignActor | null = null,
) {
  const campaignId = campaignIdFrom(raw);
  const { data: campaign, error } = await supabase
    .from("admin_email_log")
    .update({
      status: "cancelled",
      completed_at: new Date().toISOString(),
      cancelled_by: actor?.id ?? null,
    })
    .eq("id", campaignId)
    .in("status", ["scheduled", "queued"])
    .is("processing_started_at", null)
    .is("started_at", null)
    .select("id,status")
    .maybeSingle();
  if (error) throw new Error(`campaign_cancel_failed:${error.message}`);
  if (!campaign) throw new Error("campaign_not_cancellable");
  await auditCampaignChange(supabase, actor, "email_campaign_cancelled", campaignId, {});
  return campaign;
}

const LIST_FILTERS = new Set([
  "all",
  "scheduled",
  "sending",
  "sent",
  "attention",
  "cancelled",
]);
export const LIST_PAGE_SIZE = 20;

type ListRow = Record<string, unknown>;

function toLabelFor(row: ListRow, isAdmin: boolean): string | null {
  if (row.recipient_type !== "individual") return null;
  const email = typeof row.recipient_email === "string" ? row.recipient_email : null;
  return isAdmin ? email : maskEmail(email);
}

/**
 * #4419 — the Emails tab. One read (issue_4419_admin_email_list) that never
 * returns the stored HTML or a bulk address. Non-admins get scheduled emails
 * only, as before (Seth, 13 Nov).
 */
export async function listCampaigns(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
  ctx: { isAdmin: boolean },
) {
  const filter = typeof raw.filter === "string" && LIST_FILTERS.has(raw.filter)
    ? raw.filter
    : "all";
  const pageRaw = Number(raw.page ?? 0);
  const page = Number.isInteger(pageRaw) && pageRaw >= 0 && pageRaw <= 10_000
    ? pageRaw
    : 0;
  const { data, error } = await supabase.rpc("issue_4419_admin_email_list", {
    p_filter: filter,
    p_query: subjectSearchPattern(raw.query),
    p_admin: ctx.isAdmin,
    p_limit: LIST_PAGE_SIZE,
    p_offset: page * LIST_PAGE_SIZE,
  });
  if (error) throw new Error(`campaign_list_failed:${error.message}`);
  const result = (data ?? {}) as {
    rows?: ListRow[];
    counts?: Record<string, number>;
    total?: number;
  };
  const sourceRows = Array.isArray(result.rows) ? result.rows : [];
  const engagement = await listEngagement(
    supabase,
    sourceRows.map((row) => String(row.id)),
  );
  const rows = sourceRows.map((row) => {
    const { state, label } = campaignState({
      status: String(row.status ?? ""),
      started_at: (row.started_at as string | null) ?? null,
    });
    const recipientCount = Number(row.recipient_count ?? 0);
    const skipped = Number(row.skipped_count ?? 0);
    const counts = engagement.get(String(row.id));
    return {
      id: row.id,
      subject: row.subject,
      preheader: row.preheader ?? null,
      thumb_url: row.thumb_url ?? null,
      audience: row.audience ?? null,
      segment_filter: row.segment_filter ?? null,
      recipient_type: row.recipient_type,
      to_label: toLabelFor(row, ctx.isAdmin),
      by_name: row.by_name ?? null,
      state,
      state_label: label,
      scheduled_for: row.scheduled_for ?? null,
      timezone: row.timezone ?? "UTC",
      created_at: row.created_at ?? null,
      started_at: row.started_at ?? null,
      completed_at: row.completed_at ?? null,
      matched: Number(row.matched ?? 0),
      will_receive: Math.max(recipientCount - skipped, 0),
      accepted: Number(row.accepted ?? 0),
      failed: Number(row.failed ?? 0),
      has_snapshot: row.has_snapshot === true,
      delivered: counts?.delivered ?? null,
      opened_unique: counts?.opened_unique ?? null,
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
    page_size: LIST_PAGE_SIZE,
  };
}

/** #4419 Part B — delivered and unique opens per listed campaign; empty on a failed read (the list still loads). */
async function listEngagement(
  supabase: ServiceClient,
  ids: string[],
): Promise<Map<string, { delivered: number; opened_unique: number }>> {
  const out = new Map<string, { delivered: number; opened_unique: number }>();
  if (!ids.length) return out;
  const { data, error } = await supabase.rpc(
    "issue_4419_admin_email_engagement_counts",
    { p_campaign_ids: ids },
  );
  if (error) {
    console.error("[admin-send-email] engagement counts failed", error.message);
    return out;
  }
  for (const row of (Array.isArray(data) ? data : []) as ListRow[]) {
    out.set(String(row.campaign_id), {
      delivered: Number(row.delivered ?? 0),
      opened_unique: Number(row.opened_unique ?? 0),
    });
  }
  return out;
}

const DETAIL_COLUMNS =
  "id,subject,body,body_document,status,from_key,from_name,from_email,reply_to,goal_reached_count,audience_id,audience_revision,list_revisions,recipient_type,recipient_email,segment_filter,audience,recipient_count,sent_count,failed_count,skipped_count,matched_count,no_contact_count,duplicate_count,no_consent_count,internal_excluded_count,sent_by,created_at,scheduled_for,timezone,started_at,completed_at,processing_started_at,last_error,cancelled_by,rendered_subject,rendered_preheader,rendered_html,rendered_text,rendered_at";

type DetailRow = Record<string, unknown>;

async function personLabels(
  supabase: ServiceClient,
  ids: Array<unknown>,
): Promise<Map<string, string | null>> {
  const unique = [
    ...new Set(
      ids.filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id)),
    ),
  ];
  const out = new Map<string, string | null>();
  await Promise.all(unique.map(async (id) => {
    const { data, error } = await supabase.rpc("issue_4383_person_label", {
      p_user_id: id,
    });
    out.set(id, error ? null : (typeof data === "string" ? data : null));
  }));
  return out;
}

/**
 * #4419 — what the detail page shows in its frame. Exact copy when one was
 * saved; a live Preview while it hasn't started; otherwise Rebuilt from the
 * saved blocks (sent before Admin kept copies), labelled as such.
 */
export async function campaignView(supabase: ServiceClient, row: DetailRow) {
  if (row.rendered_at) {
    return {
      kind: "exact" as const,
      subject: String(row.rendered_subject ?? ""),
      preheader: String(row.rendered_preheader ?? ""),
      html: String(row.rendered_html ?? ""),
      text: String(row.rendered_text ?? ""),
      rendered_at: row.rendered_at as string,
      notes: [] as string[],
    };
  }
  const notes: string[] = [];
  let document: EmailContentBlock[];
  try {
    document = validateDocument(
      row.body_document ?? legacyBodyDocument(String(row.body ?? "")),
    );
  } catch {
    document = legacyBodyDocument(String(row.body ?? ""));
    notes.push("document_unreadable_used_plain_body");
  }
  const notStarted = !row.started_at;
  const resolveLive = async (doc: EmailContentBlock[]) => {
    try {
      const resolved = await resolveBlogPostBlocks(supabase, doc, SUPABASE_URL);
      for (const id of resolved.missing) notes.push(`blog_post_not_published:${id}`);
      return resolved.document;
    } catch (error) {
      notes.push(
        `blog_lookup_failed:${error instanceof Error ? error.message : String(error)}`,
      );
      return doc;
    }
  };
  let kind: "preview" | "rebuilt";
  if (notStarted) {
    kind = "preview";
    document = await resolveLive(document);
  } else {
    kind = "rebuilt";
    const rebuilt = rebuildFromStoredSnapshots(document);
    document = rebuilt.document;
    if (rebuilt.fromSnapshot) notes.push("blog_from_saved_snapshot");
    if (rebuilt.withoutSnapshot) {
      notes.push("blog_resolved_live");
      document = await resolveLive(document);
    }
  }
  const copy = renderCampaignEmail(
    String(row.subject ?? ""),
    document,
    SAMPLE_RECIPIENT,
    undefined,
    campaignSender(row).sender,
  );
  return {
    kind,
    subject: copy.subject,
    preheader: copy.preheader,
    html: copy.html,
    text: copy.text,
    rendered_at: null,
    notes,
  };
}

type DeliverySummary = {
  total: number;
  accepted: number;
  failed: number;
  pending: number;
  skipped_late: number;
  skipped_goal: number;
  by_reason: Array<{ code: string; count: number }>;
  raw: string | null;
};

/**
 * #4419 (tester P3-5) / #4959: who an email is (or was) from: the sender the row stored whenever it stored one
 * (#4959 campaigns choose theirs); ADMIN_SENDER only for older rows with nothing stored.
 */
export function senderFor(row: DetailRow): { name: string; email: string } {
  const email = typeof row.from_email === "string" ? row.from_email.trim() : "";
  if (!email) return { name: ADMIN_SENDER.name, email: ADMIN_SENDER.address };
  // A pre-#4959 row that has not started yet goes out from today's Admin sender (#4419 rule).
  if (!row.from_key && !row.rendered_at && !row.started_at) {
    return { name: ADMIN_SENDER.name, email: ADMIN_SENDER.address };
  }
  return {
    name: typeof row.from_name === "string" && row.from_name ? row.from_name : ADMIN_SENDER.name,
    email,
  };
}

function sourceDocument(row: DetailRow): EmailContentBlock[] {
  try {
    return validateDocument(
      row.body_document ?? legacyBodyDocument(String(row.body ?? "")),
    );
  } catch {
    return legacyBodyDocument(String(row.body ?? ""));
  }
}

/** #4959: the saved audience or list a campaign used, by its name today. Null for other audiences. */
async function audienceLabelFor(supabase: ServiceClient, row: DetailRow) {
  const stored = row.audience as { mode?: unknown; base?: { kind?: unknown; id?: unknown } } | null;
  if (stored?.mode !== "audience") return null;
  const id = typeof row.audience_id === "string" ? row.audience_id : typeof stored.base?.id === "string" ? stored.base.id : null;
  if (!id) return null;
  const isList = stored.base?.kind === "list";
  const { data, error } = await supabase.from(isList ? "admin_audience_lists" : "admin_audiences")
    .select("name,archived_at").eq("id", id).maybeSingle();
  if (error) {
    console.error("[admin-send-email] audience label read failed", error.message);
    return null;
  }
  const revision = isList
    ? Number((row.list_revisions as Record<string, number> | null)?.[id] ?? 0) || null
    : Number(row.audience_revision ?? 0) || null;
  return data
    ? { kind: isList ? "list" : "saved", name: (data as { name: string }).name, revision, archived: Boolean((data as { archived_at?: string | null }).archived_at) }
    : null;
}

/** #4419 — one email's whole page: state, timeline facts, the frame, counts, failures. */
export async function getCampaignDetail(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
  ctx: { isAdmin: boolean },
) {
  const campaignId = campaignIdFrom(raw);
  const { data, error } = await supabase
    .from("admin_email_log")
    .select(DETAIL_COLUMNS)
    .eq("id", campaignId)
    .maybeSingle();
  if (error) throw new Error(`campaign_read_failed:${error.message}`);
  if (!data) throw new Error("campaign_not_found");
  const row = data as DetailRow;
  const { state, label } = campaignState({
    status: String(row.status ?? ""),
    started_at: (row.started_at as string | null) ?? null,
  });
  // Seth (13 Nov): only admins see sent emails, as before #4419.
  if (!ctx.isAdmin && state !== "scheduled") throw new Error("email_admin_only");

  const [view, summaryResult, auditResult, engagement] = await Promise.all([
    campaignView(supabase, row),
    supabase.rpc("issue_4419_admin_email_delivery_summary", {
      p_campaign_id: campaignId,
    }),
    supabase.from("admin_audit_log")
      .select("created_at,metadata")
      .eq("target_type", "admin_email_log")
      .eq("target_id", campaignId)
      .eq("action", "email_campaign_rescheduled")
      .order("created_at", { ascending: true })
      .limit(20),
    campaignEngagement(supabase, campaignId),
  ]);
  if (summaryResult.error) {
    throw new Error(`campaign_summary_failed:${summaryResult.error.message}`);
  }
  if (auditResult.error) {
    throw new Error(`campaign_history_failed:${auditResult.error.message}`);
  }
  const summary = (summaryResult.data ?? {}) as Partial<DeliverySummary>;
  const audits = (auditResult.data ?? []) as Array<
    { created_at: string; metadata: Record<string, unknown> | null }
  >;
  const names = await personLabels(supabase, [
    row.sent_by,
    row.cancelled_by,
    ...audits.map((audit) => audit.metadata?.actor_user_id),
  ]);
  const nameOf = (id: unknown) =>
    typeof id === "string" ? names.get(id) ?? null : null;

  const hasLedger = Number(summary.total ?? 0) > 0;
  const unsubscribed = Number(row.skipped_count ?? 0);
  const recipientCount = Number(row.recipient_count ?? 0);
  const byReason = Array.isArray(summary.by_reason) ? summary.by_reason : [];
  const campaignCode = campaignFailureCode(row.last_error as string | null);
  const failure = {
    summary_code: campaignCode ?? byReason[0]?.code ?? null,
    raw: (typeof row.last_error === "string" && row.last_error.trim()
      ? row.last_error.trim()
      : summary.raw ?? null)?.slice(0, 300) ?? null,
    by_reason: byReason,
  };
  const audienceLabel = await audienceLabelFor(supabase, row);
  const audience = row.audience && typeof row.audience === "object"
    ? (ctx.isAdmin
      ? row.audience
      : Object.fromEntries(
        Object.entries(row.audience as Record<string, unknown>).filter(([key]) =>
          key !== "email"
        ),
      ))
    : null;
  return {
    campaign: {
      id: row.id,
      subject: row.subject,
      state,
      state_label: label,
      raw_status: row.status,
      from: senderFor(row),
      // #4959: where replies go (the campaign's own Reply-To; ADMIN_REPLY_TO for older rows).
      reply_to: campaignSender(row).replyTo,
      // #4959: the sender chosen, so "Duplicate as new" keeps it (the composer re-checks it is still offered).
      from_key: typeof row.from_key === "string" ? row.from_key : null,
      to_label: toLabelFor(row, ctx.isAdmin),
      recipient_type: row.recipient_type,
      audience,
      // #4959: "Audience: <name> (revision 3)", the name read now, "(archived)" when it is.
      audience_label: audienceLabel,
      segment_filter: row.segment_filter ?? null,
      created_at: row.created_at,
      created_by_name: nameOf(row.sent_by),
      scheduled_for: row.scheduled_for ?? null,
      timezone: row.timezone ?? "UTC",
      started_at: row.started_at ?? null,
      completed_at: row.completed_at ?? null,
      cancelled_at: state === "cancelled" ? row.completed_at ?? null : null,
      cancelled_by_name: state === "cancelled" ? nameOf(row.cancelled_by) : null,
      rescheduled: audits.map((audit) => ({
        at: audit.created_at,
        by_name: nameOf(audit.metadata?.actor_user_id),
        scheduled_for: audit.metadata?.scheduled_for ?? null,
        timezone: audit.metadata?.timezone ?? null,
      })),
      can_change: state === "scheduled" && !row.processing_started_at,
      // The saved blocks (references, not the rendered copy), for "Duplicate as new".
      document: sourceDocument(row),
    },
    counts: {
      matched: Number(row.matched_count ?? 0),
      internal: Number(row.internal_excluded_count ?? 0),
      no_consent: Number(row.no_consent_count ?? 0),
      // #4959: skipped_count also holds people skipped at send for reaching the goal; shown apart. Reached the
      // goal = left out at create (goal_reached_count) + skipped before their batch (skipped_goal), so
      // matched − every reason = to_send exactly.
      unsubscribed: Math.max(unsubscribed - Number(summary.skipped_goal ?? 0), 0),
      goal_reached: Number(row.goal_reached_count ?? 0) + Number(summary.skipped_goal ?? 0),
      no_contact: Number(row.no_contact_count ?? 0),
      duplicate: Number(row.duplicate_count ?? 0),
      to_send: Math.max(recipientCount - unsubscribed, 0),
      accepted: hasLedger ? Number(summary.accepted ?? 0) : Number(row.sent_count ?? 0),
      failed: hasLedger ? Number(summary.failed ?? 0) : Number(row.failed_count ?? 0),
      pending: hasLedger ? Number(summary.pending ?? 0) : 0,
    },
    view,
    failure,
    engagement,
  };
}

/** #4419 Part B — what happened after the provider accepted it. Null on a failed read. */
async function campaignEngagement(supabase: ServiceClient, campaignId: string) {
  const { data, error } = await supabase.rpc("issue_4419_admin_email_engagement", {
    p_campaign_id: campaignId,
  });
  if (error) {
    console.error("[admin-send-email] engagement read failed", error.message);
    return null;
  }
  return data ?? null;
}

const TEST_SEND_LIMIT_PER_HOUR = 5;

/**
 * #4419 — "Send test to me": the caller's own address only, their own first
 * name, the exact copy's document when one exists (else the live preview),
 * "[Test] " in the subject, no delivery row, no unsubscribe header, five an
 * hour.
 */
export async function sendCampaignTest(
  supabase: ServiceClient,
  raw: Record<string, unknown>,
  ctx: { user: { id: string; email: string | null }; isAdmin: boolean },
  now = Date.now(),
) {
  const campaignId = campaignIdFrom(raw);
  const to = normalizedValidEmail(ctx.user.email);
  if (!to) throw new Error("test_send_address_missing");
  const { data, error } = await supabase
    .from("admin_email_log")
    .select("id,status,started_at,subject,body,body_document,rendered_at,rendered_document,from_key,from_name,from_email,reply_to,sent_by")
    .eq("id", campaignId)
    .maybeSingle();
  if (error) throw new Error(`campaign_read_failed:${error.message}`);
  if (!data) throw new Error("campaign_not_found");
  const row = data as DetailRow;
  // #4959: a test goes from the campaign's own sender, if that sender is still allowed for its creator.
  if (!(await campaignSenderAllowed(supabase, row as unknown as CampaignRecord))) {
    throw new Error("sender_no_longer_allowed");
  }
  const { sender: testSender, replyTo: testReplyTo } = campaignSender(row);
  const { state } = campaignState({
    status: String(row.status ?? ""),
    started_at: (row.started_at as string | null) ?? null,
  });
  if (!ctx.isAdmin && state !== "scheduled") throw new Error("email_admin_only");

  if (!RESEND_API_KEY) throw new Error("NO_PROVIDER");

  let document: EmailContentBlock[];
  if (row.rendered_at && row.rendered_document) {
    document = storedRenderedDocument(row.rendered_document);
  } else {
    const reference = validateDocument(
      row.body_document ?? legacyBodyDocument(String(row.body ?? "")),
    );
    document = (await resolveBlogPostBlocks(supabase, reference, SUPABASE_URL)).document;
  }
  const { data: person } = await supabase
    .rpc("admin_people_directory")
    .select(DIRECTORY_COLUMNS)
    .eq("user_id", ctx.user.id)
    .limit(1)
    .maybeSingle();
  const profile: RecipientProfile = person
    ? { ...directoryRowToRecipient(person as DirectoryRow), email: to }
    : { email: to, first_name: SAMPLE_RECIPIENT.first_name };
  const copy = renderCampaignEmail(String(row.subject ?? ""), document, profile, to, testSender);
  assertNotResendSandbox(testSender);
  // The hourly limit is checked and the audit row written in ONE database
  // step (per-person lock), before anything is sent: parallel clicks cannot
  // pass the limit, and if the row can't be written nothing is sent.
  const { data: reservationId, error: reserveError } = await supabase.rpc(
    "issue_4419_admin_email_test_send_reserve",
    {
      p_actor: ctx.user.id,
      p_actor_email: ctx.user.email,
      p_campaign: campaignId,
      p_limit: TEST_SEND_LIMIT_PER_HOUR,
      p_from_snapshot: Boolean(row.rendered_at),
    },
  );
  if (reserveError) throw new Error(`test_send_count_failed:${reserveError.message}`);
  if (!reservationId) throw new Error("test_send_limit");
  // no-attachment: a test send carries the campaign's own HTML; Admin campaigns never attach files.
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `admin-email-test-${campaignId}-${ctx.user.id}-${
        Math.floor(now / 60_000)
      }`,
    },
    body: JSON.stringify({
      from: formatSenderHeader(copy.from),
      reply_to: testReplyTo,
      to: [to],
      subject: `[Test] ${copy.subject}`,
      html: copy.html,
      text: copy.text,
    }),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    // Nothing was delivered, so give the slot back. If that fails the slot
    // stays used, which only ever errs on the side of the limit.
    const { error: releaseError } = await supabase.from("admin_audit_log")
      .delete().eq("id", reservationId);
    if (releaseError) {
      console.error("[admin-send-email] test slot release failed", releaseError.message);
    }
    throw new Error(`test_send_failed:Resend ${response.status}: ${detail}`);
  }
  return { sent: true, to };
}

// #4847: Gmail as the Workspace service account (GOOGLE_CALENDAR_KEYS drive_storage, the account gmail-sync
// uses). Unreadable: null, and a card email says Gmail isn't connected (it never falls back to Resend).
const cardGmail = makeGmailApi({
  credentials: () => {
    try {
      const sa = parseDriveCredentialBundle(
        Deno.env.get("GOOGLE_CALENDAR_KEYS") ?? "",
      );
      return sa.client_email && sa.private_key
        ? {
          client_email: sa.client_email,
          private_key: sa.private_key,
          token_uri: sa.token_uri,
        }
        : null;
    } catch {
      return null;
    }
  },
});

function rpcError(error: unknown): string | null {
  return error ? String((error as { message?: string }).message ?? "") : null;
}

/** #4847: the card email's database calls (the caller's own client for what they may do; the service role to log). */
function cardEmailDeps(
  userSupabase: SupabaseClient,
  supabase: SupabaseClient,
): CardSendDeps {
  return {
    prepare: async (recordId, pipeline, brand) => {
      const { data, error } = await userSupabase.rpc("crm_card_email_prepare", {
        p_record: recordId,
        p_pipeline: pipeline,
        p_brand: brand ?? null,
      });
      return { data: (data as never) ?? null, error: rpcError(error) };
    },
    senders: async () => {
      const { data, error } = await userSupabase.rpc("outreach_email_senders");
      if (error) {
        console.error("[admin-send-email] senders failed", rpcError(error));
        return null;
      }
      return data as SenderChoices;
    },
    gmail: cardGmail,
    claim: async (id, recordId, by, release = false) => {
      const { data, error } = await supabase.rpc("outreach_email_claim", {
        p_id: id,
        p_record: recordId,
        p_by: by,
        p_release: release,
      });
      if (error) console.error("[admin-send-email] card claim failed", rpcError(error));
      return error ? null : String(data ?? "");
    },
    log: async (row) => {
      const { error } = await supabase.rpc("outreach_email_log_gmail", {
        p_id: row.id,
        p_record: row.record_id,
        p_pipeline: row.pipeline,
        p_to: row.to,
        p_sent_by: row.sent_by,
        p_from: row.from,
        p_subject: row.subject,
        p_body: row.body,
        p_gmail_id: row.gmail_id,
        p_thread_id: row.thread_id,
      });
      if (error) console.error("[admin-send-email] card_send log failed", rpcError(error));
      return !error;
    },
    // #4847 M38: the email a reply answers (only one on this card, as the caller) and the send's signature.
    replyTarget: async (recordId, emailId) => {
      const { data, error } = await userSupabase.rpc("crm_card_email_reply_target", {
        p_record: recordId,
        p_email: emailId,
      });
      return { data: (data as never) ?? null, error: rpcError(error) };
    },
    sentMeta: async (id, signature, messageId) => {
      const { error } = await supabase.rpc("outreach_email_sent_meta", {
        p_id: id,
        p_signature: signature,
        p_message_id: messageId,
      });
      if (error) console.error("[admin-send-email] card_send meta failed", rpcError(error));
    },
    // #4847 M39: an email's HTML kept with its row (service role), and where an email is in Gmail (as the caller).
    keepHtml: async (id, html, state, attachments = null, text = null) => {
      const { data, error } = await supabase.rpc("crm_email_html_keep", {
        p_id: id,
        p_html: html,
        p_state: state,
        p_attachments: attachments,
        p_text: text,
      });
      if (error) console.error("[admin-send-email] email html keep failed", rpcError(error));
      return error ? null : (data as { state: string; kept: boolean });
    },
    htmlSource: async (emailId) => {
      const { data, error } = await userSupabase.rpc("crm_card_email_html_source", { p_email: emailId });
      return { data: (data as never) ?? null, error: rpcError(error) };
    },
    trackBase: `${SUPABASE_URL}/functions/v1/forms-track`,
    env: (name) =>
      name === "UNSUBSCRIBE_TOKEN_SECRET"
        ? Deno.env.get("UNSUBSCRIBE_TOKEN_SECRET")
        : undefined,
    newId: () => crypto.randomUUID(),
  };
}

/** Is the signed-in caller an active Mingla team member? Fails closed. */
export async function isActiveTeammate(
  userClient: { rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }> },
): Promise<boolean> {
  try {
    const { data, error } = await userClient.rpc("admin_team_role");
    return !error && typeof data === "string" &&
      ["owner", "admin", "partner", "growth"].includes(data);
  } catch (_err) {
    return false;
  }
}

/** #4959 Admin texts: what ./text.ts borrows from this file (nothing is copied). */
function textDeps(
  supabase: ServiceClient,
  userSupabase: ServiceClient | null,
  user: { id: string; email: string | null } | null,
): TextDeps {
  return {
    expandAudience,
    assertCountConfirmed,
    isAdminCaller,
    goalReachedAmong,
    campaignGoal,
    scheduleBackground,
    createEmailCampaign: async (raw) => {
      if (!userSupabase || !user) throw new Error("email_create_unavailable");
      return await createCampaign(
        supabase,
        user.id,
        raw,
        { actorId: user.id, caller: userSupabase, actorEmail: user.email },
        // #4962 (Q3): the email half of a Both send is offered on the same domain as an email-only send.
        await loadSenderOptions(userSupabase, user.email, await adminSendingDomain(supabase)),
      );
    },
  };
}

export async function handler(req: Request) {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  try {
    const authHeader = req.headers.get("authorization");
    if (!authHeader) {
      return jsonResponse({ error: "No authorization header" }, 401);
    }
    const token = authHeader.replace(/^Bearer\s+/i, "");
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const userSupabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const body = await req.json() as Record<string, unknown>;
    const action = String(body.action ?? "");

    if (action === "process_due" && token === SUPABASE_SERVICE_ROLE_KEY) {
      const emailRun = await processDueCampaign(supabase);
      // #4959 Admin texts: the same run then drains one text campaign (the email drain never claims a text).
      let textRun: unknown;
      try {
        textRun = await processDueTextCampaign(supabase, textDeps(supabase, null, null));
      } catch (error) {
        console.error("[admin-send-email] text drain failed", error);
        textRun = { error: error instanceof Error ? error.message : String(error) };
      }
      return jsonResponse({ ...emailRun, text: textRun });
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser(
      token,
    );
    if (authError || !user) return jsonResponse({ error: "Unauthorized" }, 401);
    // #4255 (D5): everyone on the team can write and send email. The caller's
    // own client asks the database, so this is the same "active teammate"
    // answer every Admin page uses (owner, admin, partner or growth).
    if (!(await isActiveTeammate(userSupabase))) {
      return jsonResponse({ error: "Forbidden: team access required" }, 403);
    }

    // #4959 Admin texts: text_estimate, create_campaign with channel text or both, list_messages,
    // text_campaign_detail, text_optouts, and refusing a words edit of a scheduled text (./text.ts).
    const textResult = await handleTextAction(action, body, {
      supabase,
      userClient: userSupabase,
      user: { id: user.id, email: user.email ?? null },
      deps: textDeps(supabase, userSupabase, { id: user.id, email: user.email ?? null }),
    });
    if (textResult) return jsonResponse(textResult.json, textResult.status);

    // #4847 E6: an email from a card, sent through Gmail as a Mingla mailbox and tracked (cardSend.ts);
    // card_preview renders exactly that email for the screen.
    // #4847 M39: card_email_html fetches one card email's HTML from Gmail on demand and keeps it on the row.
    if (action === "card_send" || action === "card_preview" || action === "card_signatures" || action === "card_email_html") {
      const deps = cardEmailDeps(userSupabase, supabase);
      const result = action === "card_send"
        ? await handleCardSend(body, deps)
        : action === "card_email_html"
        ? await handleCardEmailHtml(body, deps)
        : action === "card_signatures"
        ? await handleCardSignatures(deps)
        : await handleCardPreview(body, deps);
      return jsonResponse(result.json, result.status);
    }

    if (action === "check_provider") {
      return jsonResponse({
        provider: "resend",
        configured: Boolean(RESEND_API_KEY),
        from_domain: ADMIN_SENDER.address,
        from: formatSenderHeader(ADMIN_SENDER),
        reply_to: ADMIN_REPLY_TO,
      });
    }
    if (action === "metadata") {
      // #4226: options come from the same people list the audiences read,
      // so ticket buyers' countries, event cities and brands are offered.
      const rows = (await loadDirectoryRows(supabase, null)).filter((row) =>
        row.is_internal !== true
      );
      const countries = [
        ...new Set(
          rows.map((row) => row.country?.trim().toUpperCase()).filter(
            Boolean,
          ),
        ),
      ].sort();
      const languages = [
        ...new Set(
          rows.map((row) => row.preferred_language?.trim().toLowerCase())
            .filter(Boolean),
        ),
      ].sort();
      const cities = [
        ...new Set(
          rows.flatMap((row) => row.event_cities ?? []).map((city) =>
            city.trim()
          ).filter(Boolean),
        ),
      ].sort((left, right) => left.localeCompare(right));
      const brands = new Map<string, string>();
      for (const row of rows) {
        for (const brand of row.brands ?? []) {
          if (brand?.id && !brands.has(brand.id)) {
            brands.set(brand.id, brand.name);
          }
        }
      }
      return jsonResponse({
        countries: countries.map((value) => ({
          value,
          label: fallbackPersonalization({ email: null, country: value })
            .country,
        })),
        languages: languages.map((value) => ({
          value,
          label: fallbackPersonalization({
            email: null,
            preferred_language: value,
          }).language,
        })),
        cities: cities.map((value) => ({ value, label: value })),
        brands: [...brands.entries()]
          .map(([value, label]) => ({ value, label }))
          .sort((left, right) => left.label.localeCompare(right.label)),
      });
    }

    if (action === "search_recipients") {
      const term = typeof body.term === "string" ? body.term.trim() : "";
      if (term.length < 2) return jsonResponse({ recipients: [] });
      const pattern = `%${
        term.replace(/[\\%_]/g, "\\$&").replace(/[(),]/g, "")
      }%`;
      const { data: matches, error: searchError } = await supabase
        .rpc("admin_people_directory")
        .select(DIRECTORY_COLUMNS)
        .or(
          `email.ilike.${pattern},name.ilike.${pattern},username.ilike.${pattern}`,
        )
        .order("name", { ascending: true, nullsFirst: false })
        .limit(12);
      if (searchError) {
        throw new Error(`recipient_search_failed:${searchError.message}`);
      }
      const blockedOnly = new Set<string>();
      const suppressed = await loadSuppressedEmails(supabase, { oneToOne: true, blockedOnly });
      return jsonResponse({
        recipients: ((matches ?? []) as DirectoryRow[]).map((row) => {
          const profile = directoryRowToRecipient(row);
          const email = normalizedValidEmail(profile.email);
          const values = fallbackPersonalization(profile);
          const exclusion = !email ? "No valid email" : email && blockedOnly.has(email) &&
              profile.marketing_consent !== "unsubscribed"
            ? "Bounced or marked spam before"
            : suppressed.has(email) || profile.marketing_consent === "unsubscribed"
            ? "Unsubscribed"
            : requiresMarketingConsent({ mode: "person" }, profile) &&
                profile.marketing_consent !== "yes"
            ? "Didn't agree to marketing email"
            : null;
          return {
            profile_id: profile.id,
            display_name: values.display_name,
            username: values.username,
            email,
            account_type: appStatusLabel(row.app_status),
            country: values.country,
            eligible: exclusion === null,
            exclusion,
          };
        }),
      });
    }

    if (action === "estimate") {
      const segment = body.segment as Record<string, unknown> | undefined;
      if (segment) {
        const unsupported = assertSupportedSegment(segment);
        if (unsupported) return jsonResponse({ error: unsupported }, 400);
      }
      return jsonResponse(
        await estimateAudience(
          supabase,
          segment ? legacySegmentAudience(segment) : normalizeAudience(body.audience),
          { actorId: user.id, caller: userSupabase },
        ),
      );
    }

    // #4959: the picker's counts, and who this person may send from.
    if (action === "audience_counts") {
      return jsonResponse(await audienceCounts(supabase, body.draft));
    }
    if (action === "from_options") {
      const options = await loadSenderOptions(userSupabase, user.email ?? null, await adminSendingDomain(supabase));
      return jsonResponse({ options, default: DEFAULT_SENDER_KEY, manage_href: MANAGE_SENDERS_HREF });
    }

    if (action === "blog_posts") {
      const query = typeof body.query === "string"
        ? body.query.slice(0, 100)
        : "";
      const ids = Array.isArray(body.ids)
        ? body.ids.filter((value): value is string =>
          typeof value === "string" && UUID_PATTERN.test(value)
        ).slice(0, 20)
        : [];
      let staffPosts: any[] = [];
      if (!ids.length) {
        const { data, error } = await userSupabase.rpc(
          "issue_4137_blog_list_posts",
          { p_status: null, p_query: query || null, p_limit: 20, p_offset: 0 },
        );
        if (error) {
          throw new BlogPostBlockError(
            /42P01|PGRST20[245]|does not exist/i.test(
                `${error.code ?? ""} ${error.message ?? ""}`,
              )
              ? "blog_not_ready"
              : "blog_post_query_failed",
            error.message,
          );
        }
        staffPosts = Array.isArray(data?.posts) ? data.posts : [];
      }
      return jsonResponse({
        posts: await listBlogPostOptions(supabase, {
          query,
          ids,
          staffPosts,
          supabaseUrl: SUPABASE_URL,
        }),
      });
    }

    if (action === "preview") {
      const subject = typeof body.subject === "string" && body.subject.trim()
        ? body.subject.trim()
        : "Your Mingla update";
      const document = validateDocument(
        body.document ??
          legacyBodyDocument(String(body.body ?? "Preview content")),
      );
      assertSupportedPersonalization(subject, document);
      const resolvedBlog = await resolveBlogPostBlocks(
        supabase,
        document,
        SUPABASE_URL,
      );
      // #4419: the same sample and the same render as the exact copy.
      const sample = {
        ...SAMPLE_RECIPIENT,
        ...(body.sampleProfile && typeof body.sampleProfile === "object"
          ? body.sampleProfile
          : {}),
      } as RecipientProfile;
      // #4959: the preview goes out from the chosen sender (one of this person's options; else Mingla).
      // #4962 (Q3) — the default preview From follows news_domain_mode like the options do.
      let previewSender: SenderIdentity = {
        name: ADMIN_SENDER.name,
        address: `hello@${await adminSendingDomain(supabase)}`,
      };
      if (typeof body.fromKey === "string" && body.fromKey && body.fromKey !== DEFAULT_SENDER_KEY) {
        const option = (await loadSenderOptions(userSupabase, user.email ?? null, await adminSendingDomain(supabase))).find((o) => o.key === body.fromKey);
        if (option) previewSender = { name: option.from_name, address: option.from_email };
      }
      const rendered = renderCampaignEmail(subject, resolvedBlog.document, sample, undefined, previewSender);
      return jsonResponse({
        html: rendered.html,
        text: rendered.text,
        subject: rendered.subject,
        preheader: rendered.preheader,
      });
    }

    if (action === "create_campaign") {
      return jsonResponse({
        campaign: await createCampaign(
          supabase,
          user.id,
          body,
          { actorId: user.id, caller: userSupabase, actorEmail: user.email ?? null },
          await loadSenderOptions(userSupabase, user.email ?? null, await adminSendingDomain(supabase)),
        ),
      }, 201);
    }

    // #4383: change a scheduled email's time or words before it starts.
    if (action === "get_scheduled_campaign") {
      return jsonResponse({ campaign: await getScheduledCampaign(supabase, body) });
    }
    if (action === "reschedule_campaign") {
      return jsonResponse({ campaign: await rescheduleCampaign(supabase, body, Date.now(), { id: user.id, email: user.email ?? null }) });
    }
    if (action === "update_scheduled_campaign") {
      return jsonResponse({ campaign: await updateScheduledCampaign(supabase, body, { id: user.id, email: user.email ?? null }) });
    }

    if (action === "cancel_campaign") {
      return jsonResponse({
        campaign: await cancelCampaign(supabase, body, {
          id: user.id,
          email: user.email ?? null,
        }),
      });
    }

    // #4419: the Emails tab and its detail page, and a test to yourself.
    if (action === "list_campaigns") {
      return jsonResponse(
        await listCampaigns(supabase, body, {
          isAdmin: await isAdminCaller(userSupabase),
        }),
      );
    }
    if (action === "get_campaign_detail") {
      return jsonResponse(
        await getCampaignDetail(supabase, body, {
          isAdmin: await isAdminCaller(userSupabase),
        }),
      );
    }
    if (action === "send_test") {
      return jsonResponse(
        await sendCampaignTest(supabase, body, {
          user: { id: user.id, email: user.email ?? null },
          isAdmin: await isAdminCaller(userSupabase),
        }),
      );
    }

    // Compatibility for the previous Admin client: both old actions now enter
    // the same unlimited, durable campaign lane and never bypass suppressions.
    if (action === "send" || action === "send_bulk") {
      const segment = body.segment as Record<string, unknown> | undefined;
      if (action === "send_bulk") {
        const unsupported = assertSupportedSegment(segment);
        if (unsupported) return jsonResponse({ error: unsupported }, 400);
      }
      let audience: AudienceDefinition;
      if (action === "send") {
        const email = String(body.to ?? "").toLowerCase().trim();
        const { data: person, error: personError } = await supabase
          .rpc("admin_people_directory")
          .select("user_id,email")
          .eq("email", email)
          .limit(1)
          .maybeSingle();
        if (personError || !person) {
          throw new Error("recipient_profile_invalid");
        }
        audience = person.user_id
          ? { mode: "person", profileId: person.user_id }
          : { mode: "person", email: person.email };
      } else {
        audience = legacySegmentAudience(segment);
      }
      const campaign = await createCampaign(supabase, user.id, {
        ...body,
        audience,
      });
      return jsonResponse({
        sent: 0,
        failed: 0,
        queued: campaign.will_receive,
        skipped_opt_out: campaign.skipped_opt_out,
        campaign_id: campaign.id,
      });
    }

    return jsonResponse({ error: `Unknown action: ${action}` }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const details = error instanceof DetailedError ? error.details : {};
    return jsonResponse({ ...details, error: message }, errorStatus(error));
  }
}

/** The HTTP status for a thrown error (#4419: email_admin_only is 403; not_found and the test-send limit are 400). */
export function errorStatus(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  return error instanceof BlogPostBlockError && error.code === "blog_not_ready"
    ? 503
    : /email_admin_only|leads_access_denied/.test(message)
    ? 403
    // #4959: the audience or the count changed since review.
    : /^(audience_changed|count_changed)$/.test(message)
    ? 409
    : /count_confirmation_required|audience_not_found|audience_definition_invalid|audience_empty|from_not_allowed|sender_no_longer_allowed|invalid_filter/.test(message)
    ? 400
    // #4452 A1.5: the leads limits and the full opt-out on a reply.
    : /leads_send_limit|lead_reply_limit/.test(message)
    ? 429
    : /lead_reply_blocked/.test(message)
    ? 422
    : /leads_audience_too_large|lead_selection_expired|lead_not_found/.test(message)
    ? 400
    : /invalid|required|unsupported|not_cancellable|not_reschedulable|time_past|email_block|email_document|recipient_email|no_eligible|not_found|test_send_limit|test_send_address/
        .test(message)
    ? 400
    : 500;
}

if (import.meta.main) serve(handler);
