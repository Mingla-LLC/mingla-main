// #4962 — host campaign email deliverability: the send path's helpers (pure except for the
// injected Supabase client). The database owns every rule (settings, provider classification,
// suppression, engagement tiers, pacing allowances, hold state); this module only asks and obeys.
//
//   loadDeliverabilityConfig  the modes (a read failure reads all-off: today's behaviour)
//   loadBlocked               the send-time guard (a read failure THROWS suppression_check_failed)
//   guardBlocked              loadBlocked by mode: shadow/off never change a send on a read failure
//   loadEngagement            hot / warm / cold per address (never from opens)
//   orderByEngagement         hot → warm → cold, soft-bounced last, newest signal first, stable
//   ChunkPacer                asks mkt_pacing_grant_v1 for every 25 recipients and says which go now
//   feedbackHeaders           Feedback-ID + Resend tags (only when feedback_id_header is on)
//
// INVARIANT I-EMAIL-NO-OPEN-SIGNAL: nothing here reads an open (Deno suite
// issue_4962_deliverability.implementor.test.ts block O-1, and the pg17 suites' engagement block).
// INVARIANT I-DELIVERABILITY-SHADOW-NEVER-CHANGES: in shadow (or off) a guard or grant read failure
// sends exactly as main and logs a named error; only an enforcing mode defers (never fails) on it
// (Deno suite issue_4962_deliverability_paths.implementor.test.ts block SH).
// INVARIANT I-DELIVERABILITY-OFF-IS-TODAY: with every mode off, sendEmail makes no new RPC beyond
// the one config read, writes nothing new and sends byte-identical requests (Deno parity suite
// issue_4962_deliverability.implementor.test.ts).

export type Mode = "off" | "shadow" | "on";
export type ReputationMode = Mode | "warn_only";
export type Tier = "hot" | "warm" | "cold";
export type Provider = "apple" | "gmail" | "yahoo" | "microsoft" | "other";

export interface DeliverabilityConfig {
  pacing_mode: Mode;
  engagement_order_mode: Mode;
  reputation_mode: ReputationMode;
  suppression_mode: Mode;
  sending_tiers_mode: Mode;
  news_domain_mode: "off" | "on";
  feedback_id_header: boolean;
  link_host: string;
  /** A staff (manual) hold exists somewhere: enforced in every mode, so the send path asks the grant. */
  manual_hold_active: boolean;
  /**
   * The brands that carry a staff hold (lower-case ids). null when the server did not say (an
   * older database): then manual_hold_active applies to every brand, the cautious reading.
   */
  manual_hold_brand_ids: string[] | null;
}

export const DEFAULT_LINK_HOST = "https://usemingla.com/m";
export const ALLOWED_LINK_HOSTS = [DEFAULT_LINK_HOST, "https://r.campaigns.usemingla.com/m"] as const;

export const CONFIG_OFF: DeliverabilityConfig = Object.freeze({
  pacing_mode: "off",
  engagement_order_mode: "off",
  reputation_mode: "off",
  suppression_mode: "off",
  sending_tiers_mode: "off",
  news_domain_mode: "off",
  feedback_id_header: false,
  link_host: DEFAULT_LINK_HOST,
  manual_hold_active: false,
  manual_hold_brand_ids: [],
}) as DeliverabilityConfig;

/** Recipients per grant request (spec §4.3 step 4). */
export const PACING_CHUNK = 25;
/** How long a chunk waits when the grant cannot be read (spec §4.3 step 7). */
export const GRANT_FAILURE_RETRY_MS = 5 * 60 * 1000;
/** How long a held recipient waits before the hold is checked again (spec §4.3 step 6). */
export const HELD_RECHECK_MS = 60 * 60 * 1000;

/**
 * The host stopped the campaign (biz_campaign_stop_sending_v1): the database refuses to queue any
 * more of its recipients with `campaign_stopped` (SQLSTATE 55000). The send loop ends on it.
 */
export function isCampaignStoppedError(error: { message?: unknown; code?: unknown } | null | undefined): boolean {
  return error !== null && error !== undefined && typeof error.message === "string" &&
    error.message.includes("campaign_stopped");
}

function mode(value: unknown): Mode {
  return value === "shadow" || value === "on" ? value : "off";
}

/** Unknown or malformed values read 'off' (fail toward today). */
export function parseDeliverabilityConfig(raw: unknown): DeliverabilityConfig {
  if (raw === null || typeof raw !== "object") return { ...CONFIG_OFF };
  const r = raw as Record<string, unknown>;
  const rep = r.reputation_mode;
  const link = typeof r.link_host === "string" &&
      (ALLOWED_LINK_HOSTS as readonly string[]).includes(r.link_host)
    ? r.link_host
    : DEFAULT_LINK_HOST;
  return {
    pacing_mode: mode(r.pacing_mode),
    engagement_order_mode: mode(r.engagement_order_mode),
    reputation_mode: rep === "warn_only" ? "warn_only" : mode(rep),
    suppression_mode: mode(r.suppression_mode),
    sending_tiers_mode: mode(r.sending_tiers_mode),
    news_domain_mode: r.news_domain_mode === "on" ? "on" : "off",
    feedback_id_header: r.feedback_id_header === true,
    link_host: link,
    manual_hold_active: r.manual_hold_active === true,
    manual_hold_brand_ids: Array.isArray(r.manual_hold_brand_ids)
      ? r.manual_hold_brand_ids.filter((v): v is string => typeof v === "string").map((v) => v.toLowerCase())
      : r.manual_hold_active === true
      ? null
      : [],
  };
}

/**
 * True when a staff hold applies to this send: the brand is one the server named. Without a brand
 * (or when the server named none) any staff hold anywhere counts, as before.
 */
export function manualHoldApplies(c: DeliverabilityConfig, brandId?: string | null): boolean {
  if (!c.manual_hold_active) return false;
  if (brandId === undefined || brandId === null || c.manual_hold_brand_ids === null) return true;
  return c.manual_hold_brand_ids.includes(brandId.toLowerCase());
}

/** True when the send path has anything to ask before its loop. */
export function deliverabilityGateActive(c: DeliverabilityConfig, brandId?: string | null): boolean {
  return c.pacing_mode !== "off" || c.engagement_order_mode !== "off" ||
    c.suppression_mode !== "off" || c.reputation_mode === "on" || manualHoldApplies(c, brandId);
}

/** True when the send path must ask the grant RPC (pacing, or a hold to honour mid-send). */
export function pacingGateActive(c: DeliverabilityConfig, brandId?: string | null): boolean {
  return c.pacing_mode !== "off" || c.reputation_mode === "on" || manualHoldApplies(c, brandId);
}

/**
 * True when the grant's answer can hold a recipient back (pacing on, or a hold that is enforced).
 * Otherwise the grant only records (shadow), so a grant read failure must send as main.
 */
export function pacingEnforcing(c: DeliverabilityConfig, brandId?: string | null): boolean {
  return c.pacing_mode === "on" || c.reputation_mode === "on" || manualHoldApplies(c, brandId);
}

// deno-lint-ignore no-explicit-any
type Client = any;

/**
 * The modes, in one read. A read failure is logged and reads all-off (spec §12: "reads settings
 * with a safe default of off"), so a missing migration never stops a send; `error` says why.
 */
export async function loadDeliverabilityConfig(
  supabase: Client,
): Promise<{ config: DeliverabilityConfig; error: string | null }> {
  try {
    const { data, error } = await supabase.rpc("mkt_deliverability_config_v1");
    if (error) return { config: { ...CONFIG_OFF }, error: "deliverability_config_unreadable" };
    return { config: parseDeliverabilityConfig(data), error: null };
  } catch {
    return { config: { ...CONFIG_OFF }, error: "deliverability_config_unreadable" };
  }
}

export type BlockedReason = "undeliverable" | "opted_out";

/**
 * The send-time guard by mode. `on`: a read failure answers `failed: true` (the caller defers with
 * the named reason `suppression_check_failed` and alerts; never sends unchecked, never fails the
 * whole send). `shadow`: a read failure is logged by name and answers nothing blocked, so the send
 * goes exactly as main. `off`: nothing is read.
 */
export async function guardBlocked(
  supabase: Client,
  suppressionMode: Mode,
  brandId: string,
  emails: string[],
  context: string,
): Promise<{ blocked: Map<string, BlockedReason>; failed: boolean }> {
  if (suppressionMode === "off" || emails.length === 0) return { blocked: new Map(), failed: false };
  try {
    return { blocked: await loadBlocked(supabase, brandId, emails), failed: false };
  } catch {
    console.error(JSON.stringify({
      event: suppressionMode === "on" ? "suppression_check_failed" : "suppression_check_failed_shadow",
      context,
    }));
    return { blocked: new Map(), failed: suppressionMode === "on" };
  }
}

/**
 * The send-time guard (spec §6.4). Returns lower-cased blocked addresses. A read failure throws
 * `suppression_check_failed` so the campaign fails whole (never sends unchecked).
 */
export async function loadBlocked(
  supabase: Client,
  brandId: string,
  emails: string[],
): Promise<Map<string, BlockedReason>> {
  const out = new Map<string, BlockedReason>();
  if (emails.length === 0) return out;
  let result: { data: unknown; error: unknown };
  try {
    result = await supabase.rpc("mkt_email_deliverable_v1", {
      p_brand_id: brandId,
      p_emails: emails,
    });
  } catch {
    throw new Error("suppression_check_failed");
  }
  if (result.error) throw new Error("suppression_check_failed");
  if (!Array.isArray(result.data)) throw new Error("suppression_check_failed");
  for (const row of result.data as Array<{ email?: unknown; blocked_reason?: unknown }>) {
    if (typeof row.email !== "string") continue;
    const reason = row.blocked_reason === "undeliverable" ? "undeliverable" : "opted_out";
    out.set(row.email.toLowerCase().trim(), reason);
  }
  return out;
}

export interface EngagementRow {
  provider: Provider;
  tier: Tier;
  lastSignalAt: string | null;
  softBounced: boolean;
}

function provider(value: unknown): Provider {
  return value === "apple" || value === "gmail" || value === "yahoo" ||
      value === "microsoft"
    ? value
    : "other";
}

function tier(value: unknown): Tier {
  return value === "hot" || value === "warm" ? value : "cold";
}

/** hot / warm / cold per lower-cased address. Throws on a read failure (the caller decides). */
export async function loadEngagement(
  supabase: Client,
  brandId: string,
  emails: string[],
): Promise<Map<string, EngagementRow>> {
  const out = new Map<string, EngagementRow>();
  if (emails.length === 0) return out;
  const { data, error } = await supabase.rpc("mkt_email_engagement_v1", {
    p_brand_id: brandId,
    p_emails: emails,
  });
  if (error) throw new Error("engagement_unreadable");
  for (
    const row of (data ?? []) as Array<{
      email?: unknown;
      provider?: unknown;
      tier?: unknown;
      last_signal_at?: unknown;
      soft_bounced?: unknown;
    }>
  ) {
    if (typeof row.email !== "string") continue;
    out.set(row.email.toLowerCase().trim(), {
      provider: provider(row.provider),
      tier: tier(row.tier),
      lastSignalAt: typeof row.last_signal_at === "string" ? row.last_signal_at : null,
      softBounced: row.soft_bounced === true,
    });
  }
  return out;
}

const TIER_RANK: Record<Tier, number> = { hot: 0, warm: 1, cold: 2 };

/**
 * Engaged first (spec §5): hot → warm → cold, soft-bounced addresses at the very end, then the
 * newest signal first, then the original order (stable). Unknown addresses count as cold.
 */
export function orderByEngagement<T>(
  rows: readonly T[],
  emailOf: (row: T) => string | null,
  tiers: ReadonlyMap<string, EngagementRow>,
): T[] {
  return rows
    .map((row, index) => {
      const email = emailOf(row);
      const info = email === null ? undefined : tiers.get(email.toLowerCase().trim());
      return {
        row,
        index,
        rank: TIER_RANK[info?.tier ?? "cold"] + (info?.softBounced ? 1 : 0),
        signal: info?.lastSignalAt ? Date.parse(info.lastSignalAt) : Number.NEGATIVE_INFINITY,
      };
    })
    .sort((a, b) =>
      a.rank !== b.rank
        ? a.rank - b.rank
        : a.signal !== b.signal
        ? (b.signal > a.signal ? 1 : -1)
        : a.index - b.index
    )
    .map((entry) => entry.row);
}

export interface GrantWant {
  provider: Provider;
  tier: Tier | null;
  n: number;
}

export interface GrantLine {
  provider: Provider;
  tier: Tier | null;
  n: number;
  wanted: number;
  next_at: string | null;
}

export interface GrantAnswer {
  mode: Mode;
  held: boolean;
  past_event: boolean;
  granted: GrantLine[];
}

function wantKey(p: Provider, t: Tier | null): string {
  return `${p}|${t ?? ""}`;
}

/** Groups a chunk into wants, in first-seen order (the caller already put hot before cold). */
export function wantsFor(chunk: ReadonlyArray<{ provider: Provider; tier: Tier | null }>): GrantWant[] {
  const order: string[] = [];
  const byKey = new Map<string, GrantWant>();
  for (const item of chunk) {
    const key = wantKey(item.provider, item.tier);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, { provider: item.provider, tier: item.tier, n: 1 });
      order.push(key);
    } else existing.n += 1;
  }
  return order.map((key) => byKey.get(key) as GrantWant);
}

export function parseGrantAnswer(raw: unknown): GrantAnswer {
  if (raw === null || typeof raw !== "object") throw new Error("pacing_grant_invalid");
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.granted)) throw new Error("pacing_grant_invalid");
  return {
    mode: mode(r.mode),
    held: r.held === true,
    past_event: r.past_event === true,
    granted: (r.granted as Array<Record<string, unknown>>).map((line) => ({
      provider: provider(line.provider),
      tier: line.tier === "hot" || line.tier === "warm" || line.tier === "cold" ? line.tier : null,
      n: typeof line.n === "number" && Number.isFinite(line.n) ? Math.max(0, Math.floor(line.n)) : 0,
      wanted: typeof line.wanted === "number" ? line.wanted : 0,
      next_at: typeof line.next_at === "string" ? line.next_at : null,
    })),
  };
}

export type PaceVerdict =
  | { kind: "send" }
  | { kind: "paced"; nextAt: string }
  | { kind: "held"; nextAt: string }
  | { kind: "past_event" }
  | { kind: "grant_failed"; nextAt: string };

export interface PacerOptions {
  supabase: Client;
  campaignId: string;
  brandId: string;
  source: "host_blast" | "host_unfinished_message";
  sendingDomain: string;
  shadowDomain: string | null;
  /**
   * The grant can hold someone back (pacingEnforcing). When false (shadow only) a grant read
   * failure sends the chunk as main and is logged as `pacing_grant_failed_shadow`. Default true.
   */
  enforcing?: boolean;
  now?: () => number;
  chunkSize?: number;
}

/**
 * Asks the grant RPC once per chunk of recipients and answers, recipient by recipient, whether
 * this one goes now. Never sends ungranted: a grant read failure defers the chunk 5 minutes.
 */
export class ChunkPacer {
  private readonly opts: PacerOptions;
  private readonly size: number;
  private remaining = new Map<string, number>();
  private nextAt = new Map<string, string | null>();
  private chunkEnd = -1;
  private chunkVerdict: PaceVerdict | null = null;
  grantCalls = 0;
  grantFailures = 0;
  /** Grant read failures in shadow: the chunk was sent as main. */
  shadowGrantFailures = 0;

  constructor(opts: PacerOptions) {
    this.opts = opts;
    this.size = opts.chunkSize ?? PACING_CHUNK;
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /**
   * `plan` is the ordered list of recipients this pass will try; `index` is this recipient's
   * position in it. A new chunk starts every `size` recipients.
   */
  async admit(
    plan: ReadonlyArray<{ provider: Provider; tier: Tier | null }>,
    index: number,
  ): Promise<PaceVerdict> {
    if (index > this.chunkEnd) {
      const end = Math.min(plan.length, index + this.size) - 1;
      await this.request(plan.slice(index, end + 1));
      this.chunkEnd = end;
    }
    if (this.chunkVerdict !== null) return this.chunkVerdict;
    const item = plan[index];
    const key = wantKey(item.provider, item.tier);
    const left = this.remaining.get(key) ?? 0;
    if (left > 0) {
      this.remaining.set(key, left - 1);
      return { kind: "send" };
    }
    const next = this.nextAt.get(key) ?? new Date(this.now() + GRANT_FAILURE_RETRY_MS).toISOString();
    return { kind: "paced", nextAt: next };
  }

  private async request(chunk: ReadonlyArray<{ provider: Provider; tier: Tier | null }>): Promise<void> {
    this.remaining = new Map();
    this.nextAt = new Map();
    this.chunkVerdict = null;
    this.grantCalls += 1;
    let answer: GrantAnswer;
    try {
      const { data, error } = await this.opts.supabase.rpc("mkt_pacing_grant_v1", {
        p_campaign_id: this.opts.campaignId,
        p_brand_id: this.opts.brandId,
        p_source: this.opts.source,
        p_wants: wantsFor(chunk),
        p_sending_domain: this.opts.sendingDomain,
        p_shadow_domain: this.opts.shadowDomain,
      });
      if (error) throw new Error("pacing_grant_failed");
      answer = parseGrantAnswer(data);
    } catch {
      if (this.opts.enforcing === false) {
        // Shadow never changes a real send: the chunk goes as main would send it.
        this.shadowGrantFailures += 1;
        console.error(JSON.stringify({ event: "pacing_grant_failed_shadow", campaign_id: this.opts.campaignId }));
        this.chunkVerdict = { kind: "send" };
        return;
      }
      this.grantFailures += 1;
      this.chunkVerdict = {
        kind: "grant_failed",
        nextAt: new Date(this.now() + GRANT_FAILURE_RETRY_MS).toISOString(),
      };
      return;
    }
    if (answer.held) {
      this.chunkVerdict = { kind: "held", nextAt: new Date(this.now() + HELD_RECHECK_MS).toISOString() };
      return;
    }
    if (answer.past_event) {
      this.chunkVerdict = { kind: "past_event" };
      return;
    }
    for (const line of answer.granted) {
      const key = wantKey(line.provider, line.tier);
      this.remaining.set(key, (this.remaining.get(key) ?? 0) + line.n);
      if (line.next_at !== null) this.nextAt.set(key, line.next_at);
    }
  }

  /** True when the last chunk could send nobody: the rest of this pass can wait in one write. */
  lastChunkGrantedNothing(): boolean {
    if (this.chunkVerdict !== null) return this.chunkVerdict.kind !== "send";
    for (const n of this.remaining.values()) if (n > 0) return false;
    return true;
  }

  /** The earliest slot the last chunk named (for a whole-remainder deferral). */
  earliestNextAt(): string {
    const all = [...this.nextAt.values()].filter((v): v is string => v !== null).sort();
    return all[0] ?? new Date(this.now() + GRANT_FAILURE_RETRY_MS).toISOString();
  }
}

/**
 * Feedback-ID (Gmail Postmaster attributes complaints per host) and Resend tags (echoed in
 * webhooks). Resend tag values allow only letters, numbers, `_` and `-`, so the domain is tagged
 * by its first label (campaigns / updates / news).
 */
export function feedbackHeaders(input: {
  campaignId: string;
  brandId: string;
  stream: "host_blast" | "host_unfinished_message";
  sendingDomain: string;
}): { feedbackId: string; tags: Array<{ name: string; value: string }> } {
  const label = input.sendingDomain.split(".")[0].replace(/[^A-Za-z0-9_-]/g, "") || "campaigns";
  return {
    feedbackId: `${input.campaignId.slice(0, 8)}:${input.brandId.slice(0, 8)}:blast:mingla`,
    tags: [
      { name: "brand_id", value: input.brandId.replace(/[^A-Za-z0-9_-]/g, "") },
      { name: "stream", value: input.stream },
      { name: "sending_domain", value: label },
    ],
  };
}

/** The hour bucket an alert dedupes on (one alert per campaign per hour). */
export function hourKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 13);
}

/** Enqueue an outbox alert (deduped by key). A failed enqueue is logged, never thrown. */
export async function enqueueDeliverabilityAlert(
  supabase: Client,
  kind: "pacing_grant_failed" | "identity_read_failed" | "tracking_readback_failed" | "suppression_check_failed",
  dedupeKey: string,
  brandId: string | null,
  campaignId: string | null,
): Promise<void> {
  try {
    const { error } = await supabase.rpc("mkt_deliverability_alert_enqueue_v1", {
      p_kind: kind,
      p_dedupe_key: dedupeKey,
      p_brand_id: brandId,
      p_campaign_id: campaignId,
      p_payload: {},
    });
    if (error) console.error(JSON.stringify({ event: "deliverability_alert_enqueue_failed", kind }));
  } catch {
    console.error(JSON.stringify({ event: "deliverability_alert_enqueue_failed", kind }));
  }
}

/**
 * The campaign's sending domain (D12). Mode off → campaigns. (today), nothing read or written.
 * Mode on → the domain pinned on the campaign's first pass, else the brand's tier domain (pinned
 * now, kept for the whole campaign). Shadow → campaigns., with the would-be domain for the ledger.
 * An identity read failure sends from campaigns. and alerts ops once an hour (a From address is
 * never a reason to drop mail).
 */
export async function resolveSendingDomain(
  supabase: Client,
  campaignId: string,
  brandId: string,
  tiersMode: Mode,
  nowMs: number = Date.now(),
): Promise<{ domain: "campaigns.usemingla.com" | "updates.usemingla.com"; shadowDomain: string | null }> {
  const fallback = { domain: "campaigns.usemingla.com" as const, shadowDomain: null };
  if (tiersMode === "off") return fallback;
  try {
    if (tiersMode === "on") {
      const { data: row, error: rowErr } = await supabase
        .from("marketing_campaigns").select("sending_domain").eq("id", campaignId).maybeSingle();
      if (rowErr) throw new Error("campaign_domain_unreadable");
      const pinned = (row as { sending_domain?: unknown } | null)?.sending_domain;
      if (pinned === "campaigns.usemingla.com" || pinned === "updates.usemingla.com") {
        return { domain: pinned, shadowDomain: null };
      }
    }
    const { data, error } = await supabase.rpc("mkt_brand_sending_identity_v1", { p_brand_id: brandId });
    if (error) throw new Error("identity_unreadable");
    const identity = (data ?? {}) as { domain?: unknown; shadow_domain?: unknown };
    const domain = identity.domain === "updates.usemingla.com" ? "updates.usemingla.com" : "campaigns.usemingla.com";
    if (tiersMode === "shadow") {
      return {
        domain: "campaigns.usemingla.com",
        shadowDomain: typeof identity.shadow_domain === "string" ? identity.shadow_domain : null,
      };
    }
    const { data: kept, error: pinErr } = await supabase.rpc("mkt_campaign_deliverability_note_v1", {
      p_campaign_id: campaignId,
      p_sending_domain: domain,
    });
    if (pinErr) throw new Error("campaign_domain_pin_failed");
    return {
      domain: kept === "updates.usemingla.com" ? "updates.usemingla.com" : kept === "campaigns.usemingla.com"
        ? "campaigns.usemingla.com"
        : domain,
      shadowDomain: null,
    };
  } catch (error) {
    console.error(JSON.stringify({
      event: "sending_identity_unreadable",
      campaign_id: campaignId,
      err: error instanceof Error ? error.message : "unknown",
    }));
    await enqueueDeliverabilityAlert(
      supabase,
      "identity_read_failed",
      `identity_read_failed:${hourKey(nowMs)}`,
      brandId,
      campaignId,
    );
    return fallback;
  }
}

export interface ParkTarget {
  email: string;
  priorId: string | null;
}

/**
 * Writes recipients this pass will not send as waiting (paced / held) or as not sent because the
 * event started. Reused rows keep their id and attempt_count; new rows are inserted. No
 * marketing_clicks rows are written (they belong to an email that is actually sent).
 */
export async function parkRecipients(
  supabase: Client,
  campaignId: string,
  targets: readonly ParkTarget[],
  outcome: {
    status: "deferred" | "failed";
    reason: "paced" | "held" | "paced_past_event" | "suppression_check_failed";
    nextAt: string | null;
  },
): Promise<void> {
  if (targets.length === 0) return;
  const patch = { status: outcome.status, failure_reason: outcome.reason, next_attempt_at: outcome.nextAt };
  const reused = targets.filter((t) => t.priorId !== null).map((t) => t.priorId as string);
  const fresh = targets.filter((t) => t.priorId === null);
  for (let i = 0; i < reused.length; i += 200) {
    const { error } = await supabase.from("marketing_messages").update(patch)
      .in("id", reused.slice(i, i + 200));
    if (error) throw new Error(`message_park:${error.message ?? "failed"}`);
  }
  for (let i = 0; i < fresh.length; i += 500) {
    const { error } = await supabase.from("marketing_messages").insert(
      fresh.slice(i, i + 500).map((t) => ({
        id: crypto.randomUUID(),
        campaign_id: campaignId,
        recipient_email: t.email,
        channel: "email",
        ...patch,
      })),
    );
    if (error) throw new Error(`message_park:${error.message ?? "failed"}`);
  }
}

export interface DeliverabilityAlert {
  id: string;
  kind: string;
  brand_id: string | null;
  brand_name: string | null;
  campaign_id: string | null;
  payload: Record<string, unknown>;
  host_recipients: string[];
}

export interface AlertSenders {
  /** Ops (the existing api-health recipients). Resolves true when it was sent. */
  ops(subject: string, paragraphs: string[], idempotencyKey: string): Promise<boolean>;
  /** Host email through the transactional sender (brand owner + admins). */
  host(recipients: string[], subject: string, paragraphs: string[], idempotencyKey: string): Promise<boolean>;
}

/** The host email for a hold or a lift (D9: warnings are in-app only). Copy from the design page. */
export function hostAlertEmail(kind: string, brandName: string): { subject: string; paragraphs: string[] } | null {
  if (kind === "brand_held") {
    return {
      subject: `Email campaigns are paused for ${brandName}`,
      paragraphs: [
        `Email campaigns are paused while Mingla reviews ${brandName}.`,
        "Too many people unsubscribed from, or couldn't receive, your recent emails. That puts inbox placement at risk for you and every other host on Mingla.",
        "Your campaigns are saved and send once the pause is lifted. We'll be in touch within 1 working day.",
        "Ticket emails, texts and push still go out.",
        "To talk to us, open Messages in the Mingla Host app.",
      ],
    };
  }
  if (kind === "brand_lifted") {
    return {
      subject: `Email campaigns are back on for ${brandName}`,
      paragraphs: ["Your waiting campaigns are sending now. Thanks for bearing with us."],
    };
  }
  return null;
}

const OPS_SUBJECTS: Record<string, string> = {
  brand_warning: "Email health: a host was warned",
  brand_held: "Email health: a host's email campaigns are paused",
  brand_lifted: "Email health: a host's pause was lifted",
  evaluator_stale: "Email health: the health check has not run",
  campaign_stuck_paced: "Email health: a paced campaign has waited over 72 hours",
  pacing_grant_failed: "Email health: pacing could not be read (sends are waiting)",
  identity_read_failed: "Email health: the sending address could not be read",
  updates_pool_bad: "Email health: the new-host address is going bad",
  tracking_readback_failed: "Email health: a sent email's tracking record did not save",
  suppression_check_failed: "Email health: the send-time list check could not be read (sends are waiting)",
};

/**
 * Drains the alert outbox (spec §7.3 step 4): ops email for every alert, host email for a hold or a
 * lift. A failed send stays unsent (attempts + 1) and Admin shows it red after 15 minutes.
 */
export async function drainDeliverabilityAlerts(
  supabase: Client,
  senders: AlertSenders,
): Promise<{ claimed: number; sent: number; failed: number }> {
  const { data, error } = await supabase.rpc("mkt_deliverability_alerts_claim_v1", { p_limit: 5 });
  if (error) throw new Error("deliverability_alerts_unreadable");
  const alerts = (Array.isArray(data) ? data : []) as DeliverabilityAlert[];
  let sent = 0;
  let failed = 0;
  for (const alert of alerts) {
    let ok = true;
    let reason: string | null = null;
    try {
      const brand = alert.brand_name ?? "a host";
      const opsParagraphs = [
        `${OPS_SUBJECTS[alert.kind] ?? alert.kind}.`,
        alert.brand_id ? `Brand: ${brand} (${alert.brand_id}).` : "",
        alert.campaign_id ? `Campaign: ${alert.campaign_id}.` : "",
        "Open Admin, Email health for the detail.",
      ].filter((p) => p.length > 0);
      ok = await senders.ops(OPS_SUBJECTS[alert.kind] ?? `Email health: ${alert.kind}`, opsParagraphs, `dlv-ops:${alert.id}`);
      if (!ok) reason = "ops_send_failed";
      const host = hostAlertEmail(alert.kind, brand);
      if (ok && host !== null) {
        if (alert.host_recipients.length === 0) {
          // Ops was told; a brand with no reachable owner or admin cannot be emailed. Named, not silent.
          console.error(JSON.stringify({ event: "deliverability_alert_no_host_recipient", id: alert.id }));
        } else {
          ok = await senders.host(alert.host_recipients, host.subject, host.paragraphs, `dlv-host:${alert.id}`);
          if (!ok) reason = "host_send_failed";
        }
      }
    } catch {
      ok = false;
      reason = "send_threw";
    }
    const { error: doneErr } = await supabase.rpc("mkt_deliverability_alert_done_v1", {
      p_id: alert.id,
      p_ok: ok,
      p_error: reason,
    });
    if (doneErr) console.error(JSON.stringify({ event: "deliverability_alert_done_failed", id: alert.id }));
    if (ok) sent += 1;
    else failed += 1;
  }
  return { claimed: alerts.length, sent, failed };
}
