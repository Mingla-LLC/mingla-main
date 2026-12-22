/**
 * emailDeliverabilityService — #4962. The Host side of "inbox-safe campaigns":
 * six read-only RPCs, each gated to a brand member by the server, and one
 * write (stop a send that is going out gradually). Counts and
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
  /** Recipients who were still waiting when the host stopped the send. */
  notSentStopped: number;
  pacedAt: string | null;
  heldAt: string | null;
  /** When the host stopped it (null while it is going out or was never stopped). */
  stoppedAt: string | null;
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
    notSentStopped: num(raw.not_sent_stopped),
    pacedAt: strOrNull(raw.paced_at),
    heldAt: strOrNull(raw.held_at),
    stoppedAt: strOrNull(raw.stopped_at),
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
// biz_campaign_stop_sending_v1 — the host stops a send going out gradually
// ---------------------------------------------------------------------------

export interface StopSendingResult {
  /** Already stopped before this call (a second tap, or a teammate). */
  already: boolean;
  sent: number;
  notSent: number;
}

export function parseStopSendingResult(raw: unknown): StopSendingResult {
  if (!isRecord(raw) || raw.stopped !== true) {
    throw new Error("stopCampaignSending: unexpected answer");
  }
  return { already: raw.already === true, sent: num(raw.sent), notSent: num(raw.not_sent) };
}

/**
 * Stops the rest of a paced or paused email send. Everyone already sent keeps
 * it; everyone still waiting is not sent. Idempotent on the server. Throws on
 * error (the screen says it in words).
 */
export async function stopCampaignSending(campaignId: string): Promise<StopSendingResult> {
  assertUuid(campaignId, "stopCampaignSending.campaign_id");
  const { data, error } = await supabase.rpc("biz_campaign_stop_sending_v1", { p_campaign_id: campaignId });
  if (error) throw error;
  return parseStopSendingResult(data);
}

// ---------------------------------------------------------------------------
// biz_brand_sending_address_v1 — the From the brand's next email uses
// ---------------------------------------------------------------------------

export interface BrandSendingAddress {
  fromDisplay: string | null;
  /** e.g. "harmattanclub@campaigns.usemingla.com"; null when the server has none. */
  fromAddress: string | null;
}

const ADDRESS_RE = /^[a-z0-9]{1,32}@(?:campaigns|updates)\.usemingla\.com$/;

export function parseBrandSendingAddress(raw: unknown): BrandSendingAddress {
  if (!isRecord(raw)) return { fromDisplay: null, fromAddress: null };
  const address = strOrNull(raw.from_address);
  return {
    fromDisplay: strOrNull(raw.from_display),
    // Only a Mingla promo address is ever shown; anything else reads as "unknown".
    fromAddress: address !== null && ADDRESS_RE.test(address) ? address : null,
  };
}

export async function getBrandSendingAddress(brandId: string): Promise<BrandSendingAddress> {
  assertUuid(brandId, "getBrandSendingAddress.brand_id");
  const { data, error } = await supabase.rpc("biz_brand_sending_address_v1", { p_brand_id: brandId });
  if (error) throw error;
  return parseBrandSendingAddress(data);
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
  stopped_at?: string | null;
  /** #4972 — a "Message all" waiting between passes (paced or held) has its next pass time here. */
  email_resume_at?: string | null;
  /** #4972 — people a "Message all" did not message because the event had started. */
  event_started_skipped?: number | null;
}

export function pacingColumnsOf(row: object): {
  pacedAt: string | null;
  heldAt: string | null;
  stoppedAt: string | null;
  resumeAt: string | null;
} {
  const cols = row as CampaignPacingColumns;
  return {
    pacedAt: cols.paced_at ?? null,
    heldAt: cols.held_at ?? null,
    stoppedAt: cols.stopped_at ?? null,
    resumeAt: cols.email_resume_at ?? null,
  };
}
