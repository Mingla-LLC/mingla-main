// #2013 — Ari's single server-side tenant authority.
// Public brand/event RLS is discovery visibility, never private-agent authorization.
// deno-lint-ignore-file no-explicit-any
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { ToolError } from "./agentToolHelpers.ts";

export const TENANT_SCOPED_READ_TOOL_NAMES = new Set([
  "list_brands",
  "list_events",
  // #3872 — brand discount reads are scoped through requireBrand exactly like
  // every other inline Host read; public brand visibility never grants access.
  "list_discounts",
  "list_referral_offers",
  // #3872 — drafting a gig script reads the brand's listing facts and checks
  // brand read access (assertAgentReadBrand) before it drafts anything.
  "draft_gig_script",
  "quote_stay",
  "get_payout_status",
  "get_partner_status",
  "get_tax_status",
  "get_brand_balances_reports",
  "list_partner_brand_links",
  "list_partner_splits",
  "get_brand_analytics",
  // #1984 — listing conversion + reservation metrics; same tenant scope.
  "get_listing_conversion",
  "get_reservation_metrics",
  "list_brand_audit_log",
  "list_guest_roster",
  "list_brand_team",
  "list_event_orders",
  // #4599 — the event settings read asserts the caller's event membership
  // inline before returning policy, ticket switches, and PII-free counts.
  "get_event_settings",
  "get_campaign_report",
  // #3355 — the saved campaign draft readback asserts the draft's brand
  // membership inline (assertAgentReadBrand) before returning any copy.
  "get_campaign_draft",
  // Issue #3697 v1.4 — report is an inline read. Plan proposal is a confirmed
  // write because it freezes a version after the Host attaches the video.
  "get_ad_campaign_report",
  // #4238 W5 — budget guidance; ad-plan re-checks ad_can_host_action "plan".
  "get_ad_budget_guidance",
  // #4238 — the brand's own audience names and sizes; the RPC re-checks
  // ad_can_host_action_for_caller under the caller's JWT.
  "list_ad_audiences",
  // #1980 — Growth Tool report resume/read; brand-scoped like Host app-lane.
  "get_growth_tool_report",
  "get_operator_snapshot",
  // #3355 P2 — the canonical readiness read asserts the same membership inline.
  "get_brand_readiness",
  // #1984 — event order sold/refunded/net read; same tenant scope as other reads.
  "get_event_order_reconciliation",
  // issue #3281 bundle 3 — the editable experience graph; get_experience
  // asserts the event's brand membership inline (assertAgentReadEvent).
  "get_experience",
  // issue #1978 — venue discovery reads run inline under the same tenant scope.
  "list_venue_listings",
  "get_venue_listing_status",
  "list_venue_claim_feedback",
  // issue #1971 — the aggregate trip order/money snapshot runs inline under the
  // same tenant scope as every other read.
  "get_trip_order_money",
  // #1981 — refund/installment discovery reads before money writes.
  "get_order_refund_preview",
  "list_trip_installments",
  // issue #2830 — all six Website reads assert this authority inline before
  // Core independently reauthorizes the site/brand relationship.
  "get_brand_site",
  "list_site_pages",
  "get_site_page",
  "validate_site_draft",
  "get_site_operation_status",
  "list_site_versions",
  // #2829 W9b — the website designer's reads assert the same authority inline.
  "get_site_plan",
  // #2830 — starting/resuming Fix all mutates only Ari-owned job state, but it
  // still runs inline and must assert the same explicit brand membership.
  "start_brand_completeness_job",
  "record_brand_context_finding",
  "list_site_designs",
  "get_block_catalog",
  "get_site_tokens",
  "run_site_design_checks",
  // #4453 milestone 7 — the design brief read asserts the same brand
  // authority inline (assertAgentReadBrand) before Core reauthorizes.
  "get_site_design_brief",
  // #4453 Website workspace — the snapshot read asserts brand authority inline.
  "get_site_workspace",
]);

export interface AccessibleAgentBrand {
  id: string;
  name: string;
  slug: string;
  default_currency: string | null;
  cover_media_url: string | null;
  role: string;
  effective_rank: number;
}

export class TenantScopeError extends Error {
  constructor(
    public code: "BRAND_ACCESS_DENIED" | "TENANT_SCOPE_UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "TenantScopeError";
  }
}

const ROLE_RANK: Record<string, number> = {
  scanner: 10,
  marketing_manager: 20,
  finance_manager: 30,
  event_manager: 40,
  brand_admin: 50,
  admin: 50,
  owner: 60,
  brand_owner: 60,
};

export async function resolveAccessibleAgentBrands(
  client: SupabaseClient,
  userId: string,
): Promise<AccessibleAgentBrand[]> {
  const [ownedResult, memberResult] = await Promise.all([
    client.from("brands")
      .select("id, name, slug, default_currency, cover_media_url")
      .eq("account_id", userId).is("deleted_at", null),
    client.from("brand_team_members")
      .select(
        "brand_id, role, brand:brands!inner(id, name, slug, default_currency, cover_media_url, deleted_at)",
      )
      .eq("user_id", userId).not("accepted_at", "is", null)
      .is("removed_at", null).is("brand.deleted_at", null),
  ]);
  if (ownedResult.error || memberResult.error) {
    throw new TenantScopeError(
      "TENANT_SCOPE_UNAVAILABLE",
      "Ari couldn't verify your brand access. Try again.",
    );
  }

  const byId = new Map<string, AccessibleAgentBrand>();
  for (const raw of (memberResult.data ?? []) as any[]) {
    const brand = Array.isArray(raw.brand) ? raw.brand[0] : raw.brand;
    if (!brand?.id) continue;
    const role = typeof raw.role === "string" ? raw.role : "member";
    byId.set(brand.id, {
      id: brand.id,
      name: brand.name,
      slug: brand.slug,
      default_currency: brand.default_currency ?? null,
      cover_media_url: brand.cover_media_url ?? null,
      role,
      effective_rank: ROLE_RANK[role] ?? 0,
    });
  }
  // Ownership wins a duplicate membership row.
  for (const brand of (ownedResult.data ?? []) as any[]) {
    byId.set(brand.id, {
      id: brand.id,
      name: brand.name,
      slug: brand.slug,
      default_currency: brand.default_currency ?? null,
      cover_media_url: brand.cover_media_url ?? null,
      role: "owner",
      effective_rank: 60,
    });
  }
  // #4599: one stable order (rank, then name, then id) so list_brands' page
  // and the prompt's brand list name the same brands on every turn.
  return [...byId.values()].sort(compareAccessibleBrands);
}

/**
 * #4599: the brands the prompt lists, the active brand first (found in the
 * full set, so it is never missing when the host has more than `limit`), the
 * rest in the stable order. `active` is null when the active brand is not one
 * the host can access.
 */
export function ariPromptBrands(
  accessible: readonly AccessibleAgentBrand[],
  activeBrandId: string | null,
  limit = 20,
): { active: AccessibleAgentBrand | null; brands: AccessibleAgentBrand[] } {
  const active = activeBrandId
    ? accessible.find((brand) => brand.id === activeBrandId) ?? null
    : null;
  const ordered = active
    ? [active, ...accessible.filter((brand) => brand.id !== active.id)]
    : [...accessible];
  return { active, brands: ordered.slice(0, limit) };
}

export function compareAccessibleBrands(
  left: AccessibleAgentBrand,
  right: AccessibleAgentBrand,
): number {
  return (right.effective_rank - left.effective_rank) ||
    String(left.name ?? "").localeCompare(
      String(right.name ?? ""),
      "en",
      { sensitivity: "base" },
    ) ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

export function requireAccessibleAgentBrand(
  scope: AccessibleAgentBrand[],
  brandId: unknown,
): AccessibleAgentBrand {
  const brand = typeof brandId === "string"
    ? scope.find((item) => item.id === brandId)
    : undefined;
  if (!brand) {
    throw new TenantScopeError(
      "BRAND_ACCESS_DENIED",
      "That brand is not available to this account.",
    );
  }
  return brand;
}

export async function assertAgentReadBrand(
  client: SupabaseClient,
  userId: string,
  brandId: unknown,
): Promise<AccessibleAgentBrand> {
  try {
    return requireAccessibleAgentBrand(
      await resolveAccessibleAgentBrands(client, userId),
      brandId,
    );
  } catch (error) {
    if (error instanceof TenantScopeError) {
      throw new ToolError(error.code, error.message);
    }
    throw error;
  }
}

export async function assertAgentReadEvent(
  client: SupabaseClient,
  userId: string,
  eventId: unknown,
): Promise<string> {
  const scope = await resolveAccessibleAgentBrands(client, userId).catch(
    (error) => {
      if (error instanceof TenantScopeError) {
        throw new ToolError(error.code, error.message);
      }
      throw error;
    },
  );
  const { data, error } = await client.from("events").select("id, brand_id")
    .eq("id", String(eventId ?? "")).is("deleted_at", null).maybeSingle();
  if (error) {
    throw new ToolError(
      "TENANT_SCOPE_UNAVAILABLE",
      "Ari couldn't verify event access. Try again.",
    );
  }
  if (!data || !scope.some((brand) => brand.id === (data as any).brand_id)) {
    throw new ToolError(
      "BRAND_ACCESS_DENIED",
      "That event is not available to this account.",
    );
  }
  return (data as any).brand_id;
}
