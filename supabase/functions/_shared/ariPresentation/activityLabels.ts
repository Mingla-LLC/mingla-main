// Issue #4637 — owner-safe activity labels for every inline read capability.
//
// MINGLA-INVARIANT: I-ARI-ACTIVITY-DETAIL-OWNER-SAFE | issue #4637 | Activity detail is selected from this closed owner-copy registry; a raw tool name, code, id, or contact value is never rendered as progress. Enforced by supabase/functions/agent-chat/__tests__/issue_4637_activity_detail.implementor.test.ts.

import { AGENT_TOOLS, READ_ONLY_TOOL_NAMES } from "../agentTools.ts";

export const ARI_ACTIVITY_LABEL_KEYS = [
  "reading_brand",
  "reading_message",
  "checking_events",
  "checking_sales",
  "checking_orders",
  "checking_discounts",
  "checking_website",
  "checking_team",
  "checking_settings",
  "checking_guide",
  "searching_public",
  "planning",
  "writing_answer",
  "checking_facts",
  "preparing_card",
  "retrying",
] as const;

export type AriActivityLabelKey = typeof ARI_ACTIVITY_LABEL_KEYS[number];

export interface AriReadToolActivity {
  label_key: AriActivityLabelKey;
  label: string;
}

const EXACT: Readonly<Record<string, AriReadToolActivity>> = Object.freeze({
  list_events: { label_key: "checking_events", label: "Finding your events" },
  get_event_settings: {
    label_key: "checking_settings",
    label: "Checking this event's settings",
  },
  list_event_orders: {
    label_key: "checking_orders",
    label: "Looking at ticket orders",
  },
  get_event_order_reconciliation: {
    label_key: "checking_sales",
    label: "Checking ticket sales",
  },
  list_discounts: {
    label_key: "checking_discounts",
    label: "Checking discount codes",
  },
  get_payout_status: {
    label_key: "checking_settings",
    label: "Checking your payouts",
  },
  get_brand_balances_reports: {
    label_key: "checking_settings",
    label: "Checking your payouts",
  },
  get_brand_analytics: {
    label_key: "checking_sales",
    label: "Checking your results",
  },
  get_listing_conversion: {
    label_key: "checking_website",
    label: "Checking page views",
  },
  list_brands: {
    label_key: "reading_brand",
    label: "Reading your brand details",
  },
  get_brand_site: {
    label_key: "checking_website",
    label: "Opening your website",
  },
  get_site_workspace: {
    label_key: "checking_website",
    label: "Opening your website",
  },
  search_public_web: {
    label_key: "searching_public",
    label: "Checking public sources",
  },
  read_public_url: {
    label_key: "searching_public",
    label: "Checking public sources",
  },
  inspect_public_social_profile: {
    label_key: "searching_public",
    label: "Checking public sources",
  },
});

// These tools are read-only for particular server-classified actions. They
// need a registry entry even though their name also owns confirmed writes.
const ACTION_READ_TOOLS = [
  "manage_brand_discovery_currency",
  "manage_stay_inventory",
  "manage_brand_people",
  "manage_event_group_chat",
  "manage_event_door_sale",
  "manage_event_waitlist",
  "manage_event_scanners",
  "manage_marketing_audiences",
  "manage_marketing_templates",
  "manage_ari_history",
  "manage_business_notifications",
  "manage_support_inbox",
  "manage_venue_gallery",
] as const;

function genericActivity(toolName: string): AriReadToolActivity {
  if (/site|website|page/.test(toolName)) {
    return { label_key: "checking_website", label: "Checking your website" };
  }
  if (
    /event|ticket|order|guest|reservation|trip|rsvp|experience/.test(toolName)
  ) {
    return {
      label_key: "checking_events",
      label: "Checking your event records",
    };
  }
  if (/brand|team|people|operator|profile/.test(toolName)) {
    return /team|people|operator/.test(toolName)
      ? { label_key: "checking_team", label: "Checking your team records" }
      : { label_key: "reading_brand", label: "Checking your brand records" };
  }
  if (/payout|balance|refund|installment|money|tax|partner/.test(toolName)) {
    return {
      label_key: "checking_settings",
      label: "Checking your payment records",
    };
  }
  if (/guide/.test(toolName)) {
    return { label_key: "checking_guide", label: "Checking the Mingla guide" };
  }
  return { label_key: "checking_settings", label: "Checking your records" };
}

const registered = new Set<string>([
  ...READ_ONLY_TOOL_NAMES,
  ...ACTION_READ_TOOLS,
]);

/** Every registered inline read tool has one closed, owner-safe label. */
export const READ_TOOL_ACTIVITY: Readonly<Record<string, AriReadToolActivity>> =
  Object.freeze(Object.fromEntries(
    AGENT_TOOLS
      .map((tool) => tool.name)
      .filter((name) => registered.has(name))
      .sort()
      .map((name) => [name, EXACT[name] ?? genericActivity(name)]),
  ));

export function readToolActivity(toolName: string): AriReadToolActivity | null {
  return READ_TOOL_ACTIVITY[toolName] ?? null;
}
