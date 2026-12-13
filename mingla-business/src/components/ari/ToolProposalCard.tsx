/**
 * ORCH-0821 — ToolProposalCard
 *
 * The critical UX moment. Renders a proposed write (create_brand / update_brand /
 * delete_brand / create_event / update_event) as a confirmation card with
 * Cancel / Edit / Confirm actions.
 *
 * Edit mode expands in place (no modal) — ToolEditForm.
 *
 * ORCH-1103 — brand CRUD + in-chat media:
 *   - Cover band (Surface 1, 5 states) on create_brand / update_brand.
 *   - Q7 create-row-first/attach-second device+video upload at create.
 *   - Delete-variant card (Surface 2): live cascade preview + type-to-confirm +
 *     future-events refusal. Delete uses semantic.error (destructive), the one
 *     intentional departure from "all primary actions = userBubble".
 */

// #4389 A3 — create_brand shows where funds are collected.
import { ARI_SETUP_COPY, payoutCountryLabel } from "./ariSetupCopy";
import React, { Suspense, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { AlertTriangle, Pencil, Play, Plus, X } from "lucide-react-native";

import {
  ariThread,
  type as typeTokens,
  color,
  materials,
  radius,
  scrim,
  space,
} from "../../constants/designSystem";
import { isToolProposalEditable, ToolEditForm } from "./ToolEditForm";
// #4599 one card — the live confirm card wears the canonical Ari card:
// card surface, hairline, radius 16, the shared header, no glass and no tint.
import { AriCardFrame } from "./AriCardFrame";
import { AriCardHeader } from "./renditions/AriCardHeader";
import { ariCardTokens, useAriTheme } from "./ariTheme";
import { CoverPickerSheet } from "../ui/LazyCoverPickerSheet";
import type { CoverPatch } from "../ui/CoverPicker";
import { adCreativeCoverTarget, type CoverTarget } from "../ui/coverTarget";
import { useBrandCascadePreview } from "../../hooks/useBrands";
import { useAdVideoFitSummary } from "../../hooks/useAdVideoFitSummary";
import { randomId } from "../../utils/randomId";
// #4238: the Host ad money format and app names load on intent from the Host
// Ads chunk; importing them here would hoist them into the boot chunk.
import {
  HOST_AD_CARD_WORDS_PENDING,
  useHostAdCardWords,
  type HostAdCardWords,
} from "../../hooks/useHostAdCardWords";
import {
  ariAdOwnerKey,
  isValidAdCreativeOwnerKey,
} from "../../services/eventCoverVideoEdgeContract";
import type { ConfirmOutcome } from "./toolProposalTypes";
import {
  discountProposalFields,
  formatEventProposalWhen,
} from "./eventProposalDisplay";
import { websiteSetupProposalCopy } from "./websiteSetupProposalCopy";
import {
  ownerSafeProposalFields,
  stopAddressProposalFields,
  readServerPresentation,
  SITE_PAGE_PLAN_COPY,
  toolProposalOwnerCopy,
} from "./toolProposalCopy";
import { BRAND_DELETE_SHARED_COPY } from "../brand/brandDeleteSharedCopy";
import { SitePagePlanSheet } from "./LazySitePagePlanSheet";
import { AriBatchProposalCard } from "./AriBatchProposalCard";
import type { AriBatchPresentation } from "../../services/agentChatService";

/**
 * #4599: "private" → "Guest list only", the words the event screens use
 * (event/visibilityChoices.ts VISIBILITY_OPTIONS). Copied, not imported: a
 * module shared with the event step chunks is hoisted into the eager boot
 * chunk. issue_4599_live_confirm_card pins these equal to that file.
 */
export const ARI_VISIBILITY_WORDS: Readonly<Record<string, string>> = {
  public: "Anyone can find it",
  unlisted: "Only people with the link",
  private: "Guest list only",
};

export function visibilityLabel(value: string): string {
  return ARI_VISIBILITY_WORDS[value] ?? value;
}

// Premium proposal-card metrics — tighter than the default kit values.
// #4238 W6b — the Host ad lines (goal, visits-for-now apps, media count;
// the apply_ad_suggestion money) load lazily with the Host Ads words.
const AriAdCardExtras = React.lazy(async () => ({
  default: (await import("../../screens/hostAds/HostAdScreens")).AriAdCardExtras,
}));
const AD_EXTRAS_TOOLS = new Set(["propose_ad_plan", "apply_ad_suggestion"]);

/** #4238 W6b — Ari's refusal codes in the Host's words (lazy, same chunk). */
async function plainAdRefusal(message: string): Promise<string> {
  if (!/ad_suggestion_|host_ad_live_edit_once_a_day|ari_creative_ai_generated|ari_copy_unverified_name:/.test(message)) {
    return message;
  }
  try {
    const { hostAdAriRefusalIn } = await import("../../screens/hostAds/HostAdScreens");
    return hostAdAriRefusalIn(message) ?? message;
  } catch {
    return message;
  }
}

/** #4599 A1.1 — web desktop rows never stretch a button past 280 px. */
const PRIMARY_MAX_WIDTH_WEB = 280;
const FIELD_LABEL_FONT = 11;
const FIELD_VALUE_FONT = 13;
/** #4599 one card — footer buttons are 36 high inside a 44 px target. */
const BUTTON_HEIGHT = ariCardTokens.buttonHeight;
const BUTTON_HIT_SLOP = ariCardTokens.buttonHitSlop;
const BUTTON_FONT = 13;

const EMPTY_COVER_PATCH: CoverPatch = {
  coverMediaUrl: null,
  coverMediaPosterUrl: null,
  coverMediaType: null,
  coverMediaProvider: null,
  coverMediaSourceUrl: null,
  coverMediaCredit: null,
  coverMediaCreditUrl: null,
  coverMediaAlt: null,
};

export interface ToolProposalCardProps {
  toolName: string;
  args: Record<string, unknown>;
  isExecuting: boolean;
  /**
   * ORCH-1103 — returns the commit outcome so the create-time cover flow can
   * read back the newly-created brandId and re-target the picker (Q7
   * create-row-first / attach-second). Resolves `{ ok, brandId? }`.
   */
  onConfirm: (
    editedArgs?: Record<string, unknown>,
    keepPending?: boolean,
    batchIndexes?: number[],
  ) => Promise<ConfirmOutcome>;
  onCancel: () => void;
  /**
   * Brand-name lookup for delete/update target display + type-to-confirm
   * matching + disambiguation. Keyed by brand id. Sourced from the
   * prompt-known brand list (AriChatScreen passes it down).
   */
  brandNamesById?: Record<string, string>;
  /** The signed-in account id — needed to construct the brand CoverTarget. */
  accountId?: string | null;
  /**
   * #3040 B-C14 — the persisted proposal id (`pending_action_id`). The ad
   * video's lane owner key is `ari:<proposalId>`, so reopening the card (or
   * remounting it) re-attaches to the SAME in-flight video; a random per-mount
   * key used to orphan it.
   */
  proposalId?: string | null;
  /** #4637 — server-built, owner-safe rows for one protected batch. */
  batch?: AriBatchPresentation;
  /**
   * ORCH-1103 Q7 — called after the create-for-cover commit + cover attach
   * resolves, so the host clears the now-executed pending action and the
   * brand receipt renders in its place.
   *
   * ORCH-1103 REWORK 3 — the cover is attached AFTER the create commit (the
   * picker persists to brands.cover_media_url), so the executed tool_result row
   * written at create-time has a NULL cover. The card passes the final attached
   * cover up here so the host can overlay it onto the receipt — otherwise the
   * receipt shows only the slug (defect #3). `cover` is omitted/null when the
   * user finished without choosing a cover (coverless receipt, no error).
   */
  onAttachDone?: (cover?: { url: string | null; type: string | null }) => void;
}

interface Field {
  label: string;
  value: string;
}

function humanizeToolName(toolName: string): string {
  switch (toolName) {
    case "create_brand":
      return "Create brand";
    case "update_brand":
      return "Update brand";
    case "delete_brand":
      return "Delete brand";
    case "manage_brand_hours":
      return "Update venue hours";
    case "manage_brand_discovery_currency":
      return "Update discovery currency";
    case "create_event":
      return "Create event";
    case "update_event":
      return "Update event";
    case "cancel_event":
      return "Cancel event";
    case "discard_event_draft":
      return "Discard draft";
    case "send_campaign_now":
      return "Send campaign";
    case "create_discount":
      return "Create discount";
    case "pause_discount":
      return "Pause discount";
    case "resume_discount":
      return "Resume discount";
    case "end_discount":
      return "End discount";
    case "list_discounts":
      return "List discounts";
    case "list_referral_offers":
      return "List referral offers";
    case "create_referral_offer":
      return "Create referral offer";
    case "invite_promoters":
      return "Invite promoters";
    case "propose_ad_plan":
      return "Propose ad plan";
    case "approve_ad_plan":
      return "Launch Host ad";
    case "pause_ad_campaign":
      return "Pause Host ad";
    case "end_ad_campaign":
      return "End Host ad";
    case "get_ad_campaign_report":
      return "Ad campaign report";
    case "refund_order":
      return "Refund order";
    case "cancel_order":
      return "Cancel free order";
    case "cancel_trip_booking":
      return "Cancel trip booking";
    case "charge_installment_now":
      return "Charge installment now";
    case "retry_installment":
      return "Retry installment";
    case "send_installment_reminder":
      return "Send installment reminder";
    case "get_order_refund_preview":
      return "Preview refundable lines";
    case "list_trip_installments":
      return "List trip installments";
    case "request_account_deletion":
      return "Delete account";
    case "invite_brand_member":
      return "Invite team member";
    case "invite_scanner":
      return "Invite scanner";
    case "revoke_brand_member":
      return "Revoke team member";
    case "revoke_brand_invitation":
      return "Revoke team invitation";
    case "revoke_scanner_invitation":
      return "Revoke scanner invitation";
    case "manage_brand_people":
      return "Add Brand Person";
    case "propose_site_content_update":
      return "Confirm Website draft";
    case "propose_site_settings_update":
      return "Confirm Website settings draft";
    case "attach_approved_site_media":
      return "Confirm Website image";
    case "create_site_preview":
      return "Create private preview";
    case "publish_site":
      return "Publish Website";
    case "rollback_site":
      return "Publish earlier Website version";
    case "update_brand_context":
    case "save_site_plan_answers":
    case "save_site_plan_design":
    case "create_site_draft":
      return websiteSetupProposalCopy(toolName, {})?.verb ?? "Website setup";
    default:
      // #3355 P1 (D-5): owner words for every write, never the tool name.
      return toolProposalOwnerCopy(toolName).verb;
  }
}

/** Destructive / money tools that reuse the brand type-to-confirm gate. */
export const MONEY_CONFIRM_TOOLS: Record<string, string> = {
  cancel_event: "CANCEL",
  discard_event_draft: "DISCARD",
  refund_rsvp_contribution: "REFUND",
  send_campaign_now: "SEND",
  approve_ad_plan: "LAUNCH",
  end_ad_campaign: "END",
  disconnect_partner: "DISCONNECT",
  refund_order: "REFUND",
  cancel_order: "CANCEL",
  cancel_trip_booking: "CANCEL",
  // #1981 — backend MONEY_CONFIRM_TOOLS already requires CHARGE; client must
  // send confirm_phrase or charge_installment_now never confirms.
  charge_installment_now: "CHARGE",
  export_brand_people: "EXPORT",
  request_account_deletion: "DELETE",
};

const COVER_OFFERING_TOOLS = new Set([
  "create_event",
  "update_event",
  "set_event_cover",
  "create_experience",
  "update_experience",
  "create_trip",
  "update_trip",
]);

function primaryIdentity(
  toolName: string,
  args: Record<string, unknown>,
  brandNamesById: Record<string, string>,
): string {
  // #2830 — Website setup saves title the card with what is being saved.
  const websiteSetup = websiteSetupProposalCopy(toolName, args);
  if (websiteSetup) return websiteSetup.title;
  if (toolName === "create_brand") return (args.name as string) || "New brand";
  if (toolName === "create_event") return (args.title as string) || "New event";
  if (toolName === "update_event") return "Event update";
  if (toolName === "update_brand" || toolName === "delete_brand") {
    const id = typeof args.brand_id === "string" ? args.brand_id : "";
    return (
      brandNamesById[id] ??
      (toolName === "update_brand" ? "Brand update" : "This brand")
    );
  }
  // #4238: Host ad cards read as plain titles, never the raw tool name.
  if (toolName === "approve_ad_plan") return "Start this ad";
  if (toolName === "pause_ad_campaign") return "Pause this ad";
  if (toolName === "end_ad_campaign") return "End this ad";
  if (toolName === "get_ad_campaign_report") return "How this ad is doing";
  if (typeof args.title === "string" && args.title) return args.title;
  if (typeof args.name === "string" && args.name) return args.name;
  if (typeof args.subject === "string" && args.subject) return args.subject;
  // #3355 P1 (D-5): the server's title, then the owner words for the tool.
  return (
    readServerPresentation(args)?.title ?? toolProposalOwnerCopy(toolName).title
  );
}

function coverTypeLabel(type: unknown): string | null {
  if (type === "video") return "Video";
  if (type === "gif") return "GIF";
  if (type === "image") return "Image";
  return null;
}

// #4238: one money format everywhere on this card ("NGN 1,500,000.00"),
// the same formatter the server uses for Ari's "Budget per app" lines. Until
// it loads (useHostAdCardWords) the field shows a placeholder in its place.
function formatMoneyCents(
  cents: unknown,
  currency: unknown,
  words: HostAdCardWords | null,
): string | null {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return null;
  if (!words) return HOST_AD_CARD_WORDS_PENDING;
  return words.formatMoney(cents, currency);
}

/** Tools whose card shows Host ad money or ad apps (needs useHostAdCardWords). */
const HOST_AD_WORDS_TOOLS = new Set([
  "propose_ad_plan",
  "approve_ad_plan",
  "refund_order",
  "cancel_trip_booking",
]);

function formatAdMoneyCents(
  cents: unknown,
  currency: unknown,
  words: HostAdCardWords | null,
): string | null {
  const formatted = formatMoneyCents(cents, currency, words);
  if (!formatted || !words) return formatted;
  return typeof currency === "string" && /^[a-z]{3}$/i.test(currency.trim())
    ? formatted
    : `${formatted} · in your brand's payout currency`;
}

function fieldsFor(
  toolName: string,
  args: Record<string, unknown>,
  brandNamesById: Record<string, string> = {},
  words: HostAdCardWords | null = null,
): Field[] {
  const out: Field[] = [];
  const context =
    args.__proposal_context !== null &&
    typeof args.__proposal_context === "object"
      ? (args.__proposal_context as Record<string, unknown>)
      : {};

  // #2830 — never fall through to the raw-argument listing below: it showed
  // plan revisions and a context hash instead of the value being saved.
  const websiteSetup = websiteSetupProposalCopy(toolName, args);
  if (websiteSetup) return websiteSetup.fields;

  // #3355 P7 — an Ari flow proposal whose rows the server wrote in plain
  // words (the event flow's create / details / tickets / publish cards):
  // show exactly those, never the raw arguments (coordinates, "public").
  if (context.flow_rows_only === true) {
    const server = readServerPresentation(args);
    if (server && server.fields.length > 0) return server.fields;
  }

  if (toolName === "create_discount") {
    // #3355 rework 3 (R3-5): Starts / Ends in the brand's time zone.
    out.push(...discountProposalFields(args));
  }
  if (toolName === "pause_discount") {
    // #3355 P1 (D-5): the discount's name, never its id.
    if (typeof context.discount_name === "string")
      out.push({ label: "Discount", value: context.discount_name });
    out.push({
      label: "Effect",
      value: "Stops new uses; existing orders keep their price",
    });
  }
  if (toolName === "resume_discount") {
    if (typeof context.discount_name === "string")
      out.push({ label: "Discount", value: context.discount_name });
    out.push({ label: "Effect", value: "Buyers can use it again" });
  }
  if (toolName === "end_discount") {
    if (typeof context.discount_name === "string")
      out.push({ label: "Discount", value: context.discount_name });
    out.push({
      label: "Effect",
      value: "Stops it for good; existing orders keep their price",
    });
  }
  if (toolName === "create_referral_offer") {
    if (typeof args.name === "string")
      out.push({ label: "Offer", value: args.name });
    if (typeof args.audience === "string")
      out.push({ label: "Who earns", value: args.audience.replace(/_/g, " ") });
    if (typeof args.reward_kind === "string")
      out.push({ label: "Reward", value: args.reward_kind });
    if (typeof args.share_bps === "number")
      out.push({ label: "Cash share", value: `${args.share_bps / 100}%` });
    if (typeof args.scope_kind === "string")
      out.push({ label: "Scope", value: args.scope_kind });
  }
  if (toolName === "invite_promoters") {
    const members = Array.isArray(args.members) ? args.members : [];
    out.push({
      label: "Promoters",
      value: `${members.length} email${members.length === 1 ? "" : "s"}`,
    });
    out.push({ label: "Invite", value: "Private link expires after 14 days" });
  }

  if (toolName === "propose_ad_plan" || toolName === "approve_ad_plan") {
    const budget = Number(context.ad_budget_cents ?? args.budget_cents ?? 0);
    const daily = Number(
      context.ad_daily_budget_cents ?? args.daily_budget_cents ?? 0,
    );
    const currency = context.currency;
    const platforms = Array.isArray(context.ad_platforms)
      ? context.ad_platforms
      : Array.isArray(args.platforms)
        ? args.platforms
        : typeof args.platform === "string"
          ? [args.platform]
          : [];
    if (platforms.length > 0) {
      // #4238: platforms named the way Hosts know them.
      out.push({
        label: "Apps",
        value: words
          ? platforms.map((platform) => words.platformName(String(platform))).join(", ")
          : HOST_AD_CARD_WORDS_PENDING,
      });
    }
    const budgetText = formatAdMoneyCents(budget, currency, words);
    if (budgetText) out.push({ label: "Total budget", value: budgetText });
    const dailyText = formatAdMoneyCents(daily, currency, words);
    if (dailyText) out.push({ label: "Daily total", value: dailyText });
    if (typeof context.ad_currency_policy === "string") {
      out.push({ label: "Currency", value: context.ad_currency_policy });
    }
    if (typeof context.ad_provider_allocation === "string") {
      out.push({
        label: "Budget per app",
        value: context.ad_provider_allocation,
      });
    }
    const destination =
      typeof context.ad_destination === "string"
        ? context.ad_destination
        : typeof args.dest_page_type === "string"
          ? args.dest_page_type.replace(/_/g, " ")
          : null;
    if (destination) {
      out.push({
        label: "Page",
        value: destination,
      });
    }
    // #4238: one ad covers every date of a series, until the last day people
    // can book (the server writes this sentence).
    if (typeof context.ad_dates === "string" && context.ad_dates) {
      out.push({ label: "Dates", value: context.ad_dates });
    }
    if (typeof context.ad_result === "string") {
      // The server already writes this in plain words (agentDomainTools
      // adResultWords), so the card shows it as given.
      out.push({ label: "What we count", value: context.ad_result });
    }
    if (typeof context.ad_audience === "string") {
      out.push({ label: "Audience", value: context.ad_audience });
    }
    // #4238: the brand's own audiences this ad uses, by plain name.
    if (typeof context.ad_audiences === "string" && context.ad_audiences) {
      out.push({ label: "People you know", value: context.ad_audiences });
    }
    if (typeof context.ad_targeting === "string") {
      out.push({ label: "Audience check", value: context.ad_targeting });
    }
    if (typeof context.ad_schedule === "string") {
      out.push({ label: "Schedule", value: context.ad_schedule });
    }
    if (typeof context.ad_creative === "string") {
      out.push({ label: "Video", value: context.ad_creative });
    }
    if (typeof context.ad_copy === "string") {
      out.push({ label: "Ad text", value: context.ad_copy });
    }
    // #4238: the button and the read-only tracking tags on the link.
    if (typeof context.ad_button === "string") {
      out.push({ label: "Button", value: context.ad_button });
    }
    if (typeof context.ad_tracking === "string") {
      out.push({ label: "Link tracking", value: context.ad_tracking });
    }
    if (typeof context.ad_media_rights === "string") {
      out.push({ label: "Video rights", value: context.ad_media_rights });
    }
    if (typeof context.ad_ai_disclosure === "string") {
      out.push({ label: "Made with AI?", value: context.ad_ai_disclosure });
    }
    if (typeof context.ad_measurement === "string") {
      out.push({ label: "Results", value: context.ad_measurement });
    }
    if (typeof context.ad_measurement_scope === "string") {
      out.push({
        label: "Sharing results",
        value: context.ad_measurement_scope,
      });
    }
    if (typeof context.ad_fee === "string") {
      out.push({ label: "Mingla fee", value: context.ad_fee });
    }
    if (typeof context.ad_credit === "string") {
      out.push({ label: "Your money", value: context.ad_credit });
    }
    if (typeof context.ad_review === "string") {
      out.push({ label: "Checks", value: context.ad_review });
    }
    // #4238: the plan's binding (hash) is never shown to a Host; the
    // approval still sends it to Mingla unchanged.
    return out;
  }

  if (
    toolName === "refund_order" ||
    toolName === "cancel_order" ||
    toolName === "cancel_trip_booking" ||
    toolName === "charge_installment_now"
  ) {
    if (toolName === "refund_order") {
      const total = formatMoneyCents(
        context.refundable_total_cents,
        context.currency,
        words,
      );
      if (total) out.push({ label: "Refund total", value: total });
      if (typeof context.line_count === "number") {
        out.push({ label: "Lines", value: String(context.line_count) });
      }
      if (
        typeof context.zero_priced_remaining === "number" &&
        context.zero_priced_remaining > 0
      ) {
        out.push({
          label: "Zero-priced left",
          value: String(context.zero_priced_remaining),
        });
      }
    }
    if (toolName === "cancel_trip_booking") {
      const total = formatMoneyCents(
        context.refund_total_cents,
        context.currency,
        words,
      );
      if (total) out.push({ label: "Refund total", value: total });
      else out.push({ label: "Refund total", value: "Preview pending" });
    }
    if (toolName === "cancel_order") {
      if (typeof context.payment_method === "string") {
        out.push({ label: "Payment", value: context.payment_method });
      }
    }
    // #3355 P1 (D-5): charge_installment_now no longer prints a partial id;
    // the confirm phrase and reason carry the scope.
    if (typeof args.reason === "string" && args.reason.trim()) {
      out.push({ label: "Reason", value: args.reason.trim() });
    }
    return out;
  }

  const isSiteTool = [
    "propose_site_content_update",
    "propose_site_settings_update",
    "attach_approved_site_media",
    "create_site_preview",
    "publish_site",
    "rollback_site",
  ].includes(toolName);
  if (isSiteTool) {
    const brandId = typeof args.brand_id === "string" ? args.brand_id : "";
    out.push({
      label: "Brand",
      value: brandNamesById[brandId] ?? "Selected brand",
    });
    if (typeof args.page_role === "string") {
      out.push({ label: "Page", value: args.page_role.replace(/_/g, " ") });
    }
    if (typeof args.change_summary === "string") {
      out.push({ label: "Exact change", value: args.change_summary });
    }
    out.push({
      label: "Effect",
      value: ["publish_site", "rollback_site"].includes(toolName)
        ? "Changes the verified public Website"
        : toolName === "create_site_preview"
          ? "Private preview — not live"
          : "Draft only — does not publish",
    });
    return out;
  }
  if (toolName === "manage_brand_hours" && Array.isArray(args.hours)) {
    const weekdayLabels = [
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ];
    const rows = args.hours
      .filter(
        (raw): raw is Record<string, unknown> =>
          typeof raw === "object" && raw !== null,
      )
      .slice()
      .sort((a, b) => Number(a.weekday) - Number(b.weekday));
    for (const row of rows) {
      const weekday = Number(row.weekday);
      const label = weekdayLabels[weekday] ?? `Day ${weekday}`;
      const value =
        row.is_closed === true
          ? "Closed"
          : `${String(row.open_time ?? "—")}–${String(row.close_time ?? "—")}`;
      out.push({ label, value });
    }
    return out;
  }
  if (toolName === "manage_brand_discovery_currency") {
    if (typeof args.currency_code === "string") {
      out.push({ label: "Currency", value: args.currency_code.toUpperCase() });
    }
    if (typeof args.decision === "string") {
      out.push({ label: "Decision", value: args.decision.replace(/_/g, " ") });
    }
    return out;
  }
  if (toolName === "upsert_ticket_tier") {
    out.push({
      label: "Event state",
      value: String(context.lifecycle ?? "event"),
    });
    out.push({ label: "Action", value: String(context.action ?? "update") });
    const tierName =
      typeof args.name === "string" ? args.name : context.tier_name;
    if (typeof tierName === "string")
      out.push({ label: "Tier", value: tierName });
    const currency =
      typeof context.effective_currency === "string"
        ? context.effective_currency
        : "currency pending";
    if (
      typeof context.current_price_cents === "number" ||
      typeof context.proposed_price_cents === "number"
    ) {
      out.push({
        label: "Price",
        value: `${typeof context.current_price_cents === "number" ? `${(context.current_price_cents / 100).toFixed(2)} ${currency}` : "new"} → ${typeof context.proposed_price_cents === "number" ? `${(context.proposed_price_cents / 100).toFixed(2)} ${currency}` : "Free"}`,
      });
    }
    out.push({
      label: "Capacity",
      value: `${context.current_capacity ?? "new"} → ${context.proposed_capacity ?? "Unlimited"}`,
    });
    out.push({
      label: "Payout check",
      value: context.payout_ready === true ? "Ready" : "Not needed",
    });
    out.push({
      label: "Available",
      value: String(context.available_at ?? "both"),
    });
  }
  if (
    toolName === "set_pricing_switches" ||
    toolName === "set_brand_pricing_defaults"
  ) {
    if (args.tax !== undefined)
      out.push({
        label: "Tax",
        value: `${String(context.current_tax ?? "inherit")} → ${String(args.tax)}`,
      });
    if (args.mingla_fee !== undefined)
      out.push({
        label: "Mingla fee",
        value: `${String(context.current_mingla_fee ?? "inherit")} → ${String(args.mingla_fee)}`,
      });
    if (args.service_fee !== undefined)
      out.push({
        label: "Service fee",
        value: `${String(context.current_service_fee ?? "inherit")} → ${String(args.service_fee)}`,
      });
  }
  if (toolName === "create_event" || toolName === "update_event") {
    const when = formatEventProposalWhen(
      args.start_at,
      args.end_at,
      args.timezone,
    );
    if (when) out.push({ label: "When", value: when });
    if (typeof args.location_text === "string" && args.location_text) {
      out.push({ label: "Where", value: args.location_text });
    }
    if (typeof args.description === "string" && args.description.trim()) {
      out.push({ label: "Event copy", value: args.description.trim() });
    }
    if (typeof args.brand_id === "string") {
      out.push({
        label: "Brand",
        value: brandNamesById[args.brand_id] ?? "Selected brand",
      });
    }
    if (typeof args.visibility === "string") {
      // #4599: the host's words for who can see it, never the stored value.
      out.push({ label: "Visibility", value: visibilityLabel(args.visibility) });
    }
    if (Array.isArray(args.tickets)) {
      const limitedCapacity = args.tickets.reduce<number>((total, raw) => {
        if (typeof raw !== "object" || raw === null) return total;
        const capacity = (raw as Record<string, unknown>).capacity;
        return typeof capacity === "number" && Number.isInteger(capacity)
          ? total + capacity
          : total;
      }, 0);
      if (limitedCapacity > 0) {
        const allFree = args.tickets.every(
          (raw) =>
            typeof raw === "object" &&
            raw !== null &&
            (raw as Record<string, unknown>).isFree === true,
        );
        out.push({
          label: "Admission",
          value: `${limitedCapacity} guests${allFree ? " · Free" : ""}`,
        });
      }
    }
  }
  if (toolName === "create_brand" || toolName === "update_brand") {
    if (typeof args.name === "string" && args.name) {
      out.push({ label: "Name", value: args.name });
    }
    // #4389 A3 — the bank country decides the currency; say both.
    const funds = toolName === "create_brand" ? payoutCountryLabel(args.payout_country) : null;
    if (funds !== null) {
      out.push({ label: ARI_SETUP_COPY.a3.fundsLabel, value: `${funds.name} (${funds.currency})` });
    }
    if (typeof args.description === "string" && args.description) {
      out.push({ label: "Description", value: args.description });
    }
    if (typeof args.contact_email === "string" && args.contact_email) {
      out.push({ label: "Contact email", value: args.contact_email });
    }
    if (typeof args.default_currency === "string") {
      out.push({ label: "Currency", value: args.default_currency });
    }
    if (typeof args.slug === "string") {
      out.push({ label: "Slug", value: args.slug });
    }
    // ORCH-1103 — textual echo of the cover for screen-reader linearity.
    const ct = coverTypeLabel(args.cover_media_type);
    if (
      typeof args.cover_media_url === "string" &&
      args.cover_media_url &&
      ct
    ) {
      out.push({ label: "Cover", value: ct });
    }
  }
  // #1982 — team / scanner / Brand People confirm summaries.
  if (
    toolName === "invite_brand_member" ||
    toolName === "invite_scanner" ||
    toolName === "revoke_brand_member" ||
    toolName === "revoke_brand_invitation" ||
    toolName === "revoke_scanner_invitation" ||
    toolName === "manage_brand_people"
  ) {
    if (typeof args.name === "string" && args.name.trim()) {
      out.push({ label: "Name", value: args.name.trim() });
    }
    if (typeof args.display_name === "string" && args.display_name.trim()) {
      out.push({ label: "Name", value: args.display_name.trim() });
    }
    if (typeof args.email === "string" && args.email.trim()) {
      out.push({ label: "Email", value: args.email.trim() });
    }
    if (typeof args.role === "string" && args.role.trim()) {
      out.push({ label: "Role", value: args.role.replace(/_/g, " ") });
    }
    if (typeof args.scope === "string" && args.scope.trim()) {
      out.push({ label: "Scope", value: args.scope });
    }
    if (toolName === "invite_scanner" && args.can_accept_payments === true) {
      out.push({ label: "Door payments", value: "Allowed" });
    }
    // #3355 P1 (D-5): no partial invitation/member ids on the card.
    if (toolName === "manage_brand_people" && typeof args.action === "string") {
      const action = args.action.replace(/_/g, " ");
      out.push({
        label: "Change",
        value: action.charAt(0).toUpperCase() + action.slice(1),
      });
    }
    if (typeof args.phone_e164 === "string" && args.phone_e164.trim()) {
      out.push({ label: "Phone", value: args.phone_e164.trim() });
    }
    return out;
  }
  // #3281 3d — each stop's address choice in words ("Address: after booking").
  const stopAddressRows = stopAddressProposalFields(toolName, args);
  if (out.length === 0) {
    // #3355 P1 (D-5): the raw-argument listing is gone. The server's
    // presentation (or, for an older proposal, the same plumbing filter on
    // the Host) is the only generic fallback — no keys, ids or revisions.
    return [
      ...(readServerPresentation(args)?.fields ?? ownerSafeProposalFields(args)),
      ...stopAddressRows,
    ];
  }
  return [...out, ...stopAddressRows];
}

// ----------------------------------------------------------------------------
// Cover band (Surface 1, ORCH-1103) — empty / selected-image / selected-video /
// uploading / error. Whole band pressable; "Add cover" pill the visible affordance.
// ----------------------------------------------------------------------------

type CoverUploadState =
  "idle" | "creating" | "uploading" | "processing" | "error";

interface CoverBandProps {
  url: string | null;
  type: unknown;
  uploadState: CoverUploadState;
  onOpen: () => void;
  onRemove: () => void;
  disabled: boolean;
  addLabel?: string;
  emptyHelp?: string;
  selectedLabel?: string;
}

const CoverBand: React.FC<CoverBandProps> = ({
  url,
  type,
  uploadState,
  onOpen,
  onRemove,
  disabled,
  addLabel = "Add cover",
  emptyHelp = "Optional — image or video",
  selectedLabel,
}) => {
  if (
    uploadState === "creating" ||
    uploadState === "uploading" ||
    uploadState === "processing"
  ) {
    const busyLabel =
      uploadState === "creating"
        ? "Creating brand…"
        : uploadState === "processing"
          ? "Processing video…"
          : "Uploading cover…";
    return (
      <View
        style={[styles.coverBand, styles.coverBandBusy]}
        accessibilityLabel={
          uploadState === "creating"
            ? "Creating your brand, please wait."
            : "Uploading cover, please wait."
        }
      >
        <ActivityIndicator size="large" color={color.textStrong} />
        <Text style={styles.coverBusyLabel}>{busyLabel}</Text>
      </View>
    );
  }

  const hasCover = typeof url === "string" && url.length > 0;
  if (hasCover) {
    const isVideo = type === "video";
    return (
      <View
        style={[styles.coverBand, styles.coverBandFilled]}
        accessibilityLabel="Cover selected. Double-tap to change."
      >
        {!isVideo ? (
          <Image
            source={{ uri: url as string }}
            style={styles.coverImage}
            accessibilityIgnoresInvertColors
            resizeMode="cover"
          />
        ) : (
          <View style={styles.coverVideoFallback}>
            <View style={styles.playDisc}>
              <Play size={20} color={color.textStrong} />
            </View>
          </View>
        )}
        {/* type chip bottom-left */}
        <View style={styles.coverTypeChip}>
          <Text style={styles.coverTypeChipText}>
            {selectedLabel ?? coverTypeLabel(type) ?? "Cover"}
          </Text>
        </View>
        {/* change / remove discs bottom-right */}
        <View style={styles.coverControls}>
          <Pressable
            onPress={onOpen}
            disabled={disabled}
            hitSlop={8}
            style={styles.coverDisc}
            accessibilityRole="button"
            accessibilityLabel="Change cover"
          >
            <Pencil size={14} color={color.textStrong} />
          </Pressable>
          <Pressable
            onPress={onRemove}
            disabled={disabled}
            hitSlop={8}
            style={styles.coverDisc}
            accessibilityRole="button"
            accessibilityLabel="Remove cover"
          >
            <X size={14} color={color.textStrong} />
          </Pressable>
        </View>
      </View>
    );
  }

  // EMPTY (or post-error retry)
  const isError = uploadState === "error";
  return (
    <Pressable
      onPress={onOpen}
      disabled={disabled}
      style={[styles.coverBand, styles.coverBandEmpty]}
      accessibilityRole="button"
      accessibilityLabel={addLabel}
      accessibilityHint="Opens the cover picker"
    >
      <View style={styles.coverPill}>
        <Plus size={16} color={color.text2} />
        <Text style={styles.coverPillLabel}>
          {isError ? "Try again" : addLabel}
        </Text>
      </View>
      {isError ? (
        <View style={styles.coverErrorRow}>
          <AlertTriangle size={14} color={color.danger} />
          <Text style={styles.coverSubLabel}>
            Couldn&apos;t upload that cover. Tap to try again.
          </Text>
        </View>
      ) : (
        <Text style={styles.coverSubLabel}>{emptyHelp}</Text>
      )}
    </Pressable>
  );
};

/**
 * #4453 m11 rework (spec v2.1 §3.1, tester P2-1) — Ari's page plan. The card
 * names the page; "Add as a Draft" opens the whole plan (every block with its
 * words or Ari's question, the content Ari has and where it came from, what
 * Ari still needs), and only the plan's own "Add as a Draft" writes. So the
 * owner always sees what will be written first. "Ask for something else"
 * dismisses the proposal.
 */

function SitePagePlanCard({ args, isExecuting, onConfirm, onCancel }: Pick<ToolProposalCardProps, "args" | "isExecuting" | "onConfirm" | "onCancel">): React.ReactElement {
  const [planOpen, setPlanOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const theme = useAriTheme();
  const primaryFill = { backgroundColor: theme.primaryFill };
  const primaryLabel = { color: theme.onPrimary };
  const page = args.page !== null && typeof args.page === "object" ? (args.page as Record<string, unknown>) : {};
  const title = typeof page.title === "string" && page.title.trim() ? page.title.trim() : "New page";
  const add = async (): Promise<void> => {
    setError(null);
    try {
      const outcome = await onConfirm(undefined);
      if (outcome.ok) setPlanOpen(false);
      else if (outcome.error && outcome.terminal !== "expired") setError(outcome.error);
    } catch {
      setError("Couldn't complete that action — try again.");
    }
  };
  return (
    <AriCardFrame testID="site-page-plan-frame" style={styles.card}>
      <View style={styles.inner} accessibilityRole="summary" testID="site-page-plan-card">
        {/* #4599 one card — the shared header; no eyebrow line. */}
        <AriCardHeader icon="edit" title={title} meta={SITE_PAGE_PLAN_COPY.heading} />
        <View style={styles.assuranceRow}>
          <Text style={styles.assuranceText}>{`${SITE_PAGE_PLAN_COPY.addedToMenu}.`}</Text>
        </View>
        <View style={styles.assuranceRow}>
          <Text style={styles.assuranceText}>{SITE_PAGE_PLAN_COPY.noGuess}</Text>
        </View>
        {error ? <Text style={styles.proposalError} accessibilityRole="alert">{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            onPress={onCancel}
            disabled={isExecuting}
            hitSlop={BUTTON_HIT_SLOP}
            style={({ pressed }) => [styles.actionBtn, styles.cancelBtn, { borderColor: theme.lineStrong }, pressed && styles.btnPressed, isExecuting && styles.btnDisabled]}
            accessibilityRole="button"
            accessibilityLabel={SITE_PAGE_PLAN_COPY.dismiss}
            testID="site-page-plan-card-dismiss"
          >
            <Text style={[styles.cancelText, { color: theme.text1 }]} numberOfLines={1}>{SITE_PAGE_PLAN_COPY.dismiss}</Text>
          </Pressable>
          <Pressable
            onPress={() => setPlanOpen(true)}
            disabled={isExecuting}
            hitSlop={BUTTON_HIT_SLOP}
            style={({ pressed }) => [styles.actionBtn, styles.confirmBtn, primaryFill, pressed && styles.btnPressed, isExecuting && styles.btnDisabled]}
            accessibilityRole="button"
            accessibilityLabel={SITE_PAGE_PLAN_COPY.confirm}
            testID="site-page-plan-card-open"
          >
            <Text style={[styles.confirmText, primaryLabel]} numberOfLines={1}>{isExecuting ? "Working…" : SITE_PAGE_PLAN_COPY.confirm}</Text>
          </Pressable>
        </View>
      </View>
      <SitePagePlanSheet
        visible={planOpen}
        onClose={() => setPlanOpen(false)}
        args={args}
        isExecuting={isExecuting}
        error={error}
        onAdd={() => void add()}
        onAskForSomethingElse={() => {
          setPlanOpen(false);
          onCancel();
        }}
        copy={SITE_PAGE_PLAN_COPY}
      />
    </AriCardFrame>
  );
}

export const ToolProposalCard: React.FC<ToolProposalCardProps> = (props) =>
  props.batch ? (
    <AriBatchProposalCard
      batch={props.batch}
      toolName={props.toolName}
      isExecuting={props.isExecuting}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    />
  ) : props.toolName === "propose_site_page" ? (
    <SitePagePlanCard args={props.args} isExecuting={props.isExecuting} onConfirm={props.onConfirm} onCancel={props.onCancel} />
  ) : (
    <StandardToolProposalCard {...props} />
  );

const StandardToolProposalCard: React.FC<ToolProposalCardProps> = ({
  toolName,
  args,
  isExecuting,
  onConfirm,
  onCancel,
  brandNamesById = {},
  accountId = null,
  onAttachDone,
  proposalId = null,
}) => {
  const [editing, setEditing] = useState(false);
  const [editedArgs, setEditedArgs] = useState<Record<string, unknown>>(args);
  const [coverSheetVisible, setCoverSheetVisible] = useState(false);
  const [coverUploadState, setCoverUploadState] =
    useState<CoverUploadState>("idle");
  const [adVideoPatch, setAdVideoPatch] =
    useState<CoverPatch>(EMPTY_COVER_PATCH);
  const adOwnerKey =
    typeof proposalId === "string" &&
    isValidAdCreativeOwnerKey(ariAdOwnerKey(proposalId))
      ? ariAdOwnerKey(proposalId)
      : null;
  const [typedName, setTypedName] = useState("");
  // #1983 — highest-safety: legal name must be freshly typed (never prefilled
  // from the model proposal), same empty-start pattern as brand-delete confirm.
  const [legalNameInput, setLegalNameInput] = useState("");
  // ORCH-1103 Q7 — create-row-first / attach-second. On a create proposal the
  // reused CoverPicker persists EVERY brand media (device, video, Pexels, GIPHY)
  // live to a real brandId — so the brand row must exist before the picker can
  // open. When the user taps "Add cover" on a create proposal we surface an
  // inline "Create & attach" confirm; committing it mints the brand, captures
  // the new id here, then opens the full picker against the real brand.
  const [createAttachVisible, setCreateAttachVisible] = useState(false);
  const [createdBrandId, setCreatedBrandId] = useState<string | null>(null);
  const [createDescription, setCreateDescription] = useState<string | null>(
    null,
  );
  const [creatingForCover, setCreatingForCover] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const theme = useAriTheme();
  // #4599 one card — primary = the paper pill with ink text (theme-aware);
  // secondary = outline. Orange is never a button fill.
  const primaryFill = { backgroundColor: theme.primaryFill };
  const primaryLabel = { color: theme.onPrimary };
  const outlineLine = { borderColor: theme.lineStrong };
  const outlineLabel = { color: theme.text1 };

  const verb = readServerPresentation(args)?.verb ?? humanizeToolName(toolName);
  // ORCH-1103 REWORK 3 — after a "Create & attach" commit the picker writes the
  // chosen cover into editedArgs, so the band must read editedArgs (not the
  // original proposal args) to reflect the freshly-attached cover.
  // Legacy alias retained for the typed LAUNCH card. Media belongs on the
  // initial proposal, before ad-plan freezes a version; putting the picker on
  // approve_ad_plan made the chosen creative impossible to bind to that hash.
  const isAdPlanProposal = toolName === "approve_ad_plan";
  const isAdPlanCreativeProposal = toolName === "propose_ad_plan";
  const committedForArgs = createdBrandId !== null;
  const approvalArgs = editing || isAdPlanProposal ? editedArgs : args;
  const liveArgs =
    committedForArgs || isAdPlanCreativeProposal ? editedArgs : approvalArgs;
  const identity = primaryIdentity(toolName, liveArgs, brandNamesById);
  const isBrandCreate = toolName === "create_brand";
  const isBrandUpdate = toolName === "update_brand";
  const isBrandDelete = toolName === "delete_brand";
  const moneyPhrase = MONEY_CONFIRM_TOOLS[toolName] ?? null;
  const isMoneyConfirm = moneyPhrase !== null;
  const isAccountDeletion = toolName === "request_account_deletion";
  const isTypeConfirm = isBrandDelete || isMoneyConfirm;
  const isBrandWithCover = isBrandCreate || isBrandUpdate;
  const isOfferingCover =
    COVER_OFFERING_TOOLS.has(toolName) &&
    typeof liveArgs.event_id === "string" &&
    typeof liveArgs.brand_id === "string";
  const isCoverTool = isBrandWithCover || isOfferingCover;
  const isSiteDraftConfirm = [
    "propose_site_content_update",
    "propose_site_settings_update",
    "attach_approved_site_media",
  ].includes(toolName);
  const isSitePublishConfirm = toolName === "publish_site";
  const isSiteRollbackConfirm = toolName === "rollback_site";

  // ----- delete-variant -----------------------------------------------------
  const deleteBrandId =
    isBrandDelete && typeof args.brand_id === "string" ? args.brand_id : null;
  const cascade = useBrandCascadePreview(isBrandDelete ? deleteBrandId : null);
  const deleteName = isBrandDelete ? identity : "";
  const canDelete =
    typedName.trim().toLowerCase() === deleteName.trim().toLowerCase() &&
    deleteName.length > 0;
  const canMoneyConfirm =
    !!moneyPhrase && typedName.trim().toUpperCase() === moneyPhrase;
  const canAccountDeletion =
    isAccountDeletion &&
    legalNameInput.trim().length > 0 &&
    typedName.trim().toUpperCase() === "DELETE";

  // ----- cover threading -----------------------------------------------------
  const coverUrl = (liveArgs.cover_media_url as string | undefined) ?? null;
  const coverPosterUrl =
    (liveArgs.cover_media_poster_url as string | undefined) ?? null;
  const coverType = liveArgs.cover_media_type;

  const handleCoverChange = async (patch: CoverPatch): Promise<void> => {
    const selectionRef = patch.coverMediaUrl ? randomId() : undefined;
    if (selectionRef && typeof liveArgs.event_id === "string") {
      try {
        const { registerEventCoverSelection } =
          await import("../../services/eventCoverMediaService");
        await registerEventCoverSelection(
          liveArgs.event_id,
          selectionRef,
          patch.coverMediaUrl,
          patch.coverMediaType,
          patch.coverMediaPosterUrl,
          {
            provider: patch.coverMediaProvider,
            sourceUrl: patch.coverMediaSourceUrl,
            credit: patch.coverMediaCredit,
            creditUrl: patch.coverMediaCreditUrl,
            alt: patch.coverMediaAlt,
          },
        );
      } catch {
        setCoverUploadState("error");
        return;
      }
    }
    setEditedArgs((prev) => ({
      ...prev,
      cover_media_url: patch.coverMediaUrl ?? undefined,
      cover_media_poster_url: patch.coverMediaPosterUrl ?? undefined,
      cover_media_type: patch.coverMediaType ?? undefined,
      cover_media_provider: patch.coverMediaProvider ?? undefined,
      cover_media_source_url: patch.coverMediaSourceUrl ?? undefined,
      cover_media_credit: patch.coverMediaCredit ?? undefined,
      cover_media_credit_url: patch.coverMediaCreditUrl ?? undefined,
      cover_media_alt: patch.coverMediaAlt ?? undefined,
      selection_ref: selectionRef,
      clear_cover: patch.coverMediaUrl ? false : undefined,
    }));
    if (patch.coverMediaUrl) setCoverUploadState("idle");
  };

  const handleRemoveCover = (): void => {
    setEditedArgs((prev) => {
      const next = { ...prev };
      delete next.cover_media_url;
      delete next.cover_media_poster_url;
      delete next.cover_media_type;
      delete next.cover_media_provider;
      delete next.cover_media_source_url;
      delete next.cover_media_credit;
      delete next.cover_media_credit_url;
      delete next.cover_media_alt;
      delete next.selection_ref;
      if (toolName === "set_event_cover") {
        next.clear_cover = true;
      }
      return next;
    });
  };

  // #3040 B-C14 — the ad video is an `ad_creative` lane job; the server
  // creates the creative row from the READY job and the sheet hands back its
  // id. Nothing records a creative from a URL here any more.
  const handleAdVideoChange = async (patch: CoverPatch): Promise<void> => {
    setAdVideoPatch(patch);
    if (!patch.coverMediaUrl) {
      setEditedArgs((prev) => {
        const next = { ...prev };
        delete next.creative_library_id;
        return next;
      });
      return;
    }
    if (patch.coverMediaType !== "video" || !patch.adCreativeId) {
      setCoverUploadState("error");
      setProposalError(
        "Host ads need a video. Choose a video from your library.",
      );
      return;
    }
    const creativeId = patch.adCreativeId;
    setEditedArgs((prev) => ({ ...prev, creative_library_id: creativeId }));
    setCoverUploadState("idle");
    setProposalError(null);
  };

  // The brand CoverTarget — requires a real brandId. On UPDATE the id comes
  // from args.brand_id. On CREATE the id only exists AFTER the brand is minted
  // (Q7), captured in `createdBrandId`. Either path yields a real, RLS-valid
  // brand target the reused CoverPicker can persist against.
  const updateBrandId =
    isBrandUpdate && typeof args.brand_id === "string" ? args.brand_id : null;
  const effectiveBrandId = createdBrandId ?? updateBrandId;
  const offeringKind: "event" | "trip" | "experience" = toolName.includes(
    "trip",
  )
    ? "trip"
    : toolName.includes("experience")
      ? "experience"
      : "event";
  const coverTarget: CoverTarget | null =
    isBrandWithCover && effectiveBrandId && accountId
      ? {
          kind: "brand",
          brandId: effectiveBrandId,
          accountId,
          existingDescription:
            createdBrandId !== null
              ? createDescription
              : ((args.description as string | null) ?? null),
        }
      : isOfferingCover &&
          typeof liveArgs.brand_id === "string" &&
          typeof liveArgs.event_id === "string"
        ? {
            kind: offeringKind,
            brandId: liveArgs.brand_id,
            eventRowId: liveArgs.event_id,
            coverMediaApplyMode: "draft_auto",
          }
        : null;
  // #3040 AD-04 — the same per-platform fit sentence Host Ads shows, from the
  // same server-computed fit, for the video this proposal will run.
  const hostAdWords = useHostAdCardWords(HOST_AD_WORDS_TOOLS.has(toolName));
  const adVideoFitSummary = useAdVideoFitSummary(
    isAdPlanCreativeProposal && typeof args.brand_id === "string"
      ? args.brand_id
      : null,
    isAdPlanCreativeProposal &&
      typeof editedArgs.creative_library_id === "string"
      ? editedArgs.creative_library_id
      : null,
  );
  const adVideoTarget: CoverTarget | null =
    isAdPlanCreativeProposal &&
    typeof args.brand_id === "string" &&
    adOwnerKey !== null
      ? adCreativeCoverTarget(args.brand_id, adOwnerKey)
      : null;

  // ORCH-1103 — what happens when the user taps "Add cover".
  //   - EDIT (real brand_id already): open the picker directly.
  //   - CREATE, brand already minted this session (createdBrandId set): open
  //     the picker directly against the minted brand.
  //   - CREATE, no brand yet: surface the inline "Create & attach" confirm
  //     INSTEAD of a dead tap. Committing it mints the brand, then opens the
  //     picker (handled in handleCreateAndAttach).
  const handleAddCoverPress = (): void => {
    if (coverTarget) {
      setCoverSheetVisible(true);
      return;
    }
    if (isBrandCreate) {
      setCreateAttachVisible(true);
      return;
    }
    // isBrandUpdate but no accountId / brand_id — nothing to attach to. Leave
    // the affordance inert rather than opening an empty sheet (defensive; the
    // host always passes accountId + brand_id for an update proposal).
  };

  const confirmProposal = async (
    nextArgs?: Record<string, unknown>,
    keepPending?: boolean,
  ): Promise<ConfirmOutcome> => {
    setProposalError(null);
    try {
      const outcome = await onConfirm(nextArgs, keepPending);
      if (!outcome.ok && outcome.error && outcome.terminal !== "expired") {
        setProposalError(await plainAdRefusal(outcome.error));
      }
      return outcome;
    } catch {
      const message = "Couldn't complete that action — try again.";
      setProposalError(message);
      return { ok: false, error: message };
    }
  };

  // ORCH-1103 Q7 — mint the brand, then open the full picker against it. The
  // picker can't have its target swapped while mounted, so we close it (it is
  // not yet open here), set the new brandId (which builds coverTarget), and
  // open it fresh against the real brand — the design-approved close+reopen
  // path. The "Creating brand…" band state covers the ~300–800ms commit.
  const handleCreateAndAttach = async (): Promise<void> => {
    setCreateAttachVisible(false);
    setCreatingForCover(true);
    try {
      // Persist the description we send so the post-create cover upload (which
      // round-trips brands.description via useBrandCoverUpload) keeps it.
      const desc =
        typeof editedArgs.description === "string"
          ? (editedArgs.description as string)
          : null;
      setCreateDescription(desc);
      // keepPending = true → the host does NOT clear the pending action, so this
      // card stays mounted to host the picker and run the attach. We clear it
      // ourselves (onAttachDone) once the cover sheet closes.
      setProposalError(null);
      const outcome = await onConfirm(editing ? editedArgs : undefined, true);
      if (!outcome.ok && outcome.error && outcome.terminal !== "expired") {
        setProposalError(outcome.error);
      }
      if (outcome.ok && outcome.brandId) {
        setCreatedBrandId(outcome.brandId);
        // Open the full picker against the freshly-minted brand. coverTarget is
        // rebuilt from createdBrandId on the next render before the sheet mounts.
        setCoverSheetVisible(true);
      } else if (outcome.ok) {
        // Commit succeeded but no brandId came back (e.g. edge fn not yet
        // deployed). The brand exists; resolve the proposal so the receipt
        // renders — the user can add a cover from the brand's edit path.
        onAttachDone?.();
      }
      // If the commit failed (outcome.ok false) the screen toast already shows;
      // the card stays put with the Add-cover affordance still live.
    } catch {
      setProposalError("Couldn't complete that action — try again.");
    } finally {
      setCreatingForCover(false);
    }
  };

  // ORCH-1103 REWORK 3 — closing the picker no longer auto-resolves the card.
  // After a create-and-attach commit the card stays in its committed state
  // (cover band reflecting the chosen cover, plus one result action) so the
  // user can review or change the cover before finishing. Viewing the result
  // is the one path that resolves the pending action and renders
  // the receipt — exactly once. (On UPDATE there is no committed state; the
  // picker close just dismisses the sheet, the proposal is still pending and is
  // confirmed via the normal Confirm button.)
  const handleCoverSheetClose = (): void => {
    setCoverSheetVisible(false);
  };

  const initialPatch: CoverPatch = coverUrl
    ? {
        ...EMPTY_COVER_PATCH,
        coverMediaUrl: coverUrl,
        coverMediaPosterUrl:
          coverPosterUrl ?? (coverType === "image" ? coverUrl : null),
        coverMediaType: (coverType as CoverPatch["coverMediaType"]) ?? null,
      }
    : EMPTY_COVER_PATCH;

  // ORCH-1103 REWORK 3 — once the brand has been minted via "Create & attach"
  // (createdBrandId set), the underlying pending action is already EXECUTED.
  // The card stays mounted ONLY to host the cover picker (attach) and to let
  // the user finish. It MUST NOT expose any control that re-confirms the
  // executed action — re-confirming returns a 400 "Cannot confirm — current
  // status: executed". So after commit the primary Confirm + Edit + Cancel are
  // replaced by a single result affordance; the only other live control is the
  // cover band (attach). This makes an already-executed re-confirm impossible
  // from the UI (P1 headline defect).
  const committed = createdBrandId !== null;

  // ORCH-1103 REWORK 3 — the final attached cover (or null) captured from the
  // picker's live writes into editedArgs, handed to the host so the receipt can
  // show the cover the executed tool_result row doesn't carry.
  const finishCover = (): { url: string | null; type: string | null } => ({
    url: (editedArgs.cover_media_url as string | undefined) ?? null,
    type: (editedArgs.cover_media_type as string | undefined) ?? null,
  });

  const handleDone = (): void => {
    // Finish the create-and-attach lifecycle. If the picker is open it is closed
    // first; resolving the pending action lets the host render the receipt with
    // whatever cover was attached (or none).
    setCoverSheetVisible(false);
    onAttachDone?.(finishCover());
  };

  const confirmDisabled =
    isExecuting ||
    creatingForCover ||
    coverUploadState !== "idle" ||
    (isAdPlanCreativeProposal &&
      typeof editedArgs.creative_library_id !== "string");
  const canEditProposal = isToolProposalEditable(toolName, liveArgs);
  const handleStandardConfirm = (): void => {
    if (isAdPlanCreativeProposal) {
      void confirmProposal(editedArgs);
      return;
    }
    void confirmProposal(editing ? editedArgs : undefined);
  };

  // #4599 one card — Edit is a footer action (secondary), never a link on an
  // eyebrow line; the card has no eyebrow line at all.
  const showEditAction =
    !committed &&
    !isBrandDelete &&
    !isAccountDeletion &&
    !(isMoneyConfirm && moneyPhrase) &&
    canEditProposal;

  return (
    <AriCardFrame
      testID="ari-proposal-card"
      style={[
        styles.card,
        isTypeConfirm ? { borderColor: theme.dangerLine } : null,
      ]}
    >
      <View style={styles.inner} accessibilityRole="summary">
        {/* #4599 one card — the shared header: 28 px icon well with the
            pencil, the item's own name as the title. The verb lives on the
            primary button, so no uppercase eyebrow repeats it. */}
        <AriCardHeader icon="edit" title={identity} meta="" />

        {isSiteDraftConfirm || isSitePublishConfirm || isSiteRollbackConfirm ? (
          <View style={styles.assuranceRow}>
            <Text style={styles.assuranceText}>
              {isSiteDraftConfirm
                ? "This confirmation updates the saved draft only. It will not publish the Website."
                : isSiteRollbackConfirm
                  ? "This is a separate confirmation. Mingla checks the earlier version you picked, then publishes it as the newest one."
                  : "This is a separate publish confirmation. Mingla checks this exact version before your public Website changes."}
            </Text>
          </View>
        ) : null}

        {/* ORCH-1103 — DELETE variant: assurance + cascade + type-to-confirm */}
        {isBrandDelete ? (
          <>
            <View style={styles.assuranceRow}>
              {/* #4389 — the delete sheet's host words (i18n). */}
              <Text style={styles.assuranceText}>
                {`${BRAND_DELETE_SHARED_COPY.delete.restoreTitle}. ${BRAND_DELETE_SHARED_COPY.delete.restoreBody}`}
              </Text>
            </View>
            {cascade.isLoading ? (
              <View style={styles.fields}>
                <View style={styles.skeletonRow} />
                <View style={[styles.skeletonRow, { width: "70%" }]} />
              </View>
            ) : cascade.data ? (
              <View style={styles.fields}>
                <View style={styles.fieldRow}>
                  <Text style={styles.fieldLabel}>Past events</Text>
                  <Text style={styles.fieldValue}>
                    {cascade.data.pastEventCount}
                  </Text>
                </View>
                <View style={styles.fieldRow}>
                  <Text style={styles.fieldLabel}>Team members</Text>
                  <Text style={styles.fieldValue}>
                    {cascade.data.teamMemberCount}
                  </Text>
                </View>
                {/* #4389 — the same row as the delete sheet: any undetached
                    payment account is closed by the delete. */}
                <View style={styles.fieldRow} testID="ari-delete-payment-account">
                  <Text style={styles.fieldLabel}>Payment account</Text>
                  <Text style={styles.fieldValue}>
                    {cascade.data.hasStripeConnect
                      ? BRAND_DELETE_SHARED_COPY.delete.closedOnDelete
                      : BRAND_DELETE_SHARED_COPY.delete.none}
                  </Text>
                </View>
                {cascade.data.isPaystackBrand ? (
                  <View style={styles.fieldRow} testID="ari-delete-bank-payouts">
                    <Text style={styles.fieldLabel}>{BRAND_DELETE_SHARED_COPY.delete.bankPayouts}</Text>
                    <Text style={styles.fieldValue}>
                      {cascade.data.hasBankPayouts
                        ? BRAND_DELETE_SHARED_COPY.delete.bankPayoutsSwitchedOff
                        : BRAND_DELETE_SHARED_COPY.delete.none}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : (
              <Text style={styles.coverSubLabel}>
                Couldn&apos;t load counts — you can still delete.
              </Text>
            )}
            <Text style={styles.confirmHelper}>
              Type <Text style={styles.confirmHelperName}>{deleteName}</Text> to
              confirm
            </Text>
            <TextInput
              value={typedName}
              onChangeText={setTypedName}
              placeholder={deleteName}
              placeholderTextColor={color.text4}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.confirmInput}
              accessibilityLabel="Type the brand name to confirm deletion"
              accessibilityHint="The delete button enables when the name matches"
            />
          </>
        ) : isAccountDeletion ? (
          <>
            <View style={styles.assuranceRow}>
              <Text style={styles.assuranceText}>
                This deletes your Host account. Type your legal name and DELETE
                to confirm.
              </Text>
            </View>
            <Text style={styles.confirmHelper}>
              Type your <Text style={styles.confirmHelperName}>legal name</Text>
            </Text>
            <TextInput
              value={legalNameInput}
              onChangeText={setLegalNameInput}
              placeholder="Legal name"
              placeholderTextColor={color.text4}
              autoCapitalize="words"
              autoCorrect={false}
              style={styles.confirmInput}
              accessibilityLabel="Type your legal name to confirm account deletion"
            />
            <Text style={styles.confirmHelper}>
              Type <Text style={styles.confirmHelperName}>DELETE</Text> to
              confirm
            </Text>
            <TextInput
              value={typedName}
              onChangeText={setTypedName}
              placeholder="DELETE"
              placeholderTextColor={color.text4}
              autoCapitalize="characters"
              autoCorrect={false}
              style={styles.confirmInput}
              accessibilityLabel="Type DELETE to confirm account deletion"
            />
          </>
        ) : isMoneyConfirm && moneyPhrase ? (
          <>
            {fieldsFor(toolName, liveArgs, {}, hostAdWords).length > 0 ? (
              <View style={styles.fields}>
                {fieldsFor(toolName, liveArgs, {}, hostAdWords).map((f, i) => (
                  <View key={i} style={styles.fieldRow}>
                    <Text style={styles.fieldLabel}>{f.label}</Text>
                    <Text
                      style={styles.fieldValue}
                      numberOfLines={
                        isAdPlanProposal || isAdPlanCreativeProposal ? 4 : 2
                      }
                    >
                      {f.value}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
            <View style={styles.assuranceRow}>
              <Text style={styles.assuranceText}>
                {isAdPlanProposal
                  ? "Typing LAUNCH approves only the ad above. Mingla will set aside its budget from your Ads credit and set it up on each app. Mingla or the apps may check it first, so it can take a little while to start."
                  : `This cannot be undone from chat. Type ${moneyPhrase} to confirm.`}
              </Text>
            </View>
            <Text style={styles.confirmHelper}>
              Type <Text style={styles.confirmHelperName}>{moneyPhrase}</Text>{" "}
              to confirm
            </Text>
            <TextInput
              value={typedName}
              onChangeText={setTypedName}
              placeholder={moneyPhrase}
              placeholderTextColor={color.text4}
              autoCapitalize="characters"
              autoCorrect={false}
              style={styles.confirmInput}
              accessibilityLabel={`Type ${moneyPhrase} to confirm`}
            />
          </>
        ) : null}

        {/* Cover band — brands plus events/trips/experiences that already have ids */}
        {isCoverTool ? (
          <View style={styles.coverWrap}>
            <CoverBand
              url={coverUrl}
              type={coverType}
              uploadState={creatingForCover ? "creating" : coverUploadState}
              onOpen={handleAddCoverPress}
              onRemove={handleRemoveCover}
              disabled={isExecuting || creatingForCover}
            />
            {/* Q7 — create-time inline "Create & attach" confirm. Shown only on a
                create proposal with no brand yet, when the user reaches for a
                cover. It explains the order of operations (we mint the brand so
                the cover — device, video, Pexels, or GIPHY — has a home) and is
                the ONLY moment create differs from edit. Never a dead tap. */}
            {createAttachVisible && isBrandCreate ? (
              <View style={styles.createAttachRow}>
                <Text style={styles.createAttachText}>
                  We&apos;ll create{" "}
                  <Text style={styles.createAttachName}>{identity}</Text> so
                  your cover has a home.
                </Text>
                <View style={styles.createAttachActions}>
                  <Pressable
                    onPress={() => setCreateAttachVisible(false)}
                    hitSlop={{ top: 5, bottom: 5 }}
                    style={({ pressed }) => [
                      styles.createAttachCancel,
                      outlineLine,
                      pressed && styles.btnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Not now"
                  >
                    <Text style={[styles.cancelText, outlineLabel]} numberOfLines={1}>Not now</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleCreateAndAttach()}
                    hitSlop={{ top: 5, bottom: 5 }}
                    style={({ pressed }) => [
                      styles.createAttachConfirm,
                      primaryFill,
                      pressed && styles.btnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Create the brand and add a cover"
                  >
                    <Text style={[styles.confirmText, primaryLabel]} numberOfLines={1}>Create &amp; attach</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        ) : null}
        {isAdPlanCreativeProposal ? (
          <View style={styles.coverWrap}>
            <CoverBand
              url={adVideoPatch.coverMediaUrl}
              type={adVideoPatch.coverMediaType}
              uploadState={coverUploadState}
              onOpen={() => setCoverSheetVisible(true)}
              onRemove={() => void handleAdVideoChange(EMPTY_COVER_PATCH)}
              disabled={isExecuting}
              addLabel="Add ad video"
              emptyHelp="Required — upload the video Ari will run"
              selectedLabel="Ad video"
            />
            {adVideoFitSummary !== null ? (
              <Text style={styles.adFitText} testID="ari-ad-video-fit">
                {adVideoFitSummary}
              </Text>
            ) : null}
          </View>
        ) : null}

        {AD_EXTRAS_TOOLS.has(toolName) ? (
          <Suspense fallback={null}>
            <AriAdCardExtras toolName={toolName} args={liveArgs} />
          </Suspense>
        ) : null}

        {editing && !isTypeConfirm ? (
          <ToolEditForm
            toolName={toolName}
            args={editedArgs}
            onChange={setEditedArgs}
          />
        ) : (
          !isTypeConfirm &&
          fieldsFor(toolName, liveArgs, brandNamesById, hostAdWords).length > 0 && (
            <View style={styles.fields}>
              {fieldsFor(toolName, liveArgs, brandNamesById, hostAdWords).map((f, i) => (
                <View key={i} style={styles.fieldRow}>
                  <Text style={styles.fieldLabel}>{f.label}</Text>
                  <Text
                    style={styles.fieldValue}
                    numberOfLines={
                      isAdPlanCreativeProposal ||
                        f.label === "Description" ||
                        f.label === "Event copy"
                        ? 4
                        : 1
                    }
                  >
                    {f.value}
                  </Text>
                </View>
              ))}
            </View>
          )
        )}

        {proposalError ? (
          <Text style={styles.proposalError} accessibilityRole="alert">
            {proposalError} Confirm again to retry safely.
          </Text>
        ) : null}

        <View style={styles.actions}>
          {/* ORCH-1103 REWORK 3 — POST-COMMIT (create-and-attach minted the
              brand): the pending action is EXECUTED. The only action opens the
              result receipt. No Cancel / Edit / Confirm — every
              one of those would re-touch the executed action. The cover band
              above stays live so the user can still attach/change a cover. */}
          {committed ? (
            <Pressable
              onPress={handleDone}
              disabled={
                isExecuting || creatingForCover || coverUploadState !== "idle"
              }
              hitSlop={BUTTON_HIT_SLOP}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.confirmBtn,
                primaryFill,
                pressed && styles.btnPressed,
                (isExecuting ||
                  creatingForCover ||
                  coverUploadState !== "idle") &&
                  styles.btnDisabled,
              ]}
              accessibilityRole="button"
              accessibilityLabel="View result"
              accessibilityState={{
                disabled:
                  isExecuting ||
                  creatingForCover ||
                  coverUploadState !== "idle",
              }}
            >
              <Text style={[styles.confirmText, primaryLabel]} numberOfLines={1}>View result</Text>
            </Pressable>
          ) : (
            <>
              {/* #4599 one card — one primary and one secondary at most on
                  the row: Edit is the secondary when the proposal can be
                  edited (Cancel then drops to a ghost row below); otherwise
                  Cancel is the secondary. */}
              {showEditAction ? null : (
                <Pressable
                  onPress={onCancel}
                  disabled={isExecuting}
                  hitSlop={BUTTON_HIT_SLOP}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.cancelBtn,
                    outlineLine,
                    pressed && styles.btnPressed,
                    isExecuting && styles.btnDisabled,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel proposal"
                >
                  <Text style={[styles.cancelText, outlineLabel]} numberOfLines={1}>
                    Cancel
                  </Text>
                </Pressable>
              )}

              {showEditAction ? (
                <Pressable
                  onPress={() => setEditing((e) => !e)}
                  disabled={isExecuting}
                  hitSlop={BUTTON_HIT_SLOP}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.cancelBtn,
                    outlineLine,
                    pressed && styles.btnPressed,
                    isExecuting && styles.btnDisabled,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={editing ? "Stop editing" : "Edit proposal"}
                  accessibilityState={{ disabled: isExecuting }}
                  testID="ari-proposal-edit"
                >
                  <Text style={[styles.cancelText, outlineLabel]} numberOfLines={1}>
                    {editing ? "Done editing" : "Edit"}
                  </Text>
                </Pressable>
              ) : null}

              {/* Delete-variant has no Edit button; the typed-name field is the gate */}
              {isBrandDelete ? (
                <Pressable
                  onPress={() =>
                    void confirmProposal({
                      ...args,
                      confirm_phrase: typedName.trim(),
                    })
                  }
                  disabled={isExecuting || !canDelete}
                  hitSlop={BUTTON_HIT_SLOP}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.deleteBtn,
                    !canDelete && styles.deleteBtnDisabled,
                    pressed && styles.btnPressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Delete brand"
                  accessibilityState={{ disabled: isExecuting || !canDelete }}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.deleteText,
                      !canDelete && styles.deleteTextDisabled,
                    ]}
                  >
                    {isExecuting ? "Deleting…" : "Delete brand"}
                  </Text>
                </Pressable>
              ) : isAccountDeletion ? (
                <Pressable
                  onPress={() =>
                    void confirmProposal({
                      ...(editing ? editedArgs : args),
                      legal_name: legalNameInput.trim(),
                      confirm_phrase: "DELETE",
                    })
                  }
                  disabled={isExecuting || !canAccountDeletion}
                  hitSlop={BUTTON_HIT_SLOP}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.deleteBtn,
                    !canAccountDeletion && styles.deleteBtnDisabled,
                    pressed && styles.btnPressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Delete account"
                  accessibilityState={{
                    disabled: isExecuting || !canAccountDeletion,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.deleteText,
                      !canAccountDeletion && styles.deleteTextDisabled,
                    ]}
                  >
                    {isExecuting ? "Deleting…" : "Delete account"}
                  </Text>
                </Pressable>
              ) : isMoneyConfirm && moneyPhrase ? (
                <Pressable
                  onPress={() =>
                    void confirmProposal({
                      ...(editing || isAdPlanProposal ? editedArgs : args),
                      confirm_phrase: moneyPhrase,
                    })
                  }
                  disabled={confirmDisabled || !canMoneyConfirm}
                  hitSlop={BUTTON_HIT_SLOP}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.deleteBtn,
                    (confirmDisabled || !canMoneyConfirm) &&
                      styles.deleteBtnDisabled,
                    pressed && styles.btnPressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`Confirm ${verb}`}
                  accessibilityState={{
                    disabled: confirmDisabled || !canMoneyConfirm,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.deleteText,
                      (confirmDisabled || !canMoneyConfirm) &&
                        styles.deleteTextDisabled,
                    ]}
                  >
                    {isExecuting ? "Working…" : verb}
                  </Text>
                </Pressable>
              ) : (
                <>
                  <Pressable
                    onPress={handleStandardConfirm}
                    disabled={confirmDisabled}
                    hitSlop={BUTTON_HIT_SLOP}
                    style={({ pressed }) => [
                      styles.actionBtn,
                      styles.confirmBtn,
                      primaryFill,
                      pressed && styles.btnPressed,
                      confirmDisabled && styles.btnDisabled,
                    ]}
                    testID="ari-proposal-confirm"
                    accessibilityRole="button"
                    accessibilityLabel={
                      isSitePublishConfirm
                        ? "Publish Website"
                        : isSiteRollbackConfirm
                          ? "Publish earlier Website version"
                          : isSiteDraftConfirm
                            ? "Confirm draft update"
                            : verb
                    }
                    accessibilityState={{ disabled: confirmDisabled }}
                  >
                    <Text style={[styles.confirmText, primaryLabel]} numberOfLines={1}>
                      {isExecuting
                        ? "Working…"
                        : isSitePublishConfirm
                          ? "Publish Website"
                          : isSiteRollbackConfirm
                            ? "Publish earlier version"
                            : isSiteDraftConfirm
                              ? "Confirm draft update"
                              : verb}
                    </Text>
                  </Pressable>
                </>
              )}
            </>
          )}
        </View>
        {!committed && showEditAction ? (
          <View style={styles.ghostRow}>
            <Pressable
              onPress={onCancel}
              disabled={isExecuting}
              hitSlop={BUTTON_HIT_SLOP}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.ghostBtn,
                pressed && styles.btnPressed,
                isExecuting && styles.btnDisabled,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Cancel proposal"
            >
              <Text style={[styles.cancelText, { color: theme.text2 }]} numberOfLines={1}>
                Cancel
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {/* ORCH-1103 — cover picker, mounted as a JSX child of the host
          (I-SUB-SHEET-INSIDE-PARENT). The picker requires a real brandId for
          ALL brand media (device, video, Pexels, GIPHY) because it persists
          live to brands.cover_media_url. So it mounts whenever a real target
          exists:
            - UPDATE: target from args.brand_id (always present).
            - CREATE: target from createdBrandId AFTER the Q7 "Create & attach"
              commit mints the brand (create-row-first / attach-second). The
              picker can't swap targets while mounted, so we open it fresh
              against the new brand (close+reopen), covered by the "Creating
              brand…" band state. */}
      {isBrandWithCover && coverTarget ? (
        <CoverPickerSheet
          visible={coverSheetVisible}
          onClose={handleCoverSheetClose}
          target={coverTarget}
          initial={initialPatch}
          onCoverChange={handleCoverChange}
          onShowToast={() => undefined}
          onCoverVideoProcessingChange={(p) =>
            setCoverUploadState(p ? "processing" : "idle")
          }
        />
      ) : null}
      {!isBrandWithCover && isOfferingCover && coverTarget ? (
        <CoverPickerSheet
          visible={coverSheetVisible}
          onClose={handleCoverSheetClose}
          target={coverTarget}
          initial={initialPatch}
          onCoverChange={handleCoverChange}
          onShowToast={() => undefined}
          onCoverVideoProcessingChange={(p) =>
            setCoverUploadState(p ? "processing" : "idle")
          }
        />
      ) : null}
      {isAdPlanCreativeProposal && adVideoTarget ? (
        <CoverPickerSheet
          visible={coverSheetVisible}
          onClose={handleCoverSheetClose}
          target={adVideoTarget}
          initial={adVideoPatch}
          onCoverChange={handleAdVideoChange}
          onShowToast={() => undefined}
          onCoverVideoProcessingChange={(p) =>
            setCoverUploadState(p ? "processing" : "idle")
          }
          mediaMode="video-only"
          title="Ad video"
          confirmLabel="Use this ad video"
          adFitSummary={adVideoFitSummary}
        />
      ) : null}
    </AriCardFrame>
  );
};

const styles = StyleSheet.create({
  // #3040 AD-04 — "Fits Meta and TikTok. Snapchat needs 1080×1920."
  adFitText: {
    marginTop: space[1],
    fontSize: typeTokens.caption.fontSize,
    lineHeight: typeTokens.caption.lineHeight,
    color: color.text2,
  },
  card: {
    marginVertical: 6,
    marginLeft: 24 + ariThread.orbGap,
    maxWidth: ariThread.bubbleMaxWidth,
  },
  // #4599 one card — 12×14 padding; the header sits at the top.
  inner: {
    paddingHorizontal: ariCardTokens.padH,
    paddingVertical: ariCardTokens.padV,
  },
  fields: {
    marginTop: 8,
    gap: 4,
  },
  fieldRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  fieldLabel: {
    fontSize: FIELD_LABEL_FONT,
    lineHeight: 14,
    color: color.text3,
    letterSpacing: 0.1,
  },
  fieldValue: {
    fontSize: FIELD_VALUE_FONT,
    lineHeight: 17,
    color: color.text1,
    marginLeft: space[2],
    flexShrink: 1,
  },
  // ----- cover band --------------------------------------------------------
  coverWrap: {
    marginTop: 8,
    marginBottom: 10,
  },
  coverBand: {
    height: ariThread.coverBandH, // 132
    borderRadius: radius.md,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  coverBandEmpty: {
    backgroundColor: materials.pane.solidFill, // opaque on every platform
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.line,
    gap: 6,
  },
  coverBandFilled: {
    backgroundColor: materials.pane.solidFill,
  },
  coverBandBusy: {
    backgroundColor: materials.pane.solidFill,
    gap: 8,
  },
  coverImage: {
    ...StyleSheet.absoluteFillObject,
  },
  coverVideoFallback: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  playDisc: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: scrim.modal,
    alignItems: "center",
    justifyContent: "center",
  },
  coverPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: ariThread.controlSize,
    paddingHorizontal: 14,
    borderRadius: radius.full,
    backgroundColor: color.fill.tile,
    borderWidth: 1,
    borderColor: color.line,
  },
  coverPillLabel: {
    fontSize: ariThread.chipFont,
    lineHeight: ariThread.chipLine,
    fontWeight: "500",
    color: color.text2,
  },
  coverSubLabel: {
    fontSize: typeTokens.label.fontSize,
    lineHeight: typeTokens.label.lineHeight,
    color: color.text3,
  },
  coverErrorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
  },
  coverBusyLabel: {
    fontSize: typeTokens.label.fontSize,
    lineHeight: typeTokens.label.lineHeight,
    color: color.text2,
  },
  coverTypeChip: {
    position: "absolute",
    left: 8,
    bottom: 8,
    height: 22,
    paddingHorizontal: 8,
    borderRadius: radius.full,
    backgroundColor: scrim.modal,
    alignItems: "center",
    justifyContent: "center",
  },
  coverTypeChipText: {
    fontSize: typeTokens.label.fontSize,
    lineHeight: typeTokens.label.lineHeight,
    color: color.textStrong,
    fontWeight: "600",
  },
  coverControls: {
    position: "absolute",
    right: 8,
    bottom: 8,
    flexDirection: "row",
    gap: 6,
  },
  coverDisc: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: scrim.modal,
    alignItems: "center",
    justifyContent: "center",
  },
  // ----- Q7 create-time "Create & attach" inline confirm -------------------
  createAttachRow: {
    marginTop: 8,
    backgroundColor: color.fill.inset,
    borderRadius: radius.md,
    padding: space[4],
    gap: 8,
  },
  createAttachText: {
    fontSize: typeTokens.label.fontSize,
    lineHeight: typeTokens.label.lineHeight,
    color: color.text2,
  },
  createAttachName: {
    fontWeight: "600",
    color: color.text1,
  },
  createAttachActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 6,
  },
  createAttachCancel: {
    height: ariThread.controlSize,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
    borderWidth: 1,
  },
  // #4599 one card — the fill comes from the theme (primaryFill).
  createAttachConfirm: {
    height: ariThread.controlSize,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  // ----- delete variant ----------------------------------------------------
  assuranceRow: {
    marginTop: 10,
    backgroundColor: color.fill.inset,
    borderRadius: radius.md,
    padding: space[4],
  },
  assuranceText: {
    fontSize: 13,
    lineHeight: 17,
    color: color.text2,
  },
  skeletonRow: {
    height: 14,
    borderRadius: radius.sm,
    backgroundColor: color.fill.tile,
    width: "90%",
  },
  confirmHelper: {
    marginTop: 10,
    fontSize: typeTokens.label.fontSize,
    lineHeight: typeTokens.label.lineHeight,
    color: color.text3,
  },
  confirmHelperName: {
    fontWeight: "600",
    color: color.text2,
  },
  confirmInput: {
    marginTop: 4,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    paddingHorizontal: 12,
    fontSize: 13,
    color: color.text1,
  },
  proposalError: {
    marginTop: space[2],
    color: color.danger,
    fontSize: typeTokens.caption.fontSize,
    lineHeight: typeTokens.caption.lineHeight,
  },
  // ----- actions -----------------------------------------------------------
  // #4599 one card — the footer: one line per label; when the buttons do not
  // fit side by side the row wraps (stacks) instead of wrapping a label.
  actions: {
    marginTop: 12,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
  },
  actionBtn: {
    height: BUTTON_HEIGHT,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[4],
    flexShrink: 0,
  },
  // Secondary = outline (line colour from the theme).
  cancelBtn: {
    backgroundColor: "transparent",
    borderWidth: 1,
  },
  // Ghost = text only, for the extra action when Edit is the secondary; it
  // sits on its own row under the primary + secondary pair.
  ghostRow: {
    marginTop: space[1],
    flexDirection: "row",
    justifyContent: "center",
  },
  ghostBtn: {
    backgroundColor: "transparent",
    paddingHorizontal: space[2],
  },
  // Primary = the paper pill (fill from the theme); takes the rest of the row.
  confirmBtn: {
    flexGrow: 1,
    maxWidth: Platform.OS === "web" ? PRIMARY_MAX_WIDTH_WEB : undefined,
    overflow: "hidden",
  },
  // ORCH-1103 — destructive action wears red, the one departure from userBubble.
  deleteBtn: {
    flexGrow: 1,
    backgroundColor: color.danger,
    maxWidth: Platform.OS === "web" ? PRIMARY_MAX_WIDTH_WEB : undefined,
    overflow: "hidden",
  },
  deleteBtnDisabled: {
    backgroundColor: color.fill.tile,
    opacity: 0.4,
  },
  cancelText: {
    fontSize: BUTTON_FONT,
    fontWeight: "600",
    color: color.text1,
    letterSpacing: -0.1,
  },
  confirmText: {
    fontSize: BUTTON_FONT,
    fontWeight: "700",
    letterSpacing: -0.1,
  },
  deleteText: {
    fontSize: 14, // MUST stay >=14/600 to clear the 3:1 large-text bar (3.76:1)
    fontWeight: "600",
    color: color.textStrong,
    letterSpacing: -0.1,
  },
  deleteTextDisabled: {
    color: color.text3,
  },
  btnPressed: {
    opacity: 0.85,
  },
  btnDisabled: {
    opacity: 0.4,
  },
});

export default ToolProposalCard;
