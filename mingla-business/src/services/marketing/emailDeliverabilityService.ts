/**
 * emailDeliverabilityService — #4962. The Host side of "inbox-safe campaigns":
 * five read-only RPCs, each gated to a brand member by the server. Counts and
 * states only: never a person, never a complaint flag, never a tier or another
 * brand's numbers (I-HOST-NEVER-SEES-COMPLAINER).
 *
 * Every parser is defensive: an unknown shape reads as "nothing to say"
 * (the quiet default), never a thrown render.
 *
 * Service-layer error contract (Constitution #3): throws on error.
 */

import { supabase } from "../supabase";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): void {
  if (!UUID_RE.test(value)) {
    throw new Error(`${label}: expected UUID, got ${JSON.stringify(value)}`);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const strOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

// ---------------------------------------------------------------------------
// biz_brand_email_health_v1
// ---------------------------------------------------------------------------

export type BrandEmailHealthState = "ok" | "warning" | "held";
export type BrandEmailHealthMetric = "bounce" | "complaint" | "unsubscribe" | "fatigue" | "manual" | null;

export interface BrandEmailHealth {
  state: BrandEmailHealthState;
  /** The banner variant: a kind of problem, never a person. */
  metric: BrandEmailHealthMetric;
  heldSince: string | null;
  waitingCampaigns: number;
}

export const HEALTHY_BRAND: BrandEmailHealth = {
  state: "ok",
  metric: null,
  heldSince: null,
  waitingCampaigns: 0,
};

export function parseBrandEmailHealth(raw: unknown): BrandEmailHealth {
  if (!isRecord(raw)) return HEALTHY_BRAND;
  const state: BrandEmailHealthState =
    raw.state === "warning" ? "warning" : raw.state === "held" ? "held" : "ok";
  const metricRaw = raw.metric;
  const metric: BrandEmailHealthMetric =
    metricRaw === "bounce" ||
    metricRaw === "complaint" ||
    metricRaw === "unsubscribe" ||
    metricRaw === "fatigue" ||
    metricRaw === "manual"
      ? metricRaw
      : null;
  return {
    state,
    metric: state === "ok" ? null : metric,
    heldSince: state === "held" ? strOrNull(raw.held_since) : null,
    waitingCampaigns: state === "held" ? num(raw.waiting_campaigns) : 0,
  };
}

export async function getBrandEmailHealth(brandId: string): Promise<BrandEmailHealth> {
  assertUuid(brandId, "getBrandEmailHealth.brand_id");
  const { data, error } = await supabase.rpc("biz_brand_email_health_v1", { p_brand_id: brandId });
  if (error) throw error;
  return parseBrandEmailHealth(data);
}

// ---------------------------------------------------------------------------
// biz_campaign_send_progress_v1
// ---------------------------------------------------------------------------

export interface CampaignSendProgress {
  sent: number;
  total: number;
  waitingPaced: number;
  waitingHeld: number;
  skippedUndeliverable: number;
  notSentEventStarted: number;
  pacedAt: string | null;
  heldAt: string | null;
  eta: string | null;
}

export function parseCampaignSendProgress(raw: unknown): CampaignSendProgress | null {
  if (!isRecord(raw)) return null;
  return {
    sent: num(raw.sent),
    total: num(raw.total),
    waitingPaced: num(raw.waiting_paced),
    waitingHeld: num(raw.waiting_held),
    skippedUndeliverable: num(raw.skipped_undeliverable),
    notSentEventStarted: num(raw.not_sent_event_started),
    pacedAt: strOrNull(raw.paced_at),
    heldAt: strOrNull(raw.held_at),
    eta: strOrNull(raw.eta),
  };
}

export async function getCampaignSendProgress(campaignId: string): Promise<CampaignSendProgress | null> {
  assertUuid(campaignId, "getCampaignSendProgress.campaign_id");
  const { data, error } = await supabase.rpc("biz_campaign_send_progress_v1", { p_campaign_id: campaignId });
  if (error) throw error;
  return parseCampaignSendProgress(data);
}

// ---------------------------------------------------------------------------
// biz_brand_email_list_health_v1 / biz_brand_people_email_status_v1
// ---------------------------------------------------------------------------

export interface BrandEmailListHealth {
  /** People whose address bounced, was suppressed or paused for repeat soft bounces. */
  undeliverable: number;
  /** People who opted out of email (a spam complaint reads exactly like this). */
  optedOut: number;
}

export function parseBrandEmailListHealth(raw: unknown): BrandEmailListHealth {
  if (!isRecord(raw)) return { undeliverable: 0, optedOut: 0 };
  return { undeliverable: num(raw.undeliverable), optedOut: num(raw.opted_out) };
}

export async function getBrandEmailListHealth(brandId: string): Promise<BrandEmailListHealth> {
  assertUuid(brandId, "getBrandEmailListHealth.brand_id");
  const { data, error } = await supabase.rpc("biz_brand_email_list_health_v1", { p_brand_id: brandId });
  if (error) throw error;
  return parseBrandEmailListHealth(data);
}

export type PersonEmailStatus = "bounced" | "opted_out";

/** The server answers for at most this many people per call. */
export const PEOPLE_EMAIL_STATUS_MAX = 1000;

export function parsePeopleEmailStatus(raw: unknown): Record<string, PersonEmailStatus> {
  const out: Record<string, PersonEmailStatus> = {};
  if (!Array.isArray(raw)) return out;
  for (const row of raw) {
    if (!isRecord(row)) continue;
    const id = row.brand_person_id;
    const status = row.status;
    if (typeof id === "string" && (status === "bounced" || status === "opted_out")) out[id] = status;
  }
  return out;
}

export async function getBrandPeopleEmailStatus(
  brandId: string,
  personIds: readonly string[],
): Promise<Record<string, PersonEmailStatus>> {
  assertUuid(brandId, "getBrandPeopleEmailStatus.brand_id");
  const ids = personIds.filter((id) => UUID_RE.test(id)).slice(0, PEOPLE_EMAIL_STATUS_MAX);
  if (ids.length === 0) return {};
  const { data, error } = await supabase.rpc("biz_brand_people_email_status_v1", {
    p_brand_id: brandId,
    p_brand_person_ids: ids,
  });
  if (error) throw error;
  return parsePeopleEmailStatus(data);
}

// ---------------------------------------------------------------------------
// biz_email_send_pacing_estimate_v1
// ---------------------------------------------------------------------------

export interface EmailPacingEstimate {
  willPace: boolean;
  sendableNow: number;
  /** About when the whole send finishes (ISO), or null when it is not paced. */
  eta: string | null;
}

export const NOT_PACED: EmailPacingEstimate = { willPace: false, sendableNow: 0, eta: null };

export function parseEmailPacingEstimate(raw: unknown): EmailPacingEstimate {
  if (!isRecord(raw)) return NOT_PACED;
  return {
    willPace: raw.will_pace === true,
    sendableNow: num(raw.sendable_now),
    eta: strOrNull(raw.eta),
  };
}

export async function getEmailPacingEstimate(brandId: string, recipients: number): Promise<EmailPacingEstimate> {
  assertUuid(brandId, "getEmailPacingEstimate.brand_id");
  const count = Math.max(0, Math.floor(recipients));
  const { data, error } = await supabase.rpc("biz_email_send_pacing_estimate_v1", {
    p_brand_id: brandId,
    p_recipients: count,
  });
  if (error) throw error;
  return parseEmailPacingEstimate(data);
}

// ---------------------------------------------------------------------------
// The two list columns that say a campaign is going out gradually or is held.
// Read straight off marketing_campaigns by listCampaigns (no extra call per row).
// ---------------------------------------------------------------------------

export interface CampaignPacingColumns {
  paced_at?: string | null;
  held_at?: string | null;
}

export function pacingColumnsOf(row: object): { pacedAt: string | null; heldAt: string | null } {
  const cols = row as CampaignPacingColumns;
  return { pacedAt: cols.paced_at ?? null, heldAt: cols.held_at ?? null };
}
