// #424 children A–O — Ari domain tools. Each executor reuses an existing RPC
// or edge function under the caller JWT (I-ARI-USER-JWT-ONLY). No parallel
// Ari-only write path.

// deno-lint-ignore-file no-explicit-any
import type { AgentToolDefinition } from "./agentToolHelpers.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { PARTY_TYPE_SLUGS } from "./eventTaxonomy.ts";
import {
  assertCanCollect,
  callRpc,
  invokeFn,
  isString,
  isUuid,
  newIdempotencyKey,
  requireAgentOperationId,
  resolveEventBrand,
  ToolError,
} from "./agentToolHelpers.ts";
import { canonicalizeCreateDiscountArgs } from "./ariDiscountArgs.ts";
import { withRsvpCreateDefaults } from "./agentCreateEssentials.ts";
import {
  DISCOUNT_WRITE_REFUSAL_COPY,
  DOMAIN_REFUSED_CODE,
} from "./ariRefusalCopy.ts";
import {
  applyTierPatch,
  loadEventTicketState,
  requireActiveTaxRegistration,
} from "./agentTicketPricing.ts";
import {
  assertAgentReadBrand,
  assertAgentReadEvent,
  resolveAccessibleAgentBrands,
} from "./agentTenantScope.ts";
import { calendarDaysBetween, refundCentsFromCredit } from "./adMoney.ts";
import { providerExecutionTargeting } from "./adTargetingCompiler.ts";
import { destinationDescriptorOf } from "./adDestination.ts";
import {
  adEffectiveScheduleEnd,
  adFindSetupPage,
  adPageRefusalWords,
  adScheduleWords,
  adSeriesDatesWords,
} from "./adScheduleBound.ts";
import { formatHostAdMoneyCents } from "./adMoneyFormat.ts";
import {
  HOST_SALES_GOAL_PLATFORMS,
  HOST_SIGNUPS_GOAL_PLATFORMS,
  hostPageSellsTickets,
} from "./adHostGoal.ts";
import {
  minimumsFromSetup,
  splitDailyWithMinimums,
  splitProportional,
} from "./adHostPlanRules.ts";
// issue #2291 — ONE contract for what a channel_payload must contain. Ari is
// the only writer that has no human between it and the send path, so it is the
// writer that most needs to be told "no" before the row is stored.
import { campaignPayloadIssues } from "./campaignPayloadContract.ts";
import { validateGigScript } from "./gigScript.ts";
import { tryReadBrandReadiness } from "./agentReadinessTools.ts";
import { stayOfferingPayloadProblem } from "./stayOfferingContract.ts";
import {
  type MoneySplitView,
  moneySplitView,
  sellGuide,
} from "./money/moneySplit.ts";
import { executeAriContactImport } from "./ariContactImportWrite.ts";

const UUID = { type: "string", format: "uuid" };
const STR = { type: "string", minLength: 1, maxLength: 500 };
const HOST_AD_PLATFORMS = new Set([
  "meta",
  "google",
  "tiktok",
  "snapchat",
  "reddit",
]);
const ARI_AD_PREPARATION_ORDER = [
  "meta",
  "snapchat",
  "tiktok",
  "google",
] as const;

type AriAdPreparationEnvelope = {
  state?: string;
  retry_after_seconds?: number | null;
  error?: { message?: string } | null;
};

const waitForAdPreparation = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function writeTool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  executor: AgentToolDefinition["executor"],
  confirmPhrase?: string,
): AgentToolDefinition {
  const props = confirmPhrase
    ? {
      ...properties,
      confirm_phrase: { type: "string", enum: [confirmPhrase] },
    }
    : properties;
  const req = confirmPhrase && !required.includes("confirm_phrase")
    ? [...required, "confirm_phrase"]
    : required;
  return {
    name,
    description,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: props,
      required: req,
    },
    executor: confirmPhrase
      ? async (args, client, userId, context) => {
        if (args.confirm_phrase !== confirmPhrase) {
          throw new ToolError(
            "INVALID_ARGS",
            `confirm_phrase must be ${confirmPhrase}`,
          );
        }
        return await executor(args, client, userId, context);
      }
      : executor,
  };
}

async function requireEvent(
  args: Record<string, unknown>,
  client: any,
  _userId: string,
): Promise<{ eventId: string; brandId: string }> {
  if (!isUuid(args.event_id)) {
    throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
  }
  const brandId = await resolveEventBrand(client, args.event_id);
  return { eventId: args.event_id, brandId };
}

function requireBrand(
  args: Record<string, unknown>,
  _client: any,
  _userId: string,
): string {
  if (!isUuid(args.brand_id)) {
    throw new ToolError("INVALID_ARGS", "brand_id must be a uuid");
  }
  return args.brand_id;
}

async function executeEventWrite(
  name: string,
  args: Record<string, unknown>,
  client: any,
  context: Parameters<AgentToolDefinition["executor"]>[3],
): Promise<unknown> {
  return await callRpc(client, "ari_execute_event_operation", {
    p_operation_id: requireAgentOperationId(context),
    p_tool_name: name,
    p_args: args,
  });
}

// ----------------------------------------------------------------------------
// A. Events
// ----------------------------------------------------------------------------

const publishEvent = writeTool(
  "publish_event",
  "Publish the complete stored event draft through the canonical publish owner.",
  {
    event_id: UUID,
    brand_id: UUID,
    visibility: { type: "string", enum: ["public", "unlisted", "private"] },
  },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeEventWrite("publish_event", args, client, context);
  },
);

const unpublishEvent = writeTool(
  "unpublish_event",
  "Take a live event back to draft (unpublish). Same events row the UI edits.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeEventWrite("unpublish_event", args, client, context);
  },
);

const cancelEvent = writeTool(
  "cancel_event",
  "Cancel a live event via business_cancel_event. Destructive — type-to-confirm in the card.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeEventWrite("cancel_event", args, client, context);
  },
  "CANCEL",
);

const endEventSales = writeTool(
  "end_event_sales",
  "Stop ticket sales on a live event via business_end_event_ticket_sales.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeEventWrite("end_event_sales", args, client, context);
  },
);

const duplicateEvent = writeTool(
  "duplicate_event",
  "Duplicate an owned event as a new draft (same brand, title + ' (copy)').",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeEventWrite("duplicate_event", args, client, context);
  },
);

const patchEventWhen = writeTool(
  "patch_event_when",
  "Change an event's date/time through the canonical atomic live-event owner.",
  {
    event_id: UUID,
    when_payload: { type: "object" },
    reason: { type: "string", minLength: 10, maxLength: 200 },
    client_revision: { type: "integer", minimum: 0 },
  },
  ["event_id", "when_payload", "reason"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeEventWrite("patch_event_when", args, client, context);
  },
);

const setEventCover = writeTool(
  "set_event_cover",
  "Set cover media on an owned event. URL comes from the proposal-card cover picker, never invented.",
  {
    event_id: UUID,
    brand_id: UUID,
    clear_cover: { type: "boolean" },
    cover_media_url: { type: "string" },
    cover_media_type: { type: "string", enum: ["image", "gif", "video"] },
    cover_media_poster_url: { type: "string" },
    selection_ref: STR,
    cover_media_provider: { type: "string" },
    cover_media_source_url: { type: "string" },
    cover_media_credit: { type: "string" },
    cover_media_credit_url: { type: "string" },
    cover_media_alt: { type: "string" },
  },
  ["event_id", "brand_id"],
  async (args, client, userId, context) => {
    const event = await requireEvent(args, client, userId);
    if (event.brandId !== args.brand_id) {
      throw new ToolError("INVALID_ARGS", "brand_id does not own this event");
    }
    if (
      args.clear_cover !== true &&
      (!isString(args.selection_ref) || !isString(args.cover_media_url) ||
        !isString(args.cover_media_type) ||
        !isString(args.cover_media_poster_url))
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "Choose a cover in the proposal card before confirming",
      );
    }
    return await executeEventWrite("set_event_cover", args, client, context);
  },
);

const setEventGuestPrivacy = writeTool(
  "set_event_guest_privacy",
  "Set guest-list privacy on an owned event via biz_set_event_guest_privacy.",
  {
    event_id: UUID,
    private_guest_list: { type: "boolean" },
    hide_remaining_count: { type: "boolean" },
  },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    if (
      typeof args.private_guest_list !== "boolean" &&
      typeof args.hide_remaining_count !== "boolean"
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "At least one guest privacy setting is required",
      );
    }
    return await executeEventWrite(
      "set_event_guest_privacy",
      args,
      client,
      context,
    );
  },
);

const discardEventDraft = writeTool(
  "discard_event_draft",
  "Discard an event draft. Destructive — type-to-confirm in the card.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeEventWrite(
      "discard_event_draft",
      args,
      client,
      context,
    );
  },
  "DISCARD",
);

// ----------------------------------------------------------------------------
// B. Tickets / pricing
// ----------------------------------------------------------------------------

const upsertTicketTier = writeTool(
  "upsert_ticket_tier",
  "Create or sparsely update a complete canonical ticket tier. For a new tier, omit tier_id; only pass an existing tier_id returned by a read when updating. Never invent a tier_id. Currency is derived by the server; paid tiers require payout readiness.",
  {
    event_id: UUID,
    tier_id: {
      type: "string",
      minLength: 1,
      maxLength: 100,
      description:
        "Omit this field when adding a new tier. For updates, use only an existing tier_id returned by a read; never invent one.",
    },
    name: STR,
    price_cents: { type: "integer", minimum: 0 },
    is_free: { type: "boolean" },
    is_unlimited: { type: "boolean" },
    capacity: { type: "integer", minimum: 1, nullable: true },
    visibility: { type: "string", enum: ["public", "hidden", "disabled"] },
    display_order: { type: "integer", minimum: 0 },
    approval_required: { type: "boolean" },
    waitlist_enabled: { type: "boolean" },
    min_purchase_qty: { type: "integer", minimum: 1 },
    max_purchase_qty: { type: "integer", minimum: 1, nullable: true },
    // #2879 Ilashe P0 — transfer flag omitted from tool schema until the product ships.
    description: { type: "string", maxLength: 280, nullable: true },
    sale_start_at: { type: "string", format: "date-time", nullable: true },
    sale_end_at: { type: "string", format: "date-time", nullable: true },
    available_at: { type: "string", enum: ["online", "door", "both"] },
  },
  ["event_id"],
  async (args, client, userId, context) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    const operationId = context?.operationId;
    if (!isUuid(operationId)) {
      throw new ToolError(
        "EXECUTION_CONTEXT_REQUIRED",
        "Ticket writes require a confirmed server operation id",
      );
    }
    const { event, tiers } = await loadEventTicketState(client, eventId);
    const requestedId =
      typeof args.tier_id === "string" && args.tier_id.length > 0
        ? args.tier_id
        : null;
    const existing = requestedId === null
      ? null
      : tiers.find((tier) => tier.id === requestedId) ?? null;
    if (requestedId !== null && existing === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "That tier is stale or belongs to another event",
      );
    }
    const next = applyTierPatch(
      existing,
      args,
      operationId,
      tiers.reduce((max, tier) => Math.max(max, tier.displayOrder), -1) + 1,
    );
    // #3355 P6 (Seth's decision 3): drafts may hold paid tickets before
    // payments are set up (checked at publish); live tiers still need them.
    if (
      event.status !== "draft" && !next.isFree &&
      (existing === null || existing.isFree)
    ) {
      await assertCanCollect(client, brandId);
    }
    return await callRpc(client, "ari_execute_ticket_pricing_operation", {
      p_operation_id: operationId,
      p_tool_name: "upsert_ticket_tier",
      p_args: args,
    });
  },
);

const setPricingSwitches = writeTool(
  "set_pricing_switches",
  "Sparsely set event tax and fee decisions; omitted keys are unchanged and inherit writes SQL NULL.",
  {
    event_id: UUID,
    tax: {
      type: "string",
      enum: [
        "inherit",
        "pass_to_buyer",
        "included_in_price",
        "absorb_by_brand",
      ],
    },
    mingla_fee: {
      type: "string",
      enum: ["inherit", "pass_to_buyer", "absorb_by_brand"],
    },
    service_fee: {
      type: "string",
      enum: ["inherit", "pass_to_buyer", "absorb_by_brand"],
    },
  },
  ["event_id"],
  async (args, client, userId, context) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    const supplied = ["tax", "mingla_fee", "service_fee"].filter((key) =>
      args[key] !== undefined
    );
    if (supplied.length === 0) {
      throw new ToolError(
        "INVALID_ARGS",
        "Choose at least one pricing setting",
      );
    }
    if (args.tax === "pass_to_buyer" || args.tax === "included_in_price") {
      await requireActiveTaxRegistration(client, brandId);
    }
    return await callRpc(client, "ari_execute_ticket_pricing_operation", {
      p_operation_id: requireAgentOperationId(context),
      p_tool_name: "set_pricing_switches",
      p_args: args,
    });
  },
);

const setBrandPricingDefaults = writeTool(
  "set_brand_pricing_defaults",
  "Sparsely set concrete brand tax and fee defaults. Omitted keys remain unchanged.",
  {
    brand_id: UUID,
    tax: {
      type: "string",
      enum: ["pass_to_buyer", "included_in_price", "absorb_by_brand"],
    },
    mingla_fee: { type: "string", enum: ["pass_to_buyer", "absorb_by_brand"] },
    service_fee: { type: "string", enum: ["pass_to_buyer", "absorb_by_brand"] },
  },
  ["brand_id"],
  async (args, client, userId, context) => {
    const brandId = requireBrand(args, client, userId);
    const supplied = ["tax", "mingla_fee", "service_fee"].filter((key) =>
      args[key] !== undefined
    );
    if (supplied.length === 0) {
      throw new ToolError(
        "INVALID_ARGS",
        "Choose at least one pricing default",
      );
    }
    if (args.tax === "pass_to_buyer" || args.tax === "included_in_price") {
      await requireActiveTaxRegistration(client, brandId);
    }
    return await callRpc(client, "ari_execute_ticket_pricing_operation", {
      p_operation_id: requireAgentOperationId(context),
      p_tool_name: "set_brand_pricing_defaults",
      p_args: args,
    });
  },
);

// ----------------------------------------------------------------------------
// C. Experiences
// ----------------------------------------------------------------------------

async function executeExperienceWrite(
  name: string,
  args: Record<string, unknown>,
  client: any,
  context: Parameters<AgentToolDefinition["executor"]>[3],
): Promise<unknown> {
  return await callRpc(client, "ari_execute_experience_operation", {
    p_operation_id: requireAgentOperationId(context),
    p_tool_name: name,
    // The confirmed public tool payload is the receipt identity. Internal RPC
    // patches are derived only after agent_operation_receipt_begin binds this
    // exact object inside the canonical database transaction.
    p_args: args,
  });
}

const publishExperience = writeTool(
  "publish_experience",
  "Publish a draft experience from its complete fresh server graph. Missing publish requirements fail without partial writes.",
  {
    event_id: UUID,
    expected_revision: { type: "string", format: "date-time" },
    patch: { type: "object" },
  },
  ["event_id", "expected_revision"],
  async (args, client, userId, context) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    const { data: paid } = await client.from("ticket_types").select("id").eq(
      "event_id",
      eventId,
    ).gt("price_cents", 0).limit(1);
    if (paid && paid.length > 0) await assertCanCollect(client, brandId);
    return await executeExperienceWrite(
      "publish_experience",
      args,
      client,
      context,
    );
  },
);

// issue #3281 bundle 3 — manage_experience_stops proposal canonicalization
// (agentTools.ts canonicalizeAgentProposalArgs calls it before the receipt
// binds the args).
/** Every stop's stop_order is its array position. Idempotent; never refuses. */
export function canonicalizeExperienceStopsArgs(
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(args.stops)) return args;
  return {
    ...args,
    stops: args.stops.map((stop, index) =>
      stop !== null && typeof stop === "object" && !Array.isArray(stop)
        ? { ...(stop as Record<string, unknown>), stop_order: index }
        : stop
    ),
  };
}

function stopSaysOffset(stop: unknown): boolean {
  return stop !== null && typeof stop === "object" && !Array.isArray(stop) &&
    ("start_offset_minutes" in stop || "startOffsetMinutes" in stop);
}

/**
 * The model-facing repair note for a manage_experience_stops proposal whose
 * stops do not each say start_offset_minutes (null when none). agent-chat's
 * validateProposal returns it to the model, which reads get_experience and
 * proposes again; the owner never sees it.
 */
export function experienceStopsOffsetIssue(
  args: Record<string, unknown>,
): string | null {
  if (!Array.isArray(args.stops)) return null;
  const missing = args.stops.findIndex((stop) => !stopSaysOffset(stop));
  if (missing < 0) return null;
  return `stops[${missing}].start_offset_minutes is missing. Read the experience with get_experience, then send every stop with its start_offset_minutes (null when it has none) and all its other fields.`;
}

/**
 * The model-facing repair note for update_experience price options that do
 * not each carry name, price_cents and price_basis (the server would re-price
 * a partial option to 0 per person). null when every option is whole.
 */
export function experiencePriceOptionsIssue(
  args: Record<string, unknown>,
): string | null {
  if (!Array.isArray(args.price_options)) return null;
  const missing = args.price_options.findIndex((option) =>
    option === null || typeof option !== "object" || Array.isArray(option) ||
    ["name", "price_cents", "price_basis"].some((key) =>
      (option as Record<string, unknown>)[key] == null
    )
  );
  if (missing < 0) return null;
  return `price_options[${missing}] must carry name, price_cents and price_basis. Read the experience with get_experience, then send every option with all its fields and its id.`;
}

/** Owner sentence when a price option edit would reset an option's price. */
export const EXPERIENCE_PRICE_OPTION_REFUSAL =
  "That change would reset a price option to free, so nothing was saved. Ask me again and I'll keep each option's price.";

/** Owner sentence when a stop edit would drop a stop's saved start offset. */
export const EXPERIENCE_STOP_OFFSET_REFUSAL =
  "That change would clear when a stop starts, so nothing was saved. Ask me again and I'll keep each stop's start time.";

// issue #3281 bundle 3 — the current editable experience, so Ari can edit
// price options by id and stops without losing what it did not mean to change.
// Read-only: it never writes and needs no confirmation.
const getExperience = writeTool(
  "get_experience",
  "Read one experience's current editable graph: its status, the expected_revision every experience write needs, and the full stops (with start_offset_minutes and address_visibility) and price options (with their ids). Read it before update_experience or manage_experience_stops, and send back what you read for anything you are not changing.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId) => {
    if (!isUuid(args.event_id)) {
      throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
    }
    // The caller's brand membership (one events read); the revision read
    // below is the only other one.
    await assertAgentReadEvent(client, userId, args.event_id);
    const eventId = args.event_id;
    // The revision is read BEFORE the graph: if an edit lands in between, the
    // older revision makes Ari's next write fail stale instead of overwriting.
    const { data: event, error } = await client.from("events")
      .select("status, updated_at, event_type")
      .eq("id", eventId).is("deleted_at", null).maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (
      !event || (event as Record<string, unknown>).event_type !== "experience"
    ) {
      throw new ToolError(
        "BRAND_ACCESS_DENIED",
        "That experience is unavailable",
      );
    }
    const experience = await callRpc(
      client,
      "issue_1973_current_experience_payload",
      { p_event_id: eventId },
    );
    const row = event as Record<string, unknown>;
    return {
      event_id: eventId,
      status: row.status,
      // Verbatim: re-formatting the timestamp would make every write stale.
      expected_revision: row.updated_at,
      // Scheduled and live experiences need a 10-200 character edit_reason.
      edit_reason_required: row.status === "scheduled" || row.status === "live",
      experience,
    };
  },
);

const updateExperience = writeTool(
  "update_experience",
  "Compose a typed patch over the fresh canonical experience graph. Draft and scheduled/live lifecycles use their existing server owners. Live date/stop edits keep occurrence and stop ids; the server refuses destructive shifts when buyers exist — do not pre-refuse date edits merely because orders exist.",
  {
    event_id: UUID,
    expected_revision: { type: "string", format: "date-time" },
    title: STR,
    description: { type: "string", maxLength: 500 },
    experience_intents: {
      type: "array",
      minItems: 1,
      maxItems: 4,
      items: {
        type: "string",
        enum: ["adventurous", "first-date", "romantic", "group-fun"],
      },
    },
    currency: { type: "string", minLength: 3, maxLength: 3 },
    location_mode: { type: "string", enum: ["single", "per_stop"] },
    pricing_mode: { type: "string", enum: ["whole", "per_stop"] },
    whole_price_cents: { type: "integer", minimum: 0 },
    is_free: { type: "boolean" },
    capacity: { type: "integer", minimum: 1, nullable: true },
    // issue #3281 R3 — spots scope + start grid + notice.
    capacity_scope: {
      type: "string",
      enum: ["total", "per_day", "per_start"],
      description:
        "How spots are counted: total, per_day (every start that day shares the day's spots) or per_start (each start has its own spots).",
    },
    booking_spacing_minutes: {
      type: "integer",
      enum: [15, 30, 60, 120],
    },
    min_notice_minutes: {
      type: "integer",
      minimum: 0,
      maximum: 10080,
    },
    // issue #3281 R2 — sellable options (person | group | block).
    price_options: {
      type: "array",
      maxItems: 20,
      description:
        "The complete list of price options, replacing the stored list. Read them with get_experience first and send every option with all its fields. Keep each existing option's id; an option without an id is a new option, and a stored option left out is removed. Each: name, price_cents, price_basis (person|group|block); every option needs a non-blank name (experience_price_name_required); group needs group_max of 2 or more (no 50-person cap); block needs block_minutes in 15-minute steps from 15 to 1440 plus min_blocks/max_blocks. Non-person basis requires pricing_mode=whole. Once the experience has bookings, existing options may be renamed, hidden or have their spots changed, but not re-priced or removed (price_change_with_sales).",
      // Every option should carry name, price_cents and price_basis: the
      // server re-prices a partial option to 0/person. Not a schema
      // `required` (an approval bound before this rule could then never
      // replay): agent-chat returns experiencePriceOptionsIssue to the model,
      // and the executor refuses a partial option on a first attempt.
      items: {
        type: "object",
        properties: {
          id: {
            type: "string",
            format: "uuid",
            description:
              "The stored option's id from get_experience. Omit only for a new option.",
          },
          name: {
            type: "string",
            description:
              'Required and never blank: the price name guests see. There is no default "Standard".',
          },
          price_cents: { type: "integer", minimum: 0 },
          price_basis: {
            type: "string",
            enum: ["person", "group", "block"],
          },
          block_minutes: {
            type: "integer",
            minimum: 15,
            maximum: 1440,
            description:
              "Block length in minutes: a multiple of 15, from 15 up to a full day (1440).",
          },
          min_blocks: { type: "integer", minimum: 1 },
          max_blocks: { type: "integer", minimum: 1 },
          group_max: {
            type: "integer",
            minimum: 2,
            maximum: 32767,
            description:
              "Largest group this price covers (2 or more; no 50-person cap).",
          },
          capacity: { type: "integer", minimum: 1, nullable: true },
          is_hidden: { type: "boolean" },
        },
      },
    },
    timezone: { type: "string" },
    whenMode: { type: "string", enum: ["single", "multi_date", "recurring"] },
    when: { type: "object" },
    multiDates: { type: "array", items: { type: "object" } },
    recurrence_rules: { type: "object", nullable: true },
    cover: { type: "object" },
    edit_reason: { type: "string", minLength: 10, maxLength: 200 },
  },
  ["event_id", "expected_revision"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    // #3281 bundle 3: a partial option would be re-priced to 0 by the server.
    // A retry skips this: an earlier attempt may have committed, and the
    // receipt RPC replays it with the bound args unchanged.
    if (!context?.retry && experiencePriceOptionsIssue(args) !== null) {
      throw new ToolError(DOMAIN_REFUSED_CODE, EXPERIENCE_PRICE_OPTION_REFUSAL);
    }
    const patchKeys = Object.keys(args).filter((key) =>
      !["event_id", "expected_revision", "edit_reason"].includes(key)
    );
    if (patchKeys.length === 0) {
      throw new ToolError("INVALID_ARGS", "Nothing to update");
    }
    return await executeExperienceWrite(
      "update_experience",
      args,
      client,
      context,
    );
  },
);

const manageExperienceStops = writeTool(
  "manage_experience_stops",
  "Atomically replace the ordered experience stops and canonical intents using persisted media references only. One stop is a whole experience (1–5); an empty list clears stops on a draft only. For open-hours experiences, each stop may carry start_offset_minutes (minutes after the guest's booked start); clock start_time is for set-date experiences.",
  {
    event_id: UUID,
    expected_revision: { type: "string", format: "date-time" },
    stops: {
      type: "array",
      minItems: 0,
      maxItems: 5,
      description:
        "The complete ordered stop list, replacing the stored stops. Read them with get_experience first and send every stop with all its fields; a field left out may be cleared. stop_order is set from each stop's position.",
      // issue #3281 bundle 3 — the stop fields the Host wizard sends
      // (ExperienceCreatorWizard buildPayload stops[]), typed for Ari.
      // Every stop should say start_offset_minutes (null allowed): a draft
      // stop edit re-creates the stops, and a stop sent without it loses its
      // offset. agent-chat returns experienceStopsOffsetIssue to the model;
      // the executor refuses when a saved offset would be lost. (Nested
      // `required` treats null as missing, so it is not listed here.)
      items: {
        type: "object",
        properties: {
          stop_order: {
            type: "integer",
            minimum: 0,
            maximum: 4,
            description:
              "Set from the stop's position; any value sent is replaced.",
          },
          place_id: { type: "string" },
          place_name: { type: "string" },
          address: { type: "string" },
          city: { type: "string", nullable: true },
          region: { type: "string", nullable: true },
          country_code: { type: "string", nullable: true },
          lat: { type: "number", nullable: true },
          lng: { type: "number", nullable: true },
          coordinate_precision: {
            type: "string",
            enum: ["exact", "approximate"],
            nullable: true,
          },
          image_urls: {
            type: "array",
            maxItems: 5,
            items: { type: "string" },
            description: "Only image URLs this experience already has saved.",
          },
          start_time: {
            type: "string",
            nullable: true,
            description: "Clock time for set-date experiences (HH:MM).",
          },
          start_offset_minutes: {
            type: "integer",
            minimum: 0,
            maximum: 32767,
            nullable: true,
            description:
              "Minutes after the guest's booked start (open-hours experiences); null when the stop has none. Use this or start_time, not both.",
          },
          // issue #3281 3d — a stop sent without it keeps its stored value.
          address_visibility: {
            type: "string",
            enum: ["public", "after_booking", "host_sends"],
            description:
              "Who sees this stop's street: public = everyone; after_booking = guests who booked (default); host_sends = the host sends each booking a meeting point. Send back the value get_experience returned unless the owner changes it.",
          },
          price_cents: { type: "integer", minimum: 0 },
          ai_description: { type: "string", maxLength: 280 },
        },
      },
    },
    experience_intents: {
      type: "array",
      minItems: 1,
      maxItems: 4,
      items: {
        type: "string",
        enum: ["adventurous", "first-date", "romantic", "group-fun"],
      },
    },
    edit_reason: { type: "string", minLength: 10, maxLength: 200 },
  },
  ["event_id", "expected_revision", "stops", "experience_intents"],
  async (args, client, userId, context) => {
    const { eventId } = await requireEvent(args, client, userId);
    // #3281 bundle 3: a stop sent without start_offset_minutes loses its
    // saved offset (a draft re-creates its stops). Refuse only when the
    // experience has one to lose, so set-date stops and older proposals still
    // go through. Never rewrites `args`: #1972 binds the exact payload.
    // A retry of an approval already `executing` skips the check: an earlier
    // attempt may have committed (the receipt RPC replays its answer), and
    // refusing it would tell the owner "nothing was saved" for a saved edit.
    if (!context?.retry && experienceStopsOffsetIssue(args) !== null) {
      const { data: saved, error } = await client.from("experience_stops")
        .select("start_offset_minutes")
        .eq("event_id", eventId)
        .not("start_offset_minutes", "is", null)
        .limit(1);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if ((saved ?? []).length > 0) {
        throw new ToolError(
          DOMAIN_REFUSED_CODE,
          EXPERIENCE_STOP_OFFSET_REFUSAL,
        );
      }
    }
    return await executeExperienceWrite(
      "manage_experience_stops",
      args,
      client,
      context,
    );
  },
);

const unpublishExperience = writeTool(
  "unpublish_experience",
  "Take an eligible future unsold scheduled experience back to a private draft while preserving its editable graph.",
  {
    event_id: UUID,
    expected_revision: { type: "string", format: "date-time" },
  },
  ["event_id", "expected_revision"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeExperienceWrite(
      "unpublish_experience",
      args,
      client,
      context,
    );
  },
);

const deleteExperience = writeTool(
  "delete_experience",
  "Discard a draft experience only. The user must type its exact current title; scheduled/live experiences are never deleted by this action.",
  { event_id: UUID, confirm_title: STR },
  ["event_id", "confirm_title"],
  async (args, client, userId, context) => {
    const { eventId } = await requireEvent(args, client, userId);
    const { data: current, error } = await client.from("events").select(
      "title, status",
    ).eq("id", eventId).maybeSingle();
    if (error || !current) {
      throw new ToolError(
        "BRAND_ACCESS_DENIED",
        "That experience is unavailable",
      );
    }
    if (current.status !== "draft") {
      throw new ToolError(
        "EXPERIENCE_NOT_DISCARDABLE",
        "Only a draft can be discarded; unpublish or cancel this experience instead",
      );
    }
    if (args.confirm_title !== current.title) {
      throw new ToolError(
        "INVALID_ARGS",
        "Type the exact experience title to confirm discard",
      );
    }
    return await executeExperienceWrite(
      "delete_experience",
      args,
      client,
      context,
    );
  },
);

// ----------------------------------------------------------------------------
// D. Trips
//
// issue #1971 — every trip write commits through `ari_execute_trip_operation`,
// which is the same canonical command boundary Business web/iOS/Android call.
// No Ari executor may touch events / event_dates / trip_days / trip_inclusions /
// ticket_types / trip_pricing_tiers / trip_intake_schemas directly for these
// operations (I-PROPOSED-1971-TRIP-GRAPH-ONE-COMMAND).
// ----------------------------------------------------------------------------

const TRIP_REVISION = {
  type: "string",
  description:
    "The trip's current updated_at, exactly as the last read returned it. A stale value fails with trip_revision_conflict and writes nothing.",
};
const TRIP_LIVE_REASON = {
  type: "string",
  minLength: 10,
  maxLength: 200,
  description:
    "Audit reason. Required when the trip is scheduled or live; ignored on a draft.",
};

async function executeTripWrite(
  name: string,
  args: Record<string, unknown>,
  client: any,
  context: Parameters<AgentToolDefinition["executor"]>[3],
): Promise<unknown> {
  return await callRpc(client, "ari_execute_trip_operation", {
    p_operation_id: requireAgentOperationId(context),
    p_tool_name: name,
    p_args: args,
  });
}

/**
 * Shared executor body for the four trip graph-group tools. Each tool still
 * calls `writeTool("<literal name>", ...)` directly: the #1970 registry sync and
 * the #2000 ledger gate discover tool names by scanning for that literal, so a
 * factory that CONSTRUCTED the writeTool call would register a tool neither gate
 * can see. Sharing the executor, not the registration, keeps both true.
 */
function tripGraphGroupSchema(
  itemSchema: Record<string, unknown>,
): Record<string, unknown> {
  return {
    event_id: UUID,
    expected_updated_at: TRIP_REVISION,
    reason: TRIP_LIVE_REASON,
    items: { type: "array", items: itemSchema },
  };
}

const TRIP_GRAPH_REQUIRED = ["event_id", "expected_updated_at", "items"];

function tripGraphExecutor(
  name: string,
): AgentToolDefinition["executor"] {
  return async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    if (!Array.isArray(args.items)) {
      throw new ToolError("INVALID_ARGS", "items must be an array");
    }
    return await executeTripWrite(name, args, client, context);
  };
}

/**
 * Bind an update of a new trip's Standard placeholder BEFORE Ari persists the
 * approval card. This keeps the exact user-approved args and operation receipt
 * identical; no executor may rewrite a confirmed payload later.
 */
export async function bindTripStandardPlaceholderProposal(
  toolName: string,
  args: Record<string, unknown>,
  client: any,
): Promise<Record<string, unknown>> {
  if (toolName !== "manage_trip_tiers") return args;
  const items = args.items as unknown[];
  const requested = items.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    return record.deleted !== true && !isUuid(record.ticket_type_id) &&
        typeof record.tier_name === "string" &&
        record.tier_name.trim().toLocaleLowerCase() === "standard"
      ? [record]
      : [];
  });
  if (requested.length !== 1) return args;

  const { data, error } = await client.rpc(
    "ari_resolve_trip_standard_placeholder",
    {
      p_event_id: args.event_id,
    },
  );
  if (error) {
    throw new ToolError(
      "TRIP_READ_FAILED",
      "I couldn't verify the existing Standard package, so I stopped before changing it.",
    );
  }
  if (!isUuid(data)) return args;
  return {
    ...args,
    items: items.map((item) =>
      item === requested[0] ? { ...requested[0], ticket_type_id: data } : item
    ),
  };
}

// #3355 P8 — a place the owner picked on the Ari card (the Host address
// search), in the trip wizard's shape. Never typed or guessed.
const TRIP_PLACE = {
  type: "object",
  additionalProperties: false,
  required: ["label", "city", "lat", "lng"],
  properties: {
    label: { type: "string", minLength: 1, maxLength: 300 },
    city: { type: "string", minLength: 1, maxLength: 120 },
    country_code: { type: "string", pattern: "^[A-Z]{2}$" },
    lat: { type: "number", minimum: -90, maximum: 90 },
    lng: { type: "number", minimum: -180, maximum: 180 },
  },
};

const createTrip = writeTool(
  "create_trip",
  "Create an unpublished draft trip under an owned brand from the owner's own facts: title, time zone, and the first and last calendar day (YYYY-MM-DD). The days are stored exactly as the trip wizard stores them. Departure and destination are only places the owner picked from the address search. Do not invent dates, a time zone, price, packages, itinerary, coordinates or departure details; packages are added separately with manage_trip_tiers.",
  {
    brand_id: UUID,
    title: STR,
    description: { type: "string" },
    timezone: { type: "string", minLength: 1, maxLength: 100 },
    start_date: { type: "string", format: "date" },
    end_date: { type: "string", format: "date" },
    departure: TRIP_PLACE,
    destination: TRIP_PLACE,
    provenance: {
      type: "object",
      description:
        "Opaque origin marker (issue #1753 owns quote-to-draft mapping). Never invent one.",
    },
  },
  ["brand_id", "title", "timezone", "start_date", "end_date"],
  async (args, client, userId, context) => {
    requireBrand(args, client, userId);
    return await executeTripWrite("create_trip", args, client, context);
  },
);

const updateTrip = writeTool(
  "update_trip",
  "Edit an owned trip's title/description, or a draft trip's refund policy (the trip wizard's Policy presets). A draft edits in place; a scheduled or live trip routes through the audited live-edit authority and needs a 10-200 character reason.",
  {
    event_id: UUID,
    expected_updated_at: TRIP_REVISION,
    title: STR,
    description: { type: "string" },
    refund_policy: {
      type: "object",
      description:
        "Draft trips only: the canonical refund-policy object { kind, tiers: [{ days_before_start, refund_pct }] } the owner chose.",
    },
    reason: TRIP_LIVE_REASON,
  },
  ["event_id", "expected_updated_at"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    const policy = args.refund_policy;
    const hasPolicy = !!policy && typeof policy === "object" &&
      !Array.isArray(policy);
    if (
      !isString(args.title) && typeof args.description !== "string" &&
      !hasPolicy
    ) {
      throw new ToolError("INVALID_ARGS", "Nothing to update");
    }
    return await executeTripWrite("update_trip", args, client, context);
  },
);

const manageTripDays = writeTool(
  "manage_trip_days",
  "Replace the trip's ordered itinerary in one atomic write. Send the COMPLETE list you want to end up with — omitted days are removed. Never invent media URLs.",
  tripGraphGroupSchema({
    type: "object",
    additionalProperties: false,
    properties: {
      ordinal: { type: "integer", minimum: 1 },
      title: STR,
      narrative: { type: "string" },
      date: { type: "string" },
      media: { type: "array", items: { type: "object" } },
    },
    required: ["ordinal", "title"],
  }),
  TRIP_GRAPH_REQUIRED,
  tripGraphExecutor("manage_trip_days"),
);

const manageTripInclusions = writeTool(
  "manage_trip_inclusions",
  "Replace the trip's what's-included and what's-not lists in one atomic write. Send the COMPLETE list you want to end up with.",
  tripGraphGroupSchema({
    type: "object",
    additionalProperties: false,
    properties: {
      kind: { type: "string", enum: ["included", "excluded"] },
      item: STR,
      ordinal: { type: "integer", minimum: 0 },
    },
    required: ["kind", "item", "ordinal"],
  }),
  TRIP_GRAPH_REQUIRED,
  tripGraphExecutor("manage_trip_inclusions"),
);

const manageTripTiers = writeTool(
  "manage_trip_tiers",
  "Create, update or remove trip packages, including deposit and instalment metadata. On a new trip, updating its sole untouched free Standard placeholder replaces that placeholder instead of adding a duplicate. Money-bearing: always show the currency and the before/after amounts in the proposal. A package that has sold cannot be removed.",
  tripGraphGroupSchema({
    type: "object",
    additionalProperties: false,
    properties: {
      ticket_type_id: { type: "string", format: "uuid" },
      tier_name: STR,
      price_cents: { type: "integer", minimum: 0 },
      capacity: { type: "integer", minimum: 1 },
      display_order: { type: "integer", minimum: 0 },
      deleted: { type: "boolean" },
      tier_metadata: { type: "object" },
    },
    required: [],
  }),
  TRIP_GRAPH_REQUIRED,
  tripGraphExecutor("manage_trip_tiers"),
);

const manageTripTravelerIntake = writeTool(
  "manage_trip_traveler_intake",
  "Replace the traveller-question schema for a trip package. Name the package and which required questions were added or removed; never read or repeat a traveller's answers.",
  tripGraphGroupSchema({
    type: "object",
    additionalProperties: false,
    properties: {
      ticket_type_id: { type: "string", format: "uuid" },
      schema: { type: "object" },
    },
    required: ["ticket_type_id"],
  }),
  TRIP_GRAPH_REQUIRED,
  tripGraphExecutor("manage_trip_traveler_intake"),
);

const publishTrip = writeTool(
  "publish_trip",
  "Publish a draft trip. The server loads the complete stored graph and publishes that — you cannot supply or reconstruct the payload.",
  { event_id: UUID, expected_updated_at: TRIP_REVISION },
  ["event_id", "expected_updated_at"],
  async (args, client, userId, context) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    const { data: paid } = await client.from("ticket_types").select("id").eq(
      "event_id",
      eventId,
    ).gt("price_cents", 0).limit(1);
    if (paid && paid.length > 0) await assertCanCollect(client, brandId);
    return await executeTripWrite("publish_trip", args, client, context);
  },
);

const deleteTrip = writeTool(
  "delete_trip",
  "Soft-delete an owned trip. Refused while ANY order is outstanding on any payment rail — card, door, or manual. The confirmation performs the authoritative transactional recheck.",
  { event_id: UUID, expected_updated_at: TRIP_REVISION },
  ["event_id", "expected_updated_at"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeTripWrite("delete_trip", args, client, context);
  },
);

const getTripOrderMoney = writeTool(
  "get_trip_order_money",
  "Read a trip's aggregate order and instalment totals (finance-manager+). Counts, gross, refunded and per-package sold only — never a buyer's name, email, phone, address or payment instrument.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId) => {
    const { eventId } = await requireEvent(args, client, userId);
    return await callRpc(client, "biz_get_trip_order_money_snapshot", {
      p_event_id: eventId,
    });
  },
);

// ----------------------------------------------------------------------------
// E. RSVP
//
// issue #1977 — RSVP writes commit through `ari_execute_rsvp_operation`, the
// same canonical graph/guest/contribution boundary Business uses. No Ari
// executor may shallow-insert `events` or call `refund-order` for chip-ins.
// ----------------------------------------------------------------------------

// #4572 item 6 — the one canonical event type list (no local copy; the
// ORCH-1292 parity gate enforces it).
const RSVP_PARTY_TYPES: string[] = [...PARTY_TYPE_SLUGS];

function compactRsvpPayload(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const copy = (target: string, source = target): void => {
    if (args[source] !== undefined) payload[target] = args[source];
  };
  copy("title");
  copy("description");
  copy("timezone");
  copy("city");
  copy("partyTypes", "party_types");
  copy("vibeTags", "vibe_tags");
  copy("musicGenres", "music_genres");
  copy("requestedVisibility", "requested_visibility");
  copy("rsvpCapacity", "capacity");
  copy("rsvpAllowPlusOnes", "allow_plus_ones");
  copy("rsvpPlusOnesMax", "plus_ones_max");
  copy("rsvpWaitlistEnabled", "waitlist_enabled");
  copy("rsvpApprovalMode", "approval_mode");
  copy("rsvpDiscoverable", "discoverable");
  copy("privateGuestList", "private_guest_list");
  copy("hideRemainingCount", "hide_remaining_count");
  copy("hideAddressUntilTicket", "hide_address_until_rsvp");
  copy("rsvpContributionEnabled", "contribution_enabled");
  copy("rsvpContributionSuggestedCents", "suggested_cents");
  copy("rsvpContributionMinCents", "minimum_cents");
  if (
    args.date !== undefined || args.doors_open !== undefined ||
    args.ends_at !== undefined
  ) {
    payload.when = {
      ...(args.date !== undefined ? { date: args.date } : {}),
      ...(args.doors_open !== undefined ? { doorsOpen: args.doors_open } : {}),
      ...(args.ends_at !== undefined ? { endsAt: args.ends_at } : {}),
      ...(args.timezone !== undefined ? { timezone: args.timezone } : {}),
    };
  }
  if (args.format !== undefined) {
    payload.format = args.format;
    payload.is_online = args.format === "online" || args.format === "hybrid";
  }
  copy("location_text");
  copy("online_url");
  return payload;
}

const RSVP_WRITE_PROPERTIES = {
  title: { type: "string", minLength: 1, maxLength: 180 },
  description: { type: "string", maxLength: 5000 },
  timezone: { type: "string", minLength: 1, maxLength: 100 },
  format: { type: "string", enum: ["in_person", "online", "hybrid"] },
  date: { type: "string", minLength: 10, maxLength: 10 },
  doors_open: { type: "string", minLength: 5, maxLength: 5 },
  ends_at: { type: "string", minLength: 5, maxLength: 5 },
  location_text: { type: "string", maxLength: 500 },
  online_url: { type: "string", maxLength: 2000 },
  city: { type: "string", maxLength: 120 },
  party_types: {
    type: "array",
    maxItems: 15,
    items: { type: "string", enum: RSVP_PARTY_TYPES },
  },
  vibe_tags: { type: "array", maxItems: 16, items: { type: "string" } },
  music_genres: { type: "array", maxItems: 18, items: { type: "string" } },
  requested_visibility: {
    type: "string",
    enum: ["public", "unlisted", "private"],
  },
  capacity: { type: "integer", minimum: 1, maximum: 100000 },
  allow_plus_ones: { type: "boolean" },
  plus_ones_max: { type: "integer", minimum: 0, maximum: 20 },
  waitlist_enabled: { type: "boolean" },
  approval_mode: { type: "string", enum: ["auto", "manual"] },
  discoverable: { type: "boolean" },
  private_guest_list: { type: "boolean" },
  hide_remaining_count: { type: "boolean" },
  hide_address_until_rsvp: { type: "boolean" },
  contribution_enabled: { type: "boolean" },
  suggested_cents: { type: "integer", minimum: 1 },
  minimum_cents: { type: "integer", minimum: 1 },
} as const;

async function executeRsvpWrite(
  name: string,
  args: Record<string, unknown>,
  client: any,
  context: Parameters<AgentToolDefinition["executor"]>[3],
): Promise<unknown> {
  return await callRpc(client, "ari_execute_rsvp_operation", {
    p_operation_id: requireAgentOperationId(context),
    p_tool_name: name,
    p_args: args,
  });
}

const createRsvp = writeTool(
  "create_rsvp",
  "Create one private canonical RSVP draft. Dates, tickets, and public visibility are never created before publish.",
  { brand_id: UUID, ...RSVP_WRITE_PROPERTIES },
  ["brand_id", "title", "timezone", "format"],
  async (args, client, userId, context) => {
    await requireBrand(args, client, userId);
    // #4764 F2 (S5): no choice made means "Only people with the link".
    return await executeRsvpWrite(
      "create_rsvp",
      withRsvpCreateDefaults(args),
      client,
      context,
    );
  },
);

const updateRsvp = writeTool(
  "update_rsvp",
  "Update the same canonical RSVP draft or live RSVP. A live edit requires a 10–200 character reason.",
  {
    event_id: UUID,
    ...RSVP_WRITE_PROPERTIES,
    reason: { type: "string", minLength: 10, maxLength: 200 },
  },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    const payload = compactRsvpPayload(args);
    if (Object.keys(payload).length === 0) {
      throw new ToolError("INVALID_ARGS", "Nothing to update");
    }
    return await executeRsvpWrite("update_rsvp", args, client, context);
  },
);

const publishRsvp = writeTool(
  "publish_rsvp",
  "Publish the fresh stored canonical RSVP draft through business_publish_rsvp_draft. Never creates tickets.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeRsvpWrite("publish_rsvp", args, client, context);
  },
);

const updateRsvpContributionSettings = writeTool(
  "update_rsvp_contribution_settings",
  "Update chip-in settings through the same RSVP draft/live owner. Values are minor units in the event currency.",
  {
    event_id: UUID,
    contribution_enabled: { type: "boolean" },
    suggested_cents: { type: "integer", minimum: 1 },
    minimum_cents: { type: "integer", minimum: 1 },
    reason: { type: "string", minLength: 10, maxLength: 200 },
  },
  ["event_id", "contribution_enabled"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    return await executeRsvpWrite(
      "update_rsvp_contribution_settings",
      args,
      client,
      context,
    );
  },
);

const setRsvpGuestStatus = writeTool(
  "set_rsvp_guest_status",
  "Approve or deny exactly selected RSVP roster keys, or explicitly act on all pending guests.",
  {
    event_id: UUID,
    decision: { type: "string", enum: ["approve", "deny"] },
    scope: { type: "string", enum: ["selected", "all_pending"] },
    roster_keys: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: { type: "string", minLength: 6, maxLength: 50 },
    },
    roster_watermark: { type: "integer", minimum: 0 },
  },
  ["event_id", "decision", "scope"],
  async (args, client, userId, context) => {
    await requireEvent(args, client, userId);
    if (
      args.scope === "selected" &&
      (!Array.isArray(args.roster_keys) || args.roster_keys.length === 0)
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "roster_keys are required for selected scope",
      );
    }
    if (args.scope === "all_pending" && args.roster_keys !== undefined) {
      throw new ToolError(
        "INVALID_ARGS",
        "roster_keys must be omitted for all_pending scope",
      );
    }
    return await executeRsvpWrite(
      "set_rsvp_guest_status",
      args,
      client,
      context,
    );
  },
);

const refundRsvpContribution = writeTool(
  "refund_rsvp_contribution",
  "Refund an RSVP chip-in through the contribution source-refund path. The server derives exact refundable cents.",
  {
    event_id: UUID,
    contribution_id: UUID,
    mode: { type: "string", enum: ["discretionary", "cancellation"] },
    reason: { type: "string", minLength: 3, maxLength: 200 },
  },
  ["event_id", "contribution_id", "mode", "reason"],
  async (args, client, userId, context) => {
    const { eventId } = await requireEvent(args, client, userId);
    if (!isUuid(args.contribution_id)) {
      throw new ToolError("INVALID_ARGS", "contribution_id must be a uuid");
    }
    return await invokeFn(
      client,
      "rsvp-contribution-refund",
      {
        eventId,
        contributionId: args.contribution_id,
        mode: args.mode,
        reason: args.reason,
        operationId: requireAgentOperationId(context),
        operationArgs: args,
      },
      { "Idempotency-Key": requireAgentOperationId(context) },
    );
  },
  "REFUND",
);

// ----------------------------------------------------------------------------
// F. Stays / venue reservations
// ----------------------------------------------------------------------------

// #1975 — Stay/venue tools are STRICT adapters over the exact canonical
// Edge/RPC envelopes used by Business web/iOS/Android. No invented action,
// header, or RPC signature. Caller JWT only; the database re-authorizes the
// exact resource, role/capability, optimistic version, and idempotency.

// #2592 B4 — ONE strict E.164 shape for every Ari reservation guest contact.
// This is the EXACT pattern the owning authorities already enforce: `STRICT_E164`
// in `supabase/functions/stay-reservations/index.ts`, and the SQL
// `reservation_phone_must_be_e164` guard on `biz_reservation_create`
// (`20270325001857_issue_1857_phone_country_authority.sql`).
//
// `normalizeE164()` from `_shared/e164Country.ts` is deliberately NOT reused as
// the validator: it NORMALISES and accepts 2-digit national numbers (`+2000`),
// which both owners reject. Reusing it would make this tool accept payloads the
// owning Edge and RPC refuse, which is the same class of contract lie #2592 is
// repairing.
const STRICT_E164_RE = /^\+[1-9][0-9]{7,14}$/;
const E164_PATTERN = "^\\+[1-9][0-9]{7,14}$";

const STAY_GUEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: {
    name: STR,
    email: { type: "string" },
    phone: {
      type: "string",
      pattern: E164_PATTERN,
      description: "Strict E.164, e.g. +14155550123.",
    },
    phone_country_iso: { type: "string", minLength: 2, maxLength: 2 },
  },
};

/** Canonical stay-reservations guest object (camelCase, edge-validated shape). */
function buildStayGuest(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ToolError("INVALID_ARGS", "guest is required");
  }
  const guest = raw as Record<string, unknown>;
  if (!isString(guest.name)) {
    throw new ToolError("INVALID_ARGS", "guest.name is required");
  }
  const out: Record<string, unknown> = { name: guest.name.trim() };
  const hasEmail = isString(guest.email);
  const hasPhone = isString(guest.phone);
  if (hasEmail) out.email = (guest.email as string).trim();
  if (hasPhone) {
    // #2592 B4 — the refusal below CLAIMS E.164; nothing used to check it, so a
    // free-text phone reached `stay-reservations`, which rejects it there.
    const phone = (guest.phone as string).trim();
    if (!STRICT_E164_RE.test(phone)) {
      throw new ToolError(
        "INVALID_ARGS",
        "guest.phone must be E.164 (e.g. +14155550123)",
      );
    }
    out.phone = phone;
  }
  if (isString(guest.phone_country_iso)) {
    if (!hasPhone) {
      throw new ToolError(
        "INVALID_ARGS",
        "guest.phone_country_iso requires guest.phone",
      );
    }
    out.phoneCountryIso = (guest.phone_country_iso as string).toUpperCase();
  }
  if (!hasEmail && !hasPhone) {
    throw new ToolError(
      "INVALID_ARGS",
      "guest needs at least an email or an E.164 phone",
    );
  }
  return out;
}

const quoteStay = writeTool(
  "quote_stay",
  "Quote a Stay reservation cart via stay-reservations (canonical quote envelope; ephemeral snapshot that creates no reservation, hold, or payment).",
  {
    brand_id: UUID,
    venue_id: UUID,
    // Canonical room/place discriminated-union cart. The Edge + owning SQL
    // validate each line's exact allocation, dates, and inventory.
    lines: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: { type: "object" },
    },
  },
  ["brand_id", "venue_id", "lines"],
  async (args, client, userId) => {
    await assertAgentReadBrand(client, userId, args.brand_id);
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    if (
      !Array.isArray(args.lines) || args.lines.length < 1 ||
      args.lines.length > 50
    ) {
      throw new ToolError("INVALID_ARGS", "lines must contain 1-50 cart lines");
    }
    return await invokeFn(client, "stay-reservations", {
      action: "quote",
      payload: {
        venueId: args.venue_id,
        lines: args.lines,
        // A quote is ephemeral; a fresh server-derived key is safe and never
        // creates a reservation group, hold, or payment.
        idempotencyKey: newIdempotencyKey(),
      },
    });
  },
);

const createStayReservation = writeTool(
  "create_stay_reservation",
  "Create a Stay reservation group from an accepted quote via stay-reservations create_group. Money: it holds priced inventory and creates a request obligation (it does not itself charge a payment method).",
  {
    brand_id: UUID,
    quote_id: UUID,
    expected_version: { type: "integer", minimum: 1 },
    guest: STAY_GUEST_SCHEMA,
    attribution_click_id: { type: "string" },
  },
  ["brand_id", "quote_id", "expected_version", "guest"],
  async (args, client, _userId, context) => {
    const operationId = requireAgentOperationId(context);
    if (!isUuid(args.quote_id)) {
      throw new ToolError("INVALID_ARGS", "quote_id must be a uuid");
    }
    if (
      !Number.isInteger(args.expected_version) ||
      Number(args.expected_version) < 1
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "expected_version must be the accepted quote version",
      );
    }
    const payload: Record<string, unknown> = {
      quoteId: args.quote_id,
      // Stable operation-derived idempotency: same confirmed proposal + retry
      // returns the same group; it never creates a second reservation.
      idempotencyKey: operationId,
      guest: buildStayGuest(args.guest),
    };
    if (isString(args.attribution_click_id)) {
      payload.attributionClickId = (args.attribution_click_id as string).trim();
    }
    return await invokeFn(
      client,
      "stay-reservations",
      {
        action: "create_group",
        payload,
        expectedVersion: args.expected_version,
      },
      { "Idempotency-Key": operationId },
    );
  },
);

const transitionStay = writeTool(
  "transition_stay",
  "Approve, decline, or cancel a Stay reservation request via stay-reservations. Approve/decline use the canonical staff actions with the current group version; cancel executes only a server preview from cancel_preview (never re-derives money client-side).",
  {
    operation: {
      type: "string",
      enum: ["approve_request", "decline_request", "cancel"],
    },
    group_id: UUID,
    expected_version: {
      type: "integer",
      minimum: 1,
      description:
        "Current group version. REQUIRED for approve_request and decline_request; MUST be omitted for cancel.",
    },
    // Cancellation must reference an existing canonical cancel_preview result.
    preview_id: {
      ...UUID,
      description:
        "cancel_preview id. REQUIRED for cancel; MUST be omitted otherwise.",
    },
    preview_hash: {
      type: "string",
      minLength: 64,
      maxLength: 64,
      description:
        "cancel_preview hash. REQUIRED for cancel; MUST be omitted otherwise.",
    },
    reason: {
      type: "string",
      minLength: 3,
      maxLength: 500,
      description:
        "Cancellation reason. REQUIRED for cancel; MUST be omitted otherwise.",
    },
  },
  ["operation", "group_id"],
  async (args, client, _userId, context) => {
    const operationId = requireAgentOperationId(context);
    if (!isUuid(args.group_id)) {
      throw new ToolError("INVALID_ARGS", "group_id must be a uuid");
    }
    // #2592 B3 — `operation` discriminates a union whose per-branch
    // requirements the provider typed schema cannot express: only the keywords
    // in `PROVIDER_SCHEMA_FIELDS` (`_shared/agentGemini.ts`) reach the model,
    // and `oneOf`, `allOf`, and `if`/`then` are not among them — emitting one
    // would fail EVERY Ari turn closed with MODEL_SCHEMA_INVALID. The union is
    // therefore refused HERE, deterministically, before any dispatch:
    //   1. the discriminator itself is validated — without this, an unknown
    //      operation fell through to the `cancel` branch and could execute a
    //      cancellation the caller never named;
    //   2. each branch rejects the OTHER branch's fields, so a versioned
    //      approve cannot smuggle a preview binding and vice versa.
    if (
      args.operation !== "approve_request" &&
      args.operation !== "decline_request" &&
      args.operation !== "cancel"
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "operation must be approve_request, decline_request, or cancel",
      );
    }
    if (
      args.operation === "approve_request" ||
      args.operation === "decline_request"
    ) {
      if (
        !Number.isInteger(args.expected_version) ||
        Number(args.expected_version) < 1
      ) {
        throw new ToolError(
          "INVALID_ARGS",
          "expected_version (current group version) is required",
        );
      }
      if (
        args.preview_id !== undefined || args.preview_hash !== undefined ||
        args.reason !== undefined
      ) {
        throw new ToolError(
          "INVALID_ARGS",
          "preview_id, preview_hash, and reason belong to cancel only",
        );
      }
      return await invokeFn(
        client,
        "stay-reservations",
        {
          action: args.operation,
          payload: { groupId: args.group_id, idempotencyKey: operationId },
          expectedVersion: args.expected_version,
        },
        { "Idempotency-Key": operationId },
      );
    }
    // cancel — a two-stage contract: the proposal owner runs cancel_preview and
    // binds previewId/previewHash; only the confirmed, same-hash preview may
    // execute the canonical cancel. A direct cancel(groupId) path does not exist.
    if (args.expected_version !== undefined) {
      throw new ToolError(
        "INVALID_ARGS",
        "cancel is bound to a preview, not a version — omit expected_version",
      );
    }
    if (
      !isUuid(args.preview_id) ||
      typeof args.preview_hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(args.preview_hash)
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "cancellation requires preview_id and preview_hash from cancel_preview",
      );
    }
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    if (reason.length < 3) {
      throw new ToolError("INVALID_ARGS", "a cancellation reason is required");
    }
    return await invokeFn(
      client,
      "stay-reservations",
      {
        action: "cancel",
        payload: {
          previewId: args.preview_id,
          previewHash: args.preview_hash,
          idempotencyKey: operationId,
          reason,
        },
      },
      { "Idempotency-Key": operationId },
    );
  },
);

const VENUE_RESERVATION_SOURCES = [
  "mingla",
  "phone",
  "walk_in",
  "website",
  "instagram",
];

const createVenueReservation = writeTool(
  "create_venue_reservation",
  "Create a FREE manual operator venue reservation via biz_reservation_create (created_via='operator', no charge). Ask for the guest's mobile before booking; it is required. Requires effective rank event_manager or higher.",
  {
    brand_id: UUID,
    venue_id: UUID,
    reserved_for: { type: "string", format: "date-time" },
    party_size: { type: "integer", minimum: 1, maximum: 100 },
    source: { type: "string", enum: VENUE_RESERVATION_SOURCES },
    guest_name: { type: "string" },
    guest_phone_e164: {
      type: "string",
      pattern: E164_PATTERN,
      description: "Guest's mobile (required, E.164), e.g. +14155550123.",
    },
    guest_email: { type: "string" },
    table_id: UUID,
    occasion: { type: "string" },
    guest_notes: { type: "string" },
    tags: { type: "array", items: STR },
    // A manual booking starts in a non-terminal, sensible state only.
    status: { type: "string", enum: ["requested", "confirmed", "seated"] },
  },
  ["brand_id", "venue_id", "reserved_for", "party_size", "guest_phone_e164"],
  async (args, client, userId, context) => {
    requireAgentOperationId(context);
    requireBrand(args, client, userId);
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    if (
      typeof args.reserved_for !== "string" ||
      Number.isNaN(Date.parse(args.reserved_for))
    ) {
      throw new ToolError("INVALID_ARGS", "reserved_for must be a date-time");
    }
    if (
      !Number.isInteger(args.party_size) ||
      Number(args.party_size) < 1 || Number(args.party_size) > 100
    ) {
      throw new ToolError("INVALID_ARGS", "party_size must be 1-100");
    }
    if (
      !isString(args.guest_phone_e164) || args.guest_phone_e164.trim() === ""
    ) {
      throw new ToolError("INVALID_ARGS", "guest_phone_e164 is required");
    }
    if (!STRICT_E164_RE.test((args.guest_phone_e164 as string).trim())) {
      throw new ToolError(
        "INVALID_ARGS",
        "guest_phone_e164 must be E.164 (e.g. +14155550123)",
      );
    }
    // #2592 B1 — the canonical RPC is VENUE-keyed. Its first parameter is
    // `p_venue_id` (see `biz_reservation_create` in
    // `20261130000002_orch_1255_ops_rekey.sql`, re-stated identically in
    // `20270325001857_issue_1857_phone_country_authority.sql`), and it derives
    // the brand from `venue_listings`. There is no `p_brand_id` parameter at
    // all, so the previous call could never resolve: PostgREST matches an RPC
    // by its named-argument set, and this tool required a `venue_id` it then
    // dropped on the floor. Bind the venue explicitly, and bind it to the
    // brand this proposal was authorised against so the brand on the
    // confirmation card is the brand the reservation is written to. The read
    // is on the caller's own JWT-scoped client (I-ARI-USER-JWT-ONLY); the RPC
    // still re-gates manager+ on the derived brand.
    const { data: venueRow, error: venueError } = await client
      .from("venue_listings")
      .select("id, brand_id")
      .eq("id", args.venue_id)
      .maybeSingle();
    if (venueError) throw new ToolError("READ_FAILED", venueError.message);
    if (
      !venueRow ||
      (venueRow as Record<string, unknown>).brand_id !== args.brand_id
    ) {
      throw new ToolError(
        "BRAND_ACCESS_DENIED",
        "That brand or resource is unavailable",
      );
    }
    return await callRpc(client, "biz_reservation_create", {
      p_venue_id: args.venue_id,
      p_reserved_for: args.reserved_for,
      p_party_size: args.party_size,
      p_source: isString(args.source) ? args.source : "phone",
      p_guest_name: isString(args.guest_name) ? args.guest_name : null,
      p_guest_phone_e164: isString(args.guest_phone_e164)
        ? (args.guest_phone_e164 as string).trim()
        : null,
      p_guest_email: isString(args.guest_email) ? args.guest_email : null,
      p_table_id: isUuid(args.table_id) ? args.table_id : null,
      p_occasion: isString(args.occasion) ? args.occasion : null,
      p_guest_notes: isString(args.guest_notes) ? args.guest_notes : null,
      // #2592 B5 — the schema says `items: STR`, but nothing enforced element
      // type at runtime, so a non-string element reached a `text[]` parameter.
      // Coerce to exactly what STR declares: trimmed, 1..500-character strings.
      p_tags: Array.isArray(args.tags)
        ? (args.tags as unknown[])
          .filter((tag): tag is string => typeof tag === "string")
          .map((tag) => tag.trim())
          .filter((tag) => tag.length >= 1 && tag.length <= 500)
        : [],
      p_status: isString(args.status) ? args.status : "confirmed",
    });
  },
);

const VENUE_RESERVATION_STATES = [
  "requested",
  "confirmed",
  "seated",
  "completed",
  "no_show",
  "cancelled_by_guest",
  "cancelled_by_venue",
  "waitlisted",
];

const transitionVenueReservation = writeTool(
  "transition_venue_reservation",
  "Transition a venue reservation via the versioned issue_1975_reservation_transition. Only legal next states execute; no_show records policy only and captures no money. Requires the observed reservation version.",
  {
    reservation_id: UUID,
    to_status: { type: "string", enum: VENUE_RESERVATION_STATES },
    expected_version: { type: "integer", minimum: 1 },
    table_id: UUID,
    reason: { type: "string", maxLength: 500 },
  },
  ["reservation_id", "to_status", "expected_version"],
  async (args, client, _userId, context) => {
    requireAgentOperationId(context);
    if (!isUuid(args.reservation_id)) {
      throw new ToolError("INVALID_ARGS", "reservation_id must be a uuid");
    }
    if (
      !Number.isInteger(args.expected_version) ||
      Number(args.expected_version) < 1
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "expected_version (current reservation version) is required",
      );
    }
    try {
      return await callRpc(client, "issue_1975_reservation_transition", {
        p_reservation_id: args.reservation_id,
        p_to_status: args.to_status,
        p_expected_version: args.expected_version,
        p_table_id: isUuid(args.table_id) ? args.table_id : null,
        p_reason: isString(args.reason) ? args.reason : null,
      });
    } catch (error) {
      // #2592 A2 — a stale `expected_version` is a DETERMINISTIC caller
      // mistake, and it must never be re-sent unchanged.
      //
      // Every other optimistic-concurrency site in this repo raises the same
      // SQLSTATE '40001' and lets its OWNING Edge function translate the stable
      // message literal into HTTP 409 (`manage-stay-inventory`,
      // `stay-reservations`, `manage-brand-discovery-currency` all do exactly
      // this). `issue_1975_reservation_transition` is the one such site Ari
      // calls straight through `callRpc`, with no owning Edge in front of it —
      // so the conflict arrived as the generic `RPC_FAILED`, which
      // `toolErrorHttpStatus` maps to 500. A 500 is the one classification the
      // Ari envelope contract treats as `safe_to_retry: true`, and it tells
      // both the model and the operator "server fault, try again" about a
      // request that will fail identically forever.
      //
      // The translation happens here instead, in the same shape and with the
      // same 409 semantics as the Edge-owned siblings, and the message carries
      // the ACTUAL current version so the next attempt is a fresh read rather
      // than the same stale number.
      const message = error instanceof ToolError
        ? error.message
        : String((error as { message?: unknown })?.message ?? error);
      if (message.includes("reservation_version_conflict")) {
        const actual = message.match(/actual_(\d+)/)?.[1];
        throw new ToolError(
          "VERSION_CONFLICT",
          actual === undefined
            ? "This reservation changed since you looked. Read it again and retry with its current version."
            : `This reservation changed since you looked — it is now at version ${actual}. Read it again and retry with that version, not ${args.expected_version}.`,
        );
      }
      throw error;
    }
  },
);

// #1975 — Stay authoring family. Reads (`get`) may run inline; every mutation
// is a confirmed proposal carrying the exact current version. The manage-stay-
// inventory Edge + owning SQL enforce the canonical read/inventory/finance
// capability split (issue_1387_has_brand_capability); we never widen authority.

const manageStayInventory = writeTool(
  "manage_stay_inventory",
  "Manage Stay settings/offerings/units/availability via manage-stay-inventory. 'get' reads inline; every other action is a confirmed mutation carrying the exact current version.",
  {
    brand_id: UUID,
    venue_id: UUID,
    action: {
      type: "string",
      enum: [
        "get",
        "save_settings",
        "create_offering",
        "update_offering",
        "replace_units",
        "change_status",
        "upsert_room_nights",
        "upsert_place_schedule",
        "materialize_place_windows",
        "upsert_place_windows",
        "bulk_create",
        "resolve_currency_reconciliation",
      ],
    },
    payload: {
      type: "object",
      description:
        "create_offering: a typed Stay offering (CreateStayOfferingInput) — kind room|place, name, inventoryBasis, maxGuests, quantity, room maxAdults/maxChildren or place placePricingBasis, optional price { amountMinor, currencyCode } and policy { cancellationPolicy }. Unknown fields are refused.",
    },
    expected_version: {
      type: "integer",
      minimum: 1,
      description:
        "Current Stay version. REQUIRED for every action except 'get', and except the first 'save_settings' of a Stay that has no settings yet.",
    },
  },
  ["brand_id", "venue_id", "action"],
  async (args, client, userId, context) => {
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    if (args.action === "get") {
      await assertAgentReadBrand(client, userId, args.brand_id);
      return await invokeFn(client, "manage-stay-inventory", {
        action: "get",
        venueId: args.venue_id,
        payload: (args.payload as Record<string, unknown>) ?? {},
      });
    }
    requireAgentOperationId(context);
    // #2592 B2 — this tool's own description states that every non-`get`
    // action is a versioned mutation, but `expected_version` sat outside the
    // schema's `required` list and was only forwarded when present, so a
    // confirmed mutation could dispatch with no `expectedVersion` at all and
    // lose optimistic concurrency entirely.
    //
    // It cannot move into the flat `required` list without also making it
    // mandatory for `get`, and the conditional forms that would express it
    // (`oneOf`, `allOf`, `if`/`then`) are not in `PROVIDER_SCHEMA_FIELDS`
    // (`_shared/agentGemini.ts`) — emitting one fails EVERY Ari turn closed
    // with MODEL_SCHEMA_INVALID. So the conditional requirement is enforced
    // here, deterministically, and `expectedVersion` is now ALWAYS forwarded
    // for a mutation rather than conditionally.
    //
    // #3355 P9: the one exception is the FIRST save_settings of a Stay with no
    // settings yet — biz_save_stay_settings_v2 itself requires no version
    // then (and refuses a missing one once settings exist), so Ari could
    // never save a new Stay's settings before.
    const firstSettingsSave = args.action === "save_settings" &&
      args.expected_version === undefined;
    if (
      !firstSettingsSave &&
      (!Number.isInteger(args.expected_version) ||
        Number(args.expected_version) < 1)
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "expected_version (current Stay version) is required for every action except get",
      );
    }
    // #3355 P9 (audit D-22): a create carries a typed Stay offering; an
    // untyped payload never reaches the Stay owner.
    if (args.action === "create_offering") {
      const problem = stayOfferingPayloadProblem(args.payload);
      if (problem) throw new ToolError("INVALID_ARGS", problem);
    }
    return await invokeFn(client, "manage-stay-inventory", {
      action: args.action,
      venueId: args.venue_id,
      payload: (args.payload as Record<string, unknown>) ?? {},
      expectedVersion: firstSettingsSave ? null : args.expected_version,
    });
  },
);

const publishStay = writeTool(
  "publish_stay",
  "Publish a Stay and its ready draft offerings via manage-stay-inventory publish_stay. Requires the current settings version; all readiness/verification/bank/currency gates are enforced by the owner (no force publish).",
  {
    brand_id: UUID,
    venue_id: UUID,
    expected_version: { type: "integer", minimum: 1 },
  },
  ["brand_id", "venue_id", "expected_version"],
  async (args, client, _userId, context) => {
    requireAgentOperationId(context);
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    if (
      !Number.isInteger(args.expected_version) ||
      Number(args.expected_version) < 1
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "expected_version (current settings version) is required",
      );
    }
    return await invokeFn(client, "manage-stay-inventory", {
      action: "publish_stay",
      venueId: args.venue_id,
      expectedVersion: args.expected_version,
    });
  },
);

const manageStayPolicyPriceMedia = writeTool(
  "manage_stay_policy_price_media",
  "Set a Stay offering's policy/price/fees or manage its media via manage-stay-inventory. Policy/price/fees are money changes; media actions accept only pre-authorized uploaded objects (never an invented URL or storage key). Requires the exact offering version.",
  {
    brand_id: UUID,
    venue_id: UUID,
    action: {
      type: "string",
      enum: [
        "set_policy",
        "set_price",
        "replace_fees",
        "attach_media",
        "reorder_media",
        "remove_media",
      ],
    },
    payload: { type: "object" },
    expected_version: { type: "integer", minimum: 1 },
  },
  ["brand_id", "venue_id", "action", "payload", "expected_version"],
  async (args, client, _userId, context) => {
    requireAgentOperationId(context);
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    if (
      !Number.isInteger(args.expected_version) ||
      Number(args.expected_version) < 1
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "expected_version (current offering version) is required",
      );
    }
    return await invokeFn(client, "manage-stay-inventory", {
      action: args.action,
      venueId: args.venue_id,
      payload: (args.payload as Record<string, unknown>) ?? {},
      expectedVersion: args.expected_version,
    });
  },
);

// ----------------------------------------------------------------------------
// G. Venue listings / claims
// ----------------------------------------------------------------------------

// issue #1978 — the venue category vocabulary the canonical create RPC accepts
// (`biz_create_venue_listing`: 'restaurant' | 'play' | 'creative_and_arts').
// #3355 P9: "stay" too — the RPC refuses it while STAY_VENUE_AUTHORING is
// off, and Ari's venue flow only offers it while the flag is on.
const VENUE_CATEGORIES = [
  "restaurant",
  "play",
  "creative_and_arts",
  "stay",
] as const;

// issue #1978 — one canonical opening-hours row shape, identical to
// manage_brand_hours and to the seven rows the create RPC parses out of
// `p_hours` (weekday 0..6, HH:MM open/close, is_closed).
const VENUE_HOUR_ROW = {
  type: "object",
  additionalProperties: false,
  required: ["weekday", "is_closed"],
  properties: {
    weekday: { type: "integer", minimum: 0, maximum: 6 },
    open_time: { type: "string", description: "Local HH:MM when open." },
    close_time: { type: "string", description: "Local HH:MM when closed." },
    is_closed: { type: "boolean" },
  },
} as const;

// issue #1978 — the venue create/adopt submission. This reproduces the EXACT
// 22-argument envelope the Business wizard sends through
// `venueListingsService.createVenueListing` → `biz_create_venue_listing`
// (event_manager+; lands `pending_review`, never public). Cover media and the
// place choice arrive from the proposal-card pickers — Ari never invents a
// cover url, poster, coordinate, or place id. Publication remains the automatic
// downstream result of admin verification; there is deliberately no publish
// tool.
const createVenueListing = writeTool(
  "create_venue_listing",
  "Submit a venue listing for admin review via biz_create_venue_listing (event_manager+). Lands pending_review; it becomes public only after admin verification — never claim you published it.",
  {
    brand_id: UUID,
    name: STR,
    slug: { type: "string", minLength: 1, maxLength: 32 },
    description: { type: "string", maxLength: 4000 },
    google_place_id: { type: "string", maxLength: 300 },
    lat: { type: "number", minimum: -90, maximum: 90 },
    lng: { type: "number", minimum: -180, maximum: 180 },
    city: { type: "string", maxLength: 200 },
    country_code: { type: "string", maxLength: 8 },
    address: { type: "string", maxLength: 500 },
    venue_category: { type: "string", enum: [...VENUE_CATEGORIES] },
    contact_email: { type: "string", maxLength: 320 },
    contact_phone: { type: "string", maxLength: 64 },
    cover_media_url: { type: "string", maxLength: 2000 },
    cover_media_poster_url: { type: "string", maxLength: 2000 },
    cover_media_type: { type: "string", enum: ["image", "video", "gif"] },
    hours: { type: "array", minItems: 7, maxItems: 7, items: VENUE_HOUR_ROW },
    place_pool_id: UUID,
    coordinate_precision: {
      type: "string",
      enum: ["exact", "approximate"],
    },
    theme_color: { type: "string", maxLength: 64 },
    theme_font: { type: "string", maxLength: 64 },
    theme_animation: { type: "string", maxLength: 64 },
  },
  ["brand_id", "name", "slug", "lat", "lng", "venue_category", "hours"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isString(args.slug)) {
      throw new ToolError("INVALID_ARGS", "slug is required (1-32 chars)");
    }
    if (typeof args.lat !== "number" || typeof args.lng !== "number") {
      throw new ToolError("INVALID_ARGS", "lat and lng must be numbers");
    }
    if (
      !VENUE_CATEGORIES.includes(args.venue_category as never)
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "venue_category must be restaurant, play, creative_and_arts or stay",
      );
    }
    if (!Array.isArray(args.hours) || args.hours.length !== 7) {
      throw new ToolError("INVALID_ARGS", "hours must contain exactly 7 rows");
    }
    // The empty-string sentinels are canonical: the create RPC coalesces '' to
    // NULL per column (media/theme/precision inherit or clear), so a stale
    // client can never block a submission over an optional field.
    return await callRpc(client, "biz_create_venue_listing", {
      p_brand_id: args.brand_id,
      p_name: args.name,
      p_slug: args.slug,
      p_description: args.description ?? "",
      p_google_place_id: args.google_place_id ?? "",
      p_lat: args.lat,
      p_lng: args.lng,
      p_city: args.city ?? "",
      p_country_code: args.country_code ?? "",
      p_address: args.address ?? "",
      p_venue_category: args.venue_category,
      p_contact_email: args.contact_email ?? "",
      p_contact_phone: args.contact_phone ?? "",
      p_cover_media_url: args.cover_media_url ?? "",
      p_cover_media_poster_url: args.cover_media_poster_url ?? "",
      p_cover_media_type: args.cover_media_type ?? "",
      p_hours: args.hours,
      p_place_pool_id: args.place_pool_id ?? null,
      p_coordinate_precision: args.coordinate_precision ?? "",
      p_theme_color: args.theme_color ?? "",
      p_theme_font: args.theme_font ?? "",
      p_theme_animation: args.theme_animation ?? "",
    });
  },
);

// issue #1978 — resubmit a feedback-blocked claim. Venue-keyed to match the
// canonical `biz_resubmit_venue_claim(p_venue_id)` (brand_owner only); returns
// the venue to admin review. There is no separate "initial claim" object — a
// new/adopted listing is already created as pending_review by create above.
const submitVenueClaim = writeTool(
  "submit_venue_claim",
  "Resubmit a feedback-blocked venue claim via biz_resubmit_venue_claim (brand_owner only). Sends the venue back to admin review.",
  { venue_id: UUID },
  ["venue_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    return await callRpc(client, "biz_resubmit_venue_claim", {
      p_venue_id: args.venue_id,
    });
  },
);

// issue #1978 — reversible feedback toggle. Row-keyed to match the canonical
// `biz_mark_feedback_item_fixed(p_feedback_id, p_fixed)` (brand_owner only),
// carrying the fixed/open boolean so Ari can reproduce Business's reversible
// behaviour instead of a one-way "mark fixed".
const markClaimFeedbackFixed = writeTool(
  "mark_claim_feedback_fixed",
  "Mark a venue-claim feedback item fixed or open via biz_mark_feedback_item_fixed (brand_owner only). Reversible; fixed defaults to true.",
  { feedback_id: UUID, fixed: { type: "boolean" } },
  ["feedback_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.feedback_id)) {
      throw new ToolError("INVALID_ARGS", "feedback_id must be a uuid");
    }
    return await callRpc(client, "biz_mark_feedback_item_fixed", {
      p_feedback_id: args.feedback_id,
      p_fixed: args.fixed ?? true,
    });
  },
);

// issue #1978 — PII-minimised venue reads so Ari can discover safe identifiers
// (venue_id, place_pool_id, claim state) instead of guessing UUIDs. No contact
// email/phone, exact coordinates, address, rejection free text, or admin ids.
const listVenueListings = writeTool(
  "list_venue_listings",
  "List a brand's venue listings (scanner+). PII-minimised: identity, category, claim status, follow-up flag — never contact details, coordinates, address, or rejection text.",
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    const { data, error } = await client
      .from("venue_listings")
      .select(
        "id, name, slug, city, venue_category, claim_status, claim_follow_up_at, place_pool_id, created_at",
      )
      .eq("brand_id", args.brand_id)
      .order("created_at", { ascending: true });
    if (error) throw new ToolError("READ_FAILED", error.message);
    return {
      venues: (data ?? []).map((row: Record<string, unknown>) => ({
        venue_id: row.id,
        name: row.name,
        slug: row.slug,
        city: row.city,
        venue_category: row.venue_category,
        claim_status: row.claim_status,
        needs_follow_up: row.claim_follow_up_at !== null,
        place_pool_id: row.place_pool_id,
        created_at: row.created_at,
      })),
    };
  },
);

const getVenueListingStatus = writeTool(
  "get_venue_listing_status",
  "Read one venue listing's review status (scanner+). Returns the minimised identity, lifecycle label, public eligibility, and follow-up flag; no raw feedback notes.",
  { venue_id: UUID },
  ["venue_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    const { data, error } = await client
      .from("venue_listings")
      .select(
        "id, name, slug, city, venue_category, claim_status, claim_follow_up_at, place_pool_id, created_at",
      )
      .eq("id", args.venue_id)
      .maybeSingle();
    if (error) throw new ToolError("READ_FAILED", error.message);
    if (!data) {
      throw new ToolError(
        "BRAND_ACCESS_DENIED",
        "That brand or resource is unavailable",
      );
    }
    const row = data as Record<string, unknown>;
    return {
      venue_id: row.id,
      name: row.name,
      slug: row.slug,
      city: row.city,
      venue_category: row.venue_category,
      claim_status: row.claim_status,
      needs_follow_up: row.claim_follow_up_at !== null,
      // Public only after admin verification — never a business-owned toggle.
      public: row.claim_status === "verified",
      place_pool_id: row.place_pool_id,
      created_at: row.created_at,
    };
  },
);

const listVenueClaimFeedback = writeTool(
  "list_venue_claim_feedback",
  "Read the active-round admin feedback for one venue (brand_owner only). Returns the current round's items; never created_by, contact fields, or historical rounds.",
  { venue_id: UUID },
  ["venue_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    const { data, error } = await client
      .from("venue_claim_active_feedback")
      .select(
        "id, round, category, note, overall_message, status, resolved_at",
      )
      .eq("venue_id", args.venue_id)
      .order("category", { ascending: true })
      .order("created_at", { ascending: true });
    if (error) throw new ToolError("READ_FAILED", error.message);
    return {
      venue_id: args.venue_id,
      feedback: (data ?? []).map((row: Record<string, unknown>) => ({
        feedback_id: row.id,
        round: row.round,
        category: row.category,
        note: row.note,
        overall_message: row.overall_message,
        status: row.status,
        resolved_at: row.resolved_at,
      })),
    };
  },
);

// ----------------------------------------------------------------------------
// H. Venue ops
// ----------------------------------------------------------------------------

// #1979 — venue_ops_action is a THIN, EXACT proxy over venue-order-staff. Its
// advertised vocabulary and its wire envelope match the endpoint's real actions
// 1:1 (index.ts switch): create | settle | tab_open | tab_close | transition |
// refund_decision | item_availability | pause | set_ordering_enabled. The
// pre-#1979 tool advertised list_tables/open_tab/close_tab/add_item/
// send_to_kitchen/seat_waitlist/list_waitlist and wrapped everything in a
// generic {action, payload} — an empty intersection with the endpoint, so every
// call returned `unknown_action` before any domain mutation. The fields are
// forwarded per-action in the endpoint's own camelCase shape; brand_id/venue_id
// stay snake_case because the #2019 authorization seam resolves the venue by
// venue_id and proves it belongs to the caller's brand before the executor runs.
const venueOpsAction = writeTool(
  "venue_ops_action",
  "Staff venue order-pad / tabs / kitchen queue / ordering controls via venue-order-staff. " +
    "action is one of create | settle | tab_open | tab_close | transition | refund_decision | " +
    "item_availability | pause | set_ordering_enabled. Role-gated (event_manager+). " +
    "Menu 86, waitlist, and availability live in their own tools, not here.",
  {
    brand_id: UUID,
    venue_id: UUID,
    action: {
      type: "string",
      enum: [
        "create",
        "settle",
        "tab_open",
        "tab_close",
        "transition",
        "refund_decision",
        "item_availability",
        "pause",
        "set_ordering_enabled",
      ],
    },
    session_id: UUID,
    order_id: UUID,
    menu_item_id: UUID,
    spot_code: STR,
    mode: { type: "string", enum: ["preview"] },
    method: { type: "string", enum: ["venue_collected", "bill_to_phone"] },
    settlement_method: {
      type: "string",
      enum: ["venue_collected", "bill_to_phone"],
    },
    to: {
      type: "string",
      enum: [
        "acknowledged",
        "in_progress",
        "ready",
        "delivered",
        "cancelled",
      ],
    },
    decision: { type: "string", enum: ["approved", "declined"] },
    reason: { type: "string", maxLength: 280 },
    note: { type: "string", maxLength: 280 },
    is_available: { type: "boolean" },
    paused: { type: "boolean" },
    enabled: { type: "boolean" },
    idempotency_key: { type: "string", minLength: 1, maxLength: 200 },
    buyer: { type: "object" },
    lines: { type: "array", items: { type: "object" } },
  },
  ["brand_id", "venue_id", "action"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    const action = String(args.action);
    const requireUuid = (value: unknown, field: string): string => {
      if (!isUuid(value)) {
        throw new ToolError("INVALID_ARGS", `${field} must be a uuid`);
      }
      return value;
    };
    const requireBool = (value: unknown, field: string): boolean => {
      if (typeof value !== "boolean") {
        throw new ToolError("INVALID_ARGS", `${field} must be a boolean`);
      }
      return value;
    };
    const body: Record<string, unknown> = { action };
    switch (action) {
      case "create":
        body.venueId = args.venue_id;
        if (isUuid(args.session_id)) body.sessionId = args.session_id;
        if (isString(args.spot_code)) body.spotCode = args.spot_code;
        if (args.buyer !== undefined) body.buyer = args.buyer;
        if (Array.isArray(args.lines)) body.lines = args.lines;
        if (args.mode === "preview") body.mode = "preview";
        // The confirmed pending-action id is the natural idempotency key; fall
        // back to a fresh key only when the tool is exercised outside a proposal.
        body.idempotencyKey = isString(args.idempotency_key)
          ? args.idempotency_key
          : newIdempotencyKey();
        break;
      case "settle":
        body.orderId = requireUuid(args.order_id, "order_id");
        if (
          args.method !== "venue_collected" && args.method !== "bill_to_phone"
        ) {
          throw new ToolError(
            "INVALID_ARGS",
            "method must be venue_collected or bill_to_phone",
          );
        }
        body.method = args.method;
        if (args.buyer !== undefined) body.buyer = args.buyer;
        break;
      case "tab_open":
        body.sessionId = requireUuid(args.session_id, "session_id");
        break;
      case "tab_close":
        body.sessionId = requireUuid(args.session_id, "session_id");
        if (
          args.settlement_method !== "venue_collected" &&
          args.settlement_method !== "bill_to_phone"
        ) {
          throw new ToolError(
            "INVALID_ARGS",
            "settlement_method must be venue_collected or bill_to_phone",
          );
        }
        body.settlementMethod = args.settlement_method;
        if (args.buyer !== undefined) body.buyer = args.buyer;
        break;
      case "transition":
        body.orderId = requireUuid(args.order_id, "order_id");
        if (typeof args.to !== "string") {
          throw new ToolError("INVALID_ARGS", "to is required");
        }
        body.to = args.to;
        if (isString(args.reason)) body.reason = args.reason;
        break;
      case "refund_decision":
        body.orderId = requireUuid(args.order_id, "order_id");
        if (args.decision !== "approved" && args.decision !== "declined") {
          throw new ToolError(
            "INVALID_ARGS",
            "decision must be approved or declined",
          );
        }
        body.decision = args.decision;
        if (isString(args.note)) body.note = args.note;
        break;
      case "item_availability":
        body.menuItemId = requireUuid(args.menu_item_id, "menu_item_id");
        body.isAvailable = requireBool(args.is_available, "is_available");
        break;
      case "pause":
        body.venueId = args.venue_id;
        body.paused = requireBool(args.paused, "paused");
        break;
      case "set_ordering_enabled":
        body.venueId = args.venue_id;
        body.enabled = requireBool(args.enabled, "enabled");
        break;
      default:
        throw new ToolError("INVALID_ARGS", `unknown action ${action}`);
    }
    return await invokeFn(client, "venue-order-staff", body);
  },
);

// #1979 — the ONLY approved venue SMS is the waitlist "table's ready" send, and
// send-venue-sms accepts EXACTLY { waitlistId }. It derives the destination,
// venue name, market, provider, consent, and the locked template from the
// waitlist row server-side (COMMS-0129 / #1541). The pre-#1979 tool advertised
// an arbitrary { to_phone, body } — a destination/body the endpoint neither
// reads nor allows, bypassing the resource, consent, and template boundaries.
// The wire body is waitlistId ONLY; brand_id is carried for the #2019 role gate.
const sendVenueSms = writeTool(
  "send_venue_sms",
  "Send the approved venue waitlist 'table's ready' SMS via send-venue-sms (smsAdapter only). " +
    "The locked template, destination, and consent are derived from the waitlist row server-side — " +
    "Ari never supplies a phone number or message body. Role-gated (event_manager+).",
  { brand_id: UUID, venue_id: UUID, waitlist_id: UUID },
  ["brand_id", "waitlist_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.waitlist_id)) {
      throw new ToolError("INVALID_ARGS", "waitlist_id must be a uuid");
    }
    return await invokeFn(client, "send-venue-sms", {
      waitlistId: args.waitlist_id,
    });
  },
);

// #1979 — venue availability & reservation configuration. Reads come from the
// server slot engine (pg_venue_available_slots) and the canonical settings row;
// writes ride the manager-plus RLS on venue_reservation_settings / venue_blackouts
// under the caller JWT (I-ARI-USER-JWT-ONLY), the same tables the Business UI writes.
const manageVenueAvailability = writeTool(
  "manage_venue_availability",
  "Venue reservation availability config and blackouts: read_config | read_slots | update_config | " +
    "list_blackouts | upsert_blackout | delete_blackout. Opening hours / service periods are NOT " +
    "editable here (use the hours tool). Role-gated (event_manager+).",
  {
    brand_id: UUID,
    venue_id: UUID,
    action: {
      type: "string",
      enum: [
        "read_config",
        "read_slots",
        "update_config",
        "list_blackouts",
        "upsert_blackout",
        "delete_blackout",
      ],
    },
    date: { type: "string" },
    party_size: { type: "integer", minimum: 1, maximum: 100 },
    reservations_enabled: { type: "boolean" },
    fee_enabled: { type: "boolean" },
    fee_amount_cents: { type: "integer", minimum: 0 },
    fee_currency: { type: "string", minLength: 3, maxLength: 3 },
    cancel_cutoff_hours: { type: "integer", minimum: 0, maximum: 720 },
    no_show_fee_policy: { type: "string", enum: ["forfeit", "none"] },
    blackout_id: UUID,
    date_start: { type: "string" },
    date_end: { type: "string" },
    reason: { type: "string", maxLength: 280 },
    applies_to: { type: "string", enum: ["all", "zone", "table"] },
    zone: {
      type: "string",
      enum: ["indoor", "outdoor", "private_room", "bar", "patio"],
    },
    table_id: UUID,
  },
  ["brand_id", "action"],
  async (args, client, userId) => {
    const brandId = await requireBrand(args, client, userId);
    const action = String(args.action);
    switch (action) {
      case "read_config": {
        // ORCH-1255 rekeyed venue_reservation_settings PK to venue_id.
        if (!isUuid(args.venue_id)) {
          throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
        }
        const { data, error } = await client
          .from("venue_reservation_settings")
          .select(
            "brand_id, venue_id, reservations_enabled, fee_enabled, fee_amount_cents, fee_currency, fee_refundable, cancel_cutoff_hours, no_show_fee_policy, updated_at",
          )
          .eq("venue_id", args.venue_id)
          .eq("brand_id", brandId)
          .maybeSingle();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data ?? {
          brand_id: brandId,
          venue_id: args.venue_id,
          reservations_enabled: false,
        };
      }
      case "read_slots": {
        if (!isString(args.date)) {
          throw new ToolError("INVALID_ARGS", "date is required (YYYY-MM-DD)");
        }
        if (typeof args.party_size !== "number") {
          throw new ToolError("INVALID_ARGS", "party_size is required");
        }
        return await callRpc(client, "pg_venue_available_slots", {
          p_date: args.date,
          p_party_size: args.party_size,
          p_venue_id: isUuid(args.venue_id) ? args.venue_id : null,
          p_brand_id: brandId,
        });
      }
      case "update_config": {
        // ORCH-1255: PK is venue_id (not brand_id). Match Business hook upserts.
        if (!isUuid(args.venue_id)) {
          throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
        }
        const patch: Record<string, unknown> = {
          brand_id: brandId,
          venue_id: args.venue_id,
        };
        if (typeof args.reservations_enabled === "boolean") {
          patch.reservations_enabled = args.reservations_enabled;
        }
        if (typeof args.fee_enabled === "boolean") {
          patch.fee_enabled = args.fee_enabled;
        }
        if (typeof args.fee_amount_cents === "number") {
          patch.fee_amount_cents = args.fee_amount_cents;
        }
        if (isString(args.fee_currency)) {
          patch.fee_currency = args.fee_currency.toUpperCase();
        }
        if (typeof args.cancel_cutoff_hours === "number") {
          patch.cancel_cutoff_hours = args.cancel_cutoff_hours;
        }
        if (
          args.no_show_fee_policy === "forfeit" ||
          args.no_show_fee_policy === "none"
        ) {
          patch.no_show_fee_policy = args.no_show_fee_policy;
        }
        if (Object.keys(patch).length === 2) {
          throw new ToolError("INVALID_ARGS", "Nothing to update");
        }
        const { data, error } = await client
          .from("venue_reservation_settings")
          .upsert(patch, { onConflict: "venue_id" })
          .select(
            "brand_id, venue_id, reservations_enabled, fee_enabled, fee_amount_cents, fee_currency, cancel_cutoff_hours, no_show_fee_policy, updated_at",
          )
          .single();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data;
      }
      case "list_blackouts": {
        const { data, error } = await client
          .from("venue_blackouts")
          .select(
            "id, date_start, date_end, reason, applies_to, zone, table_id, created_at",
          )
          .eq("brand_id", brandId)
          .order("date_start", { ascending: true })
          .limit(200);
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data ?? [];
      }
      case "upsert_blackout": {
        if (!isString(args.date_start) || !isString(args.date_end)) {
          throw new ToolError(
            "INVALID_ARGS",
            "date_start and date_end are required",
          );
        }
        const row: Record<string, unknown> = {
          brand_id: brandId,
          date_start: args.date_start,
          date_end: args.date_end,
          reason: isString(args.reason) ? args.reason : null,
          applies_to: typeof args.applies_to === "string"
            ? args.applies_to
            : "all",
          zone: typeof args.zone === "string" ? args.zone : null,
          table_id: isUuid(args.table_id) ? args.table_id : null,
        };
        if (isUuid(args.blackout_id)) {
          const { data, error } = await client
            .from("venue_blackouts")
            .update(row)
            .eq("id", args.blackout_id)
            .eq("brand_id", brandId)
            .select("id, date_start, date_end, applies_to, zone, table_id")
            .maybeSingle();
          if (error) throw new ToolError("RPC_FAILED", error.message);
          if (!data) {
            throw new ToolError(
              "BRAND_ACCESS_DENIED",
              "That blackout is unavailable",
            );
          }
          return data;
        }
        const { data, error } = await client
          .from("venue_blackouts")
          .insert(row)
          .select("id, date_start, date_end, applies_to, zone, table_id")
          .single();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data;
      }
      case "delete_blackout": {
        if (!isUuid(args.blackout_id)) {
          throw new ToolError("INVALID_ARGS", "blackout_id must be a uuid");
        }
        const { error } = await client
          .from("venue_blackouts")
          .delete()
          .eq("id", args.blackout_id)
          .eq("brand_id", brandId);
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return { blackout_id: args.blackout_id, deleted: true };
      }
      default:
        throw new ToolError("INVALID_ARGS", `unknown action ${action}`);
    }
  },
);

// #1979 — venue menus, items, item availability/86, and modifier groups. All
// writes ride the manager-plus RLS on menus / menu_items / menu_modifier_groups /
// menu_modifiers under the caller JWT. price_cents is minor units (or null for
// "price on request"); currency is welded to the parent's ISO code server-side.
const manageVenueMenu = writeTool(
  "manage_venue_menu",
  "Venue menus, items, item availability/86, and modifier groups: list_menus | upsert_menu | " +
    "delete_menu | upsert_menu_item | delete_menu_item | set_item_availability | list_modifier_groups | " +
    "save_modifier_group | delete_modifier_group. Role-gated (event_manager+).",
  {
    brand_id: UUID,
    venue_id: UUID,
    action: {
      type: "string",
      enum: [
        "list_menus",
        "upsert_menu",
        "delete_menu",
        "upsert_menu_item",
        "delete_menu_item",
        "set_item_availability",
        "list_modifier_groups",
        "save_modifier_group",
        "delete_modifier_group",
      ],
    },
    menu_id: UUID,
    menu_item_id: UUID,
    modifier_group_id: UUID,
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: "string", maxLength: 600 },
    price_cents: { type: "integer", minimum: 0, maximum: 100000000 },
    currency: { type: "string", minLength: 3, maxLength: 3 },
    is_available: { type: "boolean" },
    sort_order: { type: "integer", minimum: 0 },
    selection_mode: { type: "string", enum: ["single", "multi"] },
    min_select: { type: "integer", minimum: 0, maximum: 20 },
    max_select: { type: "integer", minimum: 1, maximum: 20 },
    modifiers: {
      type: "array",
      maxItems: 50,
      items: { type: "object" },
    },
  },
  ["brand_id", "action"],
  async (args, client, userId) => {
    const brandId = await requireBrand(args, client, userId);
    const action = String(args.action);
    switch (action) {
      case "list_menus": {
        const { data, error } = await client
          .from("menus")
          .select("id, name, description, sort_order, is_active")
          .eq("brand_id", brandId)
          .order("sort_order", { ascending: true })
          .limit(200);
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data ?? [];
      }
      case "upsert_menu": {
        if (!isString(args.name)) {
          throw new ToolError("INVALID_ARGS", "name is required");
        }
        const row: Record<string, unknown> = {
          brand_id: brandId,
          name: args.name,
          description: isString(args.description) ? args.description : null,
          sort_order: typeof args.sort_order === "number" ? args.sort_order : 0,
        };
        if (isUuid(args.menu_id)) {
          const { data, error } = await client
            .from("menus")
            .update(row)
            .eq("id", args.menu_id)
            .eq("brand_id", brandId)
            .select("id, name, sort_order, is_active")
            .maybeSingle();
          if (error) throw new ToolError("RPC_FAILED", error.message);
          if (!data) {
            throw new ToolError(
              "BRAND_ACCESS_DENIED",
              "That menu is unavailable",
            );
          }
          return data;
        }
        const { data, error } = await client
          .from("menus")
          .insert(row)
          .select("id, name, sort_order, is_active")
          .single();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data;
      }
      case "delete_menu": {
        if (!isUuid(args.menu_id)) {
          throw new ToolError("INVALID_ARGS", "menu_id must be a uuid");
        }
        const { error } = await client
          .from("menus")
          .delete()
          .eq("id", args.menu_id)
          .eq("brand_id", brandId);
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return { menu_id: args.menu_id, deleted: true };
      }
      case "upsert_menu_item": {
        if (!isString(args.name)) {
          throw new ToolError("INVALID_ARGS", "name is required");
        }
        const currency = isString(args.currency)
          ? args.currency.toUpperCase()
          : null;
        if (!isUuid(args.menu_item_id) && !isUuid(args.menu_id)) {
          throw new ToolError(
            "INVALID_ARGS",
            "menu_id is required to create a menu item",
          );
        }
        const patch: Record<string, unknown> = {
          brand_id: brandId,
          name: args.name,
          description: isString(args.description) ? args.description : null,
          price_cents: typeof args.price_cents === "number"
            ? args.price_cents
            : null,
        };
        if (typeof args.is_available === "boolean") {
          patch.is_available = args.is_available;
        }
        if (isUuid(args.menu_item_id)) {
          if (currency) patch.currency = currency;
          const { data, error } = await client
            .from("menu_items")
            .update(patch)
            .eq("id", args.menu_item_id)
            .eq("brand_id", brandId)
            .select("id, name, price_cents, currency, is_available")
            .maybeSingle();
          if (error) throw new ToolError("RPC_FAILED", error.message);
          if (!data) {
            throw new ToolError(
              "BRAND_ACCESS_DENIED",
              "That item is unavailable",
            );
          }
          return data;
        }
        // Weld the item's currency to its parent menu's brand default when the
        // caller did not pin one, so a public price never renders currency-less.
        patch.menu_id = args.menu_id;
        patch.currency = currency ??
          await resolveBrandCurrency(client, brandId);
        const { data, error } = await client
          .from("menu_items")
          .insert(patch)
          .select("id, name, price_cents, currency, is_available")
          .single();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data;
      }
      case "delete_menu_item": {
        if (!isUuid(args.menu_item_id)) {
          throw new ToolError("INVALID_ARGS", "menu_item_id must be a uuid");
        }
        const { error } = await client
          .from("menu_items")
          .delete()
          .eq("id", args.menu_item_id)
          .eq("brand_id", brandId);
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return { menu_item_id: args.menu_item_id, deleted: true };
      }
      case "set_item_availability": {
        if (!isUuid(args.menu_item_id)) {
          throw new ToolError("INVALID_ARGS", "menu_item_id must be a uuid");
        }
        if (typeof args.is_available !== "boolean") {
          throw new ToolError("INVALID_ARGS", "is_available must be a boolean");
        }
        const { data, error } = await client
          .from("menu_items")
          .update({ is_available: args.is_available })
          .eq("id", args.menu_item_id)
          .eq("brand_id", brandId)
          .select("id, is_available")
          .maybeSingle();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        if (!data) {
          throw new ToolError(
            "BRAND_ACCESS_DENIED",
            "That item is unavailable",
          );
        }
        return data;
      }
      case "list_modifier_groups": {
        if (!isUuid(args.menu_item_id)) {
          throw new ToolError("INVALID_ARGS", "menu_item_id must be a uuid");
        }
        const { data, error } = await client
          .from("menu_modifier_groups")
          .select(
            "id, name, selection_mode, min_select, max_select, is_active, sort_order",
          )
          .eq("brand_id", brandId)
          .eq("menu_item_id", args.menu_item_id)
          .order("sort_order", { ascending: true });
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return data ?? [];
      }
      case "save_modifier_group": {
        if (!isUuid(args.menu_item_id)) {
          throw new ToolError("INVALID_ARGS", "menu_item_id must be a uuid");
        }
        if (!isString(args.name)) {
          throw new ToolError("INVALID_ARGS", "name is required");
        }
        const selectionMode = args.selection_mode === "multi"
          ? "multi"
          : "single";
        const groupRow: Record<string, unknown> = {
          brand_id: brandId,
          menu_item_id: args.menu_item_id,
          name: args.name,
          selection_mode: selectionMode,
          min_select: typeof args.min_select === "number" ? args.min_select : 0,
          max_select: typeof args.max_select === "number"
            ? args.max_select
            : null,
          sort_order: typeof args.sort_order === "number" ? args.sort_order : 0,
        };
        let groupId: string;
        if (isUuid(args.modifier_group_id)) {
          const { data, error } = await client
            .from("menu_modifier_groups")
            .update(groupRow)
            .eq("id", args.modifier_group_id)
            .eq("brand_id", brandId)
            .select("id")
            .maybeSingle();
          if (error) throw new ToolError("RPC_FAILED", error.message);
          if (!data) {
            throw new ToolError(
              "BRAND_ACCESS_DENIED",
              "That modifier group is unavailable",
            );
          }
          groupId = String(data.id);
        } else {
          const { data, error } = await client
            .from("menu_modifier_groups")
            .insert(groupRow)
            .select("id")
            .single();
          if (error) throw new ToolError("RPC_FAILED", error.message);
          groupId = String(data.id);
        }
        // Full replacement of the group's modifiers when a list is supplied, so
        // the confirmation card's removed/added preview matches the stored set.
        if (Array.isArray(args.modifiers)) {
          const { error: delErr } = await client
            .from("menu_modifiers")
            .delete()
            .eq("group_id", groupId)
            .eq("brand_id", brandId);
          if (delErr) throw new ToolError("RPC_FAILED", delErr.message);
          const currency = await resolveBrandCurrency(client, brandId);
          const rows = (args.modifiers as Array<Record<string, unknown>>).map(
            (mod, index) => ({
              group_id: groupId,
              brand_id: brandId,
              name: typeof mod.name === "string" ? mod.name : "",
              price_delta_cents: Number.isInteger(mod.price_delta_cents)
                ? Number(mod.price_delta_cents)
                : 0,
              currency,
              sort_order: Number.isInteger(mod.sort_order)
                ? Number(mod.sort_order)
                : index,
            }),
          );
          if (rows.length > 0) {
            const { error: insErr } = await client
              .from("menu_modifiers")
              .insert(rows);
            if (insErr) throw new ToolError("RPC_FAILED", insErr.message);
          }
        }
        return {
          modifier_group_id: groupId,
          modifier_count: Array.isArray(args.modifiers)
            ? args.modifiers.length
            : null,
        };
      }
      case "delete_modifier_group": {
        if (!isUuid(args.modifier_group_id)) {
          throw new ToolError(
            "INVALID_ARGS",
            "modifier_group_id must be a uuid",
          );
        }
        const { error } = await client
          .from("menu_modifier_groups")
          .delete()
          .eq("id", args.modifier_group_id)
          .eq("brand_id", brandId);
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return { modifier_group_id: args.modifier_group_id, deleted: true };
      }
      default:
        throw new ToolError("INVALID_ARGS", `unknown action ${action}`);
    }
  },
);

/** Resolve the brand's default ISO currency for currency-welded menu writes. */
async function resolveBrandCurrency(
  client: any,
  brandId: string,
): Promise<string> {
  const { data } = await client
    .from("brands")
    .select("default_currency")
    .eq("id", brandId)
    .maybeSingle();
  const code = typeof data?.default_currency === "string"
    ? data.default_currency.toUpperCase()
    : "";
  // Do not manufacture a currency — #1974 forbids literal USD (and any ISO
  // fallback) in domain tools; the brand row must already carry a real code.
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new ToolError(
      "INVALID_ARGS",
      "brand has no default_currency; pass currency explicitly",
    );
  }
  return code;
}

/** Redact a stored guest name to a safe label (never phone/email to the model). */
function safeGuestLabel(name: unknown): string {
  if (typeof name !== "string" || name.trim().length === 0) return "Guest";
  const parts = name.trim().split(/\s+/);
  const first = parts[0];
  const initial = parts.length > 1 ? ` ${parts[parts.length - 1][0]}.` : "";
  return `${first}${initial}`;
}

// #1979 — venue waitlist read/add/lost/convert. list returns a SAFE guest label
// only (phone/email are never returned to the model). Notification is NOT here:
// a "text the guest" request resolves to send_venue_sms.send_table_ready. Convert
// reuses the row-locked atomic RPC. Role-gated (event_manager+).
const manageVenueWaitlist = writeTool(
  "manage_venue_waitlist",
  "Venue waitlist: list_waitlist | add_waitlist_entry | mark_waitlist_lost | convert_waitlist_to_reservation. " +
    "Guest contact is masked in reads; to notify a guest use send_venue_sms. Role-gated (event_manager+).",
  {
    brand_id: UUID,
    venue_id: UUID,
    action: {
      type: "string",
      enum: [
        "list_waitlist",
        "add_waitlist_entry",
        "mark_waitlist_lost",
        "convert_waitlist_to_reservation",
      ],
    },
    waitlist_id: UUID,
    guest_name: { type: "string", minLength: 1, maxLength: 120 },
    guest_phone_e164: { type: "string", minLength: 2, maxLength: 20 },
    party_size: { type: "integer", minimum: 1, maximum: 100 },
    preferred_zone: {
      type: "string",
      enum: ["indoor", "outdoor", "private_room", "bar", "patio"],
    },
    quoted_wait_minutes: { type: "integer", minimum: 0 },
    reserved_for: { type: "string", format: "date-time" },
    table_id: UUID,
  },
  ["brand_id", "action"],
  async (args, client, userId) => {
    const brandId = await requireBrand(args, client, userId);
    const action = String(args.action);
    switch (action) {
      case "list_waitlist": {
        const { data, error } = await client
          .from("venue_waitlist")
          .select(
            "id, guest_name, party_size, preferred_zone, quoted_wait_minutes, status, created_at, notified_at, expires_at",
          )
          .eq("brand_id", brandId)
          .in("status", ["waiting", "notified"])
          .order("created_at", { ascending: true })
          .limit(200);
        if (error) throw new ToolError("RPC_FAILED", error.message);
        return ((data ?? []) as Array<Record<string, unknown>>).map((
          row,
          index,
        ) => ({
          id: row.id,
          position: index + 1,
          guest_label: safeGuestLabel(row.guest_name),
          party_size: row.party_size,
          preferred_zone: row.preferred_zone,
          quoted_wait_minutes: row.quoted_wait_minutes,
          status: row.status,
          created_at: row.created_at,
          notified_at: row.notified_at,
          expires_at: row.expires_at,
        }));
      }
      case "add_waitlist_entry": {
        if (typeof args.party_size !== "number") {
          throw new ToolError("INVALID_ARGS", "party_size is required");
        }
        const row: Record<string, unknown> = {
          brand_id: brandId,
          party_size: args.party_size,
          guest_name: isString(args.guest_name) ? args.guest_name : null,
          guest_phone_e164: isString(args.guest_phone_e164)
            ? args.guest_phone_e164
            : null,
          preferred_zone: typeof args.preferred_zone === "string"
            ? args.preferred_zone
            : null,
          quoted_wait_minutes: typeof args.quoted_wait_minutes === "number"
            ? args.quoted_wait_minutes
            : null,
        };
        const { data, error } = await client
          .from("venue_waitlist")
          .insert(row)
          .select("id, party_size, preferred_zone, status")
          .single();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        // Never echo stored contact back into the model-visible result.
        return {
          id: data.id,
          guest_label: safeGuestLabel(args.guest_name),
          party_size: data.party_size,
          preferred_zone: data.preferred_zone,
          status: data.status,
        };
      }
      case "mark_waitlist_lost": {
        if (!isUuid(args.waitlist_id)) {
          throw new ToolError("INVALID_ARGS", "waitlist_id must be a uuid");
        }
        const { data, error } = await client
          .from("venue_waitlist")
          .update({ status: "lost" })
          .eq("id", args.waitlist_id)
          .eq("brand_id", brandId)
          .in("status", ["waiting", "notified"])
          .select("id, status")
          .maybeSingle();
        if (error) throw new ToolError("RPC_FAILED", error.message);
        if (!data) {
          throw new ToolError(
            "INVALID_ARGS",
            "Only an active (waiting/notified) entry can be marked lost",
          );
        }
        return data;
      }
      case "convert_waitlist_to_reservation": {
        if (!isUuid(args.waitlist_id)) {
          throw new ToolError("INVALID_ARGS", "waitlist_id must be a uuid");
        }
        if (!isString(args.reserved_for)) {
          throw new ToolError("INVALID_ARGS", "reserved_for is required");
        }
        const res = await callRpc<Record<string, unknown>>(
          client,
          "biz_waitlist_convert_to_reservation",
          {
            p_waitlist_id: args.waitlist_id,
            p_reserved_for: args.reserved_for,
            p_table_id: isUuid(args.table_id) ? args.table_id : null,
          },
        );
        // Return a redacted reservation reference — no guest contact.
        return {
          reservation_id: (res as { id?: string })?.id ?? null,
          status: (res as { status?: string })?.status ?? null,
          reserved_for: (res as { reserved_for?: string })?.reserved_for ??
            null,
        };
      }
      default:
        throw new ToolError("INVALID_ARGS", `unknown action ${action}`);
    }
  },
);

// ----------------------------------------------------------------------------
// I. Marketing
// ----------------------------------------------------------------------------

/**
 * issue #2291 — plain-text fallback for the email payload's `body_text`,
 * byte-identical to the composer's own `stripHtml` at
 * `mingla-business/app/(tabs)/marketing/campaigns/compose.tsx`, so an
 * Ari-drafted row and an operator-drafted row have the same shape.
 *
 * Cosmetic by design: `renderMarketingEmail` regenerates the text/plain part
 * from `body_html` and never reads this key. It is written for parity with the
 * composer, not because anything downstream consumes it.
 */
function stripHtmlToText(input: string): string {
  return input.replace(/<[^>]+>/g, "");
}

const draftCampaign = writeTool(
  "draft_campaign",
  // issue #2291 — the description is part of the fix. Ari wrote `body` into a
  // key the email path never reads because nothing told it email needs a
  // subject line and an HTML body under `body_html`.
  "Create a marketing campaign draft (RLS insert). Does not send. " +
    "`body` is the message content: for email it is the HTML body and `subject` " +
    "is the subject line (both required); for sms it is the plain-text body, " +
    "`subject` should repeat the campaign title and is ignored. Include `channel`; " +
    "only 'email' and 'sms' can be sent.",
  {
    brand_id: UUID,
    title: STR,
    body: { type: "string" },
    subject: { type: "string" },
    channel: { type: "string", enum: ["email", "sms"] },
  },
  ["brand_id", "title", "body", "subject", "channel"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    // issue #2291 (M2) — `rcs` was accepted here and by the DB CHECK, but
    // `dispatchByKind` in marketing-send has no rcs arm and throws
    // `unknown_channel_kind:rcs`. An rcs draft could only ever be claimed and
    // then flipped to 'failed'. Refuse it at the writer instead of storing a
    // campaign that is guaranteed to fail.
    if (
      args.channel !== undefined && args.channel !== "email" &&
      args.channel !== "sms"
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        `channel must be "email" or "sms" — ${
          String(args.channel)
        } cannot be dispatched`,
      );
    }
    const channel = args.channel === "sms" ? "sms" : "email";
    // Build the CHANNEL-CORRECT payload. Before #2291 this wrote a single
    // `body` key for every channel — correct for sms (marketing-send's sms
    // branch reads `body`), silently empty for email (the email branch reads
    // `subject` + `body_html`).
    const rawBody = typeof args.body === "string" ? args.body : "";
    const channelPayload = channel === "sms"
      ? { kind: "sms", body: rawBody }
      : {
        kind: "email",
        subject: typeof args.subject === "string" ? args.subject : "",
        body_html: rawBody,
        body_text: stripHtmlToText(rawBody),
        embedded_events: [] as string[],
      };
    // Validate BEFORE the audience side-effects below, so a bad call cannot
    // leave a stray system audience behind.
    const payloadIssues = campaignPayloadIssues(channelPayload);
    if (payloadIssues.length > 0) {
      throw new ToolError("INVALID_ARGS", payloadIssues.join("; "));
    }
    let audienceId: string | null = null;
    const { data: audiences, error: audErr } = await client
      .from("marketing_audiences")
      .select("id, query_definition")
      .eq("brand_id", args.brand_id)
      .eq("is_system_generated", true);
    if (audErr) throw new ToolError("RPC_FAILED", audErr.message);
    for (
      const row of (audiences ?? []) as Array<
        { id: string; query_definition: { kind?: string } }
      >
    ) {
      if (row.query_definition?.kind === "brand_buyers") {
        audienceId = row.id;
        break;
      }
    }
    if (!audienceId) {
      const { data: created, error: createAudErr } = await client
        .from("marketing_audiences")
        .insert({
          account_id: userId,
          brand_id: args.brand_id,
          name: "All brand buyers",
          is_system_generated: true,
          query_definition: {
            kind: "brand_buyers",
            brand_id: args.brand_id,
            payment_statuses: ["paid", "partial_refund"],
          },
        })
        .select("id")
        .single();
      if (createAudErr || !created) {
        throw new ToolError(
          "RPC_FAILED",
          createAudErr?.message ?? "audience create failed",
        );
      }
      audienceId = created.id as string;
    }
    const { data, error } = await client
      .from("marketing_campaigns")
      .insert({
        account_id: userId,
        brand_id: args.brand_id,
        audience_id: audienceId,
        name: args.title,
        channel,
        channel_payload: channelPayload,
        status: "draft",
      })
      .select("id, name, status, channel")
      .single();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    return data;
  },
);

// #3872 — Ari uses the same Host discount control plane as the manual UI.
// Proposals never calculate checkout money; the server engine remains the only
// authority and the edge writer binds the operation to the caller's JWT.
const listDiscounts = writeTool(
  "list_discounts",
  "List a brand's live, scheduled, ended, or needs-attention discounts.",
  {
    brand_id: UUID,
    filter: {
      type: "string",
      enum: ["live", "scheduled", "ended", "needs_attention"],
    },
  },
  ["brand_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await callRpc(client, "brand_discounts_list", {
      p_brand_id: args.brand_id,
      p_filter: args.filter ?? "live",
    });
  },
);

const createDiscount = writeTool(
  "create_discount",
  "Propose a Host discount. Marketing managers can create codes; automatic discounts and sale prices require finance manager or above. Codes are 4-16 letters or numbers. Percent uses value_bps only; amount or set_price uses value_minor only. Each target is EITHER a specific listing (target_kind such as event or ticket_type plus target_id, no listing_kind) OR every listing of one kind (target_kind listing_kind plus listing_kind, no target_id). Limits: max_total_uses counts checkouts; ends_after_count counts tickets and works on codes too, so '5 free tickets', 'only 5 tickets', 'first 5 tickets', 'up to 5 tickets' or '5 tickets max' is ends_after_count 5 (not max_total_uses), while '5 uses', '5 times' or '5 people can use it' is max_total_uses 5. If the host gives a limit with no unit, ask whether it counts tickets or checkouts. When both are set, whichever runs out first ends the discount.",
  {
    brand_id: UUID,
    kind: { type: "string", enum: ["code", "automatic", "sale_price"] },
    code: { type: "string", minLength: 1, maxLength: 40 },
    name: STR,
    value_type: { type: "string", enum: ["percent", "amount", "set_price"] },
    value_bps: { type: "integer", minimum: 1, maximum: 10000 },
    value_minor: { type: "integer", minimum: 1 },
    scope_kind: {
      type: "string",
      enum: ["brand", "listing_kinds", "listings", "items"],
    },
    combines_with: { type: "string", enum: ["none", "automatic_only", "any"] },
    starts_at: { type: "string", format: "date-time" },
    ends_at: { type: "string", format: "date-time" },
    ends_after_count: { type: "integer", minimum: 1 },
    max_total_uses: { type: "integer", minimum: 1 },
    max_uses_per_buyer: { type: "integer", minimum: 1 },
    min_subtotal_minor: { type: "integer", minimum: 1 },
    targets: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          target_kind: {
            type: "string",
            enum: [
              "listing_kind",
              "event",
              "ticket_type",
              "venue_menu",
              "menu_item",
              "venue_deposit",
            ],
          },
          listing_kind: {
            type: "string",
            enum: [
              "event",
              "experience",
              "trip",
              "venue_order",
              "reservation_deposit",
            ],
          },
          target_id: UUID,
        },
        required: ["target_kind"],
      },
    },
  },
  ["brand_id", "kind", "name", "value_type", "scope_kind", "targets"],
  async (rawArgs, client, userId, context) => {
    // #4304: defense in depth — the proposal was canonicalised already; a
    // direct executor call gets the same one shape the SQL writer accepts.
    const args = canonicalizeCreateDiscountArgs(rawArgs);
    await requireBrand(args, client, userId);
    return await invokeFn(
      client,
      "brand-discount-upsert",
      buildCreateDiscountRequest(
        args,
        undefined,
        typeof context?.operationId === "string" &&
          context.operationId.includes(":")
          ? context.operationId
          : undefined,
      ),
      undefined,
      { refusals: DISCOUNT_WRITE_REFUSAL_COPY },
    );
  },
);

/** #4304: the exact edge request for canonical `create_discount` args. */
export function buildCreateDiscountRequest(
  args: Record<string, unknown>,
  now: () => Date = () => new Date(),
  operationKey?: string,
): Record<string, unknown> {
  const targets = Array.isArray(args.targets)
    ? args.targets.map((value) => {
      const target = value as Record<string, unknown>;
      return target.target_kind === "listing_kind"
        ? { targetKind: "listing_kind", listingKind: target.listing_kind }
        : { targetKind: target.target_kind, targetId: target.target_id };
    })
    : [];
  return {
    action: "create",
    ...(operationKey ? { operationKey } : {}),
    payload: {
      brandId: args.brand_id,
      kind: args.kind,
      code: args.code,
      name: args.name,
      valueType: args.value_type,
      valueBps: args.value_bps,
      valueMinor: args.value_minor,
      scopeKind: args.scope_kind,
      combinesWith: args.combines_with,
      startsAt: args.starts_at ?? now().toISOString(),
      endsAt: args.ends_at,
      endsAfterCount: args.ends_after_count,
      maxTotalUses: args.max_total_uses,
      maxUsesPerBuyer: args.max_uses_per_buyer,
      minSubtotalMinor: args.min_subtotal_minor,
      status: "active",
      source: "ari",
      targets,
    },
  };
}

/** #4304: the exact edge request for a discount status change (pause, resume, end). */
export function buildDiscountStatusRequest(
  action: "pause" | "resume" | "end",
  args: Record<string, unknown>,
): Record<string, unknown> {
  return {
    action,
    payload: {
      id: args.discount_id,
      brandId: args.brand_id,
      version: args.version,
      source: "ari",
    },
  };
}

// #4304 — pause, resume and end share one request shape: the Host names a
// discount, Ari reads its id and version from list_discounts, then proposes
// the change. The edge writer owns the transition and the version check.
const pauseDiscount = writeTool(
  "pause_discount",
  "Pause a discount after the Host confirms. Existing orders keep their price.",
  {
    brand_id: UUID,
    discount_id: UUID,
    version: { type: "integer", minimum: 1 },
  },
  ["brand_id", "discount_id", "version"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await invokeFn(
      client,
      "brand-discount-upsert",
      buildDiscountStatusRequest("pause", args),
      undefined,
      { refusals: DISCOUNT_WRITE_REFUSAL_COPY },
    );
  },
);

const resumeDiscount = writeTool(
  "resume_discount",
  "Resume a paused discount after the Host confirms, so buyers can use it again. Get discount_id and version from list_discounts first.",
  {
    brand_id: UUID,
    discount_id: UUID,
    version: { type: "integer", minimum: 1 },
  },
  ["brand_id", "discount_id", "version"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await invokeFn(
      client,
      "brand-discount-upsert",
      buildDiscountStatusRequest("resume", args),
      undefined,
      { refusals: DISCOUNT_WRITE_REFUSAL_COPY },
    );
  },
);

const endDiscount = writeTool(
  "end_discount",
  "End a discount for good after the Host confirms. Buyers stop receiving it; existing orders keep their price. Get discount_id and version from list_discounts first.",
  {
    brand_id: UUID,
    discount_id: UUID,
    version: { type: "integer", minimum: 1 },
  },
  ["brand_id", "discount_id", "version"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await invokeFn(
      client,
      "brand-discount-upsert",
      buildDiscountStatusRequest("end", args),
      undefined,
      { refusals: DISCOUNT_WRITE_REFUSAL_COPY },
    );
  },
);

/** #4304: the discount tools whose cards name the discount. */
const DISCOUNT_STATUS_TOOLS = new Set([
  "pause_discount",
  "resume_discount",
  "end_discount",
]);

/**
 * #4304: proposal-time name for a pause/resume/end discount card. Reads the
 * row through the caller-bound client (bd_read RLS: brand members rank >= 20),
 * so a paused discount, which brand_discounts_list never returns, is found
 * too. Returns the code when the discount has one, else its name. Any miss or
 * failure returns null and never blocks the proposal.
 */
export async function preflightDiscountProposal(
  toolName: string,
  args: Record<string, unknown>,
  client: any,
): Promise<Record<string, unknown> | null> {
  if (!DISCOUNT_STATUS_TOOLS.has(toolName)) return null;
  if (!client || !isUuid(args.discount_id) || !isUuid(args.brand_id)) {
    return null;
  }
  try {
    const { data, error } = await client
      .from("brand_discounts")
      .select("id,code,name")
      .eq("id", args.discount_id)
      .eq("brand_id", args.brand_id)
      .maybeSingle();
    if (error || !data || data.id !== args.discount_id) return null;
    const code = typeof data.code === "string" ? data.code.trim() : "";
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const label = code || name;
    return label ? { discount_name: label } : null;
  } catch {
    return null;
  }
}

// #3872 R2 — Ari shares the exact Host referral control plane. It never
// inserts offer/member rows directly; the caller-bound edge functions and SQL
// retain permission, overlap, rollout and cash-offer finance gates.
const listReferralOffers = writeTool(
  "list_referral_offers",
  "List a brand's referral offers with member, attributed-sale and reward totals.",
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await callRpc(client, "brand_referral_offers", {
      p_brand_id: args.brand_id,
    });
  },
);

const createReferralOffer = writeTool(
  "create_referral_offer",
  "Propose a buyer, invited-promoter, or combined referral offer. Cash offers still require a finance manager at execution.",
  {
    brand_id: UUID,
    name: { type: "string", minLength: 1, maxLength: 60 },
    audience: { type: "string", enum: ["buyers", "invited", "both"] },
    scope_kind: { type: "string", enum: ["brand", "listings"] },
    reward_kind: { type: "string", enum: ["cash", "voucher", "perk"] },
    share_bps: { type: "integer", minimum: 100, maximum: 5000 },
    voucher_template: { type: "object" },
    perk_text: { type: "string", minLength: 1, maxLength: 80 },
    perk_threshold: { type: "integer", minimum: 1 },
    budget_minor: { type: "integer", minimum: 1 },
    currency: { type: "string", minLength: 3, maxLength: 3 },
    starts_at: { type: "string", format: "date-time" },
    ends_at: { type: "string", format: "date-time" },
    listings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          listing_kind: { type: "string", enum: ["event", "venue"] },
          listing_id: UUID,
        },
        required: ["listing_kind", "listing_id"],
      },
    },
    tiers: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          min_sales: { type: "integer", minimum: 1 },
          share_bps: { type: "integer", minimum: 100, maximum: 5000 },
        },
        required: ["min_sales", "share_bps"],
      },
    },
  },
  ["brand_id", "name", "audience", "scope_kind", "reward_kind", "currency"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await invokeFn(client, "referral-offer-upsert", {
      action: "create",
      payload: {
        brandId: args.brand_id,
        name: args.name,
        audience: args.audience,
        scopeKind: args.scope_kind,
        rewardKind: args.reward_kind,
        shareBps: args.share_bps,
        voucherTemplate: args.voucher_template,
        perkText: args.perk_text,
        perkThreshold: args.perk_threshold,
        budgetMinor: args.budget_minor,
        currency: args.currency,
        startsAt: args.starts_at ?? new Date().toISOString(),
        endsAt: args.ends_at,
        status: "active",
        source: "ari",
        listings: Array.isArray(args.listings)
          ? args.listings.map((value) => {
            const row = value as Record<string, unknown>;
            return { listingKind: row.listing_kind, listingId: row.listing_id };
          })
          : [],
        tiers: Array.isArray(args.tiers)
          ? args.tiers.map((value) => {
            const row = value as Record<string, unknown>;
            return { minSales: row.min_sales, shareBps: row.share_bps };
          })
          : [],
      },
    });
  },
);

const invitePromoters = writeTool(
  "invite_promoters",
  "Invite up to 50 promoters by email to an active invited-promoter referral offer.",
  {
    brand_id: UUID,
    offer_id: UUID,
    members: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          email: { type: "string", format: "email" },
          display_name: { type: "string", minLength: 1, maxLength: 100 },
          code: { type: "string", minLength: 4, maxLength: 16 },
        },
        required: ["email"],
      },
    },
  },
  ["brand_id", "offer_id", "members"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await invokeFn(client, "referral-member-invite", {
      offerId: args.offer_id,
      members: Array.isArray(args.members)
        ? args.members.map((value) => {
          const row = value as Record<string, unknown>;
          return {
            email: row.email,
            displayName: row.display_name,
            code: row.code,
          };
        })
        : [],
    });
  },
);

const scheduleCampaign = writeTool(
  "schedule_campaign",
  "Schedule a draft campaign for later send.",
  { campaign_id: UUID, scheduled_for: { type: "string", format: "date-time" } },
  ["campaign_id", "scheduled_for"],
  async (args, client, _userId) => {
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    // issue #2291 — CONTENT GATE. `schedule_campaign` carries NO confirm phrase
    // (only `send_campaign_now` does), and cron `orch_0815_b_marketing_send`
    // dispatches whatever is 'scheduled' every minute under the service role.
    // So arming a campaign here is, in practice, sending it — with no human in
    // the loop. Fixing only `draft_campaign` would leave this independently
    // exploitable against the empty-bodied drafts the composer already
    // persists (11 of them in production at the time of writing), because
    // those carry the RIGHT keys with EMPTY values and the key mismatch never
    // enters into it.
    const { data: existing, error: loadErr } = await client
      .from("marketing_campaigns")
      .select("channel_payload")
      .eq("id", args.campaign_id)
      .maybeSingle();
    if (loadErr) throw new ToolError("RPC_FAILED", loadErr.message);
    if (!existing) throw new ToolError("INVALID_ARGS", "Campaign not found");
    const payloadIssues = campaignPayloadIssues(
      (existing as { channel_payload?: unknown }).channel_payload,
    );
    if (payloadIssues.length > 0) {
      throw new ToolError(
        "INVALID_ARGS",
        `This campaign cannot be scheduled yet: ${payloadIssues.join("; ")}`,
      );
    }
    const { data, error } = await client
      .from("marketing_campaigns")
      .update({
        status: "scheduled",
        scheduled_for: args.scheduled_for,
        updated_at: new Date().toISOString(),
      })
      .eq("id", args.campaign_id)
      .in("status", ["draft", "scheduled"])
      .select("id, status, scheduled_for")
      .maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (!data) {
      throw new ToolError(
        "INVALID_ARGS",
        "Campaign is not a draft/scheduled row",
      );
    }
    return data;
  },
);

const sendCampaignNow = writeTool(
  "send_campaign_now",
  "Send a campaign immediately via marketing-send. Irreversible — type-to-confirm SEND.",
  { campaign_id: UUID },
  ["campaign_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    // #1980 — EXACT composer "Send now" contract. `marketing-send` self-detects
    // the direct path from `campaign_id` + a non-service-role JWT and verifies
    // ownership; it reads NO `sendNow` flag (the pre-repair extra key was dead).
    // Idempotency is owned inside the function per-recipient
    // (marketing_messages upsert on (campaign_id, recipient_*)), so no
    // Idempotency-Key header is sent — matching sendNow() in
    // mingla-business/src/services/marketing/marketingCampaignService.ts.
    return await invokeFn(client, "marketing-send", {
      campaign_id: args.campaign_id,
    });
  },
  "SEND",
);

const cancelCampaign = writeTool(
  "cancel_campaign",
  "Cancel a scheduled campaign.",
  { campaign_id: UUID },
  ["campaign_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    const { data, error } = await client
      .from("marketing_campaigns")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", args.campaign_id)
      .eq("status", "scheduled")
      .select("id, status")
      .maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (!data) {
      throw new ToolError(
        "INVALID_ARGS",
        "Only a scheduled campaign can be cancelled",
      );
    }
    return data;
  },
);

function hostAdScheduleDays(startsAt: unknown, endsAt: unknown): number {
  return calendarDaysBetween(
    typeof startsAt === "string" ? startsAt : null,
    typeof endsAt === "string" ? endsAt : null,
  ) ?? 1;
}

type AriAdPlanAggregate = {
  plan: {
    id: string;
    brand_id: string | null;
    owner_kind: string;
    state: string;
  };
  version: {
    id: string;
    plan_hash: string;
    host_currency: string;
    host_budget_cents: number;
    canonical_plan: Record<string, unknown>;
  };
  provider_allocations: Array<Record<string, unknown>>;
  targeting_snapshots: Array<Record<string, unknown>>;
  funding_hold?: Record<string, unknown> | null;
};

export function buildHostAdCreatePayload(
  aggregate: AriAdPlanAggregate,
  platform: string,
  operationId: string,
  validateOnly = false,
): Record<string, unknown> {
  const canonical = aggregate.version.canonical_plan;
  const destination = canonical.destination as Record<string, unknown>;
  const schedule = (canonical.schedule ?? {}) as Record<string, unknown>;
  const creativeId = String(canonical.creative_library_id ?? "");
  const name = String(canonical.name ?? "Mingla promotion");
  const copyIntent = (canonical.copy ?? {}) as Record<string, unknown>;
  const primary = String(copyIntent.primary ?? canonical.primary_text ?? name);
  const allocation = aggregate.provider_allocations.find((row) =>
    row.platform === platform
  );
  const snapshot = aggregate.targeting_snapshots.find((row) =>
    row.platform === platform
  );
  if (!allocation || !snapshot) {
    throw new ToolError(
      "INVALID_ARGS",
      "This ad is missing an app or its audience. Ask me to set the ad up again.",
    );
  }
  const deliveryBudgets = canonical.delivery_budgets as
    | Record<string, Record<string, unknown>>
    | undefined;
  const delivery = deliveryBudgets?.[platform];
  const hostDaily = Number(delivery?.host_amount_cents);
  const hostCap = Number(allocation.host_budget_cents);
  const providerDaily = Number(delivery?.provider_amount_cents);
  const providerCap = Number(allocation.provider_budget_cents);
  if (
    !Number.isSafeInteger(hostDaily) || hostDaily <= 0 ||
    !Number.isSafeInteger(hostCap) || hostCap <= 0 ||
    (validateOnly && (
      !Number.isSafeInteger(providerDaily) || providerDaily <= 0 ||
      !Number.isSafeInteger(providerCap) || providerCap <= 0
    ))
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "This ad's budget isn't complete. Ask me to set the budget again.",
    );
  }
  const audience = (snapshot.audience_intent ?? {}) as Record<string, unknown>;
  const target = providerExecutionTargeting(
    platform as "meta" | "google" | "tiktok" | "snapchat" | "reddit",
    audience,
    (snapshot.compiled_targeting ?? {}) as Record<string, unknown>,
  );
  // #4238: no lane (the server derives it from the owner) and no objective
  // fields (the server derives them from the plan hash).
  const aiGenerated = (canonical.media_rights as
    | Record<string, unknown>
    | undefined)?.ai_generated === true;
  const base: Record<string, unknown> = {
    platform,
    owner_kind: "host",
    brand_id: aggregate.plan.brand_id,
    plan_version_id: aggregate.version.id,
    plan_hash: aggregate.version.plan_hash,
    request_id: (
      "ari_plan_" + aggregate.version.plan_hash + "_" + platform +
      (validateOnly ? "_validate" : "")
    ).slice(0, 120),
    name,
    // #4238: the descriptor only; create refuses the full canonical object.
    destination: destinationDescriptorOf(destination),
    destinations: [destinationDescriptorOf(destination)],
    budget: {
      type: "daily",
      amount_cents: validateOnly ? providerDaily : hostDaily,
      cap_cents: validateOnly ? providerCap : hostCap,
    },
    schedule,
    targeting: target,
    audience_intent: audience,
    copy_intent: copyIntent,
    creative_intent: {
      kind: "video",
      creative_library_id: creativeId,
      image_url: null,
    },
    compliance: { aiGenerated, specialAdCategory: "NONE" },
    ...(validateOnly ? { validate_only: true } : {}),
  };
  if (platform === "tiktok") {
    return {
      ...base,
      creative: {
        kind: "video",
        creative_library_id: creativeId,
        // #4238: never cut (create_version refused over-long words).
        ad_text: primary.replace(/\p{Extended_Pictographic}/gu, ""),
      },
    };
  }
  if (platform === "reddit") {
    return {
      ...base,
      creative: {
        kind: "video",
        creative_library_id: creativeId,
        headline: primary,
      },
    };
  }
  if (platform === "snapchat") {
    return {
      ...base,
      creative: {
        kind: "video",
        creative_library_id: creativeId,
        headline: name,
        brand_name: String(destination.brand_slug ?? "Mingla").slice(0, 32),
      },
    };
  }
  if (platform === "google") {
    return {
      ...base,
      creative: {
        kind: "video",
        creative_library_id: creativeId,
        headlines: [name],
        long_headlines: [primary],
        descriptions: [primary],
        business_name: String(destination.brand_slug ?? "Mingla").slice(0, 25),
      },
      keywords: [],
    };
  }
  return {
    ...base,
    creative: {
      kind: "video",
      creative_library_id: creativeId,
      message: primary,
      // #4238: the button comes from the plan, mapped on the server.
      headline: name,
      ai_generated: aiGenerated,
    },
    special_ad_categories: [],
  };
}

function normalizedAdTargetName(value: string): string {
  return value.trim().toLocaleLowerCase("en-US").replace(/\s+/g, " ");
}

function ariTargetingResultName(
  value: Record<string, unknown>,
): string {
  const meta = value.meta !== null && typeof value.meta === "object" &&
      !Array.isArray(value.meta)
    ? value.meta as Record<string, unknown>
    : {};
  return String(meta.city ?? meta.name ?? value.name ?? "").trim();
}

type AriPlace = {
  name: string;
  countryCode: string;
  kind?: "city" | "region" | "pin";
  radiusKm?: number;
};

/** The key the server compiler reads ids under (regions and pins prefixed). */
function ariPlaceKey(place: AriPlace): string {
  const base = `${place.countryCode}:${normalizedAdTargetName(place.name)}`;
  return place.kind === "region" || place.kind === "pin"
    ? `${place.kind}:${base}`
    : base;
}

/** #4238: a wider area Ari used for one place on one app. */
type AriWiderPick = { name: string; wholeCountry: boolean };

/**
 * #4238 I-4238-PER-APP-MATCH: Ari asks each app on its own (the server's
 * one matcher, `match: true`), the same as the Host builder and Admin. A
 * wider area an app offers (TikTok "Lagos State") is used and said on the
 * card — approving the card accepts it. An app error is recorded as
 * "Couldn't check", never as not found (I-4238-ERROR-IS-NOT-MISSING).
 */
export async function resolveAriTargetingRefs(
  client: any,
  brandId: string,
  platforms: string[],
  cities: AriPlace[],
  interests: string[],
  excluded: AriPlace[] = [],
  languages: string[] = [],
): Promise<{
  refs: Record<string, unknown>;
  notes: string[];
  /**
   * #4238: per app, the places whose id is a wider area Ari used, keyed by
   * place key, so the saved picks read back as accepted wider areas.
   */
  wider: Record<string, Record<string, AriWiderPick>>;
}> {
  const widerByPlatform: Record<string, Record<string, AriWiderPick>> = {};
  const refsByPlatform: Record<string, {
    locationIds?: Record<string, string>;
    interestIds?: Record<string, string>;
    languageIds?: Record<string, string>;
  }> = {};
  const notes: string[] = [];
  const ask = async (body: Record<string, unknown>) => {
    try {
      return await invokeFn(client, "admin-ad-targeting-search", {
        owner_kind: "host",
        brand_id: brandId,
        match: true,
        ...body,
      }) as {
        unavailable?: boolean;
        match?: {
          state?: string;
          best?: { id?: unknown; name?: unknown };
          wider?: { id?: unknown; name?: unknown; meta?: unknown };
        };
      };
    } catch {
      return { unavailable: true };
    }
  };
  await Promise.all(platforms.map(async (platform) => {
    const app = HOST_AD_PLATFORM_NAMES[platform] ?? platform;
    const locationIds: Record<string, string> = {};
    const interestIds: Record<string, string> = {};
    const languageIds: Record<string, string> = {};
    const lookup = async (place: AriPlace, leaveOut: boolean) => {
      const needs = place.kind === "pin"
        ? platform === "tiktok"
        : ["meta", "tiktok", "google"].includes(platform) &&
          (!leaveOut || platform === "meta");
      if (!needs) return;
      const parts = place.name.split(",").map((part) => part.trim())
        .filter(Boolean);
      const response = await ask({
        platform,
        kind: place.kind === "region" ? "region" : "city",
        q: place.kind === "pin"
          ? parts[parts.length - 1] ?? place.name
          : place.name,
        country: place.countryCode,
      });
      if (response.unavailable) {
        notes.push(`Couldn't check ${app} for ${place.name}. Try again.`);
        return;
      }
      const best = response.match?.state === "match"
        ? response.match.best
        : response.match?.state === "wider"
        ? response.match.wider
        : null;
      const id = typeof best?.id === "string" ? best.id.trim() : "";
      if (!id) {
        notes.push(`${app} couldn't find ${place.name}.`);
        return;
      }
      locationIds[ariPlaceKey(place)] = id;
      if (response.match?.state !== "wider") return;
      const widerMeta = response.match.wider?.meta;
      // #4238 live check: TikTok has nothing below the country in Nigeria,
      // so the wider area can be the whole country.
      const wholeCountry = widerMeta !== null &&
        typeof widerMeta === "object" &&
        String((widerMeta as Record<string, unknown>).level ?? "")
            .toUpperCase() === "COUNTRY";
      const widerName = wholeCountry
        ? `all of ${adCountryName(place.countryCode)}`
        : String(best?.name ?? "a wider area");
      (widerByPlatform[platform] ??= {})[ariPlaceKey(place)] = {
        name: widerName,
        wholeCountry,
      };
      if (wholeCountry) {
        notes.push(
          `${app} has no smaller area for ${place.name}, so it shows your ad across ${widerName} (wider area).`,
        );
      } else if (place.kind !== "pin") {
        notes.push(
          `${app} only knows ${widerName}, not ${place.name}, so it uses that wider area.`,
        );
      }
    };
    await Promise.all([
      ...cities.map((place) => lookup(place, false)),
      ...excluded.map((place) => lookup(place, true)),
    ]);
    if (platform === "reddit") {
      for (const interest of interests) {
        interestIds[normalizedAdTargetName(interest)] = interest;
      }
    } else {
      await Promise.all(interests.map(async (interest) => {
        const response = await ask({ platform, kind: "interest", q: interest });
        if (response.unavailable) {
          notes.push(`Couldn't check ${app} for ${interest}. Try again.`);
          return;
        }
        const best = response.match?.state === "match"
          ? response.match.best
          : null;
        const id = typeof best?.id === "string" ? best.id.trim() : "";
        if (id) interestIds[normalizedAdTargetName(interest)] = id;
        else notes.push(`${app} has nothing like ${interest}.`);
      }));
    }
    if (platform === "meta") {
      await Promise.all(languages.map(async (code) => {
        const response = await ask({ platform, kind: "language", q: code });
        const id = response.match?.best?.id;
        if (typeof id === "string" && id) languageIds[code] = id;
      }));
    }
    refsByPlatform[platform] = {
      ...(Object.keys(locationIds).length > 0 ? { locationIds } : {}),
      ...(Object.keys(interestIds).length > 0 ? { interestIds } : {}),
      ...(Object.keys(languageIds).length > 0 ? { languageIds } : {}),
    };
  }));
  return { refs: refsByPlatform, notes, wider: widerByPlatform };
}

const HOST_AD_PLATFORM_NAMES: Record<string, string> = {
  meta: "Facebook & Instagram",
  google: "Google",
  tiktok: "TikTok",
  snapchat: "Snapchat",
  reddit: "Reddit",
};

/** "NG" lookalike names read as "People like your guests in Nigeria". */
function ariAudienceName(row: Record<string, unknown>): string {
  const country = typeof row.lookalike_country === "string"
    ? row.lookalike_country
    : "";
  if (row.kind === "lookalike" && country) {
    let name = country;
    try {
      name = new Intl.DisplayNames(["en"], { type: "region" }).of(country) ??
        country;
    } catch {
      name = country;
    }
    return `People like your guests in ${name}`;
  }
  return String(row.display_name ?? "Audience");
}

// #4238 wave 2 rework — the same size words the Host app shows
// (hostAdAudienceSize in mingla-business hostAdCopy.ts). host_ad_audiences
// encodes 1-9 people as approx_size 1, so a bare number would let Ari say
// "about 1 person" for a list of six. A lookalike has no size of its own.
export function ariAudienceSizeWords(
  row: Record<string, unknown>,
): string | null {
  if (row.kind === "lookalike") return null;
  const size = typeof row.approx_size === "number" ? row.approx_size : null;
  if (size === 0) return "No people yet";
  const platforms = Array.isArray(row.platforms)
    ? row.platforms as Record<string, unknown>[]
    : [];
  const building = platforms.length > 0 &&
    platforms.every((item) =>
      item.state === "pending" || item.state === "syncing"
    );
  if (size === null || building) return "Building now";
  if (size < 10) return "Fewer than 10 people";
  return `About ${size.toLocaleString("en-US")} people`;
}

const AD_AUDIENCE_NOT_OWNED =
  "That audience doesn't belong to this brand. Ads can only use the brand's own audiences from list_ad_audiences.";

/**
 * #4238: the chosen audiences, checked and named at CARD time. Every key must
 * be one host_ad_audiences returns for this brand (so never another brand's,
 * the hidden seed, or a Mingla-wide key), and a lookalike runs only when its
 * one country is the only country picked. Refusals are AD_AUDIENCE_NOT_OWNED,
 * which agent-chat says in plain words before any card. Returns the plain
 * names in the order picked.
 */
export async function ariCheckedAudienceNames(
  args: Record<string, unknown>,
  client: any,
): Promise<string[]> {
  const raw = args.audience_keys;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 3) {
    throw new ToolError(
      "AD_AUDIENCE_NOT_OWNED",
      "An ad can use up to 3 of the brand's own audiences.",
    );
  }
  const keys = [...new Set(raw.map((key) => String(key)))];
  if (keys.length === 0) return [];
  const prefix = `brand:${String(args.brand_id ?? "").toLowerCase()}:`;
  if (
    !isUuid(args.brand_id) ||
    keys.some((key) => !key.startsWith(prefix) || key.endsWith(":seed"))
  ) {
    throw new ToolError("AD_AUDIENCE_NOT_OWNED", AD_AUDIENCE_NOT_OWNED);
  }
  const { data, error } = await client.rpc("host_ad_audiences", {
    p_brand_id: args.brand_id,
  });
  if (error) {
    throw new ToolError(
      "AD_AUDIENCE_NOT_OWNED",
      "I couldn't check this brand's audiences just now. Try again, or run the ad without them.",
    );
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const upper = (value: unknown) => String(value).trim().toUpperCase();
  const countries = Array.isArray(args.countries)
    ? [...new Set(args.countries.map(upper))]
    : [];
  return keys.map((key) => {
    const row = rows.find((item) => item.audience_key === key);
    if (!row) {
      throw new ToolError("AD_AUDIENCE_NOT_OWNED", AD_AUDIENCE_NOT_OWNED);
    }
    if (
      row.kind === "lookalike" &&
      !(countries.length === 1 && countries[0] === row.lookalike_country)
    ) {
      throw new ToolError(
        "AD_AUDIENCE_NOT_OWNED",
        `${ariAudienceName(row)} can only run when ${
          adCountryName(String(row.lookalike_country ?? ""))
        } is the only country. Pick just that country, or leave that audience out.`,
      );
    }
    return ariAudienceName(row);
  });
}

// #4238 wave 2 — the brand's own audiences, names and rough sizes only. The
// RPC runs under the caller's JWT and refuses brands the caller can't read.
const listAdAudiences = writeTool(
  "list_ad_audiences",
  'List the brand\'s own ad audiences (past guests, contacts, people like your guests) with their size in words and which apps they\'re ready on. Names and sizes only: never people. Each size is already plain words ("About 250 people", "Fewer than 10 people", "No people yet", "Building now"); repeat it exactly as given and never turn it into a number. A lookalike has no size (size is null), so say only which apps are building it. Use the returned keys in propose_ad_plan audience_keys; never invent keys.',
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    const { data, error } = await client.rpc("host_ad_audiences", {
      p_brand_id: args.brand_id,
    });
    if (error) {
      throw new ToolError(
        "RPC_FAILED",
        "I couldn't load your audiences just now. You can still run the ad to everyone in the places you pick.",
      );
    }
    return {
      audiences: ((data ?? []) as Record<string, unknown>[]).map((row) => {
        const platforms = Array.isArray(row.platforms)
          ? row.platforms as Record<string, unknown>[]
          : [];
        return {
          key: String(row.audience_key),
          name: ariAudienceName(row),
          size: ariAudienceSizeWords(row),
          ready_on: platforms.filter((item) => item.state === "ready").map(
            (item) => adPlatformName(item.platform),
          ),
          not_enough: platforms.filter((item) =>
            item.state === "below_minimum" &&
            typeof item.needed_count === "number"
          ).map((item) => ({
            app: adPlatformName(item.platform),
            needed: item.needed_count,
          })),
        };
      }),
    };
  },
);

// Issue #3697 v1.4 — Ari creates the same server-owned plan as the Host and
// Admin builders. Currency is deliberately absent: the server derives the
// verified brand settlement currency and provider-account currency.
const proposeAdPlan = writeTool(
  "propose_ad_plan",
  "Create a resumable Host Ads plan without spending. The server freezes currency, provider allocation and targeting. Each platform can optimise for page visits or, where the platform has enough sales data and the page sells tickets, ticket sales; a free event or RSVP page can optimise for sign-ups instead (optimize_for). Never pick ticket sales for a free event. Distinct from draft_campaign (Blast email/SMS).",
  {
    brand_id: UUID,
    name: STR,
    dest_page_type: { type: "string" },
    dest_brand_slug: STR,
    dest_entity_slug: { type: "string" },
    platform: { type: "string" },
    platforms: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 5,
    },
    budget_cents: { type: "integer", minimum: 100 },
    daily_budget_cents: { type: "integer", minimum: 100 },
    countries: {
      type: "array",
      items: { type: "string", minLength: 2, maxLength: 2 },
    },
    cities: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 1, maxLength: 120 },
          country_code: { type: "string", minLength: 2, maxLength: 2 },
          // #4238: a city (default), a whole region/state, or a pin (an
          // address), each with its own distance (default 17 km).
          kind: { type: "string", enum: ["city", "region", "pin"] },
          radius_km: { type: "number", minimum: 0.1, maximum: 100 },
        },
        required: ["name", "country_code"],
      },
    },
    radius_km: { type: "number", minimum: 1, maximum: 100 },
    // #4238: places to leave out (Facebook & Instagram and Snapchat only).
    excluded_places: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 1, maxLength: 120 },
          country_code: { type: "string", minLength: 2, maxLength: 2 },
          kind: { type: "string", enum: ["city", "region"] },
        },
        required: ["name", "country_code"],
      },
    },
    languages: {
      type: "array",
      maxItems: 5,
      items: { type: "string", enum: ["en", "fr", "ar", "pt", "es"] },
    },
    call_to_action: {
      type: "string",
      enum: ["tickets", "book", "signup", "learn"],
    },
    budget_mode: { type: "string", enum: ["total", "daily"] },
    exclude_past_buyers: { type: "boolean" },
    interests: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 120 },
    },
    age_min: { type: "integer", minimum: 13, maximum: 100 },
    age_max: { type: "integer", minimum: 13, maximum: 100 },
    gender: { type: "string", enum: ["all", "men", "women"] },
    starts_at: { type: "string" },
    ends_at: { type: "string" },
    primary_text: { type: "string" },
    creative_library_id: UUID,
    accept_broader_targeting: { type: "boolean" },
    rights_confirmed: { type: "boolean" },
    rights_basis: {
      type: "string",
      enum: ["owned", "licensed", "authorized_by_brand"],
    },
    ai_generated: { type: "boolean" },
    optimize_for: { type: "string", enum: ["visits", "sales", "signups"] },
    // #4238 W5 (U-3): apps the Host agreed may run page visits instead.
    acknowledged_visits_fallback: {
      type: "array",
      items: { type: "string" },
      maxItems: 5,
    },
    // #4238 W5 (6b): 1–5 of the brand's own videos or photos.
    creative_library_ids: {
      type: "array",
      items: UUID,
      minItems: 1,
      maxItems: 5,
    },
    // #4238: keys from list_ad_audiences only; the server checks ownership.
    audience_keys: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 120 },
      maxItems: 3,
    },
  },
  [
    "brand_id",
    "name",
    "dest_page_type",
    "dest_brand_slug",
    "budget_cents",
    "countries",
    "rights_confirmed",
    "rights_basis",
    "ai_generated",
  ],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    // #4238: a Host plan may use only this brand's own audiences. The server
    // refuses others too (create_version 422 audience_not_owned); this gives
    // Ari the plain reason first.
    if (Array.isArray(args.audience_keys)) {
      const prefix = `brand:${String(args.brand_id).toLowerCase()}:`;
      if (
        args.audience_keys.some((key) =>
          typeof key !== "string" || !key.startsWith(prefix) ||
          key.endsWith(":seed")
        )
      ) {
        throw new ToolError("INVALID_ARGS", AD_AUDIENCE_NOT_OWNED);
      }
    }
    const platforms = [
      ...new Set(
        (Array.isArray(args.platforms) && args.platforms.length > 0
          ? args.platforms
          : [args.platform]).map((value) =>
            String(value ?? "").trim().toLowerCase()
          ),
      ),
    ];
    if (
      platforms.length === 0 ||
      platforms.some((platform) => !HOST_AD_PLATFORMS.has(platform))
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "platforms must contain meta, google, tiktok, snapchat, or reddit",
      );
    }
    const countries = Array.isArray(args.countries)
      ? [
        ...new Set(
          args.countries.map((value) => String(value).trim().toUpperCase()),
        ),
      ]
      : [];
    if (
      countries.length === 0 ||
      countries.some((value) => !/^[A-Z]{2}$/.test(value))
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "countries must contain explicit two-letter country codes",
      );
    }
    const cities = Array.isArray(args.cities)
      ? args.cities.map((value) => {
        const row = value !== null && typeof value === "object" &&
            !Array.isArray(value)
          ? value as Record<string, unknown>
          : {};
        const kind = row.kind === "region" || row.kind === "pin"
          ? row.kind as "region" | "pin"
          : undefined;
        const ownRadius = typeof row.radius_km === "number"
          ? row.radius_km
          : typeof args.radius_km === "number"
          ? args.radius_km
          : 17;
        return {
          name: String(row.name ?? "").trim(),
          countryCode: String(row.country_code ?? "").trim().toUpperCase(),
          ...(kind ? { kind } : {}),
          // #4238: Seth's default of 17 km (Meta's floor around a city).
          ...(kind === "region" ? {} : { radiusKm: ownRadius }),
        };
      })
      : [];
    const excludedPlaces = Array.isArray(args.excluded_places)
      ? args.excluded_places.map((value) => {
        const row = value !== null && typeof value === "object"
          ? value as Record<string, unknown>
          : {};
        return {
          name: String(row.name ?? "").trim(),
          countryCode: String(row.country_code ?? "").trim().toUpperCase(),
          ...(row.kind === "region" ? { kind: "region" as const } : {}),
        };
      }).filter((place) => place.name && countries.includes(place.countryCode))
      : [];
    const languages = Array.isArray(args.languages)
      ? [...new Set(args.languages.map(String))]
      : [];
    if (
      cities.some((city) =>
        !city.name || !/^[A-Z]{2}$/.test(city.countryCode) ||
        !countries.includes(city.countryCode)
      )
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "Each city needs a name and a country_code included in countries",
      );
    }
    const interests = Array.isArray(args.interests)
      ? [...new Set(args.interests.map((value) => String(value).trim()))]
        .filter(Boolean)
      : [];
    const radiusKm = args.radius_km === undefined
      ? null
      : Number(args.radius_km);
    if (
      radiusKm !== null &&
      (!Number.isFinite(radiusKm) || radiusKm < 1 || radiusKm > 100 ||
        cities.length === 0)
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "radius_km requires at least one city and must be from 1 through 100",
      );
    }
    const gender = ["all", "men", "women"].includes(String(args.gender))
      ? String(args.gender)
      : "all";
    if (
      args.rights_confirmed !== true ||
      !["owned", "licensed", "authorized_by_brand"].includes(
        String(args.rights_basis ?? ""),
      ) || typeof args.ai_generated !== "boolean"
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "Confirm paid-ad media rights, choose the rights basis, and disclose whether the asset is AI-generated",
      );
    }
    if (!isUuid(args.creative_library_id)) {
      throw new ToolError(
        "INVALID_ARGS",
        "Pick one ready video for this ad first.",
      );
    }
    const { data: creative, error: creativeError } = await client
      .from("ad_creatives")
      .select("id,brand_id,kind,status")
      .eq("id", args.creative_library_id)
      .maybeSingle();
    if (
      creativeError || !creative || creative.brand_id !== args.brand_id ||
      // #4238 W5 (T-9): an active photo is allowed too, where the app takes
      // one (the server refuses it on an app that doesn't).
      ((creative.kind !== "video" || creative.status !== "active") &&
        !(creative.kind === "image" && creative.status === "active"))
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "That video isn't ready or doesn't belong to this brand. Pick another ready video.",
      );
    }
    // #4238: a Host cannot read ad_connections under RLS (admin-only), so the
    // ready accounts come from the same server-owned Host setup the Business
    // builder uses. The server decides which lane those accounts are on.
    const setup = await invokeFn(client, "ad-plan", {
      action: "host_setup",
      brand_id: args.brand_id,
    }) as {
      connections?: Array<{
        id?: string;
        platform?: string;
        sales?: { ready?: boolean };
        signups?: { ready?: boolean };
      }>;
      pages?: Array<Record<string, unknown>>;
    };
    const setupConnections = Array.isArray(setup.connections)
      ? setup.connections
      : [];
    // #4238: one ad covers every date of a series and ends by the last day
    // people can book. A page the server can't promote is refused in plain
    // words; no end means the last bookable moment; a later end is refused.
    const seriesPage = adFindSetupPage(setup.pages, args);
    if (seriesPage && seriesPage.ok === false) {
      throw new ToolError("INVALID_ARGS", adPageRefusalWords(seriesPage));
    }
    const effectiveEnd = adEffectiveScheduleEnd(
      args.ends_at,
      seriesPage,
      args.starts_at,
    );
    if (!effectiveEnd.ok) {
      throw new ToolError("INVALID_ARGS", effectiveEnd.message);
    }
    const scheduleEndsAt = effectiveEnd.endsAt;
    const cap = Number(args.budget_cents);
    const days = hostAdScheduleDays(args.starts_at, scheduleEndsAt);
    const daily = Number(args.daily_budget_cents ?? Math.ceil(cap / days));
    if (
      !Number.isSafeInteger(cap) || cap < 100 || !Number.isSafeInteger(daily) ||
      daily < 100 * platforms.length || cap < 100 * platforms.length ||
      daily > cap
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "budget_cents and daily_budget_cents are invalid",
      );
    }
    const connections = platforms.map((platform) =>
      setupConnections.find((connection) =>
        connection.platform === platform && isUuid(connection.id)
      )
    );
    const missingPlatform = platforms.find((_, index) => !connections[index]);
    if (missingPlatform) {
      throw new ToolError(
        "RPC_FAILED",
        `Ads aren't available on ${
          HOST_AD_PLATFORM_NAMES[missingPlatform] ?? missingPlatform
        } for this brand yet`,
      );
    }
    // #4238 P1: each app's minimum first, then the rest evenly; caps follow
    // the daily shares (the server refuses an app under its minimum).
    const setupMinimums = (setup as { minimums?: unknown }).minimums;
    const goalsForSplit = Object.fromEntries(
      platforms.map((platform, index) => [
        platform,
        ariConversionGoal(args.optimize_for, platform, connections[index]),
      ]),
    );
    const dailyShares = splitDailyWithMinimums(
      daily,
      platforms,
      minimumsFromSetup(setupMinimums, goalsForSplit),
    );
    const capShares = splitProportional(
      cap,
      dailyShares.map((v) => Math.max(1, v)),
    );
    const destination = {
      page_type: String(args.dest_page_type),
      brand_slug: String(args.dest_brand_slug),
      ...(typeof args.dest_entity_slug === "string" &&
          args.dest_entity_slug.trim()
        ? { entity_slug: args.dest_entity_slug.trim() }
        : {}),
    };
    const targeting = await resolveAriTargetingRefs(
      client,
      String(args.brand_id),
      platforms,
      cities,
      interests,
      excludedPlaces,
      languages,
    );
    const targetingRefs = targeting.refs;
    const destinationPage = (Array.isArray(setup.pages) ? setup.pages : [])
      .find((page) =>
        page.page_type === destination.page_type &&
        page.brand_slug === destination.brand_slug &&
        (destination.page_type === "brand" ||
          (page.entity_slug ?? undefined) === destination.entity_slug)
      );
    // #4238 item 3: sales only on a page that sells tickets (the server
    // refuses sales on an all-free page); sign-ups only on an RSVP page or a
    // ticket page (the server checks the tiers are all free).
    const pageGoalOk = args.optimize_for === "sales"
      ? hostPageSellsTickets(destinationPage)
      : args.optimize_for === "signups"
      ? destinationPage?.page_type === "rsvp" ||
        hostPageSellsTickets(destinationPage)
      : false;
    const optimizationByPlatform = Object.fromEntries(
      platforms.map((platform, index) => [
        platform,
        pageGoalOk
          ? ariConversionGoal(args.optimize_for, platform, connections[index])
          : "visits",
      ]),
    );
    // #4238 W5 (U-3, like the Host builder): an app that will only get page
    // visits on a sales or sign-ups plan needs the Host's yes first. Refused
    // here before any plan opens; the server re-checks it at create_version.
    // A page that can't take the goal at all (a website or brand page) runs
    // visits as before, with no goal sent.
    const fallbackApps = pageGoalOk
      ? ariVisitsFallbackApps(
        args.optimize_for,
        platforms,
        optimizationByPlatform,
      )
      : [];
    const acknowledged = Array.isArray(args.acknowledged_visits_fallback)
      ? args.acknowledged_visits_fallback.map((v) =>
        String(v).trim().toLowerCase()
      )
      : [];
    const unacknowledged = fallbackApps.filter((p) =>
      !acknowledged.includes(p)
    );
    if (unacknowledged.length > 0) {
      throw new ToolError(
        DOMAIN_REFUSED_CODE,
        `Tell the Host first: ${
          unacknowledged.map((p) => HOST_AD_PLATFORM_NAMES[p] ?? p).join(", ")
        } will get page visits, not ${
          args.optimize_for === "sales" ? "ticket sales" : "sign-ups"
        }, until its signal is ready. If they agree, propose again with those apps in acknowledged_visits_fallback; or remove them.`,
      );
    }
    const opened = await invokeFn(client, "ad-plan", {
      action: "open",
      client_kind: "ari",
      owner_kind: "host",
      brand_id: args.brand_id,
      destination_family: "public_mingla_page",
      destination_key: [
        destination.page_type,
        destination.brand_slug,
        destination.entity_slug,
      ].filter(Boolean).join(":"),
    }) as { plan?: { id?: string } };
    const planId = opened.plan?.id;
    if (!planId || !isUuid(planId)) {
      throw new ToolError(
        "RPC_FAILED",
        "I couldn't start this ad just now. Try again in a minute.",
      );
    }
    const pastGuestsKey = `brand:${String(args.brand_id).toLowerCase()}:guests`;
    const pastGuestsExclusion = { exclude_keys: [pastGuestsKey] };
    const canonicalPlan = {
      name: String(args.name),
      destination,
      optimization_by_platform: optimizationByPlatform,
      // #4238 W5: the goal and the Host's fallback yes, like manual plans.
      ...(pageGoalOk &&
          (args.optimize_for === "sales" || args.optimize_for === "signups")
        ? {
          optimization_goal: args.optimize_for,
          acknowledged_visits_fallback: fallbackApps,
        }
        : {}),
      schedule: {
        ...(typeof args.starts_at === "string"
          ? { starts_at: args.starts_at }
          : {}),
        ...(scheduleEndsAt ? { ends_at: scheduleEndsAt } : {}),
      },
      audience_intent: {
        countries,
        ...(cities.length > 0 ? { cities } : {}),
        ...(typeof args.age_min === "number" ? { ageMin: args.age_min } : {}),
        ...(typeof args.age_max === "number" ? { ageMax: args.age_max } : {}),
        gender,
        ...(interests.length > 0
          ? { interests: interests.map((name) => ({ name })) }
          : {}),
        ...(excludedPlaces.length > 0 ? { excludedPlaces } : {}),
        ...(languages.length > 0 ? { languages } : {}),
      },
      // #4238: the picks per app, read back by key (same as the builder).
      targeting_selection: {
        places: cities.map((place) => {
          // #4238: a wider area Ari used reads back in the builder as
          // accepted ("All of Nigeria (wider area)"), never as the city.
          const wider = platforms.flatMap((platform) => {
            const row = targeting.wider[platform]?.[ariPlaceKey(place)];
            return row ? [[platform, row] as const] : [];
          });
          return {
            ...place,
            refs: Object.fromEntries(platforms.flatMap((platform) => {
              const refs = targetingRefs[platform] as
                | { locationIds?: Record<string, string> }
                | undefined;
              const id = refs?.locationIds?.[ariPlaceKey(place)];
              return id ? [[platform, id]] : [];
            })),
            ...(wider.length > 0
              ? {
                labels: Object.fromEntries(
                  wider.map(([platform, row]) => [platform, row.name]),
                ),
                accepted: Object.fromEntries(
                  wider.map(([platform]) => [platform, true]),
                ),
              }
              : {}),
            ...(wider.some(([, row]) => row.wholeCountry)
              ? {
                wholeCountry: Object.fromEntries(
                  wider.filter(([, row]) => row.wholeCountry).map((
                    [platform],
                  ) => [platform, true]),
                ),
              }
              : {}),
          };
        }),
        excluded: excludedPlaces.map((place) => ({ ...place, refs: {} })),
        interests: interests.map((name) => ({ name, refs: {} })),
      },
      ...(typeof args.call_to_action === "string"
        ? { call_to_action: args.call_to_action }
        : {}),
      budget_mode: args.budget_mode === "daily" ? "daily" : "total",
      copy: {
        primary: typeof args.primary_text === "string"
          ? args.primary_text
          : String(args.name),
        // #4238: the name is the headline (Snapchat 34, Google 40); the
        // server refuses one that is too long instead of cutting it.
        headline: String(args.name),
      },
      creative_library_id: args.creative_library_id,
      // #4238 W5 (6b): up to 5 of the brand's own videos or photos, the first
      // always creative_library_id; the server checks each one (brand, ready,
      // photo only where the app takes one) and, for Ari, never AI-made.
      ...(Array.isArray(args.creative_library_ids) &&
          args.creative_library_ids.length > 0
        ? {
          creative_library_ids: [
            ...new Set([
              String(args.creative_library_id),
              ...args.creative_library_ids.map((v) => String(v)),
            ]),
          ].slice(0, 5),
        }
        : {}),
      creative_url: null,
      special_ad_category: "NONE",
      confirmation_phrase: "LAUNCH",
      // #4238: the server validates these belong to this brand (422 otherwise).
      audience_selection: {
        include_keys: Array.isArray(args.audience_keys)
          ? [...new Set(args.audience_keys.map((key) => String(key)))]
          : [],
        // #4238: leave out the brand's past guests (on unless Ari was told not to).
        ...(args.exclude_past_buyers === false ? {} : pastGuestsExclusion),
      },
      media_rights: {
        rights_confirmed: true,
        rights_basis: String(args.rights_basis),
        ai_generated: args.ai_generated,
      },
      broader_acceptance: Object.fromEntries(
        platforms.map((platform) => [
          platform,
          args.accept_broader_targeting === true,
        ]),
      ),
    };
    const versioned = await invokeFn(client, "ad-plan", {
      action: "create_version",
      plan_id: planId,
      canonical_plan: canonicalPlan,
      provider_allocations: platforms.map((platform, index) => ({
        platform,
        connection_id: connections[index]?.id,
        host_budget_cents: capShares[index],
        host_delivery_budget_cents: dailyShares[index],
      })),
    }) as {
      version?: { id?: string; plan_hash?: string; host_currency?: string };
      copy_warnings?: unknown[];
    };
    const versionId = versioned.version?.id;
    const planHash = versioned.version?.plan_hash;
    if (!versionId || !planHash) {
      throw new ToolError(
        "RPC_FAILED",
        "I couldn't save this ad just now. Try again in a minute.",
      );
    }
    const frozen = await invokeFn(client, "ad-plan", {
      action: "freeze_targeting",
      plan_version_id: versionId,
      audience_intent: canonicalPlan.audience_intent,
      refs_by_platform: targetingRefs,
    }) as { targeting_snapshots?: Array<Record<string, unknown>> };
    const blocked = (frozen.targeting_snapshots ?? []).some((row) =>
      row.verdict === "unavailable" || row.verdict === "check_required" ||
      (row.verdict === "broader" && row.broader_accepted !== true)
    );
    if (!blocked) {
      await invokeFn(client, "ad-plan", {
        action: "mark_ready",
        plan_version_id: versionId,
        plan_hash: planHash,
      });
    }
    return {
      plan_id: planId,
      plan_version_id: versionId,
      plan_hash: planHash,
      platforms,
      host_currency: versioned.version?.host_currency,
      host_budget_cents: cap,
      host_daily_budget_cents: daily,
      optimization: {
        sales: platforms.filter((p) => optimizationByPlatform[p] === "sales"),
        visits: platforms.filter((p) => optimizationByPlatform[p] === "visits"),
      },
      targeting_snapshots: frozen.targeting_snapshots ?? [],
      // #4238 T-5: the shared copy checker's warnings (warn-only).
      copy_warnings: Array.isArray(versioned.copy_warnings)
        ? versioned.copy_warnings
        : [],
      // #4238 T-5 / U-3: what Ari does with this result (the tool
      // declarations are digest-pinned, so the rule rides on the result).
      ari_next: [
        ...(Array.isArray(versioned.copy_warnings) &&
            versioned.copy_warnings.length > 0
          ? [
            "Rewrite the ad words to clear each copy warning and propose again before showing the plan; the warnings never block.",
          ]
          : []),
        ...((args.optimize_for === "sales" || args.optimize_for === "signups")
          ? platforms.filter((p) => optimizationByPlatform[p] === "visits")
            .map((p) =>
              `Tell the Host first: ${
                HOST_AD_PLATFORM_NAMES[p] ?? p
              } will get page visits, not ${
                args.optimize_for === "sales" ? "ticket sales" : "sign-ups"
              }, until its ${
                args.optimize_for === "sales" ? "sales" : "sign-up"
              } signal is ready. Offer to keep it or remove that app.`
            )
          : []),
      ],
      // #4238: each app's own answer, in plain words.
      ...(targeting.notes.length > 0
        ? { note: targeting.notes.join(" ") }
        : {}),
      ready_for_funding: !blocked,
      next_step: blocked
        ? "Some apps can't reach exactly who you picked. Change the places or interests, or accept the wider audience, and I'll check the ad again."
        : "Check this ad and its video, then approve it by typing LAUNCH. Nothing is spent until it starts.",
    };
  },
);

const approveAdPlan = writeTool(
  "approve_ad_plan",
  "Fund and confirm the exact immutable Host Ads plan. First-three or flagged campaigns stop for Mingla staff review before any provider object is created.",
  {
    brand_id: UUID,
    plan_id: UUID,
    plan_version_id: UUID,
    plan_hash: { type: "string", minLength: 64, maxLength: 64 },
  },
  ["brand_id", "plan_id", "plan_version_id", "plan_hash"],
  async (args, client, userId, context) => {
    await requireBrand(args, client, userId);
    const operationId = requireAgentOperationId(context);
    if (
      !isUuid(args.plan_id) || !isUuid(args.plan_version_id) ||
      !/^[0-9a-f]{64}$/.test(String(args.plan_hash))
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "I need the exact ad you want to start. Open it from your Ads list and try again.",
      );
    }
    let aggregate = await invokeFn(client, "ad-plan", {
      action: "get",
      plan_id: args.plan_id,
    }) as AriAdPlanAggregate;
    if (
      aggregate.plan.brand_id !== args.brand_id ||
      aggregate.version.id !== args.plan_version_id ||
      aggregate.version.plan_hash !== args.plan_hash
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "This ad changed since you approved it. Check the latest version and approve it again.",
      );
    }
    if (!isUuid(aggregate.version.canonical_plan.creative_library_id)) {
      throw new ToolError(
        "INVALID_ARGS",
        "This ad needs a ready video. Add one, then I'll check the ad again.",
      );
    }
    if (
      ["changes_requested", "staff_rejected"].includes(aggregate.plan.state)
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "Mingla asked for changes. Update the ad, then I'll check it again.",
      );
    }
    if (aggregate.plan.state === "staff_review_required") {
      return {
        plan_id: args.plan_id,
        plan_version_id: args.plan_version_id,
        plan_hash: args.plan_hash,
        state: "staff_review_required",
        message:
          "Mingla staff review is required before this campaign can create or spend.",
      };
    }
    if (!aggregate.funding_hold) {
      await invokeFn(client, "ad-plan", {
        action: "fund",
        plan_version_id: args.plan_version_id,
        plan_hash: args.plan_hash,
        idempotency_key: ("ari_fund_" + args.plan_hash).slice(0, 120),
      });
      aggregate = await invokeFn(client, "ad-plan", {
        action: "get",
        plan_id: args.plan_id,
      }) as AriAdPlanAggregate;
    }
    if (aggregate.plan.state === "staff_review_required") {
      return {
        plan_id: args.plan_id,
        plan_version_id: args.plan_version_id,
        plan_hash: args.plan_hash,
        state: "staff_review_required",
        message:
          "Mingla staff review is required before this campaign can create or spend.",
      };
    }
    await invokeFn(client, "ad-plan", {
      action: "confirm_launch",
      plan_version_id: args.plan_version_id,
      plan_hash: args.plan_hash,
      phrase: "LAUNCH",
    });
    const firstCreativeId = String(
      aggregate.version.canonical_plan.creative_library_id ?? "",
    );
    const selectedPlatforms = new Set(
      aggregate.provider_allocations.map((allocation) =>
        String(allocation.platform)
      ),
    );
    // #4238 W4a (6b): one ad per frozen creative, each prepared per app.
    const frozenCreativeIds = aggregate.version.canonical_plan
      .creative_library_ids;
    const creativeIds = Array.isArray(frozenCreativeIds) &&
        frozenCreativeIds.length > 0
      ? [...new Set(frozenCreativeIds.map((id) => String(id)))]
      : [firstCreativeId];
    for (const creativeId of creativeIds) {
      for (const platform of ARI_AD_PREPARATION_ORDER) {
        if (!selectedPlatforms.has(platform)) continue;
        let action: "start" | "status" | "retry" = "status";
        let retried = false;
        try {
          for (let attempt = 0; attempt < 60; attempt += 1) {
            const row = await invokeFn<AriAdPreparationEnvelope>(
              client,
              "admin-ad-creative-prepare",
              {
                action,
                creative_library_id: creativeId,
                platform,
                brand_id: args.brand_id,
                plan_version_id: args.plan_version_id,
                plan_hash: args.plan_hash,
              },
            );
            if (row.state === "ready") break;
            if (row.state === "failed" || row.state === "timed_out") {
              if (retried) {
                throw new ToolError(
                  "EDGE_FAILED",
                  `${HOST_AD_PLATFORM_NAMES[platform] ?? platform}: ${
                    row.error?.message ??
                      "couldn't get your video ready. Try again, or use a different video."
                  }`,
                );
              }
              action = "retry";
              retried = true;
            } else if (row.state === "not_started") {
              action = "start";
            } else {
              action = "status";
            }
            if (attempt === 59) {
              throw new ToolError(
                "EDGE_FAILED",
                `${
                  HOST_AD_PLATFORM_NAMES[platform] ?? platform
                } is still getting your video ready. Try again in a few minutes.`,
              );
            }
            const seconds = Math.min(
              10,
              Math.max(1, Number(row.retry_after_seconds) || 2),
            );
            await waitForAdPreparation(seconds * 1000);
          }
        } catch (cause) {
          await invokeFn(client, "ad-plan", {
            action: "record_create_failure",
            plan_version_id: args.plan_version_id,
            plan_hash: args.plan_hash,
            platform,
            error_detail: cause instanceof Error
              ? cause.message
              : String(cause),
          });
          throw cause;
        }
      }
    }
    for (const allocation of aggregate.provider_allocations) {
      const platform = String(allocation.platform);
      await invokeFn(
        client,
        "admin-ad-create-campaign",
        buildHostAdCreatePayload(aggregate, platform, operationId, true),
      );
    }
    const created: unknown[] = [];
    const createdCampaigns: Array<{ campaignId: string; platform: string }> =
      [];
    for (const allocation of aggregate.provider_allocations) {
      const platform = String(allocation.platform);
      let result: { campaign_id?: string; campaign?: { id?: string } };
      try {
        result = await invokeFn(
          client,
          "admin-ad-create-campaign",
          buildHostAdCreatePayload(aggregate, platform, operationId),
        ) as { campaign_id?: string; campaign?: { id?: string } };
        const campaignId = result.campaign_id ?? result.campaign?.id;
        if (!campaignId || !isUuid(campaignId)) {
          throw new ToolError(
            "RPC_FAILED",
            "An app didn't confirm your ad was set up. Try starting it again in a minute.",
          );
        }
        created.push(result);
        createdCampaigns.push({ campaignId, platform });
      } catch (cause) {
        await invokeFn(client, "ad-plan", {
          action: "record_create_failure",
          plan_version_id: args.plan_version_id,
          plan_hash: args.plan_hash,
          platform,
          error_detail: cause instanceof Error ? cause.message : String(cause),
        });
        throw cause;
      }
    }
    const launched: unknown[] = [];
    for (const item of createdCampaigns) {
      launched.push(
        await invokeFn(client, "host-ad-campaign", {
          action: "launch",
          brand_id: args.brand_id,
          campaign_id: item.campaignId,
          idempotency_key:
            ("ari_launch_" + args.plan_hash + "_" + item.platform)
              .slice(0, 120),
        }),
      );
    }
    return {
      plan_id: args.plan_id,
      plan_version_id: args.plan_version_id,
      plan_hash: args.plan_hash,
      created,
      launched,
    };
  },
  "LAUNCH",
);
const pauseAdCampaign = writeTool(
  "pause_ad_campaign",
  "Pause a Host-owned ad campaign (owner_kind=host). Distinct from cancel_campaign (Blast).",
  { brand_id: UUID, campaign_id: UUID },
  ["brand_id", "campaign_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    return await invokeFn(client, "admin-ad-campaign-action", {
      action: "pause",
      campaign_id: args.campaign_id,
    });
  },
);

const endAdCampaign = writeTool(
  "end_ad_campaign",
  "Request a plan-wide Host ad stop. Unspent Ads credit settles only after every provider confirms stop and final spend. Type END to confirm.",
  { brand_id: UUID, campaign_id: UUID },
  ["brand_id", "campaign_id"],
  async (args, client, userId, context) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    const operationId = requireAgentOperationId(context);
    return await invokeFn(client, "host-ad-campaign", {
      action: "end",
      brand_id: args.brand_id,
      campaign_id: args.campaign_id,
      idempotency_key: `ari_end_${operationId}`,
    });
  },
  "END",
);

const getAdCampaignReport = writeTool(
  "get_ad_campaign_report",
  "Read a Host ad campaign (status, budget, spend). Distinct from get_campaign_report (Blast).",
  { brand_id: UUID, campaign_id: UUID },
  ["brand_id", "campaign_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    return await invokeFn(client, "host-ad-campaign", {
      action: "get",
      brand_id: args.brand_id,
      campaign_id: args.campaign_id,
    });
  },
);

// #4238 W5 (item 2 / SC-2.5): the same budget guidance the Host builder
// reads (ad-plan host_budget_guidance, one source: adResultEstimate). Every
// amount is in what the Host pays, the 15% fee included.
const getAdBudgetGuidance = writeTool(
  "get_ad_budget_guidance",
  "Read a Host ad's budget guidance ahead of proposing it: each app's smallest working amount, the amount the apps learn best at, and the tickets or sign-ups to expect a week, all in what the Host pays (fee included) in the brand's currency. The same numbers the Host's budget step shows. Repeat them as given; never invent a number.",
  {
    brand_id: UUID,
    dest_page_type: { type: "string" },
    dest_brand_slug: STR,
    dest_entity_slug: { type: "string" },
    platforms: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 5,
    },
    optimize_for: { type: "string", enum: ["visits", "sales", "signups"] },
    daily_budget_cents: { type: "integer", minimum: 1 },
    budget_cents: { type: "integer", minimum: 1 },
    budget_mode: { type: "string", enum: ["total", "daily"] },
    starts_at: { type: "string" },
    ends_at: { type: "string" },
    app_choice: { type: "string", enum: ["host", "mingla"] },
    countries: {
      type: "array",
      items: { type: "string", minLength: 2, maxLength: 2 },
    },
  },
  [
    "brand_id",
    "dest_page_type",
    "dest_brand_slug",
    "platforms",
    "optimize_for",
  ],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    return await invokeFn(client, "ad-plan", ariBudgetGuidanceRequest(args));
  },
);

/** #4238 W5: the exact ad-plan host_budget_guidance body Ari sends. */
export function ariBudgetGuidanceRequest(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const platforms = Array.isArray(args.platforms)
    ? [...new Set(args.platforms.map((v) => String(v).trim().toLowerCase()))]
    : [];
  if (
    platforms.length === 0 ||
    platforms.some((platform) => !HOST_AD_PLATFORMS.has(platform))
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "platforms must contain meta, google, tiktok, snapchat, or reddit",
    );
  }
  const lifetime = args.budget_mode !== "daily" &&
    typeof args.budget_cents === "number" && typeof args.ends_at === "string";
  return {
    action: "host_budget_guidance",
    brand_id: args.brand_id,
    destination: {
      page_type: String(args.dest_page_type),
      brand_slug: String(args.dest_brand_slug),
      ...(typeof args.dest_entity_slug === "string" &&
          args.dest_entity_slug.trim()
        ? { entity_slug: args.dest_entity_slug.trim() }
        : {}),
    },
    platforms,
    optimization: args.optimize_for,
    budget_mode: lifetime ? "lifetime" : "daily",
    ...(lifetime
      ? { total_cents: args.budget_cents }
      : { daily_cents: args.daily_budget_cents }),
    ...(typeof args.starts_at === "string"
      ? { starts_at: args.starts_at }
      : {}),
    ...(typeof args.ends_at === "string" ? { ends_at: args.ends_at } : {}),
    ...(args.app_choice === "mingla" ? { app_choice: "mingla" } : {}),
    ...(Array.isArray(args.countries)
      ? { countries: args.countries.map((v) => String(v).toUpperCase()) }
      : {}),
  };
}

// #4238 W5 (item 8b + amendment B item 8): Ari applies the ONE suggestion the
// report shows, with one tap on the proposal card. The card's confirm is the
// tap; the server recomputes the suggestion, refuses a stale id, applies only
// its own amount (at most +20% in pay terms), and every live-edit rule
// (once a day, learning, minimums, caps, the credit hold) still runs. There is
// no other Ari path to change_live, so Ari can never send a budget of its own.
const applyAdSuggestion = writeTool(
  "apply_ad_suggestion",
  "Apply the one suggestion get_ad_campaign_report shows for a running Host ad (raise or lower the budget by up to 20%, run it until the last day people can book, or accept the last-tickets ad). Pass the suggestion_id exactly as the report gave it, and show the Host the money first: what they pay now, what they will pay, and the change with Mingla's 15% fee. Mingla re-checks it; if anything changed it is refused and you read the report again.",
  { brand_id: UUID, campaign_id: UUID, suggestion_id: STR },
  ["brand_id", "campaign_id", "suggestion_id"],
  async (args, client, userId, context) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    const report = await invokeFn(client, "host-ad-campaign", {
      action: "get",
      brand_id: args.brand_id,
      campaign_id: args.campaign_id,
    }) as Record<string, unknown>;
    const request = ariSuggestionRequest(
      args,
      report,
      requireAgentOperationId(context),
    );
    return await invokeFn(client, "host-ad-campaign", request, undefined, {
      refusals: AD_SUGGESTION_REFUSALS,
    });
  },
);

const AD_SUGGESTION_REFUSALS: Record<string, string> = {
  ad_suggestion_stale:
    "That suggestion changed since I read it. I'll read the ad again and show you the new one.",
  ad_suggestion_over_cap:
    "Mingla only lets me move a live ad's budget by up to 20% at a time.",
  ad_suggestion_learning:
    "The apps are still learning this ad (its first 7 days), so I'll leave it as it is for now.",
  host_ad_live_edit_once_a_day:
    "This ad was already changed in the last day. You can change it again tomorrow.",
};

/**
 * #4238 W5: the exact host-ad-campaign body for a suggestion. Only the id
 * and the plan go to the server (never an amount); a suggestion the report
 * no longer shows, or an information-only one, is refused here first.
 */
export function ariSuggestionRequest(
  args: Record<string, unknown>,
  report: Record<string, unknown>,
  operationId: string,
): Record<string, unknown> {
  const suggestion = report.suggestion as Record<string, unknown> | null;
  if (
    !suggestion || typeof args.suggestion_id !== "string" ||
    suggestion.suggestion_id !== args.suggestion_id
  ) {
    throw new ToolError(
      DOMAIN_REFUSED_CODE,
      AD_SUGGESTION_REFUSALS.ad_suggestion_stale,
    );
  }
  const planId = typeof report.plan_id === "string" ? report.plan_id : "";
  if (!isUuid(planId)) {
    throw new ToolError(
      DOMAIN_REFUSED_CODE,
      "This ad has no live plan to change.",
    );
  }
  if (suggestion.apply_action === "accept_last_tickets") {
    return {
      action: "accept_last_tickets",
      brand_id: args.brand_id,
      plan_id: planId,
      suggestion_id: args.suggestion_id,
    };
  }
  if (suggestion.apply_action !== "change_live") {
    throw new ToolError(
      "DOMAIN_REFUSED",
      "That one is advice only: there is nothing to apply. A new video is a new ad.",
    );
  }
  return {
    action: "change_live",
    brand_id: args.brand_id,
    plan_id: planId,
    suggestion_id: args.suggestion_id,
    idempotency_key: `ari_suggest_${operationId}`.slice(0, 120),
  };
}

/** #1980 — same channel_payload shape as draft_campaign / Host compose. */
function buildCampaignChannelPayload(
  channel: "email" | "sms",
  body: string,
  subject: string | undefined,
): Record<string, unknown> {
  if (channel === "sms") {
    return { kind: "sms", body };
  }
  return {
    kind: "email",
    subject: typeof subject === "string" ? subject : "",
    body_html: body,
    body_text: stripHtmlToText(body),
    embedded_events: [] as string[],
  };
}

/**
 * #1980 — Host updateDraft passes the full channel_payload object; Ari rebuilds
 * only the fields the tool owns (body/subject/kind). When the channel stays the
 * same, preserve composer-owned optional keys so a subject/body edit does not
 * wipe email embedded_events or SMS media_urls / short_url_token.
 */
function preserveCampaignOptionalPayloadKeys(
  channel: "email" | "sms",
  rebuilt: Record<string, unknown>,
  existing: Record<string, unknown>,
  sameChannel: boolean,
): Record<string, unknown> {
  if (!sameChannel) return rebuilt;
  if (channel === "email") {
    if (Array.isArray(existing.embedded_events)) {
      rebuilt.embedded_events = existing.embedded_events;
    }
    return rebuilt;
  }
  if (existing.media_urls !== undefined) {
    rebuilt.media_urls = existing.media_urls;
  }
  if (existing.short_url_token !== undefined) {
    rebuilt.short_url_token = existing.short_url_token;
  }
  return rebuilt;
}

// #1980 — Host updateDraft parity (marketingCampaignService.updateDraft).
const updateCampaignDraft = writeTool(
  "update_campaign_draft",
  "Update a marketing campaign that is still in draft. Optional fields: title/name, audience_id, body, subject, channel (email|sms). Rebuilds channel_payload when body/subject/channel change.",
  {
    campaign_id: UUID,
    title: STR,
    name: STR,
    audience_id: UUID,
    body: { type: "string" },
    subject: { type: "string" },
    channel: { type: "string", enum: ["email", "sms"] },
  },
  ["campaign_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    if (
      args.channel !== undefined && args.channel !== "email" &&
      args.channel !== "sms"
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        `channel must be "email" or "sms" — ${
          String(args.channel)
        } cannot be dispatched`,
      );
    }
    if (args.audience_id !== undefined && !isUuid(args.audience_id)) {
      throw new ToolError("INVALID_ARGS", "audience_id must be a uuid");
    }
    const title = typeof args.title === "string"
      ? args.title
      : (typeof args.name === "string" ? args.name : undefined);
    const touchesPayload = args.body !== undefined ||
      args.subject !== undefined ||
      args.channel !== undefined;
    if (
      title === undefined && args.audience_id === undefined && !touchesPayload
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "Provide at least one of title/name, audience_id, body, subject, or channel",
      );
    }

    const { data: existing, error: loadErr } = await client
      .from("marketing_campaigns")
      .select("id, status, channel, channel_payload")
      .eq("id", args.campaign_id)
      .maybeSingle();
    if (loadErr) throw new ToolError("RPC_FAILED", loadErr.message);
    if (!existing) throw new ToolError("INVALID_ARGS", "Campaign not found");
    if ((existing as { status?: string }).status !== "draft") {
      throw new ToolError("INVALID_ARGS", "Campaign is not a draft");
    }

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (title !== undefined) patch.name = title;
    if (args.audience_id !== undefined) patch.audience_id = args.audience_id;

    if (touchesPayload) {
      const existingChannel =
        (existing as { channel?: string }).channel === "sms" ? "sms" : "email";
      const channel = args.channel === "sms"
        ? "sms"
        : (args.channel === "email" ? "email" : existingChannel);
      const existingPayload =
        ((existing as { channel_payload?: Record<string, unknown> })
          .channel_payload ?? {}) as Record<string, unknown>;
      const rawBody = typeof args.body === "string"
        ? args.body
        : (channel === "sms"
          ? String(existingPayload.body ?? "")
          : String(existingPayload.body_html ?? ""));
      const subject = typeof args.subject === "string"
        ? args.subject
        : (typeof existingPayload.subject === "string"
          ? existingPayload.subject
          : "");
      const channelPayload = preserveCampaignOptionalPayloadKeys(
        channel,
        buildCampaignChannelPayload(channel, rawBody, subject),
        existingPayload,
        channel === existingChannel,
      );
      const payloadIssues = campaignPayloadIssues(channelPayload);
      if (payloadIssues.length > 0) {
        throw new ToolError("INVALID_ARGS", payloadIssues.join("; "));
      }
      patch.channel = channel;
      patch.channel_payload = channelPayload;
    }

    const { data, error } = await client
      .from("marketing_campaigns")
      .update(patch)
      .eq("id", args.campaign_id)
      .eq("status", "draft")
      .select("id, name, status, channel, audience_id")
      .maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (!data) {
      throw new ToolError("INVALID_ARGS", "Campaign is not a draft");
    }
    return data;
  },
);

// #1980 — Host deleteDraft parity; type-to-confirm DELETE.
const deleteCampaignDraft = writeTool(
  "delete_campaign_draft",
  "Permanently delete a marketing campaign draft. Irreversible — type-to-confirm DELETE.",
  { campaign_id: UUID },
  ["campaign_id"],
  async (args, client, _userId) => {
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    const { data, error } = await client
      .from("marketing_campaigns")
      .delete()
      .eq("id", args.campaign_id)
      .eq("status", "draft")
      .select("id");
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (!data || (data as unknown[]).length === 0) {
      throw new ToolError(
        "INVALID_ARGS",
        "Draft not found, already sent, or not eligible for deletion",
      );
    }
    return { deleted: true, campaign_id: args.campaign_id };
  },
  "DELETE",
);

// #1743 / #1980 — the four intelligence engines are FOUR separate app-lane edge
// functions, not one. `tool_key` selects the engine; the body is the exact
// app-lane contract from runGrowthTool() in
// mingla-business/src/services/growthToolsService.ts: {action:"run",
// lane:"app", brand_id, input}. The pre-repair tool sent {brand_id, tool_key}
// to growth-tools-run only — no action, no lane, wrong function for 3 of 4
// tools — so the WEB-lane validation rejected every call.
const GROWTH_TOOL_FUNCTION: Readonly<Record<string, string>> = Object.freeze({
  site_check: "growth-tools-run",
  turnout_forecast: "growth-tools-events",
  trip_quote: "growth-tools-trips",
  pricing_audit: "growth-tools-pricing",
});

const runGrowthTool = writeTool(
  "run_growth_tool",
  "Run one of the four Growth Tools (site_check, turnout_forecast, trip_quote, pricing_audit) via its app-lane engine. `input` is the tool's intake object. Read the report afterwards with get_growth_tool_report (run_id or client_ref).",
  {
    brand_id: UUID,
    tool_key: {
      type: "string",
      enum: ["site_check", "turnout_forecast", "trip_quote", "pricing_audit"],
    },
    input: { type: "object" },
  },
  // #2593 — `input` IS the intake object the engine runs on, and the
  // description has always said so. It was optional, and the executor
  // substituted `{}` for a missing one, so a model that forgot the intake
  // silently ran the engine on nothing instead of being told to ask for it.
  ["brand_id", "tool_key", "input"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    const fn = GROWTH_TOOL_FUNCTION[String(args.tool_key)];
    if (fn === undefined) {
      throw new ToolError(
        "INVALID_ARGS",
        "tool_key must be one of site_check, turnout_forecast, trip_quote, pricing_audit",
      );
    }
    const input = args.input;
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      throw new ToolError(
        "INVALID_ARGS",
        "input is required and must be the Growth Tool's intake object.",
      );
    }
    return await invokeFn(client, fn, {
      action: "run",
      lane: "app",
      brand_id: args.brand_id,
      input: input as Record<string, unknown>,
    });
  },
);

// #1980 — Host readRunByClientRef / growth-tools-report app-lane read.
// Exactly one of run_id or client_ref (edge also accepts subject_ref; Ari
// stays on the resume selectors Host uses day-to-day).
const getGrowthToolReport = writeTool(
  "get_growth_tool_report",
  "Read a Growth Tool run report via growth-tools-report (lane:app). Pass exactly one of run_id or client_ref.",
  {
    brand_id: UUID,
    run_id: UUID,
    client_ref: UUID,
  },
  ["brand_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    const hasRunId = args.run_id !== undefined && args.run_id !== null;
    const hasClientRef = args.client_ref !== undefined &&
      args.client_ref !== null;
    if (hasRunId === hasClientRef) {
      throw new ToolError(
        "INVALID_ARGS",
        "Provide exactly one of run_id or client_ref",
      );
    }
    if (hasRunId && !isUuid(args.run_id)) {
      throw new ToolError("INVALID_ARGS", "run_id must be a uuid");
    }
    if (hasClientRef && !isUuid(args.client_ref)) {
      throw new ToolError("INVALID_ARGS", "client_ref must be a uuid");
    }
    // Edge returns allowlisted status/report/input fields only
    // (APP_READ_COLUMNS = id, status, report, input, brand_id, created_at).
    return await invokeFn(client, "growth-tools-report", {
      lane: "app",
      brand_id: args.brand_id,
      ...(hasRunId ? { run_id: args.run_id } : { client_ref: args.client_ref }),
    });
  },
);

// ----------------------------------------------------------------------------
// J. Payouts / partners / tax (read + destructive disconnect)
// ----------------------------------------------------------------------------

/** #1976 — PII-minimised Stripe connect status (Host: brand-stripe-refresh-status). */
function nullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function minimiseStripeConnectStatus(
  raw: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object") {
    return {
      unavailable: true,
      reason: "Stripe connect status could not be loaded.",
    };
  }
  const requirements = raw.requirements;
  const hasDisabledReason = typeof requirements === "object" &&
    requirements !== null &&
    typeof (requirements as Record<string, unknown>).disabled_reason ===
      "string" &&
    String((requirements as Record<string, unknown>).disabled_reason).length >
      0;
  return {
    status: typeof raw.status === "string" ? raw.status : null,
    charges_enabled: nullableBoolean(raw.charges_enabled),
    payouts_enabled: nullableBoolean(raw.payouts_enabled),
    has_disabled_reason: hasDisabledReason,
  };
}

/** #1976 — PII-minimised Paystack connect status (Host: refresh_status). */
function minimisePaystackConnectStatus(
  raw: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object") {
    return {
      unavailable: true,
      reason: "Paystack connect status could not be loaded.",
    };
  }
  return {
    connected: nullableBoolean(raw.connected),
    is_verified: nullableBoolean(raw.is_verified),
    active: nullableBoolean(raw.active),
    settlement_bank: typeof raw.settlement_bank === "string"
      ? raw.settlement_bank
      : null,
    account_number_masked: typeof raw.account_number_masked === "string"
      ? raw.account_number_masked
      : null,
    recipient_connected: nullableBoolean(raw.recipient_connected),
  };
}

async function readProviderRailStatus(
  client: any,
  edgeName: string,
  body: Record<string, unknown>,
  minimise: (raw: Record<string, unknown> | null) => Record<string, unknown>,
  unavailableReason: string,
): Promise<Record<string, unknown>> {
  try {
    const raw = await invokeFn<Record<string, unknown> | null>(
      client,
      edgeName,
      body,
    );
    return minimise(raw);
  } catch (error) {
    const message = error instanceof ToolError
      ? error.message
      : unavailableReason;
    return { unavailable: true, reason: message || unavailableReason };
  }
}

const getPayoutStatus = writeTool(
  "get_payout_status",
  "Read whether this brand can sell paid tickets and, separately, whether payouts reach its bank, each with a plain-English guide; plus your own Organiser Terms state, the payment rail and Stripe/Paystack connect status. Never bypasses Stripe/Paystack.",
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await assertAgentReadBrand(client, userId, args.brand_id);
    await requireBrand(args, client, userId);
    const brandId = String(args.brand_id);
    // #3355 P6 (D-10, I-MONEY-SELL-VS-PAYOUT-DISTINCT): the money position is
    // the server's split in brand_readiness(...).money — can_sell from
    // pg_brand_can_collect, can_be_paid_out from pg_brand_can_payout
    // (migration 20270726003645), Terms for the caller — never re-derived
    // here. A hold-rail brand reads "You can sell now; payouts start once your
    // bank is connected", never "Payouts are enabled".
    const { readiness } = await tryReadBrandReadiness(client, brandId);
    const money: MoneySplitView | null = readiness
      ? moneySplitView(readiness.money)
      : null;
    if (!money) {
      // Deploy window (readiness not applied yet): sell readiness only, from
      // the same canonical predicate; the payout half is unknown, not false.
      // #2593 — the predicate returns a bare boolean; anything else fails
      // closed loudly rather than telling an onboarded owner to redo KYC.
      const can = await callRpc<unknown>(client, "pg_brand_can_collect", {
        p_brand_id: args.brand_id,
      });
      if (typeof can !== "boolean") {
        throw new ToolError(
          "RPC_FAILED",
          "Payout readiness is unavailable right now. Open Brand → Payouts to check directly.",
        );
      }
      // Same edges Host polls; per-rail failures stay on that rail.
      const [stripe, paystack] = await readPayoutRails(client, brandId);
      return {
        brand_id: args.brand_id,
        can_collect: can,
        can_sell: can,
        can_be_paid_out: null,
        sell_guide: sellGuide(can ? "ready" : "kyc_incomplete"),
        payout_guide:
          "I couldn't check payouts to the bank just now. The owner can see them in Payments setup.",
        stripe,
        paystack,
        guide: can
          ? "This brand can sell paid tickets. I couldn't check payouts to the bank just now."
          : `${
            sellGuide("kyc_incomplete")
          } Open Brand → Payouts to see where it's up to. Ari cannot complete payment setup in chat.`,
      };
    }
    const [stripe, paystack] = await readPayoutRails(client, brandId);
    return {
      brand_id: args.brand_id,
      // Kept for older readers: the same answer as can_sell.
      can_collect: money.can_sell,
      can_sell: money.can_sell,
      sell_reason: money.sell_reason,
      sell_guide: money.sell_guide,
      can_be_paid_out: money.can_be_paid_out,
      payout_reason: money.payout_reason,
      payout_guide: money.payout_guide,
      terms_accepted_by_caller: money.terms_accepted_by_caller,
      terms_guide: money.terms_guide,
      rail: money.rail,
      currency: money.currency,
      stripe,
      paystack,
      guide: money.can_sell && money.can_be_paid_out
        ? money.summary
        : `${money.summary} Open Brand → Payouts to see where it's up to. Ari cannot complete payment setup in chat.`,
    };
  },
);

/** #1982 / #1976 — the same connect-status edges Host polls, minimised. */
function readPayoutRails(
  client: any,
  brandId: string,
): Promise<[Record<string, unknown>, Record<string, unknown>]> {
  return Promise.all([
    readProviderRailStatus(
      client,
      "brand-stripe-refresh-status",
      { brand_id: brandId },
      minimiseStripeConnectStatus,
      "Stripe connect status could not be loaded.",
    ),
    readProviderRailStatus(
      client,
      "brand-paystack-onboard",
      { action: "refresh_status", brand_id: brandId },
      minimisePaystackConnectStatus,
      "Paystack connect status could not be loaded.",
    ),
  ]);
}

// #1976 — canonical partner-split status. The link lives in
// `partner_brand_links` (ORCH-1081/-1384), NOT the non-existent `brand_partners`
// table the pre-repair tool queried (every call threw
// "relation brand_partners does not exist"). Status is derived from the raw
// timestamp columns, mirroring `deriveLinkStatus` in
// mingla-business/src/services/partnerBrandLinksService.ts — the SAME four-value
// union the Team screen renders. The owner-side RLS policy
// (`partner_brand_links_owner_select`) admits the brand owner's read.
function derivePartnerLinkStatus(row: {
  cancelled_at: string | null;
  first_split_at: string | null;
  owner_stripe_connected_at: string | null;
  accepted_at: string | null;
}): "awaiting_owner" | "awaiting_stripe" | "active" | "cancelled" {
  if (row.cancelled_at !== null) return "cancelled";
  if (row.first_split_at !== null) return "active";
  if (row.owner_stripe_connected_at !== null) return "active";
  if (row.accepted_at !== null) return "awaiting_stripe";
  return "awaiting_owner";
}

const getPartnerStatus = writeTool(
  "get_partner_status",
  "Read partner-split link status for a brand (partner_brand_links). Never exposes the partner's account id.",
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await assertAgentReadBrand(client, userId, args.brand_id);
    await requireBrand(args, client, userId);
    const { data, error } = await client
      .from("partner_brand_links")
      .select(
        "id, invited_owner_email, invited_at, accepted_at, owner_stripe_connected_at, first_split_at, cancelled_at, cancelled_reason",
      )
      .eq("brand_id", args.brand_id)
      .order("invited_at", { ascending: false })
      .limit(20);
    if (error) throw new ToolError("RPC_FAILED", error.message);
    // PII minimization: return the derived status + the invited email/reason
    // only. The partner's account id is never surfaced to the model.
    return (data ?? []).map((row: Record<string, unknown>) => ({
      id: row.id,
      invited_owner_email: row.invited_owner_email,
      status: derivePartnerLinkStatus(
        row as unknown as Parameters<typeof derivePartnerLinkStatus>[0],
      ),
      cancelled_reason: row.cancelled_reason ?? null,
    }));
  },
);

// #2593 — classify partner_disconnect_link failures on STRUCTURED fields, not
// on prose. Every failure the RPC raises (migration 20270102000000) is
// `RAISE EXCEPTION '<sentinel>' USING ERRCODE = 'P0001'`, and PostgREST surfaces
// that as a PLAIN OBJECT `{ code, message, details, hint }` — never an `Error`
// instance, so nothing below uses `instanceof`. Two things changed:
//   1. the SQLSTATE must be the RPC's own `P0001`, so an infrastructure or RLS
//      failure can no longer be dressed up as a clean user-facing refusal; and
//   2. the sentinel is matched as a WHOLE TOKEN across the structured fields
//      rather than by substring, so `guest_roster_forbidden` (or any future
//      `<sentinel>_v2`) can never be read as this RPC's answer.
// Message text stays the transport for the sentinel because that is what
// PostgREST does with `RAISE EXCEPTION`, but it is no longer the classifier.
const PARTNER_DISCONNECT_SENTINELS: ReadonlyArray<
  readonly [string, string, string]
> = Object.freeze([
  [
    "forbidden",
    "BRAND_ACCESS_DENIED",
    "You do not have permission to disconnect this partner.",
  ],
  ["link_not_found", "INVALID_ARGS", "That partner link no longer exists."],
  [
    "link_not_active",
    "INVALID_ARGS",
    "Only an active partner link can be disconnected.",
  ],
]);

export function classifyPartnerDisconnectError(error: unknown): ToolError {
  const row = (error ?? {}) as Record<string, unknown>;
  const message = typeof row.message === "string" ? row.message : "";
  if (row.code === "P0001") {
    const fields = [row.message, row.details, row.hint].filter(
      (value): value is string => typeof value === "string",
    );
    for (const [sentinel, code, copy] of PARTNER_DISCONNECT_SENTINELS) {
      const token = new RegExp(`(^|[^a-z0-9_])${sentinel}([^a-z0-9_]|$)`);
      if (fields.some((value) => token.test(value))) {
        return new ToolError(code, copy);
      }
    }
  }
  return new ToolError(
    "RPC_FAILED",
    message || "partner_disconnect_link failed",
  );
}

const disconnectPartner = writeTool(
  "disconnect_partner",
  "Disconnect an active partner split via partner_disconnect_link. Destructive confirm.",
  { brand_id: UUID, partner_id: UUID },
  ["brand_id", "partner_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.partner_id)) {
      throw new ToolError("INVALID_ARGS", "partner_id must be a uuid");
    }
    // #1976 — the canonical dual-stamp verb (link cancelled_at + partner team
    // removed_at in ONE transaction, I-PROPOSED-1384-DISCONNECT-STAMPS-BOTH).
    // partner_id is the partner_brand_links row id, already bound to this brand
    // by the authorization seam. Never a direct table UPDATE.
    const { error } = await client.rpc("partner_disconnect_link", {
      p_link_id: args.partner_id,
    });
    if (error) throw classifyPartnerDisconnectError(error);
    return { partner_id: args.partner_id, disconnected: true };
  },
  "DISCONNECT",
);

const getTaxStatus = writeTool(
  "get_tax_status",
  "Read tax-registration status via brand-tax-registrations-list and guide to Connect tax. Never files tax.",
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await assertAgentReadBrand(client, userId, args.brand_id);
    await requireBrand(args, client, userId);
    // #1976 — same probe Host uses (useBrandTaxRegistration). Read-only;
    // registration completion stays a guided handoff to Connect tax.
    // Edge outages must not erase guidance — return unavailable + still hand
    // the operator to /connect-tax-registrations.
    let hasActiveRegistration: boolean | null = null;
    let reason: string | null = null;
    let unavailable = false;
    try {
      const raw = await invokeFn<Record<string, unknown>>(
        client,
        "brand-tax-registrations-list",
        { brand_id: args.brand_id },
      );
      hasActiveRegistration = nullableBoolean(raw?.hasActiveRegistration);
      reason = typeof raw?.reason === "string" ? raw.reason : null;
    } catch (error) {
      unavailable = true;
      reason = error instanceof ToolError
        ? error.message
        : "Tax registration status could not be loaded.";
    }
    const guide = hasActiveRegistration === true
      ? "An active tax registration is on file. Open Brand → Tax / Connect tax to review details; Ari cannot edit tax registrations in chat."
      : "Open Brand → Tax / Connect tax (/connect-tax-registrations) to register or review. Ari cannot complete hosted tax onboarding in chat.";
    return {
      brand_id: args.brand_id,
      has_active_registration: hasActiveRegistration,
      reason,
      ...(unavailable ? { unavailable: true } : {}),
      guide,
    };
  },
);

// #1976 — balances + payout ledger read. Same edge as Host
// (`brand-stripe-balances`) plus the same `brand_payout_releases` table Host
// reads in brandPayoutLedgerService. CSV export remains a guided handoff.
const getBrandBalancesReports = writeTool(
  "get_brand_balances_reports",
  "Read Stripe available/pending balances and recent payout-release ledger rows for a brand. Finance-gated. CSV export stays in Brand → Payments → Reports.",
  { brand_id: UUID, limit: { type: "integer", minimum: 1, maximum: 50 } },
  ["brand_id"],
  async (args, client, userId) => {
    await assertAgentReadBrand(client, userId, args.brand_id);
    await requireBrand(args, client, userId);
    const balances = await invokeFn<Record<string, unknown>>(
      client,
      "brand-stripe-balances",
      { brand_id: args.brand_id },
    );
    const limit = typeof args.limit === "number" && args.limit >= 1
      ? Math.min(50, Math.floor(args.limit))
      : 20;
    const { data, error } = await client
      .from("brand_payout_releases")
      .select(
        "id, event_id, provider, currency, status, releasable_at, released_at, gross_cents, refunded_cents, net_release_cents, organiser_cash_delivered_cents",
      )
      .eq("brand_id", args.brand_id)
      .order("releasable_at", { ascending: false })
      .limit(limit);
    if (error) throw new ToolError("RPC_FAILED", error.message);
    return {
      brand_id: args.brand_id,
      balances: {
        currency: (balances.currency as string | undefined) ?? null,
        available_minor: (balances.available_minor as number | undefined) ??
          (balances.availableMinor as number | undefined) ?? null,
        pending_minor: (balances.pending_minor as number | undefined) ??
          (balances.pendingMinor as number | undefined) ?? null,
        retrieved_at: (balances.retrieved_at as string | undefined) ??
          (balances.retrievedAt as string | undefined) ?? null,
      },
      payout_releases: data ?? [],
      guide:
        "CSV exports (Stripe payouts / tax / all transactions) open in Brand → Payments → Reports.",
    };
  },
);

// #1976 — partner-side brand-link list (partnerBrandLinksService.listPartnerBrandLinks).
// RLS binds partner_account_id = auth.uid(); never surface the partner account id.
const listPartnerBrandLinks = writeTool(
  "list_partner_brand_links",
  "List the caller's partner-brand links (partner_brand_links). Optional include_cancelled. Never exposes partner_account_id.",
  {
    include_cancelled: { type: "boolean" },
  },
  [],
  async (args, client, userId) => {
    let query = client
      .from("partner_brand_links")
      .select(
        "id, brand_id, invited_owner_email, invited_at, accepted_at, owner_stripe_connected_at, first_split_at, cancelled_at, cancelled_reason, brand:brands(id, name, slug, default_currency)",
      )
      .eq("partner_account_id", userId)
      .order("invited_at", { ascending: false });
    if (args.include_cancelled !== true) {
      query = query.is("cancelled_at", null);
    }
    const { data, error } = await query;
    if (error) throw new ToolError("RPC_FAILED", error.message);
    return (data ?? []).map((row: Record<string, unknown>) => ({
      id: row.id,
      brand_id: row.brand_id,
      invited_owner_email: row.invited_owner_email,
      status: derivePartnerLinkStatus(
        row as unknown as Parameters<typeof derivePartnerLinkStatus>[0],
      ),
      cancelled_reason: row.cancelled_reason ?? null,
      brand: row.brand ?? null,
    }));
  },
);

// #1976 — partner split earnings read (partnerSplitsService.listPartnerSplits).
// RLS admits partner self-read and brand finance/admin. No mutations (webhook-only writes).
const listPartnerSplits = writeTool(
  "list_partner_splits",
  "List partner_splits earnings rows for the caller (status, share, currency). Optional brand/currency/date filters. Read-only.",
  {
    brand_id: UUID,
    currency: { type: "string", minLength: 3, maxLength: 3 },
    from: { type: "string", minLength: 10, maxLength: 40 },
    to: { type: "string", minLength: 10, maxLength: 40 },
    limit: { type: "integer", minimum: 1, maximum: 200 },
  },
  [],
  async (args, client, _userId) => {
    if (args.brand_id !== undefined && !isUuid(args.brand_id)) {
      throw new ToolError("INVALID_ARGS", "brand_id must be a uuid");
    }
    const limit = typeof args.limit === "number" && args.limit >= 1
      ? Math.min(200, Math.floor(args.limit))
      : 50;
    let query = client
      .from("partner_splits")
      .select(
        "id, order_id, brand_id, mingla_fee_cents, partner_share_cents, transfer_currency, status, created_at, transferred_at, reversed_at, provider",
      )
      .order("created_at", { ascending: false })
      .limit(limit);
    if (isUuid(args.brand_id)) query = query.eq("brand_id", args.brand_id);
    if (typeof args.currency === "string" && args.currency.length === 3) {
      query = query.eq("transfer_currency", args.currency.toLowerCase());
    }
    if (typeof args.from === "string") {
      query = query.gte("created_at", args.from);
    }
    if (typeof args.to === "string") query = query.lte("created_at", args.to);
    const { data, error } = await query;
    if (error) throw new ToolError("RPC_FAILED", error.message);
    // PII minimization: never return partner_account_id even if selected.
    return data ?? [];
  },
);

// ----------------------------------------------------------------------------
// K. Refunds / cancels / installments (#1981 e2e)
// ----------------------------------------------------------------------------

// #1981 — Host RefundSheet / fullRefundLines parity: remaining qty × unit
// price, after subtracting succeeded refund_line_items. Never invent line IDs.
type RefundLinePayload = {
  order_line_item_id: string;
  quantity: number;
  amount_cents: number;
};

/** #1981 — booking/order → event → brand only (no line pricing). */
async function assertOrderBelongsToBrand(
  client: any,
  orderId: string,
  brandId: string,
): Promise<void> {
  const { data, error } = await client
    .from("orders")
    .select("id, events!inner ( brand_id )")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new ToolError("RPC_FAILED", error.message);
  if (!data) {
    throw new ToolError("INVALID_ARGS", "That order was not found.");
  }
  const eventBrand = (data as { events?: { brand_id?: string } | null }).events
    ?.brand_id;
  if (eventBrand !== brandId) {
    throw new ToolError(
      "INVALID_ARGS",
      "order_id does not belong to this brand.",
    );
  }
}

async function loadOrderRefundableLines(
  client: any,
  orderId: string,
  brandId: string,
): Promise<{
  payment_method: string | null;
  payment_status: string | null;
  currency: string | null;
  lines: RefundLinePayload[];
  zero_priced_remaining: number;
}> {
  const { data, error } = await client
    .from("orders")
    .select(
      `id, payment_method, payment_status, currency, total_cents,
       events!inner ( brand_id ),
       order_line_items ( id, quantity, unit_price_cents, total_cents ),
       refunds ( status, refund_line_items ( order_line_item_id, quantity, amount_cents ) )`,
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new ToolError("RPC_FAILED", error.message);
  if (!data) {
    throw new ToolError("INVALID_ARGS", "That order was not found.");
  }
  const eventBrand = (data as { events?: { brand_id?: string } | null }).events
    ?.brand_id;
  if (eventBrand !== brandId) {
    throw new ToolError(
      "INVALID_ARGS",
      "order_id does not belong to this brand.",
    );
  }
  // Match biz_refund_order's line_overrefund guard: pending + succeeded both
  // consume refundable quantity (Host UI shows succeeded-only; write path is stricter).
  const refundedQtyByLine: Record<string, number> = {};
  const refunds = Array.isArray(data.refunds) ? data.refunds : [];
  for (const refund of refunds as Array<Record<string, unknown>>) {
    if (refund.status !== "succeeded" && refund.status !== "pending") continue;
    const rlis = Array.isArray(refund.refund_line_items)
      ? refund.refund_line_items as Array<Record<string, unknown>>
      : [];
    for (const rli of rlis) {
      const lineId = String(rli.order_line_item_id ?? "");
      if (!lineId) continue;
      refundedQtyByLine[lineId] = (refundedQtyByLine[lineId] ?? 0) +
        Number(rli.quantity ?? 0);
    }
  }
  const rawLines = Array.isArray(data.order_line_items)
    ? data.order_line_items as Array<Record<string, unknown>>
    : [];
  const lines: RefundLinePayload[] = [];
  let zeroPricedRemaining = 0;
  for (const line of rawLines) {
    const lineId = String(line.id ?? "");
    if (!isUuid(lineId)) continue;
    const qty = Number(line.quantity ?? 0);
    const unit = Number(line.unit_price_cents ?? 0);
    const remaining = qty - (refundedQtyByLine[lineId] ?? 0);
    if (remaining <= 0) continue;
    if (!(unit > 0)) {
      zeroPricedRemaining += remaining;
      continue;
    }
    lines.push({
      order_line_item_id: lineId,
      quantity: remaining,
      amount_cents: remaining * unit,
    });
  }
  return {
    payment_method: typeof data.payment_method === "string"
      ? data.payment_method
      : null,
    payment_status: typeof data.payment_status === "string"
      ? data.payment_status
      : null,
    currency: typeof data.currency === "string" ? data.currency : null,
    lines,
    zero_priced_remaining: zeroPricedRemaining,
  };
}

// #1981 — `refund-order` requires a NON-EMPTY `lines` array plus a 10–200 char
// reason and an Idempotency-Key pinned to the Ari pending-action id (Host pins
// the key to the gesture). Omit `lines` → server builds remaining refundable
// lines (full refund). Present `lines` → partial. Never invent line UUIDs.
const REFUND_LINE = {
  type: "object",
  additionalProperties: false,
  required: ["order_line_item_id", "quantity", "amount_cents"],
  properties: {
    order_line_item_id: UUID,
    quantity: { type: "integer", minimum: 1 },
    amount_cents: { type: "integer", minimum: 1 },
  },
};

const refundOrder = writeTool(
  "refund_order",
  "Refund an order via refund-order (same Host path as RefundSheet). Finance-gated. Omit lines for a full remaining refund, or pass specific lines for a partial. Type REFUND. Idempotency-Key = Ari operation id.",
  {
    brand_id: UUID,
    order_id: UUID,
    lines: { type: "array", minItems: 1, items: REFUND_LINE },
    reason: { type: "string", minLength: 10, maxLength: 200 },
  },
  ["brand_id", "order_id", "reason"],
  async (args, client, userId, context) => {
    const brandId = requireBrand(args, client, userId);
    // Pin key before any preview work so a missing operation id fails closed
    // without implying a refundable state.
    const operationId = requireAgentOperationId(context);
    if (!isUuid(args.order_id)) {
      throw new ToolError("INVALID_ARGS", "order_id must be a uuid");
    }
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    if (reason.length < 10 || reason.length > 200) {
      throw new ToolError(
        "INVALID_ARGS",
        "A refund reason of 10–200 characters is required.",
      );
    }
    let lines: RefundLinePayload[];
    const preview = await loadOrderRefundableLines(
      client,
      args.order_id as string,
      brandId,
    );
    // Only a truly omitted `lines` (undefined) means full remaining refund.
    // Present null / empty / non-array must NOT become a full refund (schema
    // minItems is not enforced by the Ari validator).
    if (args.lines === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "lines must be a non-empty array for a partial refund; omit lines for a full remaining refund.",
      );
    }
    if (args.lines !== undefined) {
      if (!Array.isArray(args.lines) || args.lines.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "lines must be a non-empty array for a partial refund; omit lines for a full remaining refund.",
        );
      }
      const availableById = new Map(
        preview.lines.map((line) => [line.order_line_item_id, line]),
      );
      // Aggregate duplicate order_line_item_id entries before capacity checks
      // so two partial entries cannot over-refund the same line.
      const quantityById = new Map<string, number>();
      for (const raw of args.lines as Array<Record<string, unknown>>) {
        const lineId = String(raw.order_line_item_id ?? "");
        const quantity = Number(raw.quantity ?? 0);
        if (!isUuid(lineId) || !Number.isInteger(quantity) || quantity < 1) {
          throw new ToolError(
            "INVALID_ARGS",
            "Each refund line needs a uuid order_line_item_id and quantity ≥ 1.",
          );
        }
        quantityById.set(lineId, (quantityById.get(lineId) ?? 0) + quantity);
      }
      lines = [];
      for (const [lineId, quantity] of quantityById) {
        const available = availableById.get(lineId);
        if (!available) {
          throw new ToolError(
            "INVALID_ARGS",
            `Line ${lineId} is not refundable on this order (unknown, fully refunded, or pending).`,
          );
        }
        if (quantity > available.quantity) {
          throw new ToolError(
            "INVALID_ARGS",
            `Line ${lineId} only has ${available.quantity} ticket(s) left to refund.`,
          );
        }
        const unit = available.amount_cents / available.quantity;
        lines.push({
          order_line_item_id: lineId,
          quantity,
          // Server-authoritative cents — never trust model/edited amount_cents.
          amount_cents: Math.round(quantity * unit),
        });
      }
    } else {
      lines = preview.lines;
      // Omit-lines means "full remaining refund". Zero-priced tickets are not
      // refundable via refund-order, so a mixed paid/free remainder would become
      // a silent partial_refund — reject and require explicit paid lines (or Host).
      if (preview.zero_priced_remaining > 0) {
        throw new ToolError(
          "INVALID_ARGS",
          lines.length === 0
            ? "Remaining tickets have no refundable amount; use the Host money screen for zero-price voids."
            : "This order still has zero-priced tickets that omit-lines cannot void; pass explicit paid lines or use the Host money screen.",
        );
      }
      if (lines.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "There is nothing left to refund on this order.",
        );
      }
    }
    return await invokeFn(
      client,
      "refund-order",
      { order_id: args.order_id, lines, reason },
      { "Idempotency-Key": operationId },
    );
  },
  "REFUND",
);

const cancelOrder = writeTool(
  "cancel_order",
  "Cancel a FREE order via cancel-order (paid orders must use refund_order). Finance-gated. Type CANCEL. Idempotency-Key = Ari operation id.",
  {
    brand_id: UUID,
    order_id: UUID,
    reason: { type: "string", minLength: 10, maxLength: 200 },
  },
  ["brand_id", "order_id", "reason"],
  async (args, client, userId, context) => {
    const brandId = requireBrand(args, client, userId);
    if (!isUuid(args.order_id)) {
      throw new ToolError("INVALID_ARGS", "order_id must be a uuid");
    }
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    if (reason.length < 10 || reason.length > 200) {
      throw new ToolError(
        "INVALID_ARGS",
        "A cancellation reason of 10–200 characters is required.",
      );
    }
    // #1981 — fail closed BEFORE invoke when the order is paid (Host routes
    // paid orders to RefundSheet; biz_cancel_order raises
    // paid_orders_must_be_refunded_not_cancelled).
    const preview = await loadOrderRefundableLines(
      client,
      args.order_id as string,
      brandId,
    );
    if (preview.payment_method !== "free") {
      throw new ToolError(
        "PAID_ORDER_MUST_REFUND",
        "Paid orders cannot be cancelled — use refund_order instead (same as the Host money screen).",
      );
    }
    return await invokeFn(
      client,
      "cancel-order",
      { order_id: args.order_id, reason },
      { "Idempotency-Key": requireAgentOperationId(context) },
    );
  },
  "CANCEL",
);

const cancelTripBooking = writeTool(
  "cancel_trip_booking",
  "Cancel a trip booking (operator) via cancel-trip-booking. Previews the refund, then commits at that exact amount. Finance-gated. Type CANCEL. Idempotency-Key = Ari operation id.",
  {
    brand_id: UUID,
    booking_id: UUID,
    reason: { type: "string", minLength: 10, maxLength: 200 },
  },
  ["brand_id", "booking_id", "reason"],
  async (args, client, userId, context) => {
    const brandId = requireBrand(args, client, userId);
    if (!isUuid(args.booking_id)) {
      throw new ToolError("INVALID_ARGS", "booking_id must be a uuid");
    }
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    if (reason.length < 10 || reason.length > 200) {
      throw new ToolError(
        "INVALID_ARGS",
        "A cancellation reason of 10–200 characters is required.",
      );
    }
    // #1981 — bind booking → event → brand BEFORE preview. cancel-trip-booking
    // preview uses service-role compute and would otherwise leak / cancel across
    // tenants when only brand_id was caller-checked.
    await assertOrderBelongsToBrand(
      client,
      args.booking_id as string,
      brandId,
    );
    // #1981 — cancel-trip-booking is a preview→commit engine (ORCH-0875 Tr4).
    // Commit MUST carry `expectedRefundTotalCents` (SC-22 freshness).
    const preview = await invokeFn<{ refundTotalCents?: number }>(
      client,
      "cancel-trip-booking",
      { mode: "preview", orderId: args.booking_id },
    );
    // #2593 — FAIL CLOSED on the amount. No safe default for a money amount.
    const expectedRefundTotalCents = preview?.refundTotalCents;
    if (
      typeof expectedRefundTotalCents !== "number" ||
      !Number.isInteger(expectedRefundTotalCents) ||
      expectedRefundTotalCents < 0
    ) {
      throw new ToolError(
        "REFUND_PREVIEW_UNPRICED",
        "The cancellation preview did not return an exact refund amount, so nothing was cancelled. Try again in a moment.",
      );
    }
    return await invokeFn(
      client,
      "cancel-trip-booking",
      {
        mode: "operator",
        orderId: args.booking_id,
        reason,
        expectedRefundTotalCents,
      },
      { "Idempotency-Key": requireAgentOperationId(context) },
    );
  },
  "CANCEL",
);

const retryInstallment = writeTool(
  "retry_installment",
  "Retry a failed installment via biz_retry_installment (same Host Trip Money path). Finance-gated. Standard confirm.",
  { brand_id: UUID, installment_id: UUID },
  ["brand_id", "installment_id"],
  async (args, client, userId) => {
    requireBrand(args, client, userId);
    if (!isUuid(args.installment_id)) {
      throw new ToolError("INVALID_ARGS", "installment_id must be a uuid");
    }
    const result = await callRpc<Record<string, unknown>>(
      client,
      "biz_retry_installment",
      { p_installment_id: args.installment_id },
    );
    if (result?.ok !== true) {
      const reason = typeof result?.reason === "string"
        ? result.reason
        : "retry_installment_failed";
      throw new ToolError("RPC_FAILED", reason);
    }
    return result;
  },
);

// #1981 — same Host edge as Trip Money → Charge now.
const chargeInstallmentNow = writeTool(
  "charge_installment_now",
  "Charge a due trip installment now via manual-charge-installment. Finance-gated. Type CHARGE to confirm.",
  {
    brand_id: UUID,
    installment_id: UUID,
    at_risk_override: { type: "boolean" },
  },
  ["brand_id", "installment_id"],
  async (args, client, userId) => {
    requireBrand(args, client, userId);
    if (!isUuid(args.installment_id)) {
      throw new ToolError("INVALID_ARGS", "installment_id must be a uuid");
    }
    const result = await invokeFn(client, "manual-charge-installment", {
      installmentId: args.installment_id,
      atRiskOverride: args.at_risk_override === true,
    }) as Record<string, unknown>;
    if (result.outcome === "pay_link_sent") {
      return {
        ...result,
        message:
          "No card on file for automatic charging — I sent the buyer a secure pay link.",
      };
    }
    if (result.outcome === "approval_required") {
      return {
        ...result,
        message:
          "The buyer's bank asked them to approve; I sent them an approve link.",
      };
    }
    return result;
  },
  "CHARGE",
);

// #1981 — same Host edge as Trip Money → Send reminder.
const sendInstallmentReminder = writeTool(
  "send_installment_reminder",
  "Send a buyer trip-installment reminder via send-installment-reminder. Finance-gated. Standard confirm.",
  { brand_id: UUID, order_id: UUID },
  ["brand_id", "order_id"],
  async (args, client, userId) => {
    requireBrand(args, client, userId);
    if (!isUuid(args.order_id)) {
      throw new ToolError("INVALID_ARGS", "order_id must be a uuid");
    }
    return await invokeFn(client, "send-installment-reminder", {
      orderId: args.order_id,
    });
  },
);

// #1981 — PII-free discovery reads so Ari can propose without inventing UUIDs.
const getOrderRefundPreview = writeTool(
  "get_order_refund_preview",
  "Read remaining refundable line items for one order (ids, qty, cents, payment_method). No buyer name/email/phone. Use before refund_order.",
  { brand_id: UUID, order_id: UUID },
  ["brand_id", "order_id"],
  async (args, client, userId) => {
    const brandId = requireBrand(args, client, userId);
    if (!isUuid(args.order_id)) {
      throw new ToolError("INVALID_ARGS", "order_id must be a uuid");
    }
    await assertAgentReadBrand(client, userId, brandId);
    const preview = await loadOrderRefundableLines(
      client,
      args.order_id as string,
      brandId,
    );
    return {
      order_id: args.order_id,
      brand_id: brandId,
      payment_method: preview.payment_method,
      payment_status: preview.payment_status,
      currency: preview.currency,
      refundable_lines: preview.lines,
      refundable_total_cents: preview.lines.reduce(
        (sum, line) => sum + line.amount_cents,
        0,
      ),
      // #1981 — surface comps so "full refund" is not silent about unvoided free tickets.
      zero_priced_remaining: preview.zero_priced_remaining,
    };
  },
);

const listTripInstallments = writeTool(
  "list_trip_installments",
  "List due/failed trip installments for a trip (installment_id, order_id, status, due_at, amount_cents). No buyer PII. Use before retry_installment / charge_installment_now / send_installment_reminder / cancel_trip_booking.",
  {
    brand_id: UUID,
    event_id: UUID,
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  ["brand_id", "event_id"],
  async (args, client, userId) => {
    if (!isUuid(args.event_id)) {
      throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
    }
    // Single events round-trip: assertAgentReadEvent returns brand_id.
    const brandId = await assertAgentReadEvent(
      client,
      userId,
      args.event_id,
    );
    if (brandId !== args.brand_id) {
      throw new ToolError("INVALID_ARGS", "brand_id does not match the trip");
    }
    const eventId = args.event_id as string;
    const limit = typeof args.limit === "number"
      ? Math.min(100, Math.max(1, Math.floor(args.limit)))
      : 50;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    // Due/failed predicate in the query BEFORE limit so a future scheduled
    // row cannot consume the only DB slot and hide a later failed/due row.
    const { data, error } = await client
      .from("order_installments")
      .select(
        `id, order_id, status, due_at, amount_cents, buyer_total_cents, currency, ordinal,
         provider, collection_method, buyer_action,
         orders!inner ( event_id )`,
      )
      .eq("orders.event_id", eventId)
      .in("status", ["scheduled", "failed"])
      .or(`status.eq.failed,due_at.lte.${nowIso}`)
      .order("due_at", { ascending: true })
      .limit(limit);
    if (error) throw new ToolError("RPC_FAILED", error.message);
    // Defense in depth — parse timestamps numerically (Z vs +00:00 safe).
    const installments = (data ?? [])
      .filter((row: Record<string, unknown>) => {
        if (row.status === "failed") return true;
        if (row.status === "scheduled") {
          const dueMs = Date.parse(String(row.due_at ?? ""));
          return Number.isFinite(dueMs) && dueMs <= nowMs;
        }
        return false;
      })
      .map((row: Record<string, unknown>) => ({
        installment_id: row.id,
        order_id: row.order_id,
        status: row.status,
        due_at: row.due_at,
        amount_cents: row.buyer_total_cents ?? row.amount_cents,
        currency: row.currency ?? null,
        ordinal: row.ordinal ?? null,
        collection: row.collection_method === "auto_card"
          ? "automatic card"
          : "pay link",
        waiting_for: row.buyer_action === "approval_required"
          ? "buyer approval"
          : row.buyer_action === "pay_link_sent"
          ? "buyer payment"
          : null,
      }));
    return { event_id: eventId, brand_id: brandId, installments };
  },
);

// ----------------------------------------------------------------------------
// L. Analytics (read)
// ----------------------------------------------------------------------------

/** #1984 — keep only non-PII metric keys from rollup JSON (never buyer contacts). */
function slimAnalyticsObject(
  raw: unknown,
  allowKeys: ReadonlySet<string>,
): Record<string, unknown> | { error: string } {
  if (
    raw && typeof raw === "object" && !Array.isArray(raw) &&
    "error" in (raw as Record<string, unknown>)
  ) {
    return { error: String((raw as Record<string, unknown>).error) };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "rollup_unavailable" };
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowKeys.has(key)) continue;
    out[key] = value;
  }
  return out;
}

const BRAND_CONVERSION_KEYS = new Set([
  "brand_id",
  "authorized",
  "customers_driven_30d",
  "customers_driven_lifetime",
  "value_cents_30d",
  "value_cents_lifetime",
  "by_platform",
  "top_campaign",
  "send_health",
]);

const VENUE_INTEL_KEYS = new Set([
  "brand_id",
  "venue_id",
  "authorized",
  "resolved_timezone",
  "tz_confidence",
  "brand_default_currency",
  "order_count",
  "first_order_at",
  "hours",
  "days",
  "revenue_trend",
  "revenue_by_currency",
  "rev7d_by_currency",
  "signal_scores",
]);

const LISTING_CONVERSION_KEYS = new Set([
  "event_id",
  "authorized",
  "mingla_drove_count",
  "value_cents",
  "by_source",
  "by_platform",
]);

const RESERVATION_METRICS_KEYS = new Set([
  "brand_id",
  "venue_id",
  "authorized",
  "resolved_timezone",
  "tz_confidence",
  "covers_30d",
  "covers_lifetime",
  "avg_party_size",
  "no_show_rate",
  "by_source",
  "value_cents_30d",
  "value_cents_lifetime",
]);

const getBrandAnalytics = writeTool(
  "get_brand_analytics",
  "Read brand conversion and venue intelligence rollups. No warehouse. No PII.",
  { brand_id: UUID, question: { type: "string" } },
  ["brand_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    await assertAgentReadBrand(client, userId, args.brand_id);
    const [conv, intel] = await Promise.all([
      callRpc(client, "brand_conversion_rollup", { p_brand_id: args.brand_id })
        .catch((e) => ({ error: String(e) })),
      // venue_intelligence_overview is owner-only (deed account_id). Members
      // still get conversion; map 42501 to authorized:false (not a hard error).
      callRpc(client, "venue_intelligence_overview", {
        p_brand_id: args.brand_id,
      }).catch((e) => {
        const msg = String(e);
        if (/not authorized|42501/i.test(msg)) {
          return { authorized: false, brand_id: args.brand_id };
        }
        return { error: msg };
      }),
    ]);
    return {
      brand_id: args.brand_id,
      question: args.question ?? null,
      conversion: slimAnalyticsObject(conv, BRAND_CONVERSION_KEYS),
      venue: slimAnalyticsObject(intel, VENUE_INTEL_KEYS),
    };
  },
);

// #1984 — per-listing conversion (Business listingInsightsService parity).
const getListingConversion = writeTool(
  "get_listing_conversion",
  "Read per-listing conversion rollup for one event/trip/experience/RSVP. No PII.",
  { event_id: UUID, question: { type: "string" } },
  ["event_id"],
  async (args, client, userId) => {
    if (!isUuid(args.event_id)) {
      throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
    }
    await assertAgentReadEvent(client, userId, args.event_id);
    await requireEvent(args, client, userId);
    const rollup = await callRpc(client, "entity_conversion_rollup", {
      p_event_id: args.event_id,
    }).catch((e) => ({ error: String(e) }));
    return {
      event_id: args.event_id,
      question: args.question ?? null,
      conversion: slimAnalyticsObject(rollup, LISTING_CONVERSION_KEYS),
    };
  },
);

// #1984 — venue reservation metrics (Business reservationMetricsService parity).
const getReservationMetrics = writeTool(
  "get_reservation_metrics",
  "Read reservation covers / no-show / value metrics for a brand or exact venue. No PII.",
  { brand_id: UUID, venue_id: UUID, question: { type: "string" } },
  ["brand_id"],
  async (args, client, userId) => {
    // Validate args before any tenant I/O (Copilot #3361).
    await requireBrand(args, client, userId);
    if (args.venue_id !== undefined && args.venue_id !== null) {
      if (!isUuid(args.venue_id)) {
        throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
      }
    }
    await assertAgentReadBrand(client, userId, args.brand_id);
    const rpcArgs: Record<string, unknown> = { p_brand_id: args.brand_id };
    if (typeof args.venue_id === "string" && isUuid(args.venue_id)) {
      rpcArgs.p_venue_id = args.venue_id;
    }
    const rollup = await callRpc(client, "reservation_metrics_rollup", rpcArgs)
      .catch((e) => ({ error: String(e) }));
    return {
      brand_id: args.brand_id,
      venue_id: typeof args.venue_id === "string" ? args.venue_id : null,
      question: args.question ?? null,
      metrics: slimAnalyticsObject(rollup, RESERVATION_METRICS_KEYS),
    };
  },
);

// #1984 — event order reconciliation (Business getEventOrderRevenue parity,
// without buyer PII). Aggregates from the same orders + line items the orders
// screen reads under caller JWT / RLS.
const EVENT_SETTINGS_TICKET_CAP = 5000;
const EVENT_SETTINGS_NOT_IN_RECORDS = Object.freeze([
  "crew",
  "staff",
  "performers",
  "vendors",
  "sponsor places not yet issued",
]);

function eventSettingsReadFailed(detail: string): ToolError {
  return new ToolError("READ_FAILED", detail, {
    user_reason: "I couldn't read all of this event's settings safely.",
    next_step: null,
  });
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** #4599: one fail-closed, PII-free source of truth for event capability claims. */
export async function readEventSettings(
  args: Record<string, unknown>,
  client: SupabaseClient,
  userId: string,
): Promise<Record<string, unknown>> {
  const eventId = args.event_id;
  if (!isUuid(eventId)) {
    throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
  }
  await assertAgentReadEvent(client, userId, eventId);
  const eventRead = await client.from("events")
    .select("id,brand_id,title,event_type,status,refund_policy")
    .eq("id", eventId)
    .is("deleted_at", null)
    .maybeSingle();
  if (eventRead.error || !eventRead.data) {
    throw eventSettingsReadFailed("The event record could not be read.");
  }
  const event = eventRead.data as Record<string, unknown>;
  const dateRead = await client.from("event_dates")
    .select("start_at,end_at,timezone")
    .eq("event_id", eventId)
    .eq("is_master", true)
    .maybeSingle();
  if (dateRead.error) {
    throw eventSettingsReadFailed("The event dates could not be read.");
  }
  const tierRead = await client.from("ticket_types")
    .select(
      "id,name,price_cents,currency,is_free,quantity_total,is_unlimited,sale_start_at,sale_end_at,available_online,available_in_person,allow_transfers,requires_approval,is_hidden,is_disabled",
    )
    .eq("event_id", eventId)
    .is("deleted_at", null)
    .order("display_order", { ascending: true });
  if (tierRead.error || !Array.isArray(tierRead.data)) {
    throw eventSettingsReadFailed("The ticket settings could not be read.");
  }
  const paymentPlans = new Map<string, unknown>();
  if (event.event_type === "trip") {
    const planRead = await client.from("trip_pricing_tiers")
      .select("ticket_type_id,tier_metadata")
      .eq("event_id", eventId);
    if (planRead.error || !Array.isArray(planRead.data)) {
      throw eventSettingsReadFailed(
        "The trip payment settings could not be read.",
      );
    }
    for (const row of planRead.data as Array<Record<string, unknown>>) {
      if (typeof row.ticket_type_id !== "string") continue;
      const metadata = recordValue(row.tier_metadata);
      paymentPlans.set(
        row.ticket_type_id,
        recordValue(metadata?.payment_plan) ?? null,
      );
    }
  }
  const ticketRead = await client.from("tickets")
    .select("status,orders(source,door_payment_method,payment_status)")
    .eq("event_id", eventId)
    .not("status", "in", "(void,refunded)")
    .range(0, EVENT_SETTINGS_TICKET_CAP - 1);
  if (ticketRead.error || !Array.isArray(ticketRead.data)) {
    throw eventSettingsReadFailed("The event headcount could not be read.");
  }
  const countKnown = ticketRead.data.length < EVENT_SETTINGS_TICKET_CAP;
  const bySource = { online_paid: 0, door: 0, comp: 0 };
  if (countKnown) {
    for (const row of ticketRead.data as Array<Record<string, unknown>>) {
      const order = Array.isArray(row.orders)
        ? recordValue(row.orders[0])
        : recordValue(row.orders);
      const source = String(order?.source ?? "");
      const method = String(order?.door_payment_method ?? "");
      if (source === "comp") bySource.comp += 1;
      else if (
        source === "door_sale" || method === "pay_code" ||
        method === "tap_to_pay"
      ) bySource.door += 1;
      else bySource.online_paid += 1;
    }
  }
  const tiers = (tierRead.data as Array<Record<string, unknown>>).map((
    tier,
  ) => ({
    id: tier.id,
    name: tier.name,
    price_cents: tier.price_cents,
    currency: typeof tier.currency === "string" ? tier.currency.trim() : null,
    is_free: tier.is_free,
    quantity_total: tier.quantity_total,
    is_unlimited: tier.is_unlimited,
    sale_start_at: tier.sale_start_at,
    sale_end_at: tier.sale_end_at,
    sells_online: tier.available_online,
    sells_at_door: tier.available_in_person,
    allow_transfers: tier.allow_transfers,
    requires_approval: tier.requires_approval,
    hidden: tier.is_hidden,
    disabled: tier.is_disabled,
    payment_plan: event.event_type === "trip" && typeof tier.id === "string"
      ? (paymentPlans.get(tier.id) ?? null)
      : null,
  }));
  const finiteCapacity = tiers.every((tier) =>
    tier.is_unlimited !== true && typeof tier.quantity_total === "number"
  );
  const date = recordValue(dateRead.data);
  const refundPolicy = recordValue(event.refund_policy);
  return {
    event: {
      id: event.id,
      brand_id: event.brand_id,
      title: event.title,
      type: event.event_type,
      status: event.status,
      starts_at: date?.start_at ?? null,
      ends_at: date?.end_at ?? null,
      timezone: date?.timezone ?? null,
    },
    refund_policy: refundPolicy,
    refund_policy_set: refundPolicy !== null,
    tiers,
    headcount: {
      capacity_total: finiteCapacity
        ? tiers.reduce((sum, tier) => sum + Number(tier.quantity_total), 0)
        : null,
      tickets_held: countKnown ? ticketRead.data.length : null,
      tickets_held_known: countKnown,
      by_source: countKnown
        ? bySource
        : { online_paid: null, door: null, comp: null },
      by_source_known: countKnown,
    },
    not_in_records: EVENT_SETTINGS_NOT_IN_RECORDS,
  };
}

const getEventSettings = writeTool(
  "get_event_settings",
  "Read one event's actual dates, refund policy, ticket settings, trip payment plans and PII-free headcount. Read this before claiming door sales, instalments, transfers or refunds are available for the event. Transfers are not available to hosts until the Feature Guide marks them live, even if a stored tier flag is true.",
  { event_id: UUID },
  ["event_id"],
  readEventSettings,
);

const getEventOrderReconciliation = writeTool(
  "get_event_order_reconciliation",
  "Read sold count, gross, refunded, and net revenue for an event from orders. No buyer PII.",
  { event_id: UUID },
  ["event_id"],
  async (args, client, userId) => {
    if (!isUuid(args.event_id)) {
      throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
    }
    await assertAgentReadEvent(client, userId, args.event_id);
    await requireEvent(args, client, userId);
    const { data, error } = await client
      .from("orders")
      .select(
        `payment_status, total_cents, refunded_amount_cents, currency,
         order_line_items ( id, quantity ),
         refunds ( status, refund_line_items ( order_line_item_id, quantity ) )`,
      )
      .eq("event_id", args.event_id);
    if (error) throw new ToolError("RPC_FAILED", error.message);
    let soldCount = 0;
    const revenueByCurrency: Record<string, number> = {};
    const refundedByCurrency: Record<string, number> = {};
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      const status = String(row.payment_status ?? "");
      // Mirror eventOrdersService.getEventOrderRevenue: paid + partial refund.
      if (status !== "paid" && status !== "partial_refund") continue;
      const rawCurrency = typeof row.currency === "string"
        ? row.currency.trim().toUpperCase()
        : "";
      // Skip unusable currency codes rather than cross-summing into a fake total.
      if (!/^[A-Z]{3}$/.test(rawCurrency)) continue;
      revenueByCurrency[rawCurrency] = (revenueByCurrency[rawCurrency] ?? 0) +
        Number(row.total_cents ?? 0);
      refundedByCurrency[rawCurrency] = (refundedByCurrency[rawCurrency] ?? 0) +
        Number(row.refunded_amount_cents ?? 0);
      const refundedQtyByLine: Record<string, number> = {};
      const refunds = Array.isArray(row.refunds)
        ? row.refunds as Array<Record<string, unknown>>
        : [];
      for (const refund of refunds) {
        if (refund.status !== "succeeded") continue;
        const rlis = Array.isArray(refund.refund_line_items)
          ? refund.refund_line_items as Array<Record<string, unknown>>
          : [];
        for (const rli of rlis) {
          const lineId = String(rli.order_line_item_id ?? "");
          if (!lineId) continue;
          refundedQtyByLine[lineId] = (refundedQtyByLine[lineId] ?? 0) +
            Number(rli.quantity ?? 0);
        }
      }
      const lines = Array.isArray(row.order_line_items)
        ? row.order_line_items as Array<Record<string, unknown>>
        : [];
      for (const line of lines) {
        const lineId = String(line.id ?? "");
        const qty = Number(line.quantity ?? 0);
        soldCount += Math.max(0, qty - (refundedQtyByLine[lineId] ?? 0));
      }
    }
    const currencies = [
      ...new Set([
        ...Object.keys(revenueByCurrency),
        ...Object.keys(refundedByCurrency),
      ]),
    ].sort();
    const netByCurrency: Record<string, number> = {};
    for (const code of currencies) {
      netByCurrency[code] = (revenueByCurrency[code] ?? 0) -
        (refundedByCurrency[code] ?? 0);
    }
    return {
      event_id: args.event_id,
      sold_count: soldCount,
      // Per-currency maps — never cross-sum mixed currencies (#1984 Copilot).
      revenue_cents_by_currency: revenueByCurrency,
      refunded_cents_by_currency: refundedByCurrency,
      net_revenue_cents_by_currency: netByCurrency,
      // Convenience single-currency scalars when exactly one currency is present.
      revenue_cents: currencies.length === 1
        ? (revenueByCurrency[currencies[0]!] ?? 0)
        : null,
      refunded_cents: currencies.length === 1
        ? (refundedByCurrency[currencies[0]!] ?? 0)
        : null,
      net_revenue_cents: currencies.length === 1
        ? (netByCurrency[currencies[0]!] ?? 0)
        : null,
      currency: currencies.length === 1 ? currencies[0]! : null,
      currencies,
    };
  },
);

// ----------------------------------------------------------------------------
// M. Team / scanners / Brand People
// ----------------------------------------------------------------------------

const inviteBrandMember = writeTool(
  "invite_brand_member",
  "Invite a brand team member via invite-brand-member. Requires the invitee's name (the invite email + accept flow reject an empty name).",
  {
    brand_id: UUID,
    email: STR,
    name: { type: "string", minLength: 1, maxLength: 100 },
    role: {
      type: "string",
      enum: [
        "brand_owner",
        "brand_admin",
        "event_manager",
        "finance_manager",
        "marketing_manager",
      ],
    },
    outgoing_disposition: {
      type: "string",
      enum: ["leave", "stay"],
      description:
        "For a brand-owner handoff only: whether the current owner leaves the team after acceptance or stays as an admin.",
    },
  },
  ["brand_id", "email", "name", "role"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    // #1983 — invite-brand-member validates invitee_name (1–100 chars) and
    // 400s `validation:["invitee_name"]` on empty. The pre-repair tool hard-
    // coded "" so every invite failed. Ari must collect the real name.
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (name.length < 1 || name.length > 100) {
      throw new ToolError("INVALID_ARGS", "The invitee's name is required.");
    }
    return await invokeFn(client, "invite-brand-member", {
      brand_id: args.brand_id,
      invitee_email: args.email,
      invitee_name: name,
      role: args.role,
      ...(args.role === "brand_owner"
        ? {
          outgoing_disposition: args.outgoing_disposition === "stay"
            ? "stay"
            : "leave",
        }
        : {}),
    });
  },
);

const inviteScanner = writeTool(
  "invite_scanner",
  "Invite a scanner via the dedicated invite-scanner endpoint. Brand-scope grants scan access to every event; event-scope is limited to one event. Optionally grant at-door payment acceptance.",
  {
    brand_id: UUID,
    email: STR,
    name: { type: "string", minLength: 1, maxLength: 100 },
    scope: { type: "string", enum: ["brand", "event"] },
    event_id: UUID,
    can_accept_payments: { type: "boolean" },
  },
  ["brand_id", "email", "name", "scope"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    // #1983 — scanners have their OWN endpoint + table (scanner_invitations)
    // and permission model (canScan/canAcceptPayments). The pre-repair tool
    // POSTed invite-brand-member with role="scanner" — wrong table, no
    // scan/payment scopes. Route to invite-scanner with the exact contract.
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (name.length < 1 || name.length > 100) {
      throw new ToolError("INVALID_ARGS", "The scanner's name is required.");
    }
    const scope = args.scope === "event" ? "event" : "brand";
    if (scope === "event" && !isUuid(args.event_id)) {
      throw new ToolError(
        "INVALID_ARGS",
        "event_id is required (and must be a uuid) for an event-scoped scanner.",
      );
    }
    return await invokeFn(client, "invite-scanner", {
      brand_id: args.brand_id,
      event_id: scope === "event" ? args.event_id : null,
      scope,
      invitee_email: args.email,
      invitee_name: name,
      can_accept_payments: args.can_accept_payments === true,
    });
  },
);

const revokeBrandMember = writeTool(
  "revoke_brand_member",
  "Revoke a brand team member by soft-deleting their brand_team_members row (sets removed_at). Admin-gated by RLS. Pending invites use revoke_brand_invitation.",
  { brand_id: UUID, member_id: UUID },
  ["brand_id", "member_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.member_id)) {
      throw new ToolError("INVALID_ARGS", "member_id must be a uuid");
    }
    // #3660 — route through biz_remove_brand_team_member so owner / partner /
    // admin-removing-owner guards apply (table trigger also enforces them).
    // Pass brand_id so the locked row cannot be a member of a different brand.
    const { data, error } = await client.rpc("biz_remove_brand_team_member", {
      p_brand_id: args.brand_id,
      p_member_id: args.member_id,
    });
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (data === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "That team member was not found, is already removed, or you lack permission.",
      );
    }
    return { member_id: args.member_id, revoked: true };
  },
);

// #1982 — same Host verb as brandInvitationsService.revokeBrandInvitation.
const revokeBrandInvitation = writeTool(
  "revoke_brand_invitation",
  "Revoke a pending brand team invitation (brand_invitations.status=revoked). Admin-gated by RLS. Accepted members use revoke_brand_member.",
  { brand_id: UUID, invitation_id: UUID },
  ["brand_id", "invitation_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.invitation_id)) {
      throw new ToolError("INVALID_ARGS", "invitation_id must be a uuid");
    }
    const { data, error } = await client
      .from("brand_invitations")
      .update({ status: "revoked", revoked_at: new Date().toISOString() })
      .eq("id", args.invitation_id)
      .eq("brand_id", args.brand_id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (data === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "That brand invitation was not found, is not pending, or you lack permission.",
      );
    }
    return { invitation_id: args.invitation_id, revoked: true };
  },
);

// #1982 — Team screen list (members + brand invites + scanner invites).
// Role changes are invite-time only on Host; invite_brand_member already covers that.
const listBrandTeam = writeTool(
  "list_brand_team",
  "List active brand team members, brand invitations (all statuses), and scanner invitations (roles/scopes included). Use pending invitation ids from this list for revoke_brand_invitation / revoke_scanner_invitation. Admin-gated by RLS.",
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await assertAgentReadBrand(client, userId, args.brand_id);
    await requireBrand(args, client, userId);
    const [members, invitations, scanners] = await Promise.all([
      client
        .from("brand_team_members")
        .select("id, user_id, role, invited_at, accepted_at")
        .eq("brand_id", args.brand_id)
        .is("removed_at", null),
      client
        .from("brand_invitations")
        .select(
          "id, email, invitee_name, role, status, expires_at, accepted_at, revoked_at",
        )
        .eq("brand_id", args.brand_id)
        .order("expires_at", { ascending: false }),
      // #1982 — brand-scoped scanner discovery so revoke_scanner_invitation
      // never invents UUIDs (event-scoped list remains manage_event_scanners).
      client
        .from("scanner_invitations")
        .select(
          "id, brand_id, event_id, scope, email, invitee_name, permissions, status, expires_at, accepted_at, revoked_at, created_at",
        )
        .eq("brand_id", args.brand_id)
        .order("created_at", { ascending: false }),
    ]);
    if (members.error) throw new ToolError("RPC_FAILED", members.error.message);
    if (invitations.error) {
      throw new ToolError("RPC_FAILED", invitations.error.message);
    }
    if (scanners.error) {
      throw new ToolError("RPC_FAILED", scanners.error.message);
    }
    return {
      brand_id: args.brand_id,
      members: members.data ?? [],
      invitations: invitations.data ?? [],
      scanner_invitations: scanners.data ?? [],
    };
  },
);

// #1982 — same Host verb as scannerInvitationsService.revokeScannerInvitation.
const revokeScannerInvitation = writeTool(
  "revoke_scanner_invitation",
  "Revoke a pending scanner invitation (scanner_invitations.status=revoked). Event-manager gated by RLS.",
  { brand_id: UUID, invitation_id: UUID },
  ["brand_id", "invitation_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.invitation_id)) {
      throw new ToolError("INVALID_ARGS", "invitation_id must be a uuid");
    }
    const { data, error } = await client
      .from("scanner_invitations")
      .update({ status: "revoked", revoked_at: new Date().toISOString() })
      .eq("id", args.invitation_id)
      .eq("brand_id", args.brand_id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (data === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "That scanner invitation was not found, is not pending, or you lack permission.",
      );
    }
    return { invitation_id: args.invitation_id, revoked: true };
  },
);

// #1982 — Brand People book list/detail/add via the same RPCs Host uses.
const PEOPLE_BOOK_CURSOR = {
  type: "object",
  additionalProperties: false,
  required: ["updatedAt", "personId"],
  properties: {
    // Host RPC casts updatedAt to timestamptz; reject non-date-times before RPC.
    updatedAt: { type: "string", format: "date-time" },
    personId: { type: "string", format: "uuid" },
  },
};

function normalizePeopleBookCursor(
  value: unknown,
): Record<string, unknown> | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ToolError(
      "INVALID_ARGS",
      "cursor must be passed back exactly as it was returned — never edited or rebuilt.",
    );
  }
  const cursor = value as Record<string, unknown>;
  const keys = Object.keys(cursor).sort();
  if (
    keys.length !== 2 ||
    keys[0] !== "personId" ||
    keys[1] !== "updatedAt" ||
    typeof cursor.updatedAt !== "string" ||
    Number.isNaN(Date.parse(cursor.updatedAt)) ||
    !isUuid(cursor.personId)
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "cursor must be passed back exactly as it was returned — never edited or rebuilt.",
    );
  }
  return { updatedAt: cursor.updatedAt, personId: cursor.personId };
}

const manageBrandPeople = writeTool(
  "manage_brand_people",
  "List, inspect, or manually add Brand People via biz_get_brand_people_book / biz_get_brand_person / biz_add_brand_person. Marketing-gated. Add requires display_name plus email and/or phone_e164 (Host people_contact_required). For list: when the response has hasMore=true, call again with cursor set to the returned nextCursor unchanged. Action import only runs a contact list Ari's import flow already checked (never call it yourself; start the flow by asking the owner to import their contacts).",
  {
    brand_id: UUID,
    action: { type: "string", enum: ["list", "get", "add", "import"] },
    // #3355 — the contact list Ari's import flow checked with the existing
    // contact import (#1775); only that flow builds these.
    import_batch_id: UUID,
    import_preview_token: { type: "string", minLength: 20, maxLength: 200 },
    import_file_sha256: { type: "string", minLength: 64, maxLength: 64 },
    person_id: UUID,
    search: { type: "string", maxLength: 120 },
    cursor: PEOPLE_BOOK_CURSOR,
    limit: { type: "integer", minimum: 1, maximum: 100 },
    display_name: { type: "string", minLength: 1, maxLength: 120 },
    email: { type: "string", maxLength: 320 },
    phone_e164: { type: "string", maxLength: 32 },
    phone_country_iso: { type: "string", minLength: 2, maxLength: 2 },
  },
  ["brand_id", "action"],
  async (args, client, userId, context) => {
    await requireBrand(args, client, userId);
    const action = String(args.action);
    if (action === "list") {
      await assertAgentReadBrand(client, userId, args.brand_id);
      const limit = typeof args.limit === "number" && args.limit >= 1
        ? Math.min(100, Math.floor(args.limit))
        : 25;
      // #1982 — forward Host book cursor (updatedAt + personId). Never invent
      // or rebuild a cursor; pass nextCursor back unchanged when hasMore.
      const cursor = normalizePeopleBookCursor(args.cursor);
      const result = await callRpc<Record<string, unknown>>(
        client,
        "biz_get_brand_people_book",
        {
          p_brand_id: args.brand_id,
          p_search: typeof args.search === "string" ? args.search : null,
          p_cursor: cursor,
          p_limit: limit,
        },
      );
      const nextCursor = result?.nextCursor ?? result?.next_cursor ?? null;
      return {
        ...result,
        hasMore: nextCursor != null,
        nextCursor,
      };
    }
    if (action === "get") {
      await assertAgentReadBrand(client, userId, args.brand_id);
      if (!isUuid(args.person_id)) {
        throw new ToolError("INVALID_ARGS", "person_id must be a uuid");
      }
      return await callRpc(client, "biz_get_brand_person", {
        p_brand_id: args.brand_id,
        p_person_id: args.person_id,
      });
    }
    if (action === "add") {
      const displayName = typeof args.display_name === "string"
        ? args.display_name.trim()
        : "";
      if (displayName.length < 1 || displayName.length > 120) {
        throw new ToolError(
          "INVALID_ARGS",
          "display_name is required (1–120 characters) to add a person",
        );
      }
      const email = typeof args.email === "string" && args.email.trim()
        ? args.email.trim()
        : null;
      const phone =
        typeof args.phone_e164 === "string" && args.phone_e164.trim()
          ? args.phone_e164.trim()
          : null;
      if (email === null && phone === null) {
        throw new ToolError(
          "INVALID_ARGS",
          "Add requires email and/or phone_e164 (Host people_contact_required).",
        );
      }
      // Confirmed Ari writes use the immutable operation id as Host's
      // p_client_request_id so retries cannot mint a second Brand Person.
      const clientRequestId = requireAgentOperationId(context);
      return await callRpc(client, "biz_add_brand_person", {
        p_brand_id: args.brand_id,
        p_display_name: displayName,
        p_email: email,
        p_phone_e164: phone,
        p_phone_country_iso: typeof args.phone_country_iso === "string"
          ? args.phone_country_iso
          : null,
        p_client_request_id: clientRequestId,
      });
    }
    if (action === "import") {
      // #3355 — the existing contact import's execute, as the caller.
      return await executeAriContactImport({
        client,
        brandId: String(args.brand_id),
        batchId: args.import_batch_id,
        previewToken: args.import_preview_token,
        fileSha256: args.import_file_sha256,
        operationId: requireAgentOperationId(context),
      });
    }
    throw new ToolError(
      "INVALID_ARGS",
      "action must be list, get, add, or import",
    );
  },
);

// ----------------------------------------------------------------------------
// #1972 reopen — event group chat, door sale, orders, waitlist, scanner admin
// ----------------------------------------------------------------------------

const manageEventGroupChat = writeTool(
  "manage_event_group_chat",
  "Read and moderate an event group chat (conversations/messages). Actions: get, list_messages, list_participants, post, set_broadcast_only, remove_participant, delete_message. Text posts only — media stays a guided handoff.",
  {
    brand_id: UUID,
    event_id: UUID,
    action: {
      type: "string",
      enum: [
        "get",
        "list_messages",
        "list_participants",
        "post",
        "set_broadcast_only",
        "remove_participant",
        "delete_message",
      ],
    },
    conversation_id: UUID,
    message_id: UUID,
    participant_user_id: UUID,
    content: { type: "string", minLength: 1, maxLength: 4000 },
    is_broadcast_only: { type: "boolean" },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  ["brand_id", "event_id", "action"],
  async (args, client, userId) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    if (brandId !== args.brand_id) {
      throw new ToolError("INVALID_ARGS", "brand_id does not match the event");
    }
    const action = String(args.action);
    if (action === "get") {
      await assertAgentReadEvent(client, userId, eventId);
      const { data, error } = await client
        .from("conversations")
        .select(
          "id, name, is_broadcast_only, is_enabled, events!event_id(title)",
        )
        .eq("event_id", eventId)
        .in("linked_entity_type", ["trip", "event"])
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) return { conversation: null };
      const eventName =
        (data as { events?: { title?: string | null } | null }).events?.title
          ?.trim() || data.name?.trim() || "Group chat";
      return {
        conversation: {
          id: data.id,
          name: data.name ?? "Group chat",
          event_name: eventName,
          is_broadcast_only: Boolean(data.is_broadcast_only),
          is_enabled: Boolean(data.is_enabled),
        },
      };
    }
    if (action === "list_messages") {
      await assertAgentReadEvent(client, userId, eventId);
      if (!isUuid(args.conversation_id)) {
        throw new ToolError("INVALID_ARGS", "conversation_id must be a uuid");
      }
      const limit = typeof args.limit === "number"
        ? Math.min(100, Math.max(1, Math.floor(args.limit)))
        : 80;
      const { data, error } = await client
        .from("messages")
        .select(
          "id, sender_id, content, created_at, message_type, file_url, file_name",
        )
        .eq("conversation_id", args.conversation_id)
        .is("deleted_at", null)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { messages: data ?? [] };
    }
    if (action === "list_participants") {
      await assertAgentReadEvent(client, userId, eventId);
      if (!isUuid(args.conversation_id)) {
        throw new ToolError("INVALID_ARGS", "conversation_id must be a uuid");
      }
      const { data, error } = await client
        .from("conversation_participants")
        .select("user_id, joined_at")
        .eq("conversation_id", args.conversation_id)
        .order("joined_at", { ascending: true });
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return {
        participants: (data ?? []).map((
          row: { user_id: string; joined_at: string },
        ) => ({
          user_id: row.user_id,
          joined_at: row.joined_at,
        })),
      };
    }
    if (action === "post") {
      if (!isUuid(args.conversation_id)) {
        throw new ToolError("INVALID_ARGS", "conversation_id must be a uuid");
      }
      const content = typeof args.content === "string"
        ? args.content.trim()
        : "";
      if (content.length < 1) {
        throw new ToolError(
          "INVALID_ARGS",
          "content is required for a text post",
        );
      }
      const { data, error } = await client
        .from("messages")
        .insert({
          conversation_id: args.conversation_id,
          sender_id: userId,
          content,
          message_type: "text",
        })
        .select("id")
        .single();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { message_id: data.id, posted: true };
    }
    if (action === "set_broadcast_only") {
      if (!isUuid(args.conversation_id)) {
        throw new ToolError("INVALID_ARGS", "conversation_id must be a uuid");
      }
      if (typeof args.is_broadcast_only !== "boolean") {
        throw new ToolError("INVALID_ARGS", "is_broadcast_only is required");
      }
      const { data, error } = await client
        .from("conversations")
        .update({
          is_broadcast_only: args.is_broadcast_only,
          updated_at: new Date().toISOString(),
        })
        .eq("id", args.conversation_id)
        .eq("event_id", eventId)
        .select("id");
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (!data || data.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "Not allowed to toggle broadcast-only on this conversation.",
        );
      }
      return {
        conversation_id: args.conversation_id,
        is_broadcast_only: args.is_broadcast_only,
      };
    }
    if (action === "remove_participant") {
      if (!isUuid(args.conversation_id) || !isUuid(args.participant_user_id)) {
        throw new ToolError(
          "INVALID_ARGS",
          "conversation_id and participant_user_id must be uuids",
        );
      }
      const { data, error } = await client
        .from("conversation_participants")
        .delete()
        .eq("conversation_id", args.conversation_id)
        .eq("user_id", args.participant_user_id)
        .select("user_id");
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (!data || data.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "Not allowed to remove this participant or already removed.",
        );
      }
      return { removed_user_id: args.participant_user_id, removed: true };
    }
    if (action === "delete_message") {
      if (!isUuid(args.message_id)) {
        throw new ToolError("INVALID_ARGS", "message_id must be a uuid");
      }
      const { data, error } = await client
        .from("messages")
        .update({
          deleted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", args.message_id)
        .select("id");
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (!data || data.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "Not allowed to delete this message or already deleted.",
        );
      }
      return { message_id: args.message_id, deleted: true };
    }
    throw new ToolError("INVALID_ARGS", "Unsupported group-chat action");
  },
);

/** issue #3281 (bundle 5) — biz_door_sale_record's door_event_unavailable. */
const DOOR_EVENT_CLOSED_REFUSAL =
  "This event is cancelled or has ended, so it can't take door sales. Nothing was recorded.";

const manageEventDoorSale = writeTool(
  "manage_event_door_sale",
  "List or record durable in-person door-sale orders (cash/card_reader/manual). Before create, ask for the buyer's mobile for their receipt; it is optional. 'list' is a read; 'create' records and checks in the selected tickets atomically.",
  {
    brand_id: UUID,
    event_id: UUID,
    event_date_id: UUID,
    action: { type: "string", enum: ["list", "create"] },
    payment_method: {
      type: "string",
      enum: ["cash", "card_reader", "manual"],
    },
    lines: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          ticket_type_id: UUID,
          quantity: { type: "integer", minimum: 1, maximum: 99 },
        },
        required: ["ticket_type_id", "quantity"],
      },
    },
    buyer_phone: { type: "string", minLength: 3, maxLength: 32 },
    notes: { type: "string", maxLength: 500 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  ["brand_id", "event_id", "action"],
  async (args, client, userId, context) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    if (brandId !== args.brand_id) {
      throw new ToolError("INVALID_ARGS", "brand_id does not match the event");
    }
    if (args.action === "list") {
      await assertAgentReadEvent(client, userId, eventId);
      const limit = typeof args.limit === "number"
        ? Math.min(100, Math.max(1, Math.floor(args.limit)))
        : 50;
      const { data, error } = await client
        .from("door_sales_ledger")
        .select(
          "id, event_id, payment_method, amount_cents, currency, reconciled, notes, created_at, scanner_user_id",
        )
        .eq("event_id", eventId)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { event_id: eventId, sales: data ?? [] };
    }
    if (args.action === "create") {
      const method = args.payment_method;
      if (
        method !== "cash" && method !== "card_reader" && method !== "manual"
      ) {
        // #4271 — "nfc" is gone (biz_door_sale_record refuses it); card money
        // at the door is a pay code or Tap to Pay in the Business app.
        throw new ToolError(
          "INVALID_ARGS",
          "payment_method must be cash, card_reader, or manual",
        );
      }
      if (!Array.isArray(args.lines) || args.lines.length < 1) {
        throw new ToolError(
          "INVALID_ARGS",
          "lines must contain at least one ticket type and quantity",
        );
      }
      const lines = args.lines.map((line: unknown) => {
        if (line === null || typeof line !== "object" || Array.isArray(line)) {
          throw new ToolError("INVALID_ARGS", "each line must be an object");
        }
        const row = line as Record<string, unknown>;
        if (!isUuid(row.ticket_type_id)) {
          throw new ToolError(
            "INVALID_ARGS",
            "each ticket_type_id must be a uuid",
          );
        }
        if (
          typeof row.quantity !== "number" ||
          !Number.isInteger(row.quantity) ||
          row.quantity < 1 ||
          row.quantity > 99
        ) {
          throw new ToolError(
            "INVALID_ARGS",
            "each quantity must be an integer from 1 to 99",
          );
        }
        return {
          ticket_type_id: row.ticket_type_id,
          quantity: row.quantity,
        };
      });
      if (args.event_date_id !== undefined && !isUuid(args.event_date_id)) {
        throw new ToolError(
          "INVALID_ARGS",
          "event_date_id must be a uuid",
        );
      }
      const buyerPhone = typeof args.buyer_phone === "string" &&
          args.buyer_phone.trim().length > 0
        ? args.buyer_phone.trim()
        : null;
      if (buyerPhone !== null && !/^\+[1-9][0-9]{1,14}$/.test(buyerPhone)) {
        throw new ToolError(
          "INVALID_ARGS",
          "buyer_phone must be an E.164 mobile number",
        );
      }
      let sale: Record<string, unknown>;
      try {
        sale = await callRpc<Record<string, unknown>>(
          client,
          "biz_door_sale_record",
          {
            p_event_id: eventId,
            p_event_date_id: args.event_date_id ?? null,
            p_lines: lines,
            p_payment_method: method,
            p_buyer_name: null,
            p_buyer_phone_e164: buyerPhone,
            p_buyer_email: null,
            p_notes: typeof args.notes === "string" ? args.notes : null,
            // A confirmed Ari operation is stable across retries, so the RPC's
            // unique request id makes a repeated execution return the same order.
            p_client_request_id: requireAgentOperationId(context),
          },
        );
      } catch (err) {
        // issue #3281 (bundle 5) — the RPC's door_event_unavailable raise
        // rolled the sale back: a definite "nothing was recorded", never the
        // ambiguous RPC_FAILED the confirm path reads as "maybe committed".
        if (
          err instanceof ToolError && err.code === "RPC_FAILED" &&
          /(?:^|[^a-z0-9_])door_event_unavailable(?:$|[^a-z0-9_])/.test(
            err.message,
          )
        ) {
          throw new ToolError(DOMAIN_REFUSED_CODE, DOOR_EVENT_CLOSED_REFUSAL);
        }
        throw err;
      }
      return { sale, recorded: true };
    }
    throw new ToolError("INVALID_ARGS", "action must be list or create");
  },
);

const listEventOrders = writeTool(
  "list_event_orders",
  "List event orders (id, status, totals, line counts) without buyer PII. Mirrors Host eventOrdersService.fetchEventOrders for operators.",
  {
    brand_id: UUID,
    event_id: UUID,
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  ["brand_id", "event_id"],
  async (args, client, userId) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    if (brandId !== args.brand_id) {
      throw new ToolError("INVALID_ARGS", "brand_id does not match the event");
    }
    await assertAgentReadEvent(client, userId, eventId);
    const limit = typeof args.limit === "number"
      ? Math.min(100, Math.max(1, Math.floor(args.limit)))
      : 50;
    const { data, error } = await client
      .from("orders")
      .select(
        "id, event_id, total_cents, currency, payment_method, payment_status, confirmed_at, created_at, cancelled_at, refunded_amount_cents, order_line_items(id, quantity, total_cents)",
      )
      .eq("event_id", eventId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw new ToolError("RPC_FAILED", error.message);
    const orders = (data ?? []).map((row: Record<string, unknown>) => {
      const lines = Array.isArray(row.order_line_items)
        ? row.order_line_items
        : [];
      return {
        id: row.id,
        event_id: row.event_id,
        total_cents: row.total_cents,
        currency: row.currency,
        payment_method: row.payment_method,
        payment_status: row.payment_status,
        confirmed_at: row.confirmed_at,
        created_at: row.created_at,
        cancelled_at: row.cancelled_at,
        refunded_amount_cents: row.refunded_amount_cents ?? 0,
        line_count: lines.length,
        quantity_total: lines.reduce(
          (sum: number, line: { quantity?: number }) =>
            sum + (typeof line.quantity === "number" ? line.quantity : 0),
          0,
        ),
      };
    });
    return { event_id: eventId, orders };
  },
);

const manageEventWaitlist = writeTool(
  "manage_event_waitlist",
  "Read an event ticket waitlist (event_waitlist_get) or toggle waitlist_enabled on a ticket type. Recent entries omit raw contact when possible.",
  {
    brand_id: UUID,
    event_id: UUID,
    action: { type: "string", enum: ["list", "set_enabled"] },
    ticket_type_id: UUID,
    waitlist_enabled: { type: "boolean" },
  },
  ["brand_id", "event_id", "action"],
  async (args, client, userId) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    if (brandId !== args.brand_id) {
      throw new ToolError("INVALID_ARGS", "brand_id does not match the event");
    }
    if (args.action === "list") {
      await assertAgentReadEvent(client, userId, eventId);
      const rows = await callRpc(client, "event_waitlist_get", {
        p_event_id: eventId,
        p_recent_limit: 25,
      });
      const tickets = (Array.isArray(rows) ? rows : []).map(
        (row: Record<string, unknown>) => ({
          ticket_type_id: row.ticket_type_id,
          ticket_type_name: row.ticket_type_name,
          waitlist_enabled: row.waitlist_enabled,
          waiting_count: row.waiting_count,
          invited_count: row.invited_count,
          recent: Array.isArray(row.recent)
            ? row.recent.map((entry: Record<string, unknown>) => ({
              id: entry.id,
              qty_requested: entry.qty_requested,
              status: entry.status,
              created_at: entry.created_at,
              // Drop email/phone/name — roster-style PII minimization.
            }))
            : [],
        }),
      );
      return { event_id: eventId, tickets };
    }
    if (args.action === "set_enabled") {
      if (!isUuid(args.ticket_type_id)) {
        throw new ToolError("INVALID_ARGS", "ticket_type_id must be a uuid");
      }
      if (typeof args.waitlist_enabled !== "boolean") {
        throw new ToolError("INVALID_ARGS", "waitlist_enabled is required");
      }
      const { data, error } = await client
        .from("ticket_types")
        .update({ waitlist_enabled: args.waitlist_enabled })
        .eq("id", args.ticket_type_id)
        .eq("event_id", eventId)
        .is("deleted_at", null)
        .select("id, waitlist_enabled")
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) {
        throw new ToolError(
          "INVALID_ARGS",
          "Ticket type not found for this event, or you lack permission.",
        );
      }
      return {
        ticket_type_id: data.id,
        waitlist_enabled: data.waitlist_enabled,
      };
    }
    throw new ToolError("INVALID_ARGS", "action must be list or set_enabled");
  },
);

const manageEventScanners = writeTool(
  "manage_event_scanners",
  "List scanner invitations for an event, or revoke a pending invitation. Invite remains invite_scanner.",
  {
    brand_id: UUID,
    event_id: UUID,
    action: { type: "string", enum: ["list", "revoke"] },
    invitation_id: UUID,
  },
  ["brand_id", "event_id", "action"],
  async (args, client, userId) => {
    const { eventId, brandId } = await requireEvent(args, client, userId);
    if (brandId !== args.brand_id) {
      throw new ToolError("INVALID_ARGS", "brand_id does not match the event");
    }
    if (args.action === "list") {
      await assertAgentReadEvent(client, userId, eventId);
      const { data, error } = await client
        .from("scanner_invitations")
        .select(
          "id, brand_id, event_id, scope, email, invitee_name, permissions, status, expires_at, accepted_at, revoked_at, created_at",
        )
        .eq("event_id", eventId)
        .order("created_at", { ascending: false });
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { event_id: eventId, invitations: data ?? [] };
    }
    if (args.action === "revoke") {
      if (!isUuid(args.invitation_id)) {
        throw new ToolError("INVALID_ARGS", "invitation_id must be a uuid");
      }
      const { data, error } = await client
        .from("scanner_invitations")
        .update({ status: "revoked", revoked_at: new Date().toISOString() })
        .eq("id", args.invitation_id)
        .eq("brand_id", brandId)
        .eq("event_id", eventId)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) {
        throw new ToolError(
          "INVALID_ARGS",
          "That scanner invitation was not found, is not pending, or you lack permission.",
        );
      }
      return { invitation_id: args.invitation_id, revoked: true };
    }
    throw new ToolError("INVALID_ARGS", "action must be list or revoke");
  },
);

// ----------------------------------------------------------------------------
// #1980 — marketing audiences, templates, campaign reports
// ----------------------------------------------------------------------------

const manageMarketingAudiences = writeTool(
  "manage_marketing_audiences",
  "List marketing audiences for the signed-in account, or ensure a brand/event buyers audience exists (same Host ensureBrandBuyersAudience / ensureEventBuyersAudience).",
  {
    brand_id: UUID,
    action: {
      type: "string",
      enum: ["list", "ensure_brand_buyers", "ensure_event_buyers"],
    },
    event_id: UUID,
  },
  ["action"],
  async (args, client, userId) => {
    const action = String(args.action);
    if (action === "list") {
      const { data, error } = await client
        .from("marketing_audiences")
        .select(
          "id, brand_id, name, query_definition, is_system_generated, created_at",
        )
        .eq("account_id", userId)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { audiences: data ?? [] };
    }
    if (!isUuid(args.brand_id)) {
      throw new ToolError("INVALID_ARGS", "brand_id must be a uuid");
    }
    await requireBrand(args, client, userId);
    if (action === "ensure_brand_buyers") {
      const { data: existing, error: selErr } = await client
        .from("marketing_audiences")
        .select("id, query_definition")
        .eq("brand_id", args.brand_id)
        .eq("is_system_generated", true);
      if (selErr) throw new ToolError("RPC_FAILED", selErr.message);
      for (const row of existing ?? []) {
        const qd =
          (row as { query_definition?: { kind?: string; brand_id?: string } })
            .query_definition;
        if (qd?.kind === "brand_buyers" && qd.brand_id === args.brand_id) {
          return { audience_id: row.id, ensured: false };
        }
      }
      const { data: inserted, error: insErr } = await client
        .from("marketing_audiences")
        .insert({
          account_id: userId,
          brand_id: args.brand_id,
          name: "All brand buyers",
          query_definition: {
            kind: "brand_buyers",
            brand_id: args.brand_id,
            payment_statuses: ["paid", "partial_refund"],
          },
          is_system_generated: true,
        })
        .select("id")
        .maybeSingle();
      if (insErr) throw new ToolError("RPC_FAILED", insErr.message);
      if (inserted === null) {
        throw new ToolError("RPC_FAILED", "Audience insert returned no row");
      }
      return { audience_id: inserted.id, ensured: true };
    }
    if (action === "ensure_event_buyers") {
      if (!isUuid(args.event_id)) {
        throw new ToolError("INVALID_ARGS", "event_id must be a uuid");
      }
      const { data: existing, error: selErr } = await client
        .from("marketing_audiences")
        .select("id, query_definition")
        .eq("brand_id", args.brand_id)
        .eq("is_system_generated", true);
      if (selErr) throw new ToolError("RPC_FAILED", selErr.message);
      for (const row of existing ?? []) {
        const qd =
          (row as { query_definition?: { kind?: string; event_id?: string } })
            .query_definition;
        if (qd?.kind === "event_buyers" && qd.event_id === args.event_id) {
          return { audience_id: row.id, ensured: false };
        }
      }
      const { data: inserted, error: insErr } = await client
        .from("marketing_audiences")
        .insert({
          account_id: userId,
          brand_id: args.brand_id,
          name: "Event buyers",
          query_definition: {
            kind: "event_buyers",
            event_id: args.event_id,
            payment_statuses: ["paid", "partial_refund"],
          },
          is_system_generated: true,
        })
        .select("id")
        .maybeSingle();
      if (insErr) throw new ToolError("RPC_FAILED", insErr.message);
      if (inserted === null) {
        throw new ToolError("RPC_FAILED", "Audience insert returned no row");
      }
      return { audience_id: inserted.id, ensured: true };
    }
    throw new ToolError("INVALID_ARGS", "Unsupported audience action");
  },
);

const manageMarketingTemplates = writeTool(
  "manage_marketing_templates",
  "List, create, update, or delete the caller's marketing email templates (not starter packs).",
  {
    brand_id: UUID,
    action: { type: "string", enum: ["list", "create", "update", "delete"] },
    template_id: UUID,
    name: { type: "string", minLength: 1, maxLength: 200 },
    subject_template: { type: "string", maxLength: 500 },
    body_template: { type: "string", minLength: 1, maxLength: 20000 },
  },
  ["action"],
  async (args, client, userId) => {
    const action = String(args.action);
    if (action === "list") {
      const { data, error } = await client
        .from("marketing_templates")
        .select(
          "id, account_id, brand_id, name, channel, subject_template, body_template, updated_at",
        )
        .eq("is_starter_pack", false)
        .eq("account_id", userId)
        .order("updated_at", { ascending: false })
        .limit(100);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { templates: data ?? [] };
    }
    if (action === "create") {
      const name = typeof args.name === "string" ? args.name.trim() : "";
      const body = typeof args.body_template === "string"
        ? args.body_template
        : "";
      if (name.length < 1 || body.length < 1) {
        throw new ToolError(
          "INVALID_ARGS",
          "name and body_template are required",
        );
      }
      if (args.brand_id !== undefined && args.brand_id !== null) {
        await requireBrand(args, client, userId);
      }
      const { data, error } = await client
        .from("marketing_templates")
        .insert({
          account_id: userId,
          brand_id: isUuid(args.brand_id) ? args.brand_id : null,
          name,
          channel: "email",
          subject_template: typeof args.subject_template === "string"
            ? args.subject_template
            : null,
          body_template: body,
          is_starter_pack: false,
        })
        .select(
          "id, account_id, brand_id, name, channel, subject_template, body_template, updated_at",
        )
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) {
        throw new ToolError("RPC_FAILED", "Template insert returned no row");
      }
      return { template: data, created: true };
    }
    if (action === "update") {
      if (!isUuid(args.template_id)) {
        throw new ToolError("INVALID_ARGS", "template_id must be a uuid");
      }
      const name = typeof args.name === "string" ? args.name.trim() : "";
      const body = typeof args.body_template === "string"
        ? args.body_template
        : "";
      if (name.length < 1 || body.length < 1) {
        throw new ToolError(
          "INVALID_ARGS",
          "name and body_template are required",
        );
      }
      const { data, error } = await client
        .from("marketing_templates")
        .update({
          name,
          subject_template: typeof args.subject_template === "string"
            ? args.subject_template
            : null,
          body_template: body,
          ...(args.brand_id !== undefined
            ? { brand_id: isUuid(args.brand_id) ? args.brand_id : null }
            : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", args.template_id)
        .eq("account_id", userId)
        .eq("is_starter_pack", false)
        .select(
          "id, account_id, brand_id, name, channel, subject_template, body_template, updated_at",
        )
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) {
        throw new ToolError(
          "INVALID_ARGS",
          "Template not found, is a starter pack, or you lack permission.",
        );
      }
      return { template: data, updated: true };
    }
    if (action === "delete") {
      if (!isUuid(args.template_id)) {
        throw new ToolError("INVALID_ARGS", "template_id must be a uuid");
      }
      const { data, error } = await client
        .from("marketing_templates")
        .delete()
        .eq("id", args.template_id)
        .eq("account_id", userId)
        .eq("is_starter_pack", false)
        .select("id");
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (!data || data.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "Template not found, is a starter pack, or you lack permission.",
        );
      }
      return { template_id: args.template_id, deleted: true };
    }
    throw new ToolError("INVALID_ARGS", "Unsupported template action");
  },
);

const getCampaignReport = writeTool(
  "get_campaign_report",
  "Read campaign delivery/engagement report (accepted/delivered/opened/clicked aggregates + top links). No recipient emails returned.",
  { brand_id: UUID, campaign_id: UUID },
  ["campaign_id"],
  async (args, client, userId) => {
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    const { data: campaign, error: campaignErr } = await client
      .from("marketing_campaigns")
      .select(
        "id, brand_id, name, channel, status, scheduled_for, sent_at, recipient_count, created_at",
      )
      .eq("id", args.campaign_id)
      .maybeSingle();
    if (campaignErr) throw new ToolError("RPC_FAILED", campaignErr.message);
    if (campaign === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "Campaign not found or access denied.",
      );
    }
    if (isUuid(args.brand_id) && args.brand_id !== campaign.brand_id) {
      throw new ToolError(
        "INVALID_ARGS",
        "brand_id does not match the campaign",
      );
    }
    if (isUuid(campaign.brand_id)) {
      await assertAgentReadBrand(client, userId, campaign.brand_id);
    }
    // #4273 — the masked read: circle rows stay counted, without their contact.
    const { data: messages, error: messageErr } = await client.rpc(
      "biz_marketing_campaign_messages_v1",
      { p_campaign_ids: [args.campaign_id], p_limit: 500 },
    );
    if (messageErr) throw new ToolError("RPC_FAILED", messageErr.message);
    const rows = (messages ?? []) as Array<Record<string, unknown>>;
    const acceptedStatuses = new Set([
      "sent",
      "delivered",
      "opened",
      "clicked",
      "unsubscribed",
    ]);
    const counts: Record<string, number> = {};
    for (const msg of rows) {
      const status = String((msg as { status?: string }).status ?? "");
      counts[status] = (counts[status] ?? 0) + 1;
    }
    const accepted = Object.entries(counts).reduce(
      (sum, [status, n]) => sum + (acceptedStatuses.has(status) ? n : 0),
      0,
    );
    const delivered =
      rows.filter((m) =>
        (m as { delivered_at?: string | null }).delivered_at != null
      ).length;
    const opened =
      rows.filter((m) => (m as { opened_at?: string | null }).opened_at != null)
        .length;
    const clicked =
      rows.filter((m) => ((m as { click_count?: number }).click_count ?? 0) > 0)
        .length;
    const { data: clicks, error: clickErr } = await client
      .from("marketing_clicks")
      .select("destination_url, clicked_at, message_id")
      .eq("campaign_id", args.campaign_id)
      .limit(2000);
    if (clickErr) throw new ToolError("RPC_FAILED", clickErr.message);
    const linkCounts = new Map<string, number>();
    let totalClicks = 0;
    const unique = new Set<string>();
    for (const click of clicks ?? []) {
      if ((click as { clicked_at?: string | null }).clicked_at == null) {
        continue;
      }
      totalClicks += 1;
      const url = String(
        (click as { destination_url?: string }).destination_url ?? "",
      );
      linkCounts.set(url, (linkCounts.get(url) ?? 0) + 1);
      const mid = (click as { message_id?: string | null }).message_id;
      if (typeof mid === "string") unique.add(mid);
    }
    const topLinks = Array.from(linkCounts.entries())
      .map(([destination_url, n]) => ({ destination_url, clicks: n }))
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 5);
    return {
      campaign,
      recipient_stats: {
        total: rows.length,
        accepted,
        delivered,
        opened,
        clicked,
        bounced: counts.bounced ?? 0,
        failed: counts.failed ?? 0,
        has_event_coverage: delivered > 0 || opened > 0 ||
          (counts.bounced ?? 0) > 0,
      },
      click_stats: {
        total_clicks: totalClicks,
        unique_clickers: unique.size,
        top_links: topLinks,
      },
    };
  },
);

const getCampaignDraft = writeTool(
  "get_campaign_draft",
  "Read one saved marketing campaign draft, including its subject and message content, so you can review the exact saved copy. Draft-only, brand-scoped, and never returns recipient details.",
  { campaign_id: UUID },
  ["campaign_id"],
  async (args, client, userId) => {
    if (!isUuid(args.campaign_id)) {
      throw new ToolError("INVALID_ARGS", "campaign_id must be a uuid");
    }
    const { data, error } = await client
      .from("marketing_campaigns")
      .select(
        "id, brand_id, name, channel, status, channel_payload, scheduled_for, created_at, updated_at",
      )
      .eq("id", args.campaign_id)
      .eq("status", "draft")
      .maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (!data) {
      throw new ToolError(
        "INVALID_ARGS",
        "Saved campaign draft not found or access denied.",
      );
    }
    await assertAgentReadBrand(client, userId, data.brand_id as string);
    return data;
  },
);

// ----------------------------------------------------------------------------
// #1983 — profile avatar, Ari history, notifications inbox, support inbox
// ----------------------------------------------------------------------------

const editProfileAvatar = writeTool(
  "edit_profile_avatar",
  "Update the signed-in operator's display name and/or avatar_url on creator_accounts. Avatar URL must come from the proposal-card picker (never invented).",
  {
    display_name: { type: "string", minLength: 1, maxLength: 80 },
    avatar_url: { type: "string", maxLength: 2000 },
    clear_avatar: { type: "boolean" },
  },
  [],
  async (args, client, userId) => {
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof args.display_name === "string") {
      const name = args.display_name.trim();
      if (name.length < 1) {
        throw new ToolError("INVALID_ARGS", "display_name can't be empty");
      }
      patch.display_name = name;
    }
    if (args.clear_avatar === true) {
      patch.avatar_url = null;
    } else if (typeof args.avatar_url === "string") {
      const url = args.avatar_url.trim();
      if (url.length < 1) {
        throw new ToolError("INVALID_ARGS", "avatar_url can't be empty");
      }
      patch.avatar_url = url;
    }
    if (Object.keys(patch).length === 1) {
      throw new ToolError(
        "INVALID_ARGS",
        "Provide display_name, avatar_url, and/or clear_avatar.",
      );
    }
    const { data, error } = await client
      .from("creator_accounts")
      .update(patch)
      .eq("id", userId)
      .select("id, display_name, avatar_url")
      .maybeSingle();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    if (data === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "Creator account not found for this user.",
      );
    }
    return { profile: data, updated: true };
  },
);

const manageAriHistory = writeTool(
  "manage_ari_history",
  "List Ari conversations, delete one conversation, or delete all Ari data for the signed-in operator (agent_conversations + agent_user_profile).",
  {
    action: {
      type: "string",
      enum: ["list", "delete_conversation", "delete_all"],
    },
    conversation_id: UUID,
  },
  ["action"],
  async (args, client, userId) => {
    const action = String(args.action);
    if (action === "list") {
      const { data, error } = await client
        .from("agent_conversations")
        .select("id, title, brand_id, created_at, updated_at")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(50);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { conversations: data ?? [] };
    }
    if (action === "delete_conversation") {
      if (!isUuid(args.conversation_id)) {
        throw new ToolError("INVALID_ARGS", "conversation_id must be a uuid");
      }
      const { data, error } = await client
        .from("agent_conversations")
        .delete()
        .eq("id", args.conversation_id)
        .eq("user_id", userId)
        .select("id");
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (!data || data.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "Conversation not found or already deleted.",
        );
      }
      return { conversation_id: args.conversation_id, deleted: true };
    }
    if (action === "delete_all") {
      const conversationsResult = await client
        .from("agent_conversations")
        .delete()
        .eq("user_id", userId)
        .select("id");
      if (conversationsResult.error) {
        throw new ToolError("RPC_FAILED", conversationsResult.error.message);
      }
      const profileResult = await client
        .from("agent_user_profile")
        .delete()
        .eq("user_id", userId)
        .select("id");
      if (profileResult.error) {
        throw new ToolError("RPC_FAILED", profileResult.error.message);
      }
      return {
        deleted_conversations: (conversationsResult.data ?? []).length,
        deleted_profile: (profileResult.data ?? []).length > 0,
        deleted_all: true,
      };
    }
    throw new ToolError("INVALID_ARGS", "Unsupported Ari history action");
  },
);

const manageBusinessNotifications = writeTool(
  "manage_business_notifications",
  "List, mark-read, mark-all-read, or soft-delete Host business notifications (stripe.% / business.% only).",
  {
    action: {
      type: "string",
      enum: ["list", "mark_read", "mark_all_read", "soft_delete"],
    },
    notification_id: UUID,
    limit: { type: "integer", minimum: 1, maximum: 50 },
  },
  ["action"],
  async (args, client, userId) => {
    const action = String(args.action);
    if (action === "list") {
      const limit = typeof args.limit === "number"
        ? Math.min(50, Math.max(1, Math.floor(args.limit)))
        : 50;
      const { data, error } = await client
        .from("notifications")
        .select(
          "id, brand_id, type, title, body, deep_link, read_at, created_at",
        )
        .eq("user_id", userId)
        .or("type.like.stripe.%,type.like.business.%")
        .is("deleted_at", null)
        .is("in_app_suppressed_at", null)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      const rows = data ?? [];
      return {
        notifications: rows,
        unread_count: rows.filter((n) =>
          (n as { read_at?: string | null }).read_at == null
        ).length,
      };
    }
    if (action === "mark_read") {
      if (!isUuid(args.notification_id)) {
        throw new ToolError("INVALID_ARGS", "notification_id must be a uuid");
      }
      const { data, error } = await client
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("id", args.notification_id)
        .eq("user_id", userId)
        .select("id, read_at")
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) {
        throw new ToolError("INVALID_ARGS", "Notification not found.");
      }
      return { notification_id: data.id, read_at: data.read_at };
    }
    if (action === "mark_all_read") {
      const nowIso = new Date().toISOString();
      const { data, error } = await client
        .from("notifications")
        .update({ read_at: nowIso })
        .eq("user_id", userId)
        .is("read_at", null)
        .or("type.like.stripe.%,type.like.business.%")
        .select("id");
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { marked: (data ?? []).length, read_at: nowIso };
    }
    if (action === "soft_delete") {
      if (!isUuid(args.notification_id)) {
        throw new ToolError("INVALID_ARGS", "notification_id must be a uuid");
      }
      const { data, error } = await client
        .from("notifications")
        .update({ deleted_at: new Date().toISOString() })
        .eq("id", args.notification_id)
        .eq("user_id", userId)
        .select("id")
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) {
        throw new ToolError("INVALID_ARGS", "Notification not found.");
      }
      return { notification_id: data.id, soft_deleted: true };
    }
    throw new ToolError("INVALID_ARGS", "Unsupported notification action");
  },
);

const manageSupportInbox = writeTool(
  "manage_support_inbox",
  "List/get the caller's support tickets, or reply with a text message through support-send (the same path as the Host app).",
  {
    action: { type: "string", enum: ["list", "get", "reply"] },
    ticket_id: UUID,
    content: { type: "string", minLength: 1, maxLength: 4000 },
  },
  ["action"],
  async (args, client, _userId) => {
    const action = String(args.action);
    if (action === "list") {
      const { data, error } = await client
        .from("support_tickets")
        .select(
          "id, subject, status, priority, conversation_id, brand_id, created_at, last_message_at, resolved_at",
        )
        .order("last_message_at", { ascending: false })
        .limit(50);
      if (error) throw new ToolError("RPC_FAILED", error.message);
      return { tickets: data ?? [] };
    }
    if (action === "get") {
      if (!isUuid(args.ticket_id)) {
        throw new ToolError("INVALID_ARGS", "ticket_id must be a uuid");
      }
      const { data, error } = await client
        .from("support_tickets")
        .select(
          "id, subject, status, priority, conversation_id, brand_id, created_at, last_message_at, resolved_at",
        )
        .eq("id", args.ticket_id)
        .maybeSingle();
      if (error) throw new ToolError("RPC_FAILED", error.message);
      if (data === null) {
        throw new ToolError(
          "INVALID_ARGS",
          "Ticket not found or access denied.",
        );
      }
      return { ticket: data };
    }
    if (action === "reply") {
      if (!isUuid(args.ticket_id)) {
        throw new ToolError("INVALID_ARGS", "ticket_id must be a uuid");
      }
      const content = typeof args.content === "string"
        ? args.content.trim()
        : "";
      if (content.length < 1) {
        throw new ToolError("INVALID_ARGS", "content is required");
      }
      const { data: ticket, error: ticketErr } = await client
        .from("support_tickets")
        .select("id, conversation_id")
        .eq("id", args.ticket_id)
        .maybeSingle();
      if (ticketErr) throw new ToolError("RPC_FAILED", ticketErr.message);
      if (ticket === null || !isUuid(ticket.conversation_id)) {
        throw new ToolError(
          "INVALID_ARGS",
          "Ticket not found or access denied.",
        );
      }
      // #4382: the reply goes through support-send like every other reply, so
      // the status rules (a reply reopens a Waiting or Resolved request, a
      // closed request refuses), the audit row and Support's alerts all apply.
      const sent = await invokeFn<{ message_id?: string | null }>(
        client,
        "support-send",
        { ticketId: ticket.id, content, actorMode: "requester" },
        undefined,
        {
          refusals: {
            ticket_closed:
              "This request is closed. Open a new support request instead.",
          },
        },
      );
      return {
        ticket_id: ticket.id,
        conversation_id: ticket.conversation_id,
        message_id: sent?.message_id ?? null,
        replied: true,
      };
    }
    throw new ToolError("INVALID_ARGS", "Unsupported support action");
  },
);

// ----------------------------------------------------------------------------
// #1978 reopen — venue gallery (URL sync; device pick stays a guided handoff)
// ----------------------------------------------------------------------------

const manageVenueGallery = writeTool(
  "manage_venue_gallery",
  "Read or sync a venue's gallery URL set via place_pool.business_gallery_urls / run-business-place-authoring-pipeline sync_gallery. URLs must come from the proposal-card picker — device media selection is a guided handoff.",
  {
    brand_id: UUID,
    venue_id: UUID,
    place_pool_id: UUID,
    action: { type: "string", enum: ["get", "sync"] },
    gallery_urls: {
      type: "array",
      items: { type: "string", maxLength: 2000 },
      maxItems: 20,
    },
  },
  ["brand_id", "venue_id", "action"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    if (!isUuid(args.venue_id)) {
      throw new ToolError("INVALID_ARGS", "venue_id must be a uuid");
    }
    const { data: venue, error: venueErr } = await client
      .from("venue_listings")
      .select("id, brand_id, place_pool_id")
      .eq("id", args.venue_id)
      .eq("brand_id", args.brand_id)
      .maybeSingle();
    if (venueErr) throw new ToolError("RPC_FAILED", venueErr.message);
    if (venue === null) {
      throw new ToolError(
        "INVALID_ARGS",
        "Venue not found for this brand, or you lack permission.",
      );
    }
    const placePoolId = isUuid(args.place_pool_id)
      ? args.place_pool_id
      : venue.place_pool_id;
    if (!isUuid(placePoolId)) {
      throw new ToolError(
        "INVALID_ARGS",
        "place_pool_id is required (venue has no linked place).",
      );
    }
    if (actionIsGet(args.action)) {
      await assertAgentReadBrand(client, userId, args.brand_id);
      const { data: place, error: placeErr } = await client
        .from("place_pool")
        .select("id, business_gallery_urls")
        .eq("id", placePoolId)
        .maybeSingle();
      if (placeErr) throw new ToolError("RPC_FAILED", placeErr.message);
      if (place === null) {
        throw new ToolError("INVALID_ARGS", "Place pool not found.");
      }
      const urls = Array.isArray(place.business_gallery_urls)
        ? place.business_gallery_urls.filter((u: unknown) =>
          typeof u === "string" && u.trim().length > 0
        )
        : [];
      return {
        venue_id: args.venue_id,
        place_pool_id: placePoolId,
        gallery_urls: urls,
        gallery_count: urls.length,
      };
    }
    if (String(args.action) !== "sync") {
      throw new ToolError("INVALID_ARGS", "action must be get or sync");
    }
    const raw = Array.isArray(args.gallery_urls) ? args.gallery_urls : null;
    if (raw === null) {
      throw new ToolError("INVALID_ARGS", "gallery_urls is required for sync");
    }
    const galleryUrls = raw
      .filter((u): u is string => typeof u === "string")
      .map((u) => u.trim())
      .filter((u) => u.length > 0)
      .slice(0, 20);
    return await invokeFn(client, "run-business-place-authoring-pipeline", {
      action: "sync_gallery",
      brand_id: args.brand_id,
      venue_id: args.venue_id,
      place_pool_id: placePoolId,
      gallery_urls: galleryUrls,
    });
  },
);

function actionIsGet(action: unknown): boolean {
  return action === "get";
}

// #1984 — slim a guest roster row to the non-PII fields Ari needs to reason
// about status + next action. Drops contactLabel (partial email/phone),
// avatarUrl, delivery attempts, and order ids so raw PII never enters the
// model context. The DB already gates the read on event_manager+ rank.
function slimRosterRow(row: Record<string, unknown>): Record<string, unknown> {
  const party = (row.party ?? {}) as Record<string, unknown>;
  return {
    rosterKey: row.rosterKey,
    displayName: row.displayName,
    primaryStatus: row.primaryStatus,
    invitationStatus: row.invitationStatus,
    rsvpId: row.rsvpId ?? null,
    // #2593 — read the keys biz_guest_roster_list actually emits. The row is
    // built by biz_guest_roster_project (migration
    // 20270319000873_issue_0873_guest_status_roster.sql), which names them
    // `rsvpApprovalStatus` and `party.size`. The previous `approvalStatus` /
    // `party.rsvpPartySize` / `row.rsvpPartySize` keys exist nowhere in that
    // projection, so BOTH fields were permanently null and Ari reasoned about
    // approvals and party sizes it could not actually see (Constitution 3 + 9).
    approvalStatus: row.rsvpApprovalStatus ?? null,
    checkedIn: row.checkedIn ?? false,
    partySize: party.size ?? null,
    canApprove: row.canApprove ?? false,
    canDeny: row.canDeny ?? false,
    canRemind: row.canRemind ?? false,
    canRetry: row.canRetry ?? false,
  };
}

// #2593 (item 8) — the exact `p_filter` domain biz_guest_roster_list accepts.
// Anything outside this list raises `guest_roster_filter_invalid` (22023) in
// the RPC, so an unconstrained free-text string could only ever reach the
// database to be rejected there. Copied verbatim from the IF ... NOT IN (...)
// guard in migration 20270319000873_issue_0873_guest_status_roster.sql.
const ROSTER_FILTERS = [
  "all",
  "rsvpd",
  "ticketed",
  "not_yet",
  "suppressed",
  "needs_attention",
  "no_response",
  "confirmed",
  "checked_in",
  "not_checked_in",
  "delivery_failed",
  "removed",
  "going",
  "maybe",
  "awaiting_approval",
  "waitlisted",
  "declined",
  "denied",
  "bought_ticket",
  "refunded",
  "cancelled",
  "transferred",
] as const;
const ROSTER_FILTER_SET: ReadonlySet<string> = new Set(ROSTER_FILTERS);

// #2593 (item 4) — the roster cursor is OPAQUE and SIGNED. The RPC accepts a
// jsonb object whose key SET must be exactly these seven, then re-derives the
// HMAC signature and rejects a stale watermark or a forged cursor. So the only
// correct client behaviour is to hand back the previous `nextCursor` byte for
// byte. We validate the key set here purely so a mangled or model-invented
// cursor gets an actionable refusal instead of a raw Postgres sentinel.
const ROSTER_CURSOR_KEYS = [
  "activityAt",
  "name",
  "queryHash",
  "rank",
  "rosterKey",
  "signature",
  "watermark",
] as const;

const ROSTER_CURSOR = {
  type: "object",
  additionalProperties: false,
  required: [...ROSTER_CURSOR_KEYS],
  properties: {
    activityAt: { type: "string" },
    name: { type: "string" },
    queryHash: { type: "string" },
    rank: { type: "integer" },
    rosterKey: { type: "string" },
    signature: { type: "string" },
    watermark: { type: "integer" },
  },
};

function normalizeRosterCursor(value: unknown): Record<string, unknown> | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ToolError(
      "INVALID_ARGS",
      "cursor must be the nextCursor object returned by the previous page.",
    );
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const expected = [...ROSTER_CURSOR_KEYS].sort();
  if (
    keys.length !== expected.length ||
    keys.some((key, index) => key !== expected[index])
  ) {
    throw new ToolError(
      "INVALID_ARGS",
      "cursor must be passed back exactly as it was returned — never edited or rebuilt.",
    );
  }
  return value as Record<string, unknown>;
}

const listGuestRoster = writeTool(
  "list_guest_roster",
  "List an owned event's guest roster (biz_guest_roster_list) with names/status only — never raw emails/phones. Supports filter, search and pagination: when the response has hasMore=true, call again with cursor set to the returned nextCursor, unchanged, and the same filter/search/sort/limit.",
  {
    event_id: UUID,
    filter: { type: "string", enum: [...ROSTER_FILTERS] },
    cursor: ROSTER_CURSOR,
    search: { type: "string", maxLength: 200 },
    sort: {
      type: "string",
      enum: ["action_priority", "name_asc", "name_desc", "recent_first"],
    },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  ["event_id"],
  async (args, client, userId) => {
    await assertAgentReadEvent(client, userId, args.event_id);
    await requireEvent(args, client, userId);
    // #1984 — pass the FULL contract (filter/search/sort/limit) and cap the
    // page so a single call never dumps the whole roster into the model. The
    // pre-repair tool passed only p_event_id (valid via defaults) but returned
    // every field, including contactLabel PII. We slim rows below.
    const limit = typeof args.limit === "number"
      ? Math.min(Math.max(Math.trunc(args.limit), 1), 100)
      : 25;
    // #2593 (item 8) — the schema advertises the enum; the executor enforces
    // it, because the schema is a hint to the model and this is the gate.
    const filter = args.filter === undefined || args.filter === null
      ? "all"
      : String(args.filter);
    if (!ROSTER_FILTER_SET.has(filter)) {
      throw new ToolError(
        "INVALID_ARGS",
        `filter must be one of ${ROSTER_FILTERS.join(", ")}`,
      );
    }
    // #2593 (item 4) — pagination is now real. It used to hardcode
    // `p_cursor: null`, accept no cursor and return no nextCursor, so a caller
    // that saw hasMore=true had no way to ever reach page 2 — the description
    // advertised a capability the code could not perform.
    const cursor = normalizeRosterCursor(args.cursor);
    const result = await callRpc<Record<string, unknown>>(
      client,
      "biz_guest_roster_list",
      {
        p_event_id: args.event_id,
        p_filter: filter,
        p_search: typeof args.search === "string" ? args.search : null,
        p_sort: typeof args.sort === "string" ? args.sort : "action_priority",
        p_cursor: cursor,
        p_limit: limit,
      },
    );
    const rows = Array.isArray(result?.rows)
      ? (result.rows as Array<Record<string, unknown>>).map(slimRosterRow)
      : [];
    const nextCursor = result?.nextCursor ?? null;
    return {
      rows,
      summary: result?.summary ?? null,
      hasMore: nextCursor != null,
      nextCursor,
    };
  },
);

const exportBrandPeople = writeTool(
  "export_brand_people",
  "Kick off a Brand People (brand book) CSV export via brand-people-export. Returns a job to poll. PII — extra confirm.",
  { brand_id: UUID },
  ["brand_id"],
  async (args, client, userId) => {
    await requireBrand(args, client, userId);
    // #1743 — brand-people-export reads a camelCase body and branches on
    // `scope`. Brand-book export needs {scope:"brand_book", brandId,
    // clientRequestId}; the RPC requires a non-null p_client_request_id for
    // idempotency. The pre-repair tool sent {brand_id} (snake_case, no scope,
    // no request id) and 400'd `invalid_request` every time.
    return await invokeFn(client, "brand-people-export", {
      scope: "brand_book",
      brandId: args.brand_id,
      clientRequestId: crypto.randomUUID(),
    });
  },
  "EXPORT",
);

// ----------------------------------------------------------------------------
// N. Account / support / deletion
// ----------------------------------------------------------------------------

const updateAriPrefs = writeTool(
  "update_ari_prefs",
  "Update conversational Ari prefs (timezone, currency, communication style) on agent_user_profile.",
  {
    preferred_timezone: { type: "string" },
    preferred_currency: { type: "string", minLength: 3, maxLength: 3 },
    communication_style: { type: "string", enum: ["concise", "detailed"] },
  },
  [],
  async (args, client, userId) => {
    const patch: Record<string, unknown> = {
      user_id: userId,
      updated_at: new Date().toISOString(),
    };
    if (typeof args.preferred_timezone === "string") {
      patch.preferred_timezone = args.preferred_timezone;
    }
    if (typeof args.preferred_currency === "string") {
      patch.preferred_currency = args.preferred_currency;
    }
    if (
      args.communication_style === "concise" ||
      args.communication_style === "detailed"
    ) {
      patch.communication_style = args.communication_style;
    }
    const { data, error } = await client
      .from("agent_user_profile")
      .upsert(patch)
      .select("preferred_timezone, preferred_currency, communication_style")
      .single();
    if (error) throw new ToolError("RPC_FAILED", error.message);
    return data;
  },
);

// #1983 — canonical Host matrix (migration 20270304001614 / useNotificationTypePrefs).
// Never write email|sms or non-business.* types; CHECK constraints reject them.
const BUSINESS_NOTIFICATION_TYPES = [
  "business.order_paid",
  "business.event_sold_out",
  "business.low_inventory",
  "business.refund_processed",
  "business.cancel_refunds_released",
  "business.dispute_opened",
  "business.dispute_action_needed",
  "business.payout_paid",
  // #3645 PR10 — organiser payout visibility.
  "business.payout_failed",
  "business.payout_waiting_for_bank",
  "business.payouts_paused",
  "business.payouts_resumed",
  "business.discount_limit_80",
  "business.discount_ended",
  "business.discount_needs_attention",
  "business.account_status_changed",
  "business.new_review",
  "business.claim_decision",
  "business.team_member_joined",
] as const;
const BUSINESS_NOTIFICATION_TYPE_SET = new Set<string>(
  BUSINESS_NOTIFICATION_TYPES,
);

const updateNotificationPrefs = writeTool(
  "update_notification_prefs",
  "Update Host notification type preferences (push or in_app channel × business.* type) for the signed-in operator. Matches Account > Notifications — never email/sms master toggles.",
  {
    type: { type: "string", enum: [...BUSINESS_NOTIFICATION_TYPES] },
    types: {
      type: "array",
      items: { type: "string", enum: [...BUSINESS_NOTIFICATION_TYPES] },
      minItems: 1,
    },
    channel: { type: "string", enum: ["push", "in_app"] },
    opt_in: { type: "boolean" },
  },
  ["channel", "opt_in"],
  async (args, client, userId) => {
    const channel = args.channel;
    if (channel !== "push" && channel !== "in_app") {
      throw new ToolError(
        "INVALID_ARGS",
        "channel must be push or in_app (not email/sms)",
      );
    }
    if (typeof args.opt_in !== "boolean") {
      throw new ToolError("INVALID_ARGS", "opt_in is required");
    }

    const types: string[] = [];
    if (Array.isArray(args.types)) {
      if (args.types.length === 0) {
        throw new ToolError(
          "INVALID_ARGS",
          "types must include at least one business.* notification type",
        );
      }
      const seen = new Set<string>();
      for (const t of args.types) {
        if (typeof t !== "string" || !BUSINESS_NOTIFICATION_TYPE_SET.has(t)) {
          throw new ToolError(
            "INVALID_ARGS",
            `invalid notification type: ${String(t)}`,
          );
        }
        if (seen.has(t)) continue;
        seen.add(t);
        types.push(t);
      }
    } else if (typeof args.type === "string") {
      if (!BUSINESS_NOTIFICATION_TYPE_SET.has(args.type)) {
        throw new ToolError(
          "INVALID_ARGS",
          `invalid notification type: ${args.type}`,
        );
      }
      types.push(args.type);
    } else {
      throw new ToolError(
        "INVALID_ARGS",
        "Provide type or types (a business.* notification type)",
      );
    }

    const rows = types.map((type) => ({
      user_id: userId,
      channel,
      type,
      opt_in: args.opt_in as boolean,
      updated_at: new Date().toISOString(),
    }));
    const { data, error } = await client
      .from("business_notification_type_preferences")
      .upsert(rows, { onConflict: "user_id,channel,type" })
      .select("channel, type, opt_in");
    if (error) throw new ToolError("RPC_FAILED", error.message);
    return data;
  },
);

// #4382: the Host request create path (topic, first message, brand), the
// same one the Host app uses. The agent operation id is the request id, so a
// retried proposal opens one ticket, not two.
const SUPPORT_HOST_TOPICS = [
  "payouts",
  "tickets_checkin",
  "events",
  "venue",
  "account",
  "other",
];
const createSupportTicket = writeTool(
  "create_support_ticket",
  "Open a Host support request via issue_4382_create_customer_ticket: a topic, a subject, the first message, and the brand it is about.",
  {
    subject: STR,
    message: { type: "string", minLength: 1, maxLength: 4000 },
    topic: { type: "string", enum: SUPPORT_HOST_TOPICS },
    brand_id: UUID,
  },
  ["subject", "message"],
  async (args, client, _userId, context) => {
    const topic = typeof args.topic === "string" &&
        SUPPORT_HOST_TOPICS.includes(args.topic)
      ? args.topic
      : "other";
    const message = typeof args.message === "string" ? args.message.trim() : "";
    if (!message) throw new ToolError("INVALID_ARGS", "message is required");
    return await callRpc(client, "issue_4382_create_customer_ticket", {
      p_client_request_id: requireAgentOperationId(context),
      p_app: "host",
      p_topic: topic,
      p_subject: args.subject,
      p_message: message,
      p_attachment_ids: [],
      p_client_meta: { source_screen: "Ari" },
      p_brand_id: args.brand_id ?? null,
      p_visibility: "person",
    });
  },
);

const requestAccountDeletion = writeTool(
  "request_account_deletion",
  "Delete the Host (business) side of the operator account via delete-user. Requires typed legal name matching the account display name (or email if no display name) plus confirm_phrase DELETE.",
  { legal_name: STR },
  ["legal_name"],
  async (args, client, userId) => {
    const typed = typeof args.legal_name === "string"
      ? args.legal_name.trim()
      : "";
    if (!typed) {
      throw new ToolError("INVALID_ARGS", "legal_name is required");
    }

    const { data: account, error: accountError } = await client
      .from("creator_accounts")
      .select("display_name")
      .eq("id", userId)
      .maybeSingle();
    if (accountError) {
      throw new ToolError("RPC_FAILED", accountError.message);
    }

    const displayName = typeof account?.display_name === "string"
      ? account.display_name.trim()
      : "";
    let expected = displayName;
    if (!expected) {
      const { data: authData, error: authError } = await client.auth.getUser();
      if (authError) {
        throw new ToolError("RPC_FAILED", authError.message);
      }
      expected = typeof authData?.user?.email === "string"
        ? authData.user.email.trim()
        : "";
    }
    if (!expected) {
      throw new ToolError(
        "INVALID_ARGS",
        "No display name or email on file to confirm against",
      );
    }
    if (typed.toLowerCase() !== expected.toLowerCase()) {
      throw new ToolError(
        "INVALID_ARGS",
        "legal_name does not match your account name",
      );
    }

    // Host UI parity: useAccountDeletion always sends side:business. Omitting
    // side defaults delete-user to explorer and can purge the wrong half.
    //
    // #3660 — invoked directly (not through invokeFn) because a refusal is an
    // HTTP 409 whose BODY says why. invokeFn keeps only the generic
    // "non-2xx status code" message, which would leave the operator with no
    // reason. A refusal means nothing was changed.
    const { data, error } = await client.functions.invoke("delete-user", {
      body: { side: "business" },
    });
    if (error) {
      let body: any = null;
      try {
        const context = (error as { context?: unknown }).context;
        if (context && typeof (context as Response).json === "function") {
          body = await (context as Response).json();
        }
      } catch (_parseError) {
        body = null;
      }
      if (body?.code === "account_deletion_blocked") {
        const codes = Array.isArray(body.blockers)
          ? body.blockers
            .map((b: { code?: unknown }) => b?.code)
            .filter((c: unknown): c is string => typeof c === "string")
          : [];
        throw new ToolError(
          "ACCOUNT_DELETION_BLOCKED",
          `account_deletion_blocked: ${
            codes.length ? codes.join(", ") : "unknown"
          }. Nothing was changed.`,
        );
      }
      throw new ToolError(
        "EDGE_FAILED",
        `delete-user: ${
          body?.code === "account_deletion_failed"
            ? "account_deletion_failed. Nothing was changed."
            : error.message
        }`,
      );
    }
    return data;
  },
  "DELETE",
);

// ----------------------------------------------------------------------------
// O. Intelligence snapshot (read) — enables the create→ticket→publish→blast chain
// ----------------------------------------------------------------------------

// #3355 P2 (D-30): `writeTool` is only the schema builder shared by every
// domain tool. This tool is classified read-only by DOMAIN_READ_ONLY below
// (runs inline, never a confirmation card); the readiness test pins that.
const getOperatorSnapshot = writeTool(
  "get_operator_snapshot",
  "Compact owned offerings, the selected brand's canonical checklist summary (from get_brand_readiness) and the can-sell / can-be-paid-out money position for chaining next steps. No PII rosters.",
  { brand_id: UUID },
  [],
  async (args, client, userId) => {
    const scope = await resolveAccessibleAgentBrands(client, userId).catch(
      (error) => {
        throw new ToolError(
          "TENANT_SCOPE_UNAVAILABLE",
          error instanceof Error ? error.message : "Brand scope unavailable",
        );
      },
    );
    let brandId: string | null = isUuid(args.brand_id) ? args.brand_id : null;
    if (args.brand_id !== undefined && !brandId) {
      throw new ToolError("INVALID_ARGS", "brand_id must be a uuid");
    }
    if (brandId) {
      await assertAgentReadBrand(client, userId, brandId);
    }
    // Ledger `ari.operator.snapshot` requires brand_member: list every brand the
    // caller can already read. #3355 P2 (C12): up to 50, the requested brand
    // first, so a multi-brand operator's later brands are never invisible.
    const requested = brandId;
    const ordered = requested
      ? [
        ...scope.filter((brand) => brand.id === requested),
        ...scope.filter((brand) => brand.id !== requested),
      ]
      : scope;
    const brands = ordered.slice(0, 50).map(
      ({ id, name, role, effective_rank }) => ({
        id,
        name,
        role,
        effective_rank,
      }),
    );
    if (!brandId && brands.length === 1) brandId = brands[0].id;
    let offerings: unknown[] = [];
    let brandProfile: Record<string, unknown> | null = null;
    let payoutReady: boolean | null = null;
    let canBePaidOut: boolean | null = null;
    if (brandId) {
      const { data: profile, error: profileError } = await client
        .from("brands")
        .select(
          "id,name,slug,description,kind,address,city,country_code,default_currency,default_timezone,social_links,custom_links,theme_color,theme_font,theme_animation,enquiries_enabled,payment_provider,payment_country,payout_country",
        )
        .eq("id", brandId)
        .is("deleted_at", null)
        .maybeSingle();
      if (profileError) {
        throw new ToolError("RPC_FAILED", profileError.message);
      }
      const { data: ev } = await client
        .from("events")
        .select("id, title, status, event_type")
        .eq("brand_id", brandId)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(8);
      offerings = ev ?? [];
      // #3355 P2 (C1/C2, I-BRAND-READINESS-SINGLE-SOURCE): what the brand is
      // missing comes only from the canonical server read. While the read is
      // not deployed the snapshot says so instead of guessing a list.
      const { readiness, unavailable } = await tryReadBrandReadiness(
        client,
        brandId,
      );
      if (readiness) {
        payoutReady = readiness.money.can_sell;
        canBePaidOut = readiness.money.can_be_paid_out;
      } else {
        // [TRANSITIONAL] money falls back to the canonical collect predicate
        // only while brand_readiness is not yet applied — exit: migration
        // 20280307003355 applied in production.
        const canCollect = await callRpc(client, "pg_brand_can_collect", {
          p_brand_id: brandId,
        }).catch(() => null);
        payoutReady = canCollect === true ||
          (canCollect as any)?.can_collect === true;
      }
      if (profile) {
        brandProfile = {
          id: profile.id,
          name: profile.name,
          slug: profile.slug,
          description: profile.description,
          kind: profile.kind,
          address: profile.address,
          city: profile.city,
          country_code: profile.country_code,
          default_currency: profile.default_currency,
          default_timezone: profile.default_timezone ?? null,
          social_links: profile.social_links ?? {},
          custom_links: profile.custom_links ?? [],
          theme: {
            color: profile.theme_color,
            font: profile.theme_font,
            animation: profile.theme_animation,
          },
          enquiries_enabled: profile.enquiries_enabled === true,
          payment_provider: profile.payment_provider,
          payment_country: profile.payment_country ?? profile.payout_country,
          readiness: readiness
            ? {
              counts: readiness.counts,
              money: readiness.money,
              items: readiness.items.map((item) => ({
                key: item.key,
                label: item.label,
                group: item.group,
                state: item.state,
                severity: item.severity,
                value_preview: item.value_preview,
                not_now: item.deferral
                  ? {
                    by: item.deferral.by_display_name,
                    at: item.deferral.at,
                    reason: item.deferral.reason,
                  }
                  : null,
                can_caller_fix: item.fix.can_caller_fix,
                who_can_fix: item.fix.who_can_fix,
                fix_route: item.fix.route,
              })),
            }
            : null,
          readiness_unavailable: unavailable,
        };
      }
    }
    return {
      brands,
      selected_brand: brandProfile,
      offerings,
      payout_ready: payoutReady === true,
      can_be_paid_out: canBePaidOut,
      next_step_hint: !brands.length
        ? "create_brand"
        : offerings.length === 0
        ? "create_event"
        : "publish_event or upsert_ticket_tier or draft_campaign",
    };
  },
);

function adLabel(value: unknown): string {
  return String(value ?? "").replaceAll("_", " ");
}

/** #4238: "deserted-island" → "deserted island" for a Host-visible line. */
function adSlugWords(value: unknown): string {
  return String(value ?? "").replace(/[-_]+/g, " ").trim();
}

/** #4238: platforms named the way Hosts know them on the Ari ad card. */
function adPlatformName(value: unknown): string {
  const key = String(value ?? "");
  return HOST_AD_PLATFORM_NAMES[key] ?? adLabel(key);
}

/** #4238: money on the Ari ad card, via the one shared formatter. */
function formatAdMoney(value: unknown, currency: unknown): string {
  return formatHostAdMoneyCents(value, currency) ?? "not available yet";
}

/** "NG" → "Nigeria" for the Ari ad card (falls back to the code). */
function adCountryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** "deserted-island" → "Deserted Island". */
function adTitleWords(value: unknown): string {
  return adSlugWords(value).split(/\s+/).map((word) =>
    word ? word[0].toUpperCase() + word.slice(1) : word
  ).join(" ");
}

const AD_PAGE_TYPE_WORDS: Record<string, string> = {
  event: "Event",
  rsvp: "RSVP event",
  trip: "Trip",
  experience: "Experience",
  venue: "Venue",
  reservation: "Reservations",
  brand: "Brand page",
  site: "Website",
};

const AD_RIGHTS_WORDS: Record<string, string> = {
  owned: "You own this video",
  licensed: "You licensed this video",
  authorized_by_brand: "The brand allowed this video",
};

const AD_RESULT_WORDS: Record<string, string> = {
  tickets: "ticket sales",
  ticket_purchase: "ticket sales",
  purchase: "ticket sales",
  signups: "sign-ups",
  reservation: "sign-ups",
  bookings: "bookings",
  clicks: "page visits",
  click: "page visits",
  landing_page_view: "page visits",
  page_view: "page visits",
  rsvp_registration: "RSVPs",
  checkout_started: "checkouts started",
  booking_confirmed: "bookings",
  install: "app installs",
  app_store_click: "app store visits",
};

function adResultWords(value: unknown): string {
  const key = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return AD_RESULT_WORDS[key] ?? adLabel(key);
}

const AD_GENDER_WORDS: Record<string, string> = {
  all: "all genders",
  men: "men",
  women: "women",
};

const AD_VERDICT_WORDS: Record<string, string> = {
  exact: "matches who you picked",
  broader: "will reach a wider group",
  unavailable: "needs a change",
  check_required: "needs a change",
};

/** #1981 / #3697 — proposal-time money context so Confirm cards show policy. */
export async function preflightMoneyProposal(
  toolName: string,
  args: Record<string, unknown>,
  client: any,
): Promise<Record<string, unknown> | null> {
  if (toolName === "propose_ad_plan") {
    // #4238: refused here, before any card, not only after approval.
    const audienceNames = await ariCheckedAudienceNames(args, client);
    const platforms = [
      ...new Set(
        (Array.isArray(args.platforms) && args.platforms.length > 0
          ? args.platforms
          : [args.platform]).map((value) =>
            String(value ?? "").trim().toLowerCase()
          ).filter(
            Boolean,
          ),
      ),
    ];
    const budget = Number(args.budget_cents);
    // #4238 D3: the card shows money in the brand's own currency. Ads setup
    // is the server-owned answer; without it the card shows plain amounts.
    let brandCurrency: string | null = null;
    // #4238: the promoted page (dated pages carry their last bookable day).
    let promotedPage: Record<string, unknown> | undefined;
    // #4238: each app's daily minimum, for the minimums-first split.
    let cardMinimums: Record<string, number> = {};
    if (client && isUuid(args.brand_id)) {
      try {
        const setup = await invokeFn(client, "ad-plan", {
          action: "host_setup",
          brand_id: args.brand_id,
        }) as { currency?: unknown; pages?: unknown; minimums?: unknown };
        brandCurrency = typeof setup?.currency === "string"
          ? setup.currency
          : null;
        cardMinimums = minimumsFromSetup(setup?.minimums, {});
        promotedPage = adFindSetupPage(setup?.pages, args);
      } catch (error) {
        console.warn("[ari-ad-card] brand currency unavailable", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    // #4238: a page the server can't promote, or an end past its last
    // bookable day, is refused here, before any card, with the same reason
    // the Host picker shows (not only after Confirm).
    if (promotedPage && promotedPage.ok === false) {
      throw new ToolError("INVALID_ARGS", adPageRefusalWords(promotedPage));
    }
    const cardEnd = adEffectiveScheduleEnd(
      args.ends_at,
      promotedPage,
      args.starts_at,
    );
    if (!cardEnd.ok) {
      throw new ToolError("INVALID_ARGS", cardEnd.message);
    }
    const cardEndsAt = cardEnd.endsAt;
    const adDates = adSeriesDatesWords(promotedPage);
    const days = hostAdScheduleDays(args.starts_at, cardEndsAt);
    const daily = Number(
      args.daily_budget_cents ??
        (Number.isSafeInteger(budget) ? Math.ceil(budget / days) : 0),
    );
    // #4238 P1: each app's share of the total follows its daily share —
    // its minimum first, then the rest evenly (even when minimums are unknown).
    const split = (total: number) => {
      if (
        !Number.isSafeInteger(total) || total <= 0 || platforms.length === 0
      ) {
        return [];
      }
      const dailyShares = splitDailyWithMinimums(
        Number.isSafeInteger(daily) && daily > 0 ? daily : total,
        platforms,
        cardMinimums,
      );
      const shares = splitProportional(
        total,
        dailyShares.map((value) => Math.max(1, value)),
      );
      return platforms.map((platform, index) =>
        `${adPlatformName(platform)}: ${
          formatAdMoney(shares[index], brandCurrency)
        }`
      );
    };
    const countries = Array.isArray(args.countries)
      ? args.countries.map((value) =>
        adCountryName(String(value).toUpperCase())
      )
        .join(", ")
      : "";
    // #4238: each place with its own distance (regions have none).
    const cities = Array.isArray(args.cities)
      ? args.cities.map((value) => {
        const row = value && typeof value === "object"
          ? value as Record<string, unknown>
          : {};
        const name = String(row.name ?? "");
        if (!name) return "";
        if (row.kind === "region") return `${name} (whole region)`;
        const km = typeof row.radius_km === "number"
          ? row.radius_km
          : typeof args.radius_km === "number"
          ? args.radius_km
          : 17;
        return row.kind === "pin"
          ? `pin at ${name}, ${km} km`
          : `${name}, ${km} km`;
      }).filter(Boolean)
      : [];
    const leftOut = Array.isArray(args.excluded_places)
      ? args.excluded_places.map((value) =>
        value && typeof value === "object"
          ? String((value as Record<string, unknown>).name ?? "")
          : ""
      ).filter(Boolean)
      : [];
    const languageWords: Record<string, string> = {
      en: "English",
      fr: "French",
      ar: "Arabic",
      pt: "Portuguese",
      es: "Spanish",
    };
    const languageNames = Array.isArray(args.languages)
      ? args.languages.map((code) => languageWords[String(code)] ?? "").filter(
        Boolean,
      )
      : [];
    const interests = Array.isArray(args.interests)
      ? args.interests.map(String).filter(Boolean)
      : [];
    const audience = [
      countries,
      cities.length > 0 ? cities.join("; ") : "",
      leftOut.length > 0 ? `leaving out ${leftOut.join(", ")}` : "",
      languageNames.length > 0 ? `in ${languageNames.join(", ")}` : "",
      args.exclude_past_buyers === false ? "" : "not people who already bought",
      typeof args.age_min === "number" || typeof args.age_max === "number"
        ? `ages ${String(args.age_min ?? 13)}–${String(args.age_max ?? "100+")}`
        : "",
      args.gender
        ? AD_GENDER_WORDS[String(args.gender)] ?? adLabel(args.gender)
        : "",
      interests.length > 0 ? interests.join(", ") : "",
    ].filter(Boolean).join(" · ");
    const pageWord = AD_PAGE_TYPE_WORDS[String(args.dest_page_type ?? "")] ??
      adTitleWords(args.dest_page_type);
    const pageName = adTitleWords(
      args.dest_entity_slug ?? args.dest_brand_slug,
    );
    const destination = pageWord && pageName
      ? `${pageWord}: ${pageName}`
      : pageWord || pageName;
    return {
      ad_budget_cents: budget,
      ad_daily_budget_cents: daily,
      ...(brandCurrency ? { currency: brandCurrency } : {}),
      ad_currency_policy:
        "You pay in your brand's payout currency. The exchange rate is fixed when you save this ad.",
      ad_platforms: platforms,
      ad_provider_allocation: split(budget).join(" · ") +
        (platforms.length === 0
          ? ""
          : Object.keys(cardMinimums).length > 0
          ? " · each app gets its minimum first, then the rest evenly"
          : " · split evenly across the apps"),
      // #4238 P1: the button and the tracking tags on the link.
      ad_button: ({
        tickets: "Get tickets",
        book: "Book now",
        signup: "Sign up",
        learn: "Learn more",
      } as Record<string, string>)[String(args.call_to_action ?? "")] ??
        "Picked for the page (Get tickets for events)",
      ad_tracking:
        `utm_source per app · utm_medium=paid_social · utm_campaign=${
          String(args.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "").slice(0, 60) || "mingla-ad"
        }`,
      ad_destination: destination || "Public Mingla page",
      ...(adDates ? { ad_dates: adDates } : {}),
      ad_audience: audience || "Choose who should see this ad",
      ...(audienceNames.length > 0
        ? { ad_audiences: audienceNames.join(" · ") }
        : {}),
      // #4238: plain days in the page's own time zone, never a raw timestamp.
      ad_schedule: adScheduleWords(
        args.starts_at,
        cardEndsAt,
        promotedPage?.timezone,
      ),
      ad_copy: typeof args.primary_text === "string"
        ? args.primary_text
        : String(args.name ?? ""),
      ad_creative: "Add one ready video from your brand before you confirm",
      ad_media_rights: `${
        AD_RIGHTS_WORDS[String(args.rights_basis ?? "")] ??
          "Say who owns the video"
      } · OK to use in paid ads · used only for this ad`,
      ad_ai_disclosure: args.ai_generated === true
        ? "Made with AI"
        : "Not made with AI",
      ad_measurement:
        "We count results from the page you promote, and only share them with apps when buyers agree",
      ad_fee:
        "15% is charged only when Ads credit is added; this ad adds no second Mingla fee",
      ad_credit:
        "Confirming saves your ad only. Nothing is set up on any app and no credit is spent",
      ad_review:
        "You'll type LAUNCH separately before any money is set aside or your ad goes to the apps",
    };
  }
  if (toolName === "approve_ad_plan") {
    if (
      !isUuid(args.brand_id) || !isUuid(args.plan_id) ||
      !isUuid(args.plan_version_id) ||
      !/^[0-9a-f]{64}$/.test(String(args.plan_hash ?? ""))
    ) return null;
    const aggregate = await invokeFn(client, "ad-plan", {
      action: "get",
      plan_id: args.plan_id,
    }) as AriAdPlanAggregate;
    if (
      aggregate.plan.brand_id !== args.brand_id ||
      aggregate.version.id !== args.plan_version_id ||
      aggregate.version.plan_hash !== args.plan_hash
    ) {
      throw new ToolError(
        "INVALID_ARGS",
        "This ad changed since you approved it. Check the latest version and approve it again.",
      );
    }
    const delivery = aggregate.version.canonical_plan.delivery_budgets as
      | Record<string, Record<string, unknown>>
      | undefined;
    const platforms = aggregate.provider_allocations.map((allocation) =>
      String(allocation.platform)
    );
    const daily = platforms.reduce(
      (sum, platform) =>
        sum + Number(delivery?.[platform]?.host_amount_cents ?? 0),
      0,
    );
    const canonical = aggregate.version.canonical_plan;
    const destination = canonical.destination as
      | Record<string, unknown>
      | undefined;
    const audience = canonical.audience_intent as
      | Record<string, unknown>
      | undefined;
    const schedule = canonical.schedule as Record<string, unknown> | undefined;
    const measurement = canonical.measurement as
      | Record<string, unknown>
      | undefined;
    const mediaRights = canonical.media_rights as
      | Record<string, unknown>
      | undefined;
    const copy = canonical.copy as Record<string, unknown> | undefined;
    const countries = Array.isArray(audience?.countries)
      ? audience.countries.map((value) => adCountryName(String(value))).join(
        ", ",
      )
      : "your countries";
    const cities = Array.isArray(audience?.cities)
      ? audience.cities.map((value) =>
        value && typeof value === "object"
          ? String(
            (value as Record<string, unknown>).name ??
              (value as Record<string, unknown>).city ?? "",
          )
          : String(value)
      ).filter(Boolean)
      : [];
    const interests = Array.isArray(audience?.interests)
      ? audience.interests.map((value) =>
        value && typeof value === "object"
          ? String((value as Record<string, unknown>).name ?? "")
          : String(value)
      ).filter(Boolean)
      : [];
    const audienceSummary = [
      countries,
      cities.length > 0 ? cities.join(", ") : "",
      typeof audience?.radiusKm === "number"
        ? `${audience.radiusKm} km radius`
        : "",
      typeof audience?.ageMin === "number" ||
        typeof audience?.ageMax === "number"
        ? `ages ${String(audience?.ageMin ?? 13)}–${
          String(audience?.ageMax ?? "100+")
        }`
        : "",
      audience?.gender
        ? AD_GENDER_WORDS[String(audience.gender)] ?? adLabel(audience.gender)
        : "",
      interests.length > 0 ? interests.join(", ") : "",
    ].filter(Boolean).join(" · ");
    const targeting = aggregate.targeting_snapshots.map((row) =>
      `${adPlatformName(row.platform)} ${
        AD_VERDICT_WORDS[String(row.verdict ?? "check_required")] ??
          adLabel(row.verdict)
      }`
    ).join(" · ");
    const providerAllocation = aggregate.provider_allocations.map((row) => {
      const platform = adPlatformName(row.platform ?? "app");
      const hostCurrency = String(
        row.host_currency ?? aggregate.version.host_currency,
      ).toUpperCase();
      const providerCurrency = String(
        row.provider_currency ?? hostCurrency,
      ).toUpperCase();
      const hostAmount = formatAdMoney(row.host_budget_cents, hostCurrency);
      const providerAmount = formatAdMoney(
        row.provider_budget_cents,
        providerCurrency,
      );
      return hostCurrency === providerCurrency && hostAmount === providerAmount
        ? `${platform}: ${hostAmount}`
        : `${platform}: ${hostAmount} → ${providerAmount}`;
    }).join(" · ");
    const resultHierarchy = Array.isArray(measurement?.result_hierarchy)
      ? [...new Set(measurement.result_hierarchy.map(adResultWords))].join(
        ", then ",
      )
      : "results Mingla can see";
    // #4238: the frozen audience selection, by plain name.
    const selection = canonical.audience_selection as
      | Record<string, unknown>
      | undefined;
    const chosenKeys = Array.isArray(selection?.include_keys)
      ? selection.include_keys.map(String)
      : [];
    let audienceNames: string | null = null;
    if (chosenKeys.length > 0) {
      const { data: rows, error: rowsError } = await client.rpc(
        "host_ad_audiences",
        { p_brand_id: args.brand_id },
      );
      const known = rowsError ? [] : (rows ?? []) as Record<string, unknown>[];
      audienceNames = chosenKeys.map((key) => {
        const row = known.find((item) => item.audience_key === key);
        return row
          ? ariAudienceName(row)
          : "An audience that is no longer available";
      }).join(" · ");
    }
    return {
      ad_budget_cents: aggregate.version.host_budget_cents,
      ad_daily_budget_cents: daily,
      currency: aggregate.version.host_currency,
      ad_platforms: platforms,
      ad_destination: String(
        destination?.title ?? adLabel(destination?.page_type) ??
          "Public Mingla page",
      ) || "Public Mingla page",
      // #4238: the saved page covers every date until its last bookable day.
      ...(adSeriesDatesWords(destination)
        ? { ad_dates: adSeriesDatesWords(destination) as string }
        : {}),
      // #4238: the first measured result names what we count ("RSVPs" for
      // an RSVP page, "bookings" for reservations), not the page's broad
      // result kind ("signups").
      ad_result: adResultWords(
        (Array.isArray(measurement?.result_hierarchy)
          ? measurement.result_hierarchy[0]
          : undefined) ??
          destination?.result_kind ??
          measurement?.primary_result ?? "results",
      ),
      ad_currency_policy:
        "You pay in your brand's payout currency. The exchange rate for each app is fixed for this ad.",
      ad_provider_allocation: providerAllocation ||
        "Budget split not available yet",
      ad_audience: audienceSummary,
      ...(audienceNames ? { ad_audiences: audienceNames } : {}),
      ad_targeting: targeting || "Not checked yet",
      // #4238: plain days in the page's own time zone, never a raw timestamp.
      ad_schedule: adScheduleWords(
        schedule?.starts_at,
        schedule?.ends_at,
        destination?.timezone,
      ),
      ad_creative: "Your brand video is ready for this ad",
      ad_copy: String(copy?.primary ?? "No ad text yet"),
      ad_media_rights: `${
        AD_RIGHTS_WORDS[String(mediaRights?.rights_basis ?? "")] ??
          "Rights not confirmed"
      } · OK to use in paid ads · used only for this ad`,
      ad_ai_disclosure: mediaRights?.ai_generated === true
        ? "Made with AI"
        : "Not made with AI",
      ad_measurement: `We count ${resultHierarchy}`,
      ad_measurement_scope:
        "Mingla counts results itself · ad apps only get sales data when buyers agree",
      ad_fee:
        "15% applies only when Ads credit is added; this LAUNCH adds no second Mingla fee",
      ad_credit:
        "Your total budget is set aside only after you type LAUNCH. Money your ad doesn't spend comes back once each app confirms its final spend",
      ad_review: aggregate.plan.state === "staff_review_required"
        ? "Mingla checks this ad before it starts"
        : "Each app checks new ads first, so it may take a little while to start",
      ad_binding: "This approval is tied to the exact ad above",
    };
  }
  if (toolName === "cancel_trip_booking") {
    if (!isUuid(args.brand_id) || !isUuid(args.booking_id)) return null;
    await assertOrderBelongsToBrand(
      client,
      args.booking_id as string,
      args.brand_id as string,
    );
    const preview = await invokeFn<{
      refundTotalCents?: number;
      currency?: string;
    }>(client, "cancel-trip-booking", {
      mode: "preview",
      orderId: args.booking_id,
    });
    const refundTotalCents = preview?.refundTotalCents;
    if (
      typeof refundTotalCents !== "number" ||
      !Number.isInteger(refundTotalCents) ||
      refundTotalCents < 0
    ) {
      throw new ToolError(
        "REFUND_PREVIEW_UNPRICED",
        "The cancellation preview did not return an exact refund amount, so nothing was proposed. Try again in a moment.",
      );
    }
    return {
      refund_total_cents: refundTotalCents,
      currency: typeof preview?.currency === "string" ? preview.currency : null,
    };
  }
  if (toolName === "refund_order") {
    if (!isUuid(args.brand_id) || !isUuid(args.order_id)) return null;
    const preview = await loadOrderRefundableLines(
      client,
      args.order_id as string,
      args.brand_id as string,
    );
    let total = 0;
    let lineCount = 0;
    if (Array.isArray(args.lines) && args.lines.length > 0) {
      const availableById = new Map(
        preview.lines.map((line) => [line.order_line_item_id, line]),
      );
      for (const raw of args.lines as Array<Record<string, unknown>>) {
        const lineId = String(raw.order_line_item_id ?? "");
        const quantity = Number(raw.quantity ?? 0);
        const available = availableById.get(lineId);
        if (!available || !Number.isInteger(quantity) || quantity < 1) continue;
        const unit = available.amount_cents / available.quantity;
        total += Math.round(quantity * unit);
        lineCount += 1;
      }
    } else if (args.lines === undefined) {
      total = preview.lines.reduce((sum, line) => sum + line.amount_cents, 0);
      lineCount = preview.lines.length;
    }
    return {
      refundable_total_cents: total,
      line_count: lineCount,
      currency: preview.currency,
      zero_priced_remaining: preview.zero_priced_remaining,
      payment_method: preview.payment_method,
    };
  }
  if (toolName === "cancel_order") {
    if (!isUuid(args.brand_id) || !isUuid(args.order_id)) return null;
    const preview = await loadOrderRefundableLines(
      client,
      args.order_id as string,
      args.brand_id as string,
    );
    return {
      payment_method: preview.payment_method,
      currency: preview.currency,
    };
  }
  if (toolName === "charge_installment_now") {
    return {
      installment_id: typeof args.installment_id === "string"
        ? args.installment_id
        : null,
    };
  }
  return null;
}

const draftGigScript = writeTool(
  "draft_gig_script",
  "Draft a Creator Gig script from server-provided format and listing facts. Never invent price or claims; always include #ad or paid partnership.",
  {
    brand_id: UUID,
    format_key: STR,
    length_min: { type: "integer", minimum: 1, maximum: 90 },
    length_max: { type: "integer", minimum: 1, maximum: 90 },
    display_price: STR,
    listing_facts: { type: "array", items: STR, minItems: 1, maxItems: 20 },
    sections: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      items: {
        type: "object",
        additionalProperties: false,
        properties: { on_screen: STR, voiceover: STR, shot_notes: STR },
        required: ["on_screen", "voiceover", "shot_notes"],
      },
    },
    disclosure: { type: "string", enum: ["#ad", "paid partnership"] },
    estimated_seconds: { type: "integer", minimum: 1, maximum: 90 },
  },
  [
    "brand_id",
    "format_key",
    "length_min",
    "length_max",
    "display_price",
    "listing_facts",
    "sections",
    "disclosure",
    "estimated_seconds",
  ],
  async (args, client, userId) => {
    await assertAgentReadBrand(client, args.brand_id as string, userId);
    const checked = validateGigScript({
      script: {
        sections: args.sections as Array<
          { on_screen: string; voiceover: string; shot_notes: string }
        >,
        disclosure: args.disclosure as string,
        estimated_seconds: args.estimated_seconds as number,
      },
      lengthMin: args.length_min as number,
      lengthMax: args.length_max as number,
      displayPrice: args.display_price as string,
      listingFacts: args.listing_facts as string[],
    });
    if (!checked.ok) {
      throw new ToolError(
        "INVALID_ARGS",
        `Script failed guardrails: ${checked.reasons.join(", ")}`,
      );
    }
    return { format_key: args.format_key, body: checked.script };
  },
);

export const DOMAIN_TOOLS: AgentToolDefinition[] = [
  publishEvent,
  unpublishEvent,
  cancelEvent,
  endEventSales,
  duplicateEvent,
  patchEventWhen,
  setEventCover,
  setEventGuestPrivacy,
  discardEventDraft,
  upsertTicketTier,
  setPricingSwitches,
  setBrandPricingDefaults,
  publishExperience,
  getExperience,
  updateExperience,
  manageExperienceStops,
  unpublishExperience,
  deleteExperience,
  createTrip,
  updateTrip,
  manageTripDays,
  manageTripInclusions,
  manageTripTiers,
  manageTripTravelerIntake,
  publishTrip,
  deleteTrip,
  getTripOrderMoney,
  createRsvp,
  updateRsvp,
  publishRsvp,
  updateRsvpContributionSettings,
  setRsvpGuestStatus,
  refundRsvpContribution,
  quoteStay,
  createStayReservation,
  transitionStay,
  createVenueReservation,
  transitionVenueReservation,
  manageStayInventory,
  publishStay,
  manageStayPolicyPriceMedia,
  createVenueListing,
  submitVenueClaim,
  markClaimFeedbackFixed,
  listVenueListings,
  getVenueListingStatus,
  listVenueClaimFeedback,
  venueOpsAction,
  sendVenueSms,
  manageVenueAvailability,
  manageVenueMenu,
  manageVenueWaitlist,
  draftCampaign,
  listDiscounts,
  createDiscount,
  pauseDiscount,
  resumeDiscount,
  endDiscount,
  listReferralOffers,
  createReferralOffer,
  invitePromoters,
  updateCampaignDraft,
  deleteCampaignDraft,
  scheduleCampaign,
  sendCampaignNow,
  cancelCampaign,
  listAdAudiences,
  proposeAdPlan,
  approveAdPlan,
  pauseAdCampaign,
  endAdCampaign,
  getAdCampaignReport,
  getAdBudgetGuidance,
  applyAdSuggestion,
  runGrowthTool,
  getGrowthToolReport,
  getPayoutStatus,
  getPartnerStatus,
  disconnectPartner,
  getTaxStatus,
  getBrandBalancesReports,
  listPartnerBrandLinks,
  listPartnerSplits,
  refundOrder,
  cancelOrder,
  cancelTripBooking,
  retryInstallment,
  chargeInstallmentNow,
  sendInstallmentReminder,
  getOrderRefundPreview,
  listTripInstallments,
  getBrandAnalytics,
  getListingConversion,
  getReservationMetrics,
  getEventSettings,
  getEventOrderReconciliation,
  inviteBrandMember,
  inviteScanner,
  revokeBrandMember,
  revokeBrandInvitation,
  listBrandTeam,
  revokeScannerInvitation,
  manageBrandPeople,
  manageEventGroupChat,
  manageEventDoorSale,
  listEventOrders,
  manageEventWaitlist,
  manageEventScanners,
  manageMarketingAudiences,
  manageMarketingTemplates,
  getCampaignReport,
  getCampaignDraft,
  editProfileAvatar,
  manageAriHistory,
  manageBusinessNotifications,
  manageSupportInbox,
  manageVenueGallery,
  listGuestRoster,
  exportBrandPeople,
  updateAriPrefs,
  updateNotificationPrefs,
  createSupportTicket,
  requestAccountDeletion,
  getOperatorSnapshot,
  draftGigScript,
];

export const DOMAIN_READ_ONLY = new Set<string>([
  "list_discounts",
  "list_referral_offers",
  "quote_stay",
  "get_payout_status",
  "get_partner_status",
  "get_tax_status",
  "get_brand_balances_reports",
  "list_partner_brand_links",
  "list_partner_splits",
  "get_brand_analytics",
  // #1984 — listing conversion + reservation metrics reads (no confirm).
  "get_listing_conversion",
  "get_reservation_metrics",
  "list_guest_roster",
  "list_brand_team",
  "list_event_orders",
  "get_campaign_report",
  "get_campaign_draft",
  "get_ad_campaign_report",
  // #4238 W5 — the Host builder's budget guidance (inline read).
  "get_ad_budget_guidance",
  // #4238 — the brand's own audience names and sizes (inline read).
  "list_ad_audiences",
  // #1980 — Growth Tool report read (growth-tools-report app lane).
  "get_growth_tool_report",
  "get_operator_snapshot",
  "get_event_settings",
  "get_event_order_reconciliation",
  // issue #3281 bundle 3 — the editable experience graph (read before edits).
  "get_experience",
  "draft_gig_script",
  // issue #1978 — venue discovery reads run inline; they never mutate.
  "list_venue_listings",
  "get_venue_listing_status",
  "list_venue_claim_feedback",
  // issue #1971 — the trip order/money snapshot is a fail-closed aggregate
  // read. finance_manager+ is enforced in SQL; it writes nothing.
  "get_trip_order_money",
  // #1981 — PII-free money discovery reads before refund/cancel/charge.
  "get_order_refund_preview",
  "list_trip_installments",
]);

export const MONEY_CONFIRM_TOOLS = new Set<string>([
  "cancel_event",
  "discard_event_draft",
  "refund_rsvp_contribution",
  "send_campaign_now",
  "delete_campaign_draft",
  // Issue #3697 v1.4 — approval places the wallet hold and may launch after
  // review; end requests provider-final settlement and never refunds inline.
  "approve_ad_plan",
  "end_ad_campaign",
  // #4238 W5 — one tap on the proposal card moves a live ad's budget (±20%,
  // server-recomputed) or accepts the last-tickets ad. Confirmed, never inline.
  "apply_ad_suggestion",
  "disconnect_partner",
  "refund_order",
  "cancel_order",
  "cancel_trip_booking",
  "charge_installment_now",
  "export_brand_people",
  "request_account_deletion",
  // #1975 — money-affecting Stay operations. create/transition hold priced
  // inventory or move cancellation/refund obligations; policy/price/fees are
  // versioned money changes. Confirmed (not read-only), never inline.
  "create_stay_reservation",
  "transition_stay",
  "manage_stay_policy_price_media",
  // issue #1971 — deposit and instalment metadata changes what a traveller is
  // charged and when. Confirmed, never inline.
  "manage_trip_tiers",
  // #1972 reopen — recording a door sale is money; list stays read-only above.
  "manage_event_door_sale",
]);

/**
 * #4238 W5 (U-3): the apps a sales or sign-ups plan runs on page visits
 * instead (the Host must agree to each, as in the builder).
 */
export function ariVisitsFallbackApps(
  optimizeFor: unknown,
  platforms: readonly string[],
  optimizationByPlatform: Record<string, string>,
): string[] {
  if (optimizeFor !== "sales" && optimizeFor !== "signups") return [];
  return platforms.filter((p) => optimizationByPlatform[p] === "visits");
}

/**
 * #4238 item 3: the goal Ari asks for on one app — sales or sign-ups only
 * where that app has the path and its setup readiness says ready; anything
 * else runs page visits (the server re-checks every cell).
 */
function ariConversionGoal(
  optimizeFor: unknown,
  platform: string,
  connection:
    | { sales?: { ready?: boolean }; signups?: { ready?: boolean } }
    | undefined,
): "visits" | "sales" | "signups" {
  if (
    optimizeFor === "sales" && connection?.sales?.ready === true &&
    (HOST_SALES_GOAL_PLATFORMS as readonly string[]).includes(platform)
  ) return "sales";
  if (
    optimizeFor === "signups" && connection?.signups?.ready === true &&
    (HOST_SIGNUPS_GOAL_PLATFORMS as readonly string[]).includes(platform)
  ) return "signups";
  return "visits";
}
