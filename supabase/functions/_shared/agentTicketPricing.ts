// Issue #1974 — canonical ticket/pricing adapter shared by Ari proposal
// preflight and confirmation execution. It deliberately owns no receipt table:
// the immutable operationId comes from agent-confirm-action and is the seam to
// #1972's shared atomic operation receipt.

// deno-lint-ignore-file no-explicit-any
import { withProposalPresentation } from "./ariPresentation/registry.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  assertCanCollect,
  brandCanCollect,
  isUuid,
  ToolError,
} from "./agentToolHelpers.ts";
import { ticketPriceBelowMinimum } from "./money/providerMinimums.ts";

export const PRICING_STATE_VALUES = [
  "inherit",
  "pass_to_buyer",
  "included_in_price",
  "absorb_by_brand",
] as const;

export type PricingState = typeof PRICING_STATE_VALUES[number];

const VERIFIED_PROPOSAL_CONTEXT_KEYS = new Set([
  // #2830 P4 — plain-words rows the flow engine adds to its own proposals.
  "flow_rows",
  // #3355 P7 — the card shows only the engine's plain-words rows.
  "flow_rows_only",
  // #3355 — the engine's plain-words heading for its own proposal card.
  "flow_title",
  "lifecycle",
  "action",
  "tier_name",
  "current_price_cents",
  "proposed_price_cents",
  "current_capacity",
  "proposed_capacity",
  "effective_currency",
  "available_at",
  "payout_ready",
  "current_tax",
  "current_mingla_fee",
  "current_service_fee",
  "proposed_tax",
  "proposed_mingla_fee",
  "proposed_service_fee",
  // #1981 — money confirm cards.
  "refund_total_cents",
  "refundable_total_cents",
  "line_count",
  "currency",
  "zero_priced_remaining",
  "payment_method",
  "installment_id",
  "ad_budget_cents",
  "ad_daily_budget_cents",
  "ad_platforms",
  // Issue #3697 v1.4 — server-derived Host Ads review policy. These values are
  // display-only and never enter the confirmed tool args; the allowlist keeps
  // arbitrary model/client context out of the proposal card.
  "ad_currency_policy",
  "ad_provider_allocation",
  "ad_destination",
  // #4238: "Covers all 5 dates until Sat 6 Dec" (display only).
  "ad_dates",
  "ad_result",
  "ad_audience",
  "ad_targeting",
  "ad_schedule",
  "ad_creative",
  "ad_copy",
  "ad_media_rights",
  "ad_ai_disclosure",
  "ad_measurement",
  "ad_measurement_scope",
  "ad_fee",
  "ad_credit",
  "ad_review",
  "ad_binding",
  // #4304: the pause/resume/end discount card names the discount (display only).
  "discount_name",
  // #3355 rework 3 (R3-5): a card's dates and money read in the brand's own
  // time zone and currency (display only; read by the server).
  "brand_timezone",
  "brand_currency",
  // #4599 choice 5: the brand a new event's zone will be saved on (display
  // only; agent-confirm-action saves the zone itself after the create).
  "timezone_saved_for",
  // #4599 P7: the host's ticket limit this discount card was built for
  // (re-checked by agent-confirm-action before the write).
  "stated_ticket_scope",
  // #3355 rework 4 (R4-8): the event titles a discount card applies to.
  "discount_target_titles",
  // #4637: the owner's conditions and their exact proposal mapping. Display
  // and receipt evidence only; agent-confirm-action strips this context.
  "ari_requirements",
]);

export function verifiedProposalArgs(
  toolArgs: Record<string, unknown>,
  proposalContext: Record<string, unknown> | null,
  /**
   * #3355 P1 (D-5): when given, the server's owner presentation for this tool
   * is attached to the proposal context (registry.ts).
   */
  presentationToolName?: string,
): Record<string, unknown> {
  const verified = proposalContext === null ? { ...toolArgs } : {
    ...toolArgs,
    __proposal_context: Object.fromEntries(
      Object.entries(proposalContext).filter(([key]) =>
        VERIFIED_PROPOSAL_CONTEXT_KEYS.has(key)
      ),
    ),
  };
  return presentationToolName
    ? withProposalPresentation(presentationToolName, verified)
    : verified;
}

export interface CanonicalTicketTier {
  id: string;
  name: string;
  isFree: boolean;
  isUnlimited: boolean;
  priceGbp: number | null;
  capacity: number | null;
  visibility: "public" | "hidden" | "disabled";
  displayOrder: number;
  approvalRequired: boolean;
  passwordProtected: boolean;
  passwordConfigured: boolean;
  waitlistEnabled: boolean;
  minPurchaseQty: number;
  maxPurchaseQty: number | null;
  allowTransfers: boolean;
  description: string | null;
  saleStartAt: string | null;
  saleEndAt: string | null;
  availableAt: "online" | "door" | "both";
}

const record = (value: unknown): Record<string, any> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};

const nullableString = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function normalizeDraftTier(
  value: unknown,
  index = 0,
): CanonicalTicketTier {
  const tier = record(value);
  const price = finiteNumber(tier.priceGbp ?? tier.price ?? tier.priceMajor);
  return {
    id: typeof tier.id === "string" ? tier.id : "",
    name: typeof tier.name === "string" ? tier.name : "",
    isFree: tier.isFree === true,
    isUnlimited: tier.isUnlimited === true,
    priceGbp: price,
    capacity: finiteNumber(tier.capacity),
    visibility: tier.visibility === "hidden" || tier.visibility === "disabled"
      ? tier.visibility
      : "public",
    displayOrder: finiteNumber(tier.displayOrder) ?? index,
    approvalRequired: tier.approvalRequired === true,
    passwordProtected: tier.passwordProtected === true,
    passwordConfigured: tier.passwordConfigured === true,
    waitlistEnabled: tier.waitlistEnabled === true,
    minPurchaseQty: finiteNumber(tier.minPurchaseQty) ?? 1,
    maxPurchaseQty: finiteNumber(tier.maxPurchaseQty),
    allowTransfers: tier.allowTransfers !== false,
    description: nullableString(tier.description),
    saleStartAt: nullableString(tier.saleStartAt),
    saleEndAt: nullableString(tier.saleEndAt),
    availableAt: tier.availableAt === "online" || tier.availableAt === "door"
      ? tier.availableAt
      : "both",
  };
}

export function normalizeLiveTier(
  value: unknown,
  index = 0,
): CanonicalTicketTier {
  const tier = record(value);
  return {
    id: String(tier.id ?? ""),
    name: String(tier.name ?? ""),
    isFree: tier.is_free === true,
    isUnlimited: tier.is_unlimited === true,
    priceGbp: typeof tier.price_cents === "number"
      ? tier.price_cents / 100
      : null,
    capacity: finiteNumber(tier.quantity_total),
    visibility: tier.is_hidden === true
      ? "hidden"
      : tier.is_disabled === true
      ? "disabled"
      : "public",
    displayOrder: finiteNumber(tier.display_order) ?? index,
    approvalRequired: tier.requires_approval === true,
    passwordProtected: tier.password_protected === true,
    passwordConfigured: typeof tier.password_hash === "string" &&
      tier.password_hash.length > 0,
    waitlistEnabled: tier.waitlist_enabled === true,
    minPurchaseQty: finiteNumber(tier.min_purchase_qty) ?? 1,
    maxPurchaseQty: finiteNumber(tier.max_purchase_qty),
    allowTransfers: tier.allow_transfers !== false,
    description: nullableString(tier.description),
    saleStartAt: nullableString(tier.sale_start_at),
    saleEndAt: nullableString(tier.sale_end_at),
    availableAt:
      tier.available_online === true && tier.available_in_person === true
        ? "both"
        : tier.available_in_person === true
        ? "door"
        : "online",
  };
}

export function applyTierPatch(
  current: CanonicalTicketTier | null,
  args: Record<string, unknown>,
  operationId: string,
  nextDisplayOrder: number,
): CanonicalTicketTier {
  const creating = current === null;
  if (!isUuid(operationId)) {
    throw new ToolError(
      "EXECUTION_CONTEXT_REQUIRED",
      "A server operation id is required",
    );
  }
  const requiredBoolean = (key: string): boolean => {
    if (typeof args[key] !== "boolean") {
      throw new ToolError(
        "INVALID_ARGS",
        `${key} is required when creating a tier`,
      );
    }
    return args[key] as boolean;
  };
  const name = args.name === undefined
    ? current?.name
    : nullableString(args.name);
  if (!name) throw new ToolError("INVALID_ARGS", "name is required");
  const isFree = args.is_free === undefined
    ? current?.isFree ?? requiredBoolean("is_free")
    : args.is_free === true;
  const isUnlimited = args.is_unlimited === undefined
    ? current?.isUnlimited ?? requiredBoolean("is_unlimited")
    : args.is_unlimited === true;
  const priceCents = args.price_cents === undefined
    ? current?.priceGbp == null ? null : Math.round(current.priceGbp * 100)
    : finiteNumber(args.price_cents);
  const capacity = args.capacity === undefined
    ? current?.capacity ?? null
    : finiteNumber(args.capacity);

  const next: CanonicalTicketTier = {
    id: current?.id ?? operationId,
    name,
    isFree,
    isUnlimited,
    priceGbp: isFree ? null : priceCents === null ? null : priceCents / 100,
    capacity: isUnlimited ? null : capacity,
    visibility:
      args.visibility === "hidden" || args.visibility === "disabled" ||
        args.visibility === "public"
        ? args.visibility
        : current?.visibility ?? "public",
    displayOrder: typeof args.display_order === "number"
      ? args.display_order
      : current?.displayOrder ?? nextDisplayOrder,
    approvalRequired: typeof args.approval_required === "boolean"
      ? args.approval_required
      : current?.approvalRequired ?? false,
    passwordProtected: current?.passwordProtected ?? false,
    passwordConfigured: current?.passwordConfigured ?? false,
    waitlistEnabled: typeof args.waitlist_enabled === "boolean"
      ? args.waitlist_enabled
      : current?.waitlistEnabled ?? false,
    minPurchaseQty: typeof args.min_purchase_qty === "number"
      ? args.min_purchase_qty
      : current?.minPurchaseQty ?? 1,
    maxPurchaseQty: args.max_purchase_qty === null
      ? null
      : typeof args.max_purchase_qty === "number"
      ? args.max_purchase_qty
      : current?.maxPurchaseQty ?? null,
    // #2879 Ilashe P0 — ignore client allow_transfers; preserve existing or default true in DB only.
    allowTransfers: current?.allowTransfers ?? true,
    description: args.description === null
      ? null
      : args.description === undefined
      ? current?.description ?? null
      : nullableString(args.description),
    saleStartAt: args.sale_start_at === null
      ? null
      : args.sale_start_at === undefined
      ? current?.saleStartAt ?? null
      : nullableString(args.sale_start_at),
    saleEndAt: args.sale_end_at === null
      ? null
      : args.sale_end_at === undefined
      ? current?.saleEndAt ?? null
      : nullableString(args.sale_end_at),
    availableAt:
      args.available_at === "online" || args.available_at === "door" ||
        args.available_at === "both"
        ? args.available_at
        : current?.availableAt ?? "both",
  };
  validateTier(next, creating);
  return next;
}

/**
 * Ground create-only ticket flags in the user's message. Small local models
 * sometimes omit booleans required by the canonical draft even when the
 * amount and capacity are explicit. Derive only those mechanical flags, and
 * discard a model-invented tier id for a clearly requested new tier.
 */
export function groundNewTicketTierFields(
  args: Record<string, unknown>,
  requestText: string,
): Record<string, unknown> {
  const newTierRequested =
    /\b(?:add|create)\s+(?:one|a|an|new)\b[\s\S]{0,100}\b(?:ticket(?:\s+tier)?|tier)\b/i
      .test(requestText);
  if (!newTierRequested) return args;

  const grounded = { ...args };
  delete grounded.tier_id;

  const requestedPrice = /(?:[$£€₦]\s*\d|\b(?:USD|GBP|EUR|NGN|Naira)\s*\d)/i
    .test(requestText);
  if (typeof grounded.is_free !== "boolean") {
    const explicitlyFree = /\b(?:free|complimentary|no[\s-]+charge)\b/i
      .test(requestText) && !/\bnot\s+free\b/i.test(requestText);
    if (explicitlyFree) {
      grounded.is_free = true;
    } else if (requestedPrice && typeof grounded.price_cents === "number") {
      grounded.is_free = grounded.price_cents === 0;
    }
  }

  const requestedCapacity = requestText.match(
    /\bcapacity(?:\s+(?:for|of|at))?\s+(\d+)\b/i,
  ) ?? requestText.match(/\bfor\s+(\d+)\s+(?:guests?|people|attendees)\b/i);
  if (typeof grounded.is_unlimited !== "boolean") {
    if (/\b(?:unlimited|uncapped|no\s+capacity\s+limit)\b/i.test(requestText)) {
      grounded.is_unlimited = true;
    } else if (
      requestedCapacity && typeof grounded.capacity === "number" &&
      grounded.capacity === Number(requestedCapacity[1])
    ) {
      grounded.is_unlimited = false;
    }
  }
  return grounded;
}

/**
 * True only when the request explicitly asks for a new ticket tier and gives
 * the event, tier name, paid price, and finite capacity. This lets the
 * orchestration layer require the ordinary approval proposal instead of
 * accepting a model-written "type CONFIRM" message as a completed plan.
 */
export function isFullySpecifiedTicketTierWriteRequest(text: string): boolean {
  const newTierRequested =
    /\b(?:add|create)\s+(?:one|a|an|new)\b[\s\S]{0,100}\bticket(?:\s+tier)?\b/i
      .test(text);
  const namedTier =
    /\b(?:add|create)\s+(?:one|a|an|new)\s+.{1,60}\s+(?:ticket(?:\s+tier)?|tier)\b/i
      .test(text);
  const namedEvent =
    /\b(?:for|to)\s+(?:the\s+)?(?:saved\s+)?(?:private\s+)?draft\s+[“‘\"'][^”’\"']{2,100}[”’\"']/i
      .test(text) ||
    /\b(?:for|to)\s+(?:the\s+)?event\s+[“‘\"'][^”’\"']{2,100}[”’\"']/i
      .test(text) ||
    /\b(?:event|draft)\s+(?:called\s+)?[“‘\"']?[\w][^.!?;,\n”’\"']{1,80}/i
      .test(text);
  const explicitPrice =
    /(?:[$£€₦]\s*\d[\d,]*(?:\.\d{1,2})?|\b(?:USD|GBP|EUR|NGN|Naira)\s*\d[\d,]*(?:\.\d{1,2})?)/i
      .test(text);
  const finiteCapacity =
    /\bcapacity(?:\s+(?:for|of|at))?\s+\d+\b/i.test(text) ||
    /\bfor\s+\d+\s+(?:guests?|people|attendees)\b/i.test(text);
  return newTierRequested && namedTier && namedEvent && explicitPrice &&
    finiteCapacity;
}

/** Keep a fully specified request to edit an existing tier from becoming an
 * unrelated create proposal (for example, creating a second event with the
 * existing event's name). */
export function ticketTierProposalMismatch(
  requestText: string,
  proposedToolName: string,
): boolean {
  return isFullySpecifiedTicketTierWriteRequest(requestText) &&
    proposedToolName !== "upsert_ticket_tier";
}

/** Reject text that substitutes a chat-only confirmation for the approval card. */
export function ticketTierTextBypassesApproval(
  requestText: string,
  responseText: string,
): boolean {
  if (!isFullySpecifiedTicketTierWriteRequest(requestText)) return false;
  return /\b(?:please\s+)?confirm\b[\s\S]{0,100}\b(?:save|add|create|proceed|continue)\b|\b(?:would\s+you\s+like|shall\s+i)\b[\s\S]{0,100}\b(?:save|add|create|proceed)\b|\bi(?:['’]ll|\s+will)\s+(?:add|create|save)\b/i
    .test(responseText);
}

/** Build a compact confirmation receipt only from canonical ticket readback. */
export function buildTicketTierReceipt(result: unknown): string | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return null;
  }
  const record = result as Record<string, unknown>;
  const tiers = Array.isArray(record.tiers) ? record.tiers : [];
  const tier = record.tier && typeof record.tier === "object" &&
      !Array.isArray(record.tier)
    ? record.tier as Record<string, unknown>
    : tiers[0] && typeof tiers[0] === "object" && !Array.isArray(tiers[0])
    ? tiers[0] as Record<string, unknown>
    : null;
  const name = typeof tier?.name === "string" ? tier.name.trim() : "";
  if (!tier || !name) return null;

  const isFree = tier.isFree === true || tier.is_free === true;
  const rawAmount = typeof tier.priceGbp === "number"
    ? tier.priceGbp
    : typeof tier.price_cents === "number"
    ? tier.price_cents / 100
    : null;
  const currency = typeof record.effective_currency === "string" &&
      /^[A-Z]{3}$/.test(record.effective_currency)
    ? record.effective_currency
    : null;
  const price = isFree
    ? "free"
    : rawAmount !== null && Number.isFinite(rawAmount) && currency
    ? `${currency} ${
      new Intl.NumberFormat("en", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      }).format(rawAmount)
    }`
    : null;
  const capacity = typeof tier.capacity === "number"
    ? tier.capacity
    : typeof tier.quantity_total === "number"
    ? tier.quantity_total
    : null;
  const details = [
    price ? `${price}` : null,
    capacity !== null ? `capacity ${capacity}` : null,
  ].filter((value): value is string => value !== null);
  const saved = `I saved and verified the “${name}” ticket tier${
    details.length ? ` at ${details.join(", ")}` : ""
  }.`;
  return record.representation === "draft"
    ? `${saved} The event remains a draft and is not published.`
    : saved;
}

export function validateTier(
  tier: CanonicalTicketTier,
  _creating = false,
): void {
  if (!tier.id || tier.id.length > 100) {
    throw new ToolError("INVALID_ARGS", "tier_id is invalid");
  }
  if (!tier.name.trim()) {
    throw new ToolError("INVALID_ARGS", "name is required");
  }
  if (tier.isFree && tier.priceGbp !== null && tier.priceGbp !== 0) {
    throw new ToolError("INVALID_ARGS", "free tiers must have a zero price");
  }
  if (!tier.isFree && (tier.priceGbp === null || tier.priceGbp <= 0)) {
    throw new ToolError(
      "INVALID_ARGS",
      "paid tiers require price_cents greater than zero",
    );
  }
  if (
    !tier.isUnlimited &&
    (!Number.isInteger(tier.capacity) || (tier.capacity ?? 0) <= 0)
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "limited tiers require capacity greater than zero",
    );
  }
  if (tier.isUnlimited && tier.waitlistEnabled) {
    throw new ToolError(
      "INVALID_ARGS",
      "unlimited tiers cannot use a waitlist",
    );
  }
  if (!Number.isInteger(tier.minPurchaseQty) || tier.minPurchaseQty < 1) {
    throw new ToolError(
      "INVALID_ARGS",
      "min_purchase_qty must be at least one",
    );
  }
  if (
    tier.maxPurchaseQty !== null &&
    (!Number.isInteger(tier.maxPurchaseQty) ||
      tier.maxPurchaseQty < tier.minPurchaseQty)
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "max_purchase_qty must be at least min_purchase_qty",
    );
  }
  if ((tier.description?.length ?? 0) > 280) {
    throw new ToolError(
      "INVALID_ARGS",
      "description must be 280 characters or fewer",
    );
  }
  if (
    tier.saleStartAt && tier.saleEndAt &&
    Date.parse(tier.saleEndAt) <= Date.parse(tier.saleStartAt)
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "sale_end_at must be after sale_start_at",
    );
  }
}

export async function requireActiveTaxRegistration(
  client: SupabaseClient,
  brandId: string,
): Promise<void> {
  const { data, error } = await client.functions.invoke(
    "brand-tax-registrations-list",
    {
      body: { brand_id: brandId },
    },
  );
  if (error || record(data).hasActiveRegistration !== true) {
    throw new ToolError(
      "TAX_REGISTRATION_REQUIRED",
      "Set up an active tax registration in Brand > Payments before passing tax to buyers.",
    );
  }
}

export async function loadEventTicketState(
  client: SupabaseClient,
  eventId: string,
): Promise<{
  event: Record<string, any>;
  tiers: CanonicalTicketTier[];
}> {
  const { data: event, error } = await client.from("events")
    .select(
      "id,brand_id,event_type,status,currency,theme,updated_at,pricing_locked_at,deleted_at,pass_tax,pass_mingla_fee,pass_service_fee",
    )
    .eq("id", eventId).is("deleted_at", null).maybeSingle();
  if (error) throw new ToolError("RESOURCE_CHECK_FAILED", error.message);
  if (!event) {
    throw new ToolError("BRAND_ACCESS_DENIED", "That event is unavailable");
  }
  if (event.event_type !== "event" && event.event_type !== "experience") {
    throw new ToolError(
      "INVALID_ARGS",
      "Ticket tiers are not managed on that offering type",
    );
  }
  if (event.status === "draft") {
    const tickets = record(record(event.theme).business_draft).tickets;
    return {
      event,
      tiers: Array.isArray(tickets) ? tickets.map(normalizeDraftTier) : [],
    };
  }
  const { data: rows, error: tiersError } = await client.from("ticket_types")
    .select(
      "id,name,description,price_cents,quantity_total,is_unlimited,is_free,sale_start_at,sale_end_at,min_purchase_qty,max_purchase_qty,is_hidden,is_disabled,requires_approval,allow_transfers,password_protected,password_hash,available_online,available_in_person,waitlist_enabled,display_order",
    )
    .eq("event_id", eventId).is("deleted_at", null).order("display_order", {
      ascending: true,
    });
  if (tiersError) {
    throw new ToolError("RESOURCE_CHECK_FAILED", tiersError.message);
  }
  return { event, tiers: (rows ?? []).map(normalizeLiveTier) };
}

/**
 * #3355 P6 (Seth's decision 3): the one line on a paid draft ticket card when
 * the brand can't take payments yet. The tier is still saved to the draft.
 */
export const DRAFT_PAID_TIER_HEADS_UP =
  "You can add paid tickets now; you'll need payments set up before you publish.";

export async function preflightTicketPricingProposal(
  toolName: string,
  args: Record<string, unknown>,
  client: SupabaseClient,
): Promise<Record<string, unknown> | null> {
  if (toolName === "upsert_ticket_tier") {
    if (!isUuid(args.event_id)) {
      throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
    }
    const { event, tiers } = await loadEventTicketState(client, args.event_id);
    const current = typeof args.tier_id === "string"
      ? tiers.find((tier) => tier.id === args.tier_id) ?? null
      : null;
    if (typeof args.tier_id === "string" && current === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "That tier is stale or belongs to another event",
      );
    }
    const proposed = applyTierPatch(
      current,
      args,
      "00000000-0000-4000-8000-000000001974",
      tiers.reduce((max, tier) => Math.max(max, tier.displayOrder), -1) + 1,
    );
    const mustCheckPayout = !proposed.isFree &&
      (current === null || current.isFree);
    // #3355 P6 (Seth's decision 3): a draft may hold paid tickets before
    // payments are set up, like the Host form; publishing is the gate. A live
    // or scheduled offering still needs payments before a new paid tier.
    const isDraft = event.status === "draft";
    let payoutReady: boolean | null = null;
    if (mustCheckPayout && isDraft) {
      // Only the heads-up depends on this read; a failed read never blocks
      // a draft (the publish RPC decides later).
      try {
        payoutReady = await brandCanCollect(client, event.brand_id);
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        payoutReady = null;
      }
    } else if (mustCheckPayout) {
      await assertCanCollect(client, event.brand_id);
      payoutReady = true;
    }
    const [{ data: brand }, { data: connectedAccount }] = await Promise.all([
      client.from("brands").select("default_currency")
        .eq("id", event.brand_id).maybeSingle(),
      client.from("stripe_connect_accounts").select("default_currency")
        .eq("brand_id", event.brand_id).is("detached_at", null).maybeSingle(),
    ]);
    const effectiveCurrency = event.currency ??
      connectedAccount?.default_currency ?? brand?.default_currency ?? null;
    if (!proposed.isFree && effectiveCurrency === null) {
      throw new ToolError(
        "EVENT_CURRENCY_REQUIRED",
        "Connect a payout account with a currency before adding a paid tier",
      );
    }
    // #3355 P6 (Seth decision 6): a new or changed paid price must clear the
    // payment provider's minimum. Said at price entry, before any card; the
    // database refuses the same price (ticket_price_below_minimum).
    const proposedCents = proposed.priceGbp == null
      ? null
      : Math.round(proposed.priceGbp * 100);
    const currentCents = current?.priceGbp == null || current.isFree
      ? null
      : Math.round(current.priceGbp * 100);
    if (
      !proposed.isFree && proposedCents !== null &&
      proposedCents !== currentCents && effectiveCurrency !== null
    ) {
      const belowMinimum = ticketPriceBelowMinimum(
        proposedCents,
        effectiveCurrency,
      );
      if (belowMinimum) {
        throw new ToolError(
          "TICKET_PRICE_BELOW_MINIMUM",
          `${belowMinimum} Nothing was changed.`,
        );
      }
    }
    return {
      lifecycle: event.status === "draft" ? "draft" : "live",
      action: current === null ? "create" : "update",
      tier_name: proposed.name,
      current_price_cents: current?.priceGbp == null
        ? null
        : Math.round(current.priceGbp * 100),
      proposed_price_cents: proposed.priceGbp == null
        ? null
        : Math.round(proposed.priceGbp * 100),
      current_capacity: current?.capacity ?? null,
      proposed_capacity: proposed.capacity,
      effective_currency: effectiveCurrency,
      available_at: proposed.availableAt,
      payout_ready: payoutReady,
      ...(payoutReady === false
        ? {
          flow_rows: [{
            label: "Heads-up",
            value: DRAFT_PAID_TIER_HEADS_UP,
          }],
        }
        : {}),
    };
  }
  if (toolName === "set_pricing_switches") {
    if (!isUuid(args.event_id)) {
      throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
    }
    const { event } = await loadEventTicketState(client, args.event_id);
    if (args.tax === "pass_to_buyer" || args.tax === "included_in_price") {
      await requireActiveTaxRegistration(client, event.brand_id);
    }
    return {
      lifecycle: event.status === "draft" ? "draft" : "live",
      current_tax: event.pass_tax ?? null,
      current_mingla_fee: event.pass_mingla_fee ?? null,
      current_service_fee: event.pass_service_fee ?? null,
      proposed_tax: args.tax ?? "unchanged",
      proposed_mingla_fee: args.mingla_fee ?? "unchanged",
      proposed_service_fee: args.service_fee ?? "unchanged",
    };
  }
  if (toolName === "set_brand_pricing_defaults") {
    if (!isUuid(args.brand_id)) {
      throw new ToolError("INVALID_ARGS", "brand_id must be a uuid");
    }
    if (args.tax === "pass_to_buyer" || args.tax === "included_in_price") {
      await requireActiveTaxRegistration(client, args.brand_id);
    }
    const { data: brand, error } = await client.from("brands")
      .select(
        "default_pass_tax,default_pass_mingla_fee,default_pass_service_fee",
      )
      .eq("id", args.brand_id).maybeSingle();
    if (error || !brand) {
      throw new ToolError("BRAND_ACCESS_DENIED", "That brand is unavailable");
    }
    return {
      current_tax: brand.default_pass_tax,
      current_mingla_fee: brand.default_pass_mingla_fee,
      current_service_fee: brand.default_pass_service_fee,
      proposed_tax: args.tax ?? "unchanged",
      proposed_mingla_fee: args.mingla_fee ?? "unchanged",
      proposed_service_fee: args.service_fee ?? "unchanged",
    };
  }
  return null;
}
