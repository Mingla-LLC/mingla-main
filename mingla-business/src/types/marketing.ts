/**
 * Marketing Hub TS types (ORCH-0815-A2).
 *
 * Mirrors `supabase/migrations/20260602000003_orch_0815_marketing_hub_phase_a.sql`
 * — 6 tables (audiences, templates, campaigns, messages, clicks, unsubscribes)
 * plus the two discriminated-union jsonb shapes (query_definition,
 * channel_payload) enforced at the DB layer via CHECK constraints
 * (I-PROPOSED-BP + I-PROPOSED-BQ).
 *
 * Discriminator rule: every union below has a required `kind` literal field.
 * NEW kinds extend additively in later phases (SMS / RCS / followers /
 * custom-segment). Existing kinds NEVER change shape.
 */

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

export type MarketingChannel = "email" | "sms" | "rcs" | "push";

// ---------------------------------------------------------------------------
// Audience query_definition — discriminated union (I-PROPOSED-BP)
// ---------------------------------------------------------------------------

export interface AudienceQueryBrandBuyers {
  kind: "brand_buyers";
  brand_id: string;
  payment_statuses: ReadonlyArray<"paid" | "partial_refund">;
}

export interface AudienceQueryEventBuyers {
  kind: "event_buyers";
  event_id: string;
  payment_statuses: ReadonlyArray<"paid" | "partial_refund">;
}

/** Phase D — brand followers (not yet shippable; type reserved). */
export interface AudienceQueryBrandFollowers {
  kind: "brand_followers";
  brand_id: string;
}

/** #1778 — consent-gated people beyond direct followers. */
export interface AudienceQueryBrandCircleExtended {
  kind: "brand_circle_extended";
  brand_id: string;
}

/** Phase A+ — saved custom-segment query (not yet shippable). */
export interface AudienceQueryCustomSegment {
  kind: "custom_segment";
  filters: ReadonlyArray<{
    field: string;
    op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "not_in";
    value: unknown;
  }>;
}
export interface AudienceQueryAllBrandPeople {
  kind: "all_brand_people";
  brand_id: string;
}

/** #2395 — a reusable membership overlay over canonical Brand People. */
export interface AudienceQueryManualGroup {
  kind: "manual_group";
}

export type AudienceQueryDefinition =
  | AudienceQueryBrandBuyers
  | AudienceQueryEventBuyers
  | AudienceQueryBrandFollowers
  | AudienceQueryBrandCircleExtended
  | AudienceQueryCustomSegment
  | AudienceQueryAllBrandPeople
  | AudienceQueryManualGroup;

export interface ManualGroupSummary {
  groupId: string;
  name: string;
  kind: "manual";
  memberCount: number;
  pendingReviewCount: number;
  membershipVersion: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ManualGroupMember {
  personId: string;
  displayName: string;
  avatarUrl: string | null;
  contacts: {
    id: string;
    channel: "email" | "phone";
    value: string;
    isPrimary: boolean;
  }[];
  suppressions: { channel: "email" | "sms"; scope: string }[];
  isMember?: boolean;
}

export interface ManualGroupDetail extends ManualGroupSummary {
  members: ManualGroupMember[];
  totalMembers: number;
  filteredTotal: number;
  nextCursor: Record<string, unknown> | null;
}

export interface ManualGroupReviewResult {
  currentMemberCount: number;
  resultingMemberCount: number;
  newMemberCount: number;
}

export type SealedMarketingAudienceKind =
  | "all_brand_people"
  | "manual_group"
  | "brand_followers"
  | "brand_circle_extended"
  | "combined_sources";

/** #4273 — one picked group: its name and totals, never a person. */
export interface MarketingAudienceSourceTotal {
  key: string;
  name: string;
  count: number;
  alsoInBookCount: number;
}

/** #3682 Wave 2.7 — additive usage snapshot from preview (not in quote hash). */
export interface MarketingBookAllowance {
  smsCap: number;
  smsUsed: number;
  smsRemaining: number;
  emailCap: number;
  emailUsed: number;
  emailRemaining: number;
  blastsThisWeek: number;
  weekWarningAt: number;
}

export interface MarketingBookQuote {
  quoteVersion: 1;
  quoteHash: string;
  quotedAt: string;
  expiresAt: string;
  selectedCount: number;
  reachableCount: number;
  suppressedCount: number;
  unavailableCount: number;
  /**
   * #4273 — of suppressedCount: phones skipped because Mingla can't text
   * their country yet. Absent from a server built before #4273's fix.
   */
  unpricedCount?: number;
  /**
   * #4656 — of reachableCount, an SMS with photos: people getting the photo
   * inside the text (picture text) and people getting a link to it. Absent
   * from a server built before #4656, or when there is no photo.
   */
  mmsCount?: number;
  photoLinkCount?: number;
  /** #4656 — monthly texts this send uses: a picture text counts 3, any other 1. */
  allowanceUnits?: number;
  smsSegments: number;
  costKind: "provider_estimate" | "not_metered";
  estimatedCostMinor: number | null;
  currency: string | null;
  audienceId?: string;
  audienceKind?: SealedMarketingAudienceKind;
  audienceVersion?: number;
  /** #4273 — each picked group of a combined audience. */
  audienceSources?: MarketingAudienceSourceTotal[];
  /**
   * #4273 — the SMS total's per-currency parts. Two or more rows mean the
   * total was converted into `currency` (the brand's) at quote time.
   */
  costBreakdown?: SmsCostBreakdownRow[];
  allowance?: MarketingBookAllowance;
}

/** #4273 — one provider currency's part of an SMS total. */
export interface SmsCostBreakdownRow {
  currency: string;
  providerCostMinor: number;
  convertedCostMinor: number;
}

/** #4273 — one campaign across methods: the figures that count each person once. */
export interface CampaignGroupFigures {
  selectedCount: number;
  reachableCount: number;
  skippedCount: number;
  /** #4273 — texts skipped because Mingla can't text that country yet. */
  unpricedSmsCount?: number;
  estimatedCostMinor: number | null;
  currency: string | null;
  costKind: "provider_estimate" | "not_metered";
  /** #4273 — the SMS total's per-currency parts. */
  costBreakdown?: SmsCostBreakdownRow[];
  audienceSources: MarketingAudienceSourceTotal[];
  quotedAt: string;
  expiresAt: string;
}

export interface CampaignGroupPreview {
  group: CampaignGroupFigures | null;
  methods: Array<{
    campaignId: string;
    channel: "email" | "sms" | "push";
    quote: MarketingBookQuote | null;
    error: string | null;
  }>;
  /** #4273 — group drafts the client did not name; the client discards them. */
  unlistedDraftIds?: string[];
}
export type MarketingBookPreviewState =
  | { kind: "idle" }
  | { kind: "loading"; previous: MarketingBookQuote | null }
  | { kind: "ready"; quote: MarketingBookQuote; staleWarning: boolean }
  | { kind: "error"; code: string; message: string; retryable: boolean };

// ---------------------------------------------------------------------------
// Campaign channel_payload — discriminated union (I-PROPOSED-BQ)
// ---------------------------------------------------------------------------

/**
 * #4541 R4.2 — a Blast's "+ Form": one live form of this brand per campaign,
 * on every channel kind. Each recipient gets their own link at send.
 */
export interface ChannelPayloadEmbeddedForm {
  form_id: string;
}

export interface ChannelPayloadEmail {
  kind: "email";
  subject: string;
  body_html: string;
  body_text: string;
  /** Event UUIDs referenced via `{{event:<id>}}` tokens in body. */
  embedded_events?: string[];
  /** #4541 R4.2: an "Answer: {form}" button with each person's own link. */
  embedded_form?: ChannelPayloadEmbeddedForm;
}

/** SMS blast payload (live via Twilio US / Termii NG). */
export interface ChannelPayloadSms {
  kind: "sms";
  body: string;
  /** Optional Follow link. Missing/false keeps the host-authored SMS concise. */
  include_follow_cta?: boolean;
  short_url_token?: string;
  /**
   * ORCH-1282 — MMS photo attachment. Verified PUBLIC URLs on the
   * `brand_covers` bucket (obtained via getPublicUrl + verifyBrandCoverPublicUrl
   * before write). Array for forward-compat; the composer sets exactly one.
   * US/Twilio only — the NG/Termii send path ignores media (SMS-only).
   */
  media_urls?: string[];
  /** #4541 R4.2: " Answer: {link}" with each person's own link. */
  embedded_form?: ChannelPayloadEmbeddedForm;
}

/**
 * #3682 wave 2 — push campaign payload. Free and unlimited; reaches Mingla
 * accounts only (followers, friends of followers, Book people with an
 * account). `body` is the short line under the brand name (max 120 chars in
 * the composer; the database allows 240).
 */
export interface ChannelPayloadPush {
  kind: "push";
  body: string;
  /** Optional offering in this brand that the push opens. */
  event_id?: string;
  /** #4273 — the notification's title (the email subject); absent keeps the brand name. */
  title?: string;
  /** #4541 R4.2: opens the form in the Mingla app (app-ready recipients only). */
  embedded_form?: ChannelPayloadEmbeddedForm;
}

export type CampaignChannelPayload =
  | ChannelPayloadEmail
  | ChannelPayloadSms
  | ChannelPayloadPush;

// ---------------------------------------------------------------------------
// Row types — match table shapes
// ---------------------------------------------------------------------------

export interface MarketingTemplateRow {
  id: string;
  account_id: string | null;
  brand_id: string | null;
  name: string;
  channel: MarketingChannel;
  subject_template: string | null;
  body_template: string;
  is_starter_pack: boolean;
  created_at: string;
  updated_at: string;
}

export type CampaignStatus =
  "draft" | "scheduled" | "sending" | "sent" | "failed" | "cancelled";

export interface MarketingCampaignRow {
  id: string;
  account_id: string;
  brand_id: string;
  audience_id: string;
  audience_name_snapshot?: string | null;
  template_id: string | null;
  name: string;
  channel: MarketingChannel;
  channel_payload: CampaignChannelPayload;
  /** #3682 — rows sharing it are one campaign sent on several channels. */
  campaign_group_id?: string | null;
  status: CampaignStatus;
  scheduled_for: string | null;
  sent_at: string | null;
  recipient_count: number | null;
  /** #4541 R4.3: why a campaign failed (`form_closed`: its form closed before a scheduled send). */
  failure_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export type MessageStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "opened"
  | "clicked"
  | "bounced"
  | "failed"
  | "unsubscribed"
  /** Live-broadcast gate (MARKETING_SEND_LIVE_ENABLED=false). */
  | "preview_skipped"
  /**
   * ORCH-1270 — SMS recipient held OUT of the recipient-local quiet-hours
   * window; re-attempted in-window by the cron. Neither delivered nor failed
   * (the Marketing Overview funnel counts it as pending in NEITHER bucket).
   * The deferred cohort's campaign reuses CampaignStatus='scheduled'.
   */
  | "deferred"
  | "complained";

export type UnsubscribeScope = "account" | "brand" | "global";
export type UnsubscribeChannel = MarketingChannel | "all";

// ---------------------------------------------------------------------------
// Buyer-row shape (shared by Brand Customers + Event Buyers + audience detail)
// ---------------------------------------------------------------------------

/**
 * #4962 — why one method can or cannot reach a person, from the send's own
 * verdict (issue_4273_decided_people.consent_reason). #4972: "undeliverable" means the
 * address bounced before and the send skips it ("can't receive email").
 */
export type MarketingConsentReason = "ok" | "withheld" | "no_contact" | "unsubscribed" | "undeliverable";

export interface BuyerConsentSummary {
  email_marketing_ok: boolean;
  sms_marketing_ok: boolean;
  unsubscribed_brand_scope: boolean;
  unsubscribed_global_scope: boolean;
  /** #4596 / #4828 — a going guest held by a REAL open duplicate review in the Book. */
  pending_review?: boolean;
  /** #4828 — a going guest the Book job is still adding (ready in a few minutes). */
  being_added?: boolean;
  /** #4962 — the server's reason for email; absent on rows the server did not decide. */
  email_reason?: MarketingConsentReason;
  /** #4962 — the server's reason for SMS; absent on rows the server did not decide. */
  sms_reason?: MarketingConsentReason;
}

/**
 * #4596 — who a row is in an event audience. A guest (or pending guest) has no
 * order, so their row never shows order or money figures.
 */
export type EventAudienceRole = "buyer" | "guest" | "both" | "pending" | "adding";

export interface BuyerRowData {
  /** Stable identity — buyer email is canonical for Phase A. */
  contact_key: string;
  /** Display name; "Anonymous buyer" when no name on file. */
  display_name: string;
  /** Masked email like `ale**@gmail.com`; null if no email on file. */
  masked_email: string | null;
  /** Raw email — only used internally for blast targeting + suppression match. */
  raw_email: string | null;
  /** Masked phone like `(555) ***-1234`; null if no phone on file. */
  masked_phone: string | null;
  raw_phone: string | null;
  order_count: number;
  total_spend_minor: number;
  total_spend_currency: string;
  last_event_id: string | null;
  last_event_name: string | null;
  last_purchase_at: string | null;
  consent: BuyerConsentSummary;
  /** #4596 — set on event-audience rows; absent means a buyer row (unchanged). */
  audience_role?: EventAudienceRole;
}

// ---------------------------------------------------------------------------
// Reach summary (audience header counts)
// ---------------------------------------------------------------------------

export interface AudienceReachSummary {
  total: number;
  reachable_email: number;
  reachable_sms: number;
}

// ---------------------------------------------------------------------------
// Phase B — Marketing → Overview tab snapshot (ORCH-0863)
// ---------------------------------------------------------------------------
// Funnel formulas pinned in SPEC §6.1.4:
//   sent      = COUNT(messages WHERE status IN ('sent','delivered','clicked','preview_skipped'))
//   delivered = COUNT(messages WHERE status IN ('delivered','clicked'))
//   clicked   = COUNT(DISTINCT message_id from marketing_clicks WHERE clicked_at IS NOT NULL)
//   failed    = COUNT(messages WHERE status = 'bounced' OR (status = 'failed' AND failure_reason <> 'stopped_by_host'))
//               (#4972: a recipient the host stopped is not a failure; Failed % is of sent + failed)
// All counts windowed to the last 30 days.

export interface MarketingOverviewFunnel {
  /** Accepted by the provider. NOT delivery. */
  sent: number;
  /** #2510 — from `email.delivered`. Meaningless unless `hasEventCoverage`. */
  delivered: number;
  /** #2510 — from `email.opened`. Meaningless unless `hasEventCoverage`. */
  opened: number;
  /** Eligible delivered cohort used as the open-rate denominator. */
  trackedDelivered: number;
  clicked: number;
  failed: number;
  /**
   * #2510 — false for campaigns sent before the Resend webhook existed. The UI
   * must render delivered/opened as unknown, never as 0: "0% opened" is a
   * claim we cannot make about a campaign we never measured.
   */
  hasDeliveryCoverage: boolean;
  hasOpenCoverage: boolean;
  deliveryHealthy: boolean;
  openHealthy: boolean;
}

export interface MarketingOverviewRecentCampaign {
  id: string;
  name: string;
  status: CampaignStatus;
  sent_at: string | null;
  scheduled_for: string | null;
  recipient_count: number | null;
  created_at: string;
  /** #4972 — set when the host stopped the send part-way (reads "Stopped"). */
  stopped_at: string | null;
  /** #4972 — people a "Message all" did not message because the event had started. */
  event_started_skipped?: number | null;
  /** #4972 — the fields the shared row status (campaignRowStatus) reads, as on Campaigns. */
  channel?: string | null;
  failure_reason?: string | null;
  paced_at?: string | null;
  held_at?: string | null;
  email_resume_at?: string | null;
}

export interface MarketingOverviewSnapshot {
  window_days: 30;
  campaigns_sent_count: number;
  funnel: MarketingOverviewFunnel;
  recent_campaigns: MarketingOverviewRecentCampaign[];
}

// ---------------------------------------------------------------------------
// Phase B — Audiences tab unified list entry (ORCH-0863)
// ---------------------------------------------------------------------------
// `audience_id` is null for "virtual" entries — discoverable brand/event
// audiences that have no `marketing_audiences` row yet. Tap-handler lazily
// materializes the row via ensureBrandBuyersAudience / ensureEventBuyersAudience
// before navigating to the composer. Real and virtual rows render identically.

export type AudienceListEntryKind = "brand_buyers" | "event_buyers";

export interface AudienceListEntry {
  /** Stable client-side key: `${kind}:${target_id}`. */
  client_key: string;
  kind: AudienceListEntryKind;
  /** UUID of the marketing_audiences row IF it exists in DB. Null when virtual. */
  audience_id: string | null;
  brand_id: string;
  brand_name: string;
  /** For event_buyers; null for brand_buyers. */
  event_id: string | null;
  /** Display name shown on the card (e.g., "All buyers — Sunset Rooftop"). */
  display_name: string;
  /** Most recent marketing_campaigns.created_at using this audience_id; null when never used or virtual. */
  last_used_at: string | null;
  /** #4596 — an event row's de-duplicated people (buyers plus going RSVP guests), from the server. */
  people_count?: number;
}
