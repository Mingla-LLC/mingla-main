/**
 * marketingOverviewService — Phase B Overview tab data source (ORCH-0863).
 *
 * Live-aggregation strategy per investigation §5 + SPEC §6.1.4: at current
 * scale (~50 messages, ~11 campaigns) Postgres returns each rollup in
 * sub-10ms. Migration to a matview is additive — when scale warrants it,
 * the hook can pivot without component churn.
 *
 * Funnel formulas (BINDING — pinned by SPEC §6.1.4):
 *   accepted  = COUNT(messages WHERE status IN ('sent','delivered','opened','clicked','unsubscribed','preview_skipped'))
 *   delivered = COUNT(messages WHERE delivered_at IS NOT NULL)   -- #2510
 *
 * #2510 — `delivered` used to be COUNT(status IN ('delivered','clicked')).
 * Nothing ever wrote `delivered`, so that tile was simply the CLICK count
 * under a Delivered label, and the We Go Again organiser was shown
 * "DELIVERED 3 (1.5%)" for a campaign where 189 emails were accepted.
 *   clicked   = COUNT(DISTINCT message_id from marketing_clicks WHERE clicked_at IS NOT NULL)
 *   failed    = COUNT(messages WHERE status IN ('failed','bounced'))
 *
 * Constitution #9 — no fabricated data. Revenue + "Opened" metric omitted
 * (no UTM-to-campaign attribution, no Resend webhook ingest path). Enforced
 * by I-PROPOSED-MKT-OVERVIEW-NO-REVENUE-FABRICATION + strict-grep gate.
 */

import { supabase } from "../supabase";
// META-ORCH-1235 — settle-guarantee for the marketing overview full-screen
// skeleton gate (marketing/index.tsx).
import { withTimeout, DATA_FETCH_TIMEOUT_MS } from "../../utils/withTimeout";
import type {
  MarketingOverviewFunnel,
  MarketingOverviewRecentCampaign,
  MarketingOverviewSnapshot,
  MessageStatus,
} from "../../types/marketing";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): void {
  if (!UUID_RE.test(value)) {
    throw new Error(`${label}: expected UUID, got ${JSON.stringify(value)}`);
  }
}

const WINDOW_DAYS = 30;
const MS_PER_DAY = 86_400_000;
const RECENT_CAMPAIGN_LIMIT = 3;
const METRIC_PAGE_SIZE = 500;
const CAMPAIGN_ID_CHUNK_SIZE = 100;

/**
 * Internal helper — reduce a list of message-status rows into the 4 funnel
 * buckets per the binding formulas above. Exported for unit testing.
 */
/** #2510 — a row the provider accepted, whatever happened to it afterwards. */
const ACCEPTED: ReadonlySet<string> = new Set([
  "sent",
  "delivered",
  // `opened` is NEW here and is the only addition #2510 makes: the ingest
  // writes it, and without it the headline would FALL as opens arrived.
  "opened",
  "clicked",
  "preview_skipped",
]);
// `unsubscribed` and `queued` stay OUT, per the orthogonal-states rule pinned
// by marketingOverviewService.test.ts. That rule is not part of this issue and
// widening it here would be scope creep with its own blast radius.

/** #4962 — a waiting recipient the host stopped (biz_campaign_stop_sending_v1). */
export const STOPPED_BY_HOST = "stopped_by_host";

export interface FunnelRow {
  id?: string;
  status: MessageStatus;
  /** #4972: 'stopped_by_host' rows were stopped by the host, not failures. */
  failure_reason?: string | null;
  delivered_at?: string | null;
  opened_at?: string | null;
  delivery_tracking_eligible_at?: string | null;
  open_tracking_eligible_at?: string | null;
}

export interface FunnelHealth {
  delivery_healthy: boolean;
  open_healthy: boolean;
}

export function rollupFunnel(
  rows: ReadonlyArray<FunnelRow>,
  uniqueClickedMessageIds: number,
  health: FunnelHealth = { delivery_healthy: true, open_healthy: true },
): MarketingOverviewFunnel {
  let sent = 0;
  let delivered = 0;
  let opened = 0;
  let deliveryEligible = 0;
  let trackedDelivered = 0;
  let failed = 0;
  for (const row of rows) {
    // `opened` and `clicked` were MISSING from the accepted set, so the
    // headline fell as engagement rose — the more people read a campaign, the
    // fewer it claimed to have sent.
    if (ACCEPTED.has(row.status)) sent += 1;
    // Delivery is an EVENT now, not a guess from status.
    if (row.delivery_tracking_eligible_at != null) {
      deliveryEligible += 1;
      if (row.delivered_at != null) delivered += 1;
    }
    if (row.open_tracking_eligible_at != null && row.delivered_at != null) {
      trackedDelivered += 1;
      if (row.opened_at != null) opened += 1;
    }
    // #4972: a recipient the host stopped (Stop sending) was never attempted;
    // it is not a failure, so it is left out of Failed and its denominator.
    if (row.status === "bounced" || (row.status === "failed" && row.failure_reason !== STOPPED_BY_HOST)) {
      failed += 1;
    }
  }
  return {
    sent,
    delivered,
    opened,
    trackedDelivered,
    clicked: uniqueClickedMessageIds,
    failed,
    // No delivery event has ever arrived for these campaigns — delivered and
    // opened are UNKNOWN, and the screen must not draw them as 0.
    hasDeliveryCoverage: health.delivery_healthy && deliveryEligible > 0,
    hasOpenCoverage: health.open_healthy && trackedDelivered > 0,
    deliveryHealthy: health.delivery_healthy,
    openHealthy: health.open_healthy,
  };
}

/**
 * #4972 — Failed as a share of the emails Mingla tried to send (accepted + failed), so it can
 * never pass 100%. `sent` counts accepted rows only, and a failed row is never accepted, so
 * dividing failed by sent read "Failed 228 · 228%" after a stopped send. Undefined when nothing
 * was attempted.
 */
export function failedPercent(funnel: Pick<MarketingOverviewFunnel, "sent" | "failed">): number | undefined {
  const attempted = funnel.sent + funnel.failed;
  return attempted > 0 ? (funnel.failed / attempted) * 100 : undefined;
}

/**
 * #4972 (C) — a campaign that sent at least one message counts as sent, whatever its status now
 * (a paced send parked "scheduled" between slots, one still sending, one stopped part-way). The
 * same rule as brand_promotion_overview's Campaigns row, so the headline never reads 0 beside
 * "Sent 100". `activity` is biz_marketing_campaign_send_activity_v1 (campaign id → last sent).
 */
export function campaignHasSent(
  c: { id: string; status: string; sent_at: string | null },
  activity: ReadonlyMap<string, string>,
): boolean {
  return (c.status === "sent" && c.sent_at !== null) || activity.has(c.id);
}

/**
 * #4972 (C) — the most recent campaigns: by when they last sent (a paced send that already sent
 * counts from its last message, not from a campaign sent_at it does not have yet), else created.
 */
export function pickRecentCampaigns<T extends { id: string; sent_at: string | null; created_at: string }>(
  rows: readonly T[],
  activity: ReadonlyMap<string, string>,
  limit: number,
): T[] {
  const at = (row: T): number => Date.parse(activity.get(row.id) ?? row.sent_at ?? row.created_at) || 0;
  const seen = new Set<string>();
  return rows
    .filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)))
    .sort((a, b) => at(b) - at(a))
    .slice(0, limit);
}

async function loadSendActivity(brandId: string, sinceIso: string | null): Promise<Map<string, string>> {
  const { data, error } = await withTimeout(
    supabase.rpc("biz_marketing_campaign_send_activity_v1", { p_brand_id: brandId, p_since: sinceIso }),
    DATA_FETCH_TIMEOUT_MS,
    "getMarketingOverview:activity",
  );
  if (error) throw error;
  const map = new Map<string, string>();
  for (const row of (data ?? []) as Array<{ campaign_id: string; last_sent_at: string }>) {
    map.set(row.campaign_id, row.last_sent_at);
  }
  return map;
}

async function loadWindowCampaigns(
  brandId: string,
  windowStartIso: string,
): Promise<
  Array<{
    id: string;
    status: string;
    sent_at: string | null;
    created_at: string;
  }>
> {
  const rows: Array<{
    id: string;
    status: string;
    sent_at: string | null;
    created_at: string;
  }> = [];
  for (let from = 0; ; from += METRIC_PAGE_SIZE) {
    const { data, error } = await withTimeout(
      supabase
        .from("marketing_campaigns")
        .select("id, status, sent_at, created_at")
        .eq("brand_id", brandId)
        .gte("created_at", windowStartIso)
        .order("id", { ascending: true })
        .range(from, from + METRIC_PAGE_SIZE - 1),
      DATA_FETCH_TIMEOUT_MS,
      "getMarketingOverview:campaigns",
    );
    if (error) throw error;
    const page = (data ?? []) as typeof rows;
    rows.push(...page);
    if (page.length < METRIC_PAGE_SIZE) return rows;
  }
}

async function loadWindowMessages(
  campaignIds: string[],
  windowStartIso: string,
): Promise<FunnelRow[]> {
  const rows: FunnelRow[] = [];
  for (
    let offset = 0;
    offset < campaignIds.length;
    offset += CAMPAIGN_ID_CHUNK_SIZE
  ) {
    const ids = campaignIds.slice(offset, offset + CAMPAIGN_ID_CHUNK_SIZE);
    for (let from = 0; ; from += METRIC_PAGE_SIZE) {
      const { data, error } = await withTimeout(
        // #4273 — circle rows stay in the totals, without their contact.
        supabase.rpc("biz_marketing_campaign_messages_v1", {
          p_campaign_ids: ids,
          p_since: windowStartIso,
          p_from: from,
          p_limit: METRIC_PAGE_SIZE,
        }),
        DATA_FETCH_TIMEOUT_MS,
        "getMarketingOverview:messages",
      );
      if (error) throw error;
      const page = (data ?? []) as unknown as FunnelRow[];
      rows.push(...page);
      if (page.length < METRIC_PAGE_SIZE) break;
    }
  }
  return rows;
}

async function loadClickedMessageIds(
  campaignIds: string[],
): Promise<Set<string>> {
  const result = new Set<string>();
  for (
    let offset = 0;
    offset < campaignIds.length;
    offset += CAMPAIGN_ID_CHUNK_SIZE
  ) {
    const ids = campaignIds.slice(offset, offset + CAMPAIGN_ID_CHUNK_SIZE);
    for (let from = 0; ; from += METRIC_PAGE_SIZE) {
      const { data, error } = await withTimeout(
        supabase
          .from("marketing_clicks")
          .select("id,message_id")
          .in("campaign_id", ids)
          .not("clicked_at", "is", null)
          .order("id", { ascending: true })
          .range(from, from + METRIC_PAGE_SIZE - 1),
        DATA_FETCH_TIMEOUT_MS,
        "getMarketingOverview:clicks",
      );
      if (error) throw error;
      const page = (data ?? []) as Array<{
        id: string;
        message_id: string | null;
      }>;
      for (const row of page)
        if (row.message_id !== null) result.add(row.message_id);
      if (page.length < METRIC_PAGE_SIZE) break;
    }
  }
  return result;
}

export interface GetMarketingOverviewInput {
  brand_id: string;
}

export async function getMarketingOverview(
  input: GetMarketingOverviewInput,
): Promise<MarketingOverviewSnapshot> {
  // #2514 — brand is the scope. Keyed by account, this 30-day funnel summed
  // ACROSS every brand the operator belongs to, so a multi-brand operator's
  // "DELIVERED 3 (1.5%)" was not even a figure about one brand.
  assertUuid(input.brand_id, "getMarketingOverview.brand_id");

  const windowStartIso = new Date(
    Date.now() - WINDOW_DAYS * MS_PER_DAY,
  ).toISOString();

  // Query 1 — list the account's campaigns within the window (used for both
  // the campaigns_sent_count headline AND as a campaign_id whitelist for the
  // message + click rollups below). Pulling rows once is cheaper than two
  // separate count queries.
  // META-ORCH-1235 — bound each gating read so the overview skeleton settles.
  const windowCampaigns = await loadWindowCampaigns(
    input.brand_id,
    windowStartIso,
  );

  // #4972 (C) — every campaign of the brand that sent at least one message (all time: Recent
  // may reach past the window; the headline counts only the window's campaigns).
  const sendActivity = await loadSendActivity(input.brand_id, null);
  const campaignsSentCount = windowCampaigns.filter((c) => campaignHasSent(c, sendActivity)).length;
  const windowCampaignIds = windowCampaigns.map((c) => c.id);

  // Query 2 — recent 3 campaigns (broader: not windowed; the operator wants
  // to see their most recent activity even if older than 30 days). #4972: a campaign that already
  // sent but has no campaign sent_at yet (paced, between slots) is a candidate too, by its last send.
  // #4972: the fields campaignRowStatus reads, so each row says what Campaigns says.
  const RECENT_COLUMNS =
    "id, name, status, sent_at, scheduled_for, recipient_count, created_at, stopped_at, event_started_skipped, channel, failure_reason, paced_at, held_at, email_resume_at";
  const { data: recentData, error: recentErr } = await withTimeout(
    supabase
      .from("marketing_campaigns")
      .select(RECENT_COLUMNS)
      .eq("brand_id", input.brand_id)
      .order("sent_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(RECENT_CAMPAIGN_LIMIT),
    DATA_FETCH_TIMEOUT_MS,
    "getMarketingOverview:recent",
  );
  if (recentErr) throw recentErr;
  const activeIds = [...sendActivity.entries()]
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, RECENT_CAMPAIGN_LIMIT)
    .map(([id]) => id);
  let activeRows: MarketingOverviewRecentCampaign[] = [];
  if (activeIds.length > 0) {
    const { data: activeData, error: activeErr } = await withTimeout(
      supabase.from("marketing_campaigns").select(RECENT_COLUMNS).in("id", activeIds),
      DATA_FETCH_TIMEOUT_MS,
      "getMarketingOverview:recentActive",
    );
    if (activeErr) throw activeErr;
    activeRows = (activeData ?? []) as unknown as MarketingOverviewRecentCampaign[];
  }
  const recentCampaigns = pickRecentCampaigns(
    [...((recentData ?? []) as unknown as MarketingOverviewRecentCampaign[]), ...activeRows],
    sendActivity,
    RECENT_CAMPAIGN_LIMIT,
  );

  // Short-circuit when there are no windowed campaigns: funnel + clicks are
  // both zero and the 3 follow-up queries would return nothing useful.
  if (windowCampaignIds.length === 0) {
    return {
      window_days: WINDOW_DAYS,
      campaigns_sent_count: campaignsSentCount,
      funnel: {
        sent: 0,
        delivered: 0,
        opened: 0,
        clicked: 0,
        failed: 0,
        trackedDelivered: 0,
        hasDeliveryCoverage: false,
        hasOpenCoverage: false,
        deliveryHealthy: true,
        openHealthy: true,
      },
      recent_campaigns: recentCampaigns,
    };
  }

  // Query 3 — message status histogram for windowed campaigns.
  const funnelRows = await loadWindowMessages(
    windowCampaignIds,
    windowStartIso,
  );

  // Query 4 — distinct message_id from marketing_clicks WHERE clicked_at NOT NULL.
  // Bounded by .limit() to match marketingReportService precedent at line 110.
  const uniqueClickedMessageIds =
    await loadClickedMessageIds(windowCampaignIds);
  const { data: healthData, error: healthError } = await withTimeout(
    supabase.rpc("mkt_campaign_email_event_health"),
    DATA_FETCH_TIMEOUT_MS,
    "getMarketingOverview:health",
  );
  if (healthError) throw healthError;
  const health = ((healthData ?? []) as unknown as FunnelHealth[])[0];
  if (health === undefined)
    throw new Error("Campaign email health unavailable.");

  return {
    window_days: WINDOW_DAYS,
    campaigns_sent_count: campaignsSentCount,
    funnel: rollupFunnel(funnelRows, uniqueClickedMessageIds.size, health),
    recent_campaigns: recentCampaigns,
  };
}
