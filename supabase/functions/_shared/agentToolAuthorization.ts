// #2019 — one caller-bound authorization seam for every Ari tool.
// deno-lint-ignore-file no-explicit-any
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import type {
  AgentAuthorizationDeclaration,
  AgentHostAdAction,
  AgentRequiredRole,
  AgentResourceKind,
  AgentTool,
  AgentToolDefinition,
} from "./agentToolHelpers.ts";
import { isUuid, ToolError } from "./agentToolHelpers.ts";
import { assertAgentReadBrand } from "./agentTenantScope.ts";
import { assertSiteToolArgs } from "./agentSiteTools.ts";
import {
  campaignDraftCopyIssues,
  campaignDraftPayloadIssues,
} from "./campaignPayloadContract.ts";

type AuthContext = { brandId: string | null; resource: AgentResourceKind };

const EVENT_TYPE_BY_TOOL: Readonly<
  Record<string, "event" | "experience" | "rsvp" | "trip">
> = Object.freeze({
  update_event: "event",
  publish_event: "event",
  unpublish_event: "event",
  cancel_event: "event",
  end_event_sales: "event",
  duplicate_event: "event",
  patch_event_when: "event",
  set_event_cover: "event",
  set_event_guest_privacy: "event",
  discard_event_draft: "event",
  publish_experience: "experience",
  get_experience: "experience",
  update_experience: "experience",
  manage_experience_stops: "experience",
  unpublish_experience: "experience",
  delete_experience: "experience",
  update_trip: "trip",
  manage_trip_days: "trip",
  manage_trip_inclusions: "trip",
  manage_trip_tiers: "trip",
  manage_trip_traveler_intake: "trip",
  publish_trip: "trip",
  delete_trip: "trip",
  get_trip_order_money: "trip",
  cancel_trip_booking: "trip",
  list_trip_installments: "trip",
  // #1981 — installment money actions resolve order → event; pin trip type so
  // assertExpectedEventType rejects non-trip events before the Host RPCs run.
  retry_installment: "trip",
  charge_installment_now: "trip",
  send_installment_reminder: "trip",
  update_rsvp: "rsvp",
  publish_rsvp: "rsvp",
  update_rsvp_contribution_settings: "rsvp",
  set_rsvp_guest_status: "rsvp",
  refund_rsvp_contribution: "rsvp",
  // #4599: list_guest_roster is not pinned to a type. The Guests screen and
  // biz_guest_roster_list serve ticketed events, experiences and RSVPs alike;
  // the "rsvp" pin refused every ticketed event as BRAND_ACCESS_DENIED.
});

const role = (
  requiredRole: AgentRequiredRole,
  resource: AgentResourceKind,
  hostAdActions?: readonly AgentHostAdAction[],
): AgentAuthorizationDeclaration => ({
  requiredRole,
  resource,
  ...(hostAdActions ? { hostAdActions } : {}),
});

// Generated from the accepted #2000 ledger translation. This deliberately is
// exhaustive: an unregistered tool cannot be exposed to the model or executed.
export const AGENT_TOOL_AUTHORIZATION: Readonly<
  Record<string, AgentAuthorizationDeclaration>
> = Object.freeze({
  create_brand: role("business_user", "none"),
  list_brands: role("business_user", "none"),
  update_brand: role("brand_admin", "brand"),
  delete_brand: role("deed_owner", "brand"),
  manage_brand_hours: role("brand_admin", "brand"),
  list_brand_audit_log: role("brand_admin", "brand"),
  manage_brand_discovery_currency: role("finance_manager", "brand"),
  create_event: role("event_manager", "brand"),
  list_events: role("scanner", "optional_brand"),
  update_event: role("event_manager", "event"),
  create_experience: role("event_manager", "brand"),
  publish_event: role("event_manager", "event"),
  unpublish_event: role("event_manager", "event"),
  cancel_event: role("event_manager", "event"),
  end_event_sales: role("event_manager", "event"),
  duplicate_event: role("event_manager", "event"),
  patch_event_when: role("event_manager", "event"),
  set_event_cover: role("event_manager", "event"),
  set_event_guest_privacy: role("event_manager", "event"),
  discard_event_draft: role("event_manager", "event"),
  upsert_ticket_tier: role("event_manager", "event"),
  set_pricing_switches: role("finance_manager", "event"),
  set_brand_pricing_defaults: role("finance_manager", "brand"),
  publish_experience: role("event_manager", "event"),
  // issue #3281 bundle 3 — the SQL read-back requires event_manager too.
  get_experience: role("event_manager", "event"),
  update_experience: role("event_manager", "event"),
  manage_experience_stops: role("event_manager", "event"),
  unpublish_experience: role("event_manager", "event"),
  delete_experience: role("event_manager", "event"),
  create_trip: role("event_manager", "brand"),
  update_trip: role("event_manager", "event"),
  // #1971 — the trip graph groups. The database floor is event_manager on the
  // owning brand (biz_trip_require_manager), so the proposal-time gate matches
  // it exactly; the executor reauthorizes the final edited arguments again.
  manage_trip_days: role("event_manager", "event"),
  manage_trip_inclusions: role("event_manager", "event"),
  manage_trip_tiers: role("event_manager", "event"),
  manage_trip_traveler_intake: role("event_manager", "event"),
  publish_trip: role("event_manager", "event"),
  delete_trip: role("event_manager", "event"),
  // #1971 — the aggregate money read is finance-gated in SQL
  // (biz_trip_require_finance); the coarse gate here agrees.
  get_trip_order_money: role("finance_manager", "event"),
  create_rsvp: role("event_manager", "brand"),
  update_rsvp: role("event_manager", "event"),
  publish_rsvp: role("event_manager", "event"),
  update_rsvp_contribution_settings: role("event_manager", "event"),
  set_rsvp_guest_status: role("event_manager", "event"),
  refund_rsvp_contribution: role("finance_manager", "event"),
  quote_stay: role("scanner", "brand"),
  create_stay_reservation: role("scanner", "brand"),
  transition_stay: role("event_manager", "stay_reservation"),
  // #1975 — a free manual operator booking; the database requires effective
  // rank event_manager or higher, so the proposal-time gate matches.
  create_venue_reservation: role("event_manager", "brand"),
  transition_venue_reservation: role("event_manager", "venue_reservation"),
  // #1975 — Stay authoring. The coarse proposal-time gate is event_manager;
  // manage-stay-inventory + owning SQL enforce the exact read/inventory/finance
  // capability split per action (issue_1387_has_brand_capability).
  manage_stay_inventory: role("event_manager", "brand"),
  publish_stay: role("event_manager", "brand"),
  manage_stay_policy_price_media: role("event_manager", "brand"),
  // #1978 — venue create/adopt matches biz_create_venue_listing (event_manager+).
  // Feedback toggle and claim resubmit are brand-owner-only. Reads are
  // member-scoped (owner-only for raw feedback notes).
  create_venue_listing: role("event_manager", "brand"),
  submit_venue_claim: role("brand_owner", "venue"),
  mark_claim_feedback_fixed: role("brand_owner", "venue_feedback"),
  list_venue_listings: role("scanner", "brand"),
  get_venue_listing_status: role("scanner", "venue"),
  list_venue_claim_feedback: role("brand_owner", "venue"),
  venue_ops_action: role("event_manager", "brand"),
  send_venue_sms: role("event_manager", "brand"),
  manage_venue_availability: role("event_manager", "brand"),
  manage_venue_menu: role("event_manager", "brand"),
  manage_venue_waitlist: role("event_manager", "brand"),
  draft_campaign: role("marketing_manager", "brand"),
  list_discounts: role("marketing_manager", "brand"),
  create_discount: role("marketing_manager", "brand"),
  pause_discount: role("marketing_manager", "brand"),
  resume_discount: role("marketing_manager", "brand"),
  end_discount: role("marketing_manager", "brand"),
  list_referral_offers: role("marketing_manager", "brand"),
  create_referral_offer: role("marketing_manager", "brand"),
  invite_promoters: role("marketing_manager", "brand"),
  draft_gig_script: role("marketing_manager", "brand"),
  update_campaign_draft: role("marketing_manager", "campaign"),
  delete_campaign_draft: role("marketing_manager", "campaign"),
  schedule_campaign: role("marketing_manager", "campaign"),
  send_campaign_now: role("marketing_manager", "campaign"),
  cancel_campaign: role("marketing_manager", "campaign"),
  // Issue #3697 v1.4 — Host Ads is an action capability matrix, not the
  // monotonic brand-role ladder. The legacy role label remains for capability
  // ledger compatibility; hostAdActions is the authoritative caller check.
  // #4238: same action as the plan's read side; names and sizes only.
  list_ad_audiences: role("finance_manager", "brand", ["read"]),
  propose_ad_plan: role("finance_manager", "brand", ["plan"]),
  approve_ad_plan: role("finance_manager", "brand", ["fund", "launch"]),
  pause_ad_campaign: role("finance_manager", "brand", ["pause"]),
  end_ad_campaign: role("finance_manager", "brand", ["end"]),
  get_ad_campaign_report: role("finance_manager", "brand", ["read"]),
  // #4238 W5: guidance is the plan step's read; a suggestion moves money
  // (change_live = fund) or starts the last-tickets ad (= launch).
  get_ad_budget_guidance: role("finance_manager", "brand", ["plan"]),
  apply_ad_suggestion: role("finance_manager", "brand", ["fund", "launch"]),
  run_growth_tool: role("marketing_manager", "brand"),
  get_growth_tool_report: role("marketing_manager", "brand"),
  get_payout_status: role("finance_manager", "brand"),
  get_partner_status: role("finance_manager", "brand"),
  disconnect_partner: role("finance_manager", "brand"),
  get_tax_status: role("finance_manager", "brand"),
  // #1976 — balances/ledger read is finance-gated like Host payments surfaces.
  get_brand_balances_reports: role("finance_manager", "brand"),
  // #1976 — partner self-reads; RLS binds partner_account_id / partner splits.
  list_partner_brand_links: role("business_user", "none"),
  list_partner_splits: role("business_user", "optional_brand"),
  refund_order: role("finance_manager", "brand"),
  cancel_order: role("finance_manager", "brand"),
  cancel_trip_booking: role("finance_manager", "brand"),
  retry_installment: role("finance_manager", "brand"),
  // #1981 — Trip Money manual charge + reminder; same finance floor as Host.
  charge_installment_now: role("finance_manager", "brand"),
  send_installment_reminder: role("finance_manager", "brand"),
  // #1981 — PII-free discovery reads before money writes.
  get_order_refund_preview: role("finance_manager", "brand"),
  // event resource so EVENT_TYPE_BY_TOOL rejects non-trip events.
  list_trip_installments: role("finance_manager", "event"),
  get_brand_analytics: role("scanner", "brand"),
  // #1984 — listing conversion + reservation metrics (read-only analytics).
  get_listing_conversion: role("scanner", "event"),
  get_reservation_metrics: role("scanner", "brand"),
  invite_brand_member: role("brand_admin", "brand"),
  invite_scanner: role("event_manager", "brand"),
  revoke_brand_member: role("brand_admin", "brand"),
  // #1982 — team list + pending invite revoke + scanner revoke + Brand People.
  revoke_brand_invitation: role("brand_admin", "brand"),
  list_brand_team: role("brand_admin", "brand"),
  revoke_scanner_invitation: role("event_manager", "brand"),
  manage_brand_people: role("marketing_manager", "brand"),
  // #1972 reopen — event group chat / door / orders / waitlist / scanners.
  manage_event_group_chat: role("event_manager", "event"),
  manage_event_door_sale: role("event_manager", "event"),
  list_event_orders: role("finance_manager", "event"),
  manage_event_waitlist: role("event_manager", "event"),
  manage_event_scanners: role("event_manager", "event"),
  // #1980 — marketing audiences / templates / campaign reports.
  manage_marketing_audiences: role("marketing_manager", "optional_brand"),
  manage_marketing_templates: role("marketing_manager", "optional_brand"),
  get_campaign_report: role("marketing_manager", "campaign"),
  get_campaign_draft: role("marketing_manager", "campaign"),
  // #1983 — self-scoped account / inbox / support.
  edit_profile_avatar: role("self", "none"),
  manage_ari_history: role("self", "none"),
  manage_business_notifications: role("self", "none"),
  manage_support_inbox: role("self", "none"),
  // #1978 reopen — venue gallery sync.
  manage_venue_gallery: role("event_manager", "brand"),
  list_guest_roster: role("event_manager", "event"),
  export_brand_people: role("marketing_manager", "brand"),
  update_ari_prefs: role("self", "none"),
  update_notification_prefs: role("self", "none"),
  create_support_ticket: role("self", "optional_brand"),
  request_account_deletion: role("self", "none"),
  get_operator_snapshot: role("scanner", "optional_brand"),
  // #1984 — same finance floor as brand analytics refunds; event-scoped.
  get_event_settings: role("finance_manager", "event"),
  get_event_order_reconciliation: role("finance_manager", "event"),
  // #2829 W9b — Ari as the website designer. Reads and draft proposals:
  // marketing managers and up; the plan, the first draft, confirming a review
  // is real, publishing and restoring: brand admins and owners (rank 50);
  // trip guides: event managers and up (rank 40). Core re-checks every rank.
  get_brand_site: role("marketing_manager", "brand"),
  get_site_plan: role("marketing_manager", "brand"),
  start_brand_completeness_job: role("marketing_manager", "brand"),
  record_brand_context_finding: role("brand_admin", "brand"),
  list_site_designs: role("marketing_manager", "brand"),
  get_block_catalog: role("marketing_manager", "brand"),
  get_site_tokens: role("marketing_manager", "brand"),
  run_site_design_checks: role("marketing_manager", "brand"),
  list_site_pages: role("marketing_manager", "brand"),
  get_site_page: role("marketing_manager", "brand"),
  validate_site_draft: role("marketing_manager", "brand"),
  save_site_plan_answers: role("brand_admin", "brand"),
  save_site_plan_design: role("brand_admin", "brand"),
  update_brand_context: role("brand_admin", "brand"),
  create_site_draft: role("brand_admin", "brand"),
  propose_site_composition: role("marketing_manager", "brand"),
  propose_block_variant: role("marketing_manager", "brand"),
  propose_site_tokens: role("marketing_manager", "brand"),
  propose_site_copy: role("marketing_manager", "brand"),
  propose_site_imagery: role("marketing_manager", "brand"),
  propose_site_collection_entry: role("marketing_manager", "brand"),
  // #4453 milestone 7 — Ari's design pass (on-path only; Core checks SITES_ARI_DESIGN_PASS).
  get_site_design_brief: role("marketing_manager", "brand"),
  propose_site_design_pass: role("marketing_manager", "brand"),
  propose_site_chrome: role("marketing_manager", "brand"),
  // #4453 milestone 11 — "Add a page with Ari" (on-path only; Core checks SITES_ARI_ADD_PAGE).
  propose_site_page: role("marketing_manager", "brand"),
  answer_site_page_question: role("marketing_manager", "brand"),
  // #4453 Website workspace (on-path only; Core re-checks rank 20 per step).
  get_site_workspace: role("marketing_manager", "brand"),
  propose_site_change_set: role("marketing_manager", "brand"),
  propose_website_team_request: role("marketing_manager", "brand"),
  confirm_site_review: role("brand_admin", "brand"),
  propose_trip_guide_update: role("event_manager", "brand"),
  create_site_preview: role("marketing_manager", "brand"),
  publish_site: role("brand_admin", "brand"),
  get_site_operation_status: role("marketing_manager", "brand"),
  list_site_versions: role("marketing_manager", "brand"),
  rollback_site: role("brand_admin", "brand"),
  // #3355 — safe research, capability discovery and durable agent state.
  // These remain caller-bound even though the loop may execute them without a
  // separate confirmation: research is read-only; plan/memory writes affect
  // Ari's own state, are reversible and are scoped again inside their RPCs.
  search_public_web: role("self", "none"),
  read_public_url: role("self", "none"),
  inspect_public_social_profile: role("self", "none"),
  search_capabilities: role("self", "none"),
  // #3355 Wave B (B1): the Feature Guide is product knowledge, not tenant data.
  search_mingla_guide: role("self", "none"),
  request_tools: role("self", "none"),
  get_onboarding_plan: role("self", "optional_brand"),
  update_onboarding_plan: role("self", "optional_brand"),
  list_memory_notes: role("self", "optional_brand"),
  remember_note: role("self", "optional_brand"),
  forget_memory_note: role("self", "none"),
  open_handoff: role("self", "optional_brand"),
  // #3355 P6 follow-up — any accepted member may ask the owner in the brand
  // group chat; issue_3720_send_brand_group_message re-checks membership as
  // the caller.
  tell_owner_in_brand_group: role("scanner", "brand"),
  get_market_rules: role("self", "none"),
  // #3355 P7 — the Host payout-country chooser's writes, as the caller: the
  // brand currency (RLS: account owner or brand admin) and, for Nigeria,
  // brand-paystack-onboard select_provider (which re-checks owner payouts).
  set_brand_payout_country: role("brand_admin", "brand"),
  // #4389 — no writes: the secure-screen handoff (owner check inside, any
  // member gets the honest requires_owner) and the door sale handoff.
  start_payments_onboarding: role("scanner", "brand"),
  start_door_sale: role("scanner", "optional_brand"),
  get_listing_type_capabilities: role("self", "none"),
  build_host_onboarding_blueprint: role("self", "none"),
  get_capability_inventory: role("self", "none"),
  fetch_public_listing_page: role("self", "none"),
  extract_listing_candidates: role("self", "none"),
  manage_agent_job: role("self", "optional_brand"),
  set_refund_policy: role("event_manager", "event"),
  get_buyer_notice_status: role("event_manager", "event"),
  // #3355 P2 — the canonical checklist: every active member may read it (it
  // marks who can fix each row). A brand-wide "not now" is re-checked per item
  // in SQL against that item's own role or money predicate; finance is the
  // lowest rank that can fix any deferrable item.
  get_brand_readiness: role("scanner", "brand"),
  defer_readiness_item: role("finance_manager", "brand"),
  undefer_readiness_item: role("finance_manager", "brand"),
});

// I-ARI-MONEY-ROLE-USES-SERVER-PREDICATE (#3355 P6, D-11): money tools are
// authorized with the same server predicate the money RPCs and edges use,
// never the linear role rank. `biz_can_manage_payments_for_brand` admits a
// brand admin, the owner or exactly a finance manager; an event manager
// (rank 40, above finance's 30) is refused here, before any card is shown.
// The coarse `requiredRole` label stays for the capability ledger.
// Enforcing test: __tests__/issue_3355_money_flow.implementor.test.ts.
//
// The currency-change DECISION is the exception: its server owners
// (issue_1384_resolve_reconciliation, issue_1387_resolve_currency_reconciliation
// and ari_execute_brand_operation) admit any member whose effective rank is at
// least finance_manager, an event manager included. Ari holds it to exactly
// that rule ("rank_at_least_finance_manager") so it never refuses a decision
// the Host screen's server allows (#3355 P6 follow-up, Seth 2026-11-01).
export type MoneyServerPredicate =
  | "biz_can_manage_payments_for_brand"
  | "biz_can_mutate_payouts_for_brand"
  | "rank_at_least_finance_manager";

const ASK_FINANCE =
  "Ask a brand admin, a finance manager or the owner to do it.";

export const MONEY_TOOL_PREDICATES: Readonly<
  Record<string, {
    predicate: MoneyServerPredicate;
    refusal: string;
    appliesTo?: (args: Record<string, unknown>) => boolean;
  }>
> = Object.freeze({
  refund_order: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal:
      `Only admins or finance can refund. Nothing was changed. ${ASK_FINANCE}`,
  },
  get_order_refund_preview: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal: `Only admins or finance can refund. ${ASK_FINANCE}`,
  },
  refund_rsvp_contribution: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal:
      `Only admins or finance can refund. Nothing was changed. ${ASK_FINANCE}`,
  },
  cancel_order: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal:
      `Only admins or finance can cancel orders. Nothing was changed. ${ASK_FINANCE}`,
  },
  get_payout_status: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal: `Only admins or finance can see payouts. ${ASK_FINANCE}`,
  },
  get_brand_balances_reports: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal:
      `Only admins or finance can see balances and payout reports. ${ASK_FINANCE}`,
  },
  charge_installment_now: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal:
      `Only admins or finance can charge an instalment. Nothing was changed. ${ASK_FINANCE}`,
  },
  retry_installment: {
    predicate: "biz_can_manage_payments_for_brand",
    refusal:
      `Only admins or finance can retry an instalment. Nothing was changed. ${ASK_FINANCE}`,
  },
  manage_brand_discovery_currency: {
    predicate: "rank_at_least_finance_manager",
    refusal:
      "Your role can't decide a currency change. Nothing was changed. Ask a finance manager, an event manager, a brand admin or the owner to do it.",
    appliesTo: (args) => args.action === "resolve_reconciliation",
  },
});

/** The money predicate a call is held to, or null for a rank-checked call. */
export function moneyToolPredicate(
  toolName: string,
  args: Record<string, unknown>,
): { predicate: MoneyServerPredicate; refusal: string } | null {
  const rule = Object.prototype.hasOwnProperty.call(
      MONEY_TOOL_PREDICATES,
      toolName,
    )
    ? MONEY_TOOL_PREDICATES[toolName]
    : null;
  if (!rule || (rule.appliesTo && !rule.appliesTo(args))) return null;
  return { predicate: rule.predicate, refusal: rule.refusal };
}

/** Owner-facing refusal codes the chat says as plain words, not a toast. */
export const OWNER_SPOKEN_REFUSAL_CODES: ReadonlySet<string> = new Set([
  // #4238: another brand's (or a hidden) audience, refused before any card.
  "AD_AUDIENCE_NOT_OWNED",
  // #4304: a discount proposal that cannot fit the SQL shape (code format,
  // missing value, unclear target) is asked about before any card.
  "DISCOUNT_PROPOSAL_INVALID",
  "MONEY_ROLE_DENIED",
  "OWNER_NOTE_NOT_NEEDED",
  "OWNER_NOTE_UNAVAILABLE",
  "READINESS_BLOCKED",
  "TICKET_PRICE_BELOW_MINIMUM",
  "TIMEZONE_NEEDED",
  // #4764: a create_event / create_rsvp with no real name or date asks the
  // host (Copy C1-C3) before any card.
  "CREATE_ESSENTIALS_NEEDED",
]);

/** Caller check against a money predicate's `_for_caller` wrapper. */
export async function callerPassesMoneyPredicate(
  userClient: SupabaseClient,
  brandId: string,
  predicate: MoneyServerPredicate,
): Promise<boolean> {
  if (predicate === "rank_at_least_finance_manager") {
    // The resolver's own check: biz_brand_effective_rank >= finance_manager.
    const [
      { data: actual, error: actualError },
      { data: required, error: requiredError },
    ] = await Promise.all([
      userClient.rpc("biz_brand_effective_rank_for_caller", {
        p_brand_id: brandId,
      }),
      userClient.rpc("biz_role_rank", { p_role: "finance_manager" }),
    ]);
    const actualRank = Number(actual ?? 0);
    const requiredRank = Number(required ?? 0);
    if (
      actualError || requiredError || !Number.isFinite(actualRank) ||
      !Number.isFinite(requiredRank) || requiredRank <= 0
    ) {
      throw new ToolError(
        "ROLE_CHECK_UNAVAILABLE",
        "Ari could not verify permissions right now",
      );
    }
    return actualRank > 0 && actualRank >= requiredRank;
  }
  const { data, error } = await userClient.rpc(`${predicate}_for_caller`, {
    p_brand_id: brandId,
  });
  if (error) {
    throw new ToolError(
      "ROLE_CHECK_UNAVAILABLE",
      "Ari could not verify permissions right now",
    );
  }
  return data === true;
}

function unavailable(): never {
  throw new ToolError(
    "BRAND_ACCESS_DENIED",
    "That brand or resource is unavailable",
  );
}

// #2593 — Postgres returns uuids lowercase, but `isUuid` accepts either case
// (its pattern carries the /i flag) and nothing upstream normalises the
// model-supplied value. A raw `!==` between a caller-supplied uuid and a
// database one therefore reports a MISMATCH for an uppercase id that
// genuinely matches, which on this seam surfaces as a false "you do not have
// permission". Compare case-insensitively. The containment rule is unchanged
// — only the string comparison is — and a non-string on either side is still
// treated as a mismatch, so this stays fail-closed.
//
// No existing normaliser to reuse: the repo's one `canonicalUuid`
// (offeringInviteToken.ts) is an HMAC byte-encoder that rejects rather than
// normalises, and the schema validator only tests `isUuid` without rewriting.
function sameUuid(left: unknown, right: unknown): boolean {
  return typeof left === "string" && typeof right === "string" &&
    left.toLowerCase() === right.toLowerCase();
}

async function rowBrand(
  client: SupabaseClient,
  table: string,
  id: unknown,
  select = "brand_id",
  requireNotDeleted = false,
): Promise<Record<string, any>> {
  if (!isUuid(id)) {
    throw new ToolError("INVALID_ARGS", "A valid resource id is required");
  }
  let query = client.from(table).select(select).eq("id", id);
  if (requireNotDeleted) query = query.is("deleted_at", null);
  const { data, error } = await query.maybeSingle();
  if (error) {
    throw new ToolError(
      "ROLE_CHECK_UNAVAILABLE",
      "Ari could not verify permissions right now",
    );
  }
  if (!data) unavailable();
  return data as Record<string, any>;
}

function assertExpectedEventType(
  toolName: string,
  event: Record<string, any>,
): void {
  const expected = EVENT_TYPE_BY_TOOL[toolName];
  if (expected && event.event_type !== expected) unavailable();
}

async function resolveBrand(
  toolName: string,
  declaration: AgentAuthorizationDeclaration,
  args: Record<string, unknown>,
  client: SupabaseClient,
): Promise<string | null> {
  let brandId: string | null = null;
  switch (declaration.resource) {
    case "none":
      return null;
    case "optional_brand":
      if (args.brand_id == null) return null;
      if (!isUuid(args.brand_id)) {
        throw new ToolError("INVALID_ARGS", "brand_id must be a uuid");
      }
      brandId = args.brand_id;
      break;
    case "brand":
      if (!isUuid(args.brand_id)) {
        throw new ToolError("INVALID_ARGS", "brand_id must be a uuid");
      }
      brandId = args.brand_id;
      break;
    case "event": {
      const row = await rowBrand(
        client,
        "events",
        args.event_id,
        "brand_id, event_type",
        true,
      );
      assertExpectedEventType(toolName, row);
      brandId = row.brand_id;
      break;
    }
    case "campaign": {
      const row = await rowBrand(
        client,
        "marketing_campaigns",
        args.campaign_id,
      );
      brandId = row.brand_id;
      break;
    }
    case "stay_reservation": {
      // #1975 — transition_stay identifies the reservation by its canonical
      // group id for every operation (approve/decline/cancel) so tenant/brand
      // is always resolvable before authorization.
      const row = await rowBrand(
        client,
        "stay_reservation_groups",
        args.group_id,
      );
      brandId = row.brand_id;
      break;
    }
    case "venue_reservation": {
      const row = await rowBrand(client, "reservations", args.reservation_id);
      brandId = row.brand_id;
      break;
    }
    // issue #1978 — the venue row owns the tenant identity; the model-supplied
    // brand id (if any) is verified against it below, never trusted alone.
    case "venue": {
      const row = await rowBrand(client, "venue_listings", args.venue_id);
      brandId = row.brand_id;
      break;
    }
    // issue #1978 — load the feedback row, then require its venue exists and
    // carries the SAME brand, so a spliced feedback/venue pair fails closed.
    case "venue_feedback": {
      const feedback = await rowBrand(
        client,
        "venue_claim_feedback",
        args.feedback_id,
        "brand_id, venue_id",
      );
      const venue = await rowBrand(
        client,
        "venue_listings",
        feedback.venue_id,
      );
      if (venue.brand_id !== feedback.brand_id) unavailable();
      brandId = feedback.brand_id;
      break;
    }
  }
  if (!isUuid(brandId)) unavailable();
  if (args.brand_id !== undefined && args.brand_id !== brandId) unavailable();

  // Bind redundant high-risk finance/resource identifiers before role checks.
  if (isUuid(args.partner_id)) {
    const partner = await rowBrand(
      client,
      "partner_brand_links",
      args.partner_id,
    );
    if (partner.brand_id !== brandId) unavailable();
  }
  if (isUuid(args.order_id)) {
    const order = await rowBrand(client, "orders", args.order_id, "event_id");
    const event = await rowBrand(
      client,
      "events",
      order.event_id,
      "brand_id, event_type",
      true,
    );
    assertExpectedEventType(toolName, event);
    if (event.brand_id !== brandId) unavailable();
  }
  if (isUuid(args.booking_id)) {
    const order = await rowBrand(client, "orders", args.booking_id, "event_id");
    const event = await rowBrand(
      client,
      "events",
      order.event_id,
      "brand_id, event_type",
      true,
    );
    assertExpectedEventType(toolName, event);
    if (event.brand_id !== brandId) unavailable();
  }
  if (isUuid(args.contribution_id)) {
    const contribution = await rowBrand(
      client,
      "event_rsvp_contributions",
      args.contribution_id,
      "event_id",
    );
    const event = await rowBrand(
      client,
      "events",
      contribution.event_id,
      "brand_id, event_type",
      true,
    );
    assertExpectedEventType(toolName, event);
    if (event.brand_id !== brandId || contribution.event_id !== args.event_id) {
      unavailable();
    }
  }
  if (isUuid(args.installment_id)) {
    const installment = await rowBrand(
      client,
      "order_installments",
      args.installment_id,
      "order_id",
    );
    const order = await rowBrand(
      client,
      "orders",
      installment.order_id,
      "event_id",
    );
    const event = await rowBrand(
      client,
      "events",
      order.event_id,
      "brand_id, event_type",
      true,
    );
    assertExpectedEventType(toolName, event);
    if (event.brand_id !== brandId) unavailable();
  }
  if (isUuid(args.member_id)) {
    const member = await rowBrand(client, "brand_team_members", args.member_id);
    if (member.brand_id !== brandId) unavailable();
  }
  if (isUuid(args.invitation_id)) {
    // #1982 — brand team invites live on brand_invitations; scanner invites
    // (revoke_scanner_invitation / manage_event_scanners) stay on
    // scanner_invitations. Looking only at scanner_invitations made every
    // revoke_brand_invitation fail closed before the executor ran.
    const invitationTable = toolName === "revoke_brand_invitation"
      ? "brand_invitations"
      : "scanner_invitations";
    const invitation = await rowBrand(
      client,
      invitationTable,
      args.invitation_id,
    );
    if (invitation.brand_id !== brandId) unavailable();
  }
  for (const resourceId of [args.listing_id, args.venue_id]) {
    if (!isUuid(resourceId)) continue;
    const venue = await rowBrand(client, "venue_listings", resourceId);
    if (venue.brand_id !== brandId) unavailable();
  }
  if (Array.isArray(args.roster_keys)) {
    for (const key of args.roster_keys) {
      if (typeof key !== "string" || !/^rsvp:[0-9a-f-]{36}$/i.test(key)) {
        unavailable();
      }
      const rsvpId = key.slice(5);
      const rosterRsvp = await rowBrand(
        client,
        "event_rsvps",
        rsvpId,
        "event_id",
      );
      const rosterEvent = await rowBrand(
        client,
        "events",
        rosterRsvp.event_id,
        "brand_id, event_type",
        true,
      );
      assertExpectedEventType(toolName, rosterEvent);
      if (rosterEvent.brand_id !== brandId) unavailable();
      if (
        isUuid(args.event_id) && !sameUuid(rosterRsvp.event_id, args.event_id)
      ) {
        unavailable();
      }
    }
  }
  const guestIds = [
    args.guest_id,
    ...(Array.isArray(args.guest_ids) ? args.guest_ids : []),
  ]
    .filter(isUuid);
  for (const guestId of guestIds) {
    const guest = await rowBrand(
      client,
      "event_rsvp_guests",
      guestId,
      "rsvp_id",
    );
    const rsvp = await rowBrand(
      client,
      "event_rsvps",
      guest.rsvp_id,
      "event_id",
    );
    const event = await rowBrand(
      client,
      "events",
      rsvp.event_id,
      "brand_id, event_type",
      true,
    );
    assertExpectedEventType(toolName, event);
    if (event.brand_id !== brandId) unavailable();
    // #2593 — same containment rule as the bare rsvp_id chain below: when the
    // caller also names the event, the guest's RSVP must belong to THAT event.
    if (isUuid(args.event_id) && !sameUuid(rsvp.event_id, args.event_id)) {
      unavailable();
    }
  }
  // #1984 — bind a bare rsvp_id (host_set_rsvp_status target) to its event's
  // brand. Keep identifiers distinct from the guest two-hop anchors so the
  // #2019 tester proofs stay specific to that chain.
  if (isUuid(args.rsvp_id)) {
    const bareRsvp = await rowBrand(
      client,
      "event_rsvps",
      args.rsvp_id,
      "event_id",
    );
    const bareRsvpEvent = await rowBrand(
      client,
      "events",
      bareRsvp.event_id,
      "brand_id, event_type",
      true,
    );
    assertExpectedEventType(toolName, bareRsvpEvent);
    if (bareRsvpEvent.brand_id !== brandId) unavailable();
    // #2593 — the two identifiers must name the SAME parent record. Brand
    // membership plus event_type is not scope: a tool that takes both
    // `event_id` and `rsvp_id` (set_guest_approval) resolved each of them
    // independently and never asserted they agreed, so an authorized member of
    // a brand could act on an RSVP belonging to a DIFFERENT event of that same
    // brand by naming a mismatched pair. Assert the relationship and fail
    // closed when it does not hold. Intra-tenant containment, not a tenant
    // boundary: brand membership was and remains required.
    if (isUuid(args.event_id) && !sameUuid(bareRsvp.event_id, args.event_id)) {
      unavailable();
    }
  }
  return brandId;
}

export async function authorizeAgentTool(
  tool: Pick<
    AgentTool,
    "name" | "parameters" | "requiredRole" | "resource" | "hostAdActions"
  >,
  args: Record<string, unknown>,
  userClient: SupabaseClient,
  userId: string,
  trustedUserText?: string,
): Promise<AuthContext> {
  if (!isUuid(userId)) {
    throw new ToolError("ROLE_DENIED", "Authentication is required");
  }
  const expected = AGENT_TOOL_AUTHORIZATION[tool.name] ??
    ARI_LEGACY_TOOL_AUTHORIZATION[tool.name];
  const expectedAdActions = expected?.hostAdActions ?? [];
  const declaredAdActions = tool.hostAdActions ?? [];
  if (
    !expected || expected.requiredRole !== tool.requiredRole ||
    expected.resource !== tool.resource ||
    expectedAdActions.length !== declaredAdActions.length ||
    expectedAdActions.some((action, index) =>
      action !== declaredAdActions[index]
    )
  ) {
    throw new ToolError(
      "ROLE_CHECK_UNAVAILABLE",
      "Ari's permission contract is unavailable",
    );
  }
  validateBeforeAuthorization(tool, args);
  // Campaign cards also meet the channel's content contract and the owner's
  // own words — after the schema, still before any resource or rank lookup.
  if (tool.name === "draft_campaign") {
    validateAriCampaignDraftProposal(args, trustedUserText);
  }
  const brandId = await resolveBrand(tool.name, expected, args, userClient);
  if (expected.resource === "optional_brand" && brandId === null) {
    return { brandId: null, resource: expected.resource };
  }
  if (expected.resource === "optional_brand" && brandId) {
    await assertAgentReadBrand(userClient, userId, brandId);
  }
  if (expectedAdActions.length > 0) {
    if (!brandId) unavailable();
    const results = await Promise.all(
      expectedAdActions.map((action) =>
        userClient.rpc("ad_can_host_action_for_caller", {
          p_brand_id: brandId,
          p_action: action,
        })
      ),
    );
    if (results.some(({ error }) => error)) {
      throw new ToolError(
        "ROLE_CHECK_UNAVAILABLE",
        "Ari could not verify permissions right now",
      );
    }
    if (results.some(({ data }) => data !== true)) {
      // Preserve the generic not-found response for non-members; only an
      // authenticated brand member may learn that their capability is short.
      const { data: rank, error } = await userClient.rpc(
        "biz_brand_effective_rank_for_caller",
        { p_brand_id: brandId },
      );
      if (error || !Number.isFinite(Number(rank))) {
        throw new ToolError(
          "ROLE_CHECK_UNAVAILABLE",
          "Ari could not verify permissions right now",
        );
      }
      if (Number(rank) <= 0) unavailable();
      throw new ToolError(
        "ROLE_DENIED",
        "Your role does not allow that action",
      );
    }
    return { brandId, resource: expected.resource };
  }
  if (
    expected.requiredRole === "business_user" ||
    expected.requiredRole === "self"
  ) {
    if (brandId) {
      const { data, error } = await userClient.rpc(
        "biz_brand_effective_rank_for_caller",
        { p_brand_id: brandId },
      );
      if (error) {
        throw new ToolError(
          "ROLE_CHECK_UNAVAILABLE",
          "Ari could not verify permissions right now",
        );
      }
      if (Number(data ?? 0) <= 0) unavailable();
    }
    return { brandId, resource: expected.resource };
  }
  if (!brandId) unavailable();
  const money = moneyToolPredicate(tool.name, args);
  if (money) {
    if (
      await callerPassesMoneyPredicate(userClient, brandId, money.predicate)
    ) {
      return { brandId, resource: expected.resource };
    }
    // Non-members keep the generic not-found answer; only a member learns
    // that this money action belongs to someone else.
    const { data: rank, error } = await userClient.rpc(
      "biz_brand_effective_rank_for_caller",
      { p_brand_id: brandId },
    );
    if (error || !Number.isFinite(Number(rank))) {
      throw new ToolError(
        "ROLE_CHECK_UNAVAILABLE",
        "Ari could not verify permissions right now",
      );
    }
    if (Number(rank) <= 0) unavailable();
    throw new ToolError("MONEY_ROLE_DENIED", money.refusal);
  }
  if (expected.requiredRole === "deed_owner") {
    const { data, error } = await userClient.from("brands").select("id").eq(
      "id",
      brandId,
    )
      .eq("account_id", userId).is("deleted_at", null).maybeSingle();
    if (error) {
      throw new ToolError(
        "ROLE_CHECK_UNAVAILABLE",
        "Ari could not verify permissions right now",
      );
    }
    if (!data) unavailable();
    return { brandId, resource: expected.resource };
  }
  const [
    { data: actual, error: actualError },
    { data: required, error: requiredError },
  ] = await Promise.all([
    userClient.rpc("biz_brand_effective_rank_for_caller", {
      p_brand_id: brandId,
    }),
    userClient.rpc("biz_role_rank", { p_role: expected.requiredRole }),
  ]);
  if (actualError || requiredError) {
    throw new ToolError(
      "ROLE_CHECK_UNAVAILABLE",
      "Ari could not verify permissions right now",
    );
  }
  const actualRank = Number(actual ?? 0);
  const requiredRank = Number(required ?? 0);
  if (
    !Number.isFinite(actualRank) || !Number.isFinite(requiredRank) ||
    requiredRank <= 0
  ) {
    throw new ToolError(
      "ROLE_CHECK_UNAVAILABLE",
      "Ari could not verify permissions right now",
    );
  }
  if (actualRank <= 0) unavailable();
  if (actualRank < requiredRank) {
    throw new ToolError("ROLE_DENIED", "Your role does not allow that action");
  }
  return { brandId, resource: expected.resource };
}

/** #4764: the pre-authorization shape check, exported for regression tests. */
export function validateAgentToolArgsBeforeAuthorization(
  tool: Pick<AgentToolDefinition, "name" | "parameters">,
  args: Record<string, unknown>,
): void {
  validateBeforeAuthorization(tool, args);
}

function validateBeforeAuthorization(
  tool: Pick<AgentToolDefinition, "name" | "parameters">,
  args: Record<string, unknown>,
): void {
  const schema = tool.parameters as any;
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new ToolError("INVALID_ARGS", "Tool arguments must be an object");
  }
  // #2829 W9b — Sites proposals are checked against the block catalogue,
  // their citations and (reviews) the owner's pasted text before a card shows.
  assertSiteToolArgs(tool.name, args);
  for (const key of schema.required ?? []) {
    if (args[key] === undefined || args[key] === null || args[key] === "") {
      const values = schema.properties?.[key]?.enum;
      throw new ToolError(
        "INVALID_ARGS",
        Array.isArray(values) && values.length === 1
          ? `${key} must be ${values[0]}`
          : `${key} is required`,
      );
    }
  }
  if (
    tool.name === "manage_brand_discovery_currency" &&
    args.action === "set_provisional_currency" &&
    (
      !Number.isInteger(args.expected_state_version) ||
      Number(args.expected_state_version) < 1
    )
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "Read the current discovery-currency state first, then include its positive expected_state_version.",
    );
  }
  if (schema.additionalProperties === false) {
    const allowed = new Set(Object.keys(schema.properties ?? {}));
    const extra = Object.keys(args).find((key) => !allowed.has(key));
    if (extra) throw new ToolError("INVALID_ARGS", `${extra} is not allowed`);
  }
  for (
    const [key, rule] of Object.entries(schema.properties ?? {}) as [
      string,
      any,
    ][]
  ) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    validateSchemaValue(value, rule, key);
  }
}

/** Campaign approval cards must already satisfy the channel's content contract. */
export function validateAriCampaignDraftProposal(
  args: Record<string, unknown>,
  trustedUserText?: string,
): void {
  const issues = [
    ...campaignDraftPayloadIssues(args),
    ...(trustedUserText ? campaignDraftCopyIssues(args, trustedUserText) : []),
  ];
  if (issues.length > 0) {
    throw new ToolError("INVALID_ARGS", issues.join(" "));
  }
}

function validateSchemaValue(value: unknown, rule: any, path: string): void {
  const invalid = (expectation: string): never => {
    throw new ToolError("INVALID_ARGS", `${path} must be ${expectation}`);
  };
  if (Array.isArray(rule.enum) && !rule.enum.includes(value)) {
    invalid(rule.enum.join(" or "));
  }
  switch (rule.type) {
    case "string":
      if (typeof value !== "string") invalid("a string");
      if (
        typeof rule.minLength === "number" &&
        (value as string).length < rule.minLength
      ) invalid(`at least ${rule.minLength} characters`);
      if (
        typeof rule.maxLength === "number" &&
        (value as string).length > rule.maxLength
      ) invalid(`at most ${rule.maxLength} characters`);
      if (rule.format === "uuid" && !isUuid(value)) invalid("a uuid");
      if (
        rule.format === "date-time" && Number.isNaN(Date.parse(value as string))
      ) invalid("a valid date-time");
      break;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        invalid("an integer");
      }
      break;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        invalid("a number");
      }
      break;
    case "boolean":
      if (typeof value !== "boolean") invalid("a boolean");
      break;
    case "array":
      if (!Array.isArray(value)) invalid("an array");
      if (rule.items) {
        (value as unknown[]).forEach((item, index) =>
          validateSchemaValue(item, rule.items, `${path}[${index}]`)
        );
      }
      break;
    case "object":
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        invalid("an object");
      }
      for (const required of rule.required ?? []) {
        // #4764: a required child declared `nullable: true` (a ticket tier's
        // capacity is null for an unlimited tier) is present when null.
        const child = (value as Record<string, unknown>)[required];
        if (
          child === undefined ||
          (child === null && rule.properties?.[required]?.nullable !== true)
        ) {
          throw new ToolError(
            "INVALID_ARGS",
            `${path}.${required} is required`,
          );
        }
      }
      for (
        const [key, childRule] of Object.entries(rule.properties ?? {}) as [
          string,
          any,
        ][]
      ) {
        const child = (value as Record<string, unknown>)[key];
        if (child !== undefined && child !== null) {
          validateSchemaValue(child, childRule, `${path}.${key}`);
        }
      }
      break;
  }
  if (
    typeof value === "number" && typeof rule.minimum === "number" &&
    value < rule.minimum
  ) {
    invalid(`≥ ${rule.minimum}`);
  }
  if (
    typeof value === "number" && typeof rule.maximum === "number" &&
    value > rule.maximum
  ) {
    invalid(`≤ ${rule.maximum}`);
  }
}

/**
 * #3355 ship-prep — the authorization of the pre-#3355 tools offered only on
 * the rollout switch's off path (ariRolloutTurn.ts). Kept out of
 * AGENT_TOOL_AUTHORIZATION so the current registry stays exact.
 * [TRANSITIONAL] off-path tools — exit: rollout ari-understand-first-3355
 * active at 100% for every brand.
 */
export const ARI_LEGACY_TOOL_AUTHORIZATION: Readonly<
  Record<string, AgentAuthorizationDeclaration>
> = Object.freeze({
  // Not a registry declaration (the registry stays exact): spelled out.
  save_memory_note: { requiredRole: "self", resource: "optional_brand" },
});

export function secureAgentTools(
  definitions: AgentToolDefinition[],
): AgentTool[] {
  const names = new Set(definitions.map((tool) => tool.name));
  if (
    names.size !== definitions.length ||
    names.size !== Object.keys(AGENT_TOOL_AUTHORIZATION).length
  ) {
    throw new Error(
      "Ari tool registry and authorization registry must be exact and duplicate-free",
    );
  }
  return definitions.map((definition) => {
    const declaration = AGENT_TOOL_AUTHORIZATION[definition.name];
    if (!declaration) {
      throw new Error(
        `Missing Ari authorization declaration: ${definition.name}`,
      );
    }
    const rawExecutor = definition.executor;
    return {
      ...definition,
      ...declaration,
      executor: async (args, client, userId, context) => {
        await authorizeAgentTool(
          {
            ...declaration,
            name: definition.name,
            parameters: definition.parameters,
          },
          args,
          client,
          userId,
        );
        return await rawExecutor(args, client, userId, context);
      },
    };
  });
}

/**
 * The off path's legacy tools (ariRolloutTurn.ts), each re-authorized on
 * every call exactly like a registry tool. A legacy variant of a current tool
 * keeps that tool's declaration.
 */
export function secureLegacyAgentTools(
  definitions: AgentToolDefinition[],
): AgentTool[] {
  return definitions.map((definition) => {
    const declaration = ARI_LEGACY_TOOL_AUTHORIZATION[definition.name] ??
      AGENT_TOOL_AUTHORIZATION[definition.name];
    if (!declaration) {
      throw new Error(
        `Missing Ari legacy authorization declaration: ${definition.name}`,
      );
    }
    const contract = {
      ...declaration,
      name: definition.name,
      parameters: definition.parameters,
    };
    return {
      ...definition,
      ...declaration,
      executor: async (args, client, userId, context) => {
        await authorizeAgentTool(contract, args, client, userId);
        return await definition.executor(args, client, userId, context);
      },
    };
  });
}
