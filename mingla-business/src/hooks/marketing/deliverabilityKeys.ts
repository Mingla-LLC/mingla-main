/**
 * #4962 — query keys for the email-deliverability reads. One key per entity
 * (Constitution #4). Kept in their own file so the shared marketingKeys factory
 * stays untouched; every key nests under ["marketing"], so
 * invalidating marketingKeys.all refreshes them too.
 */

export const deliverabilityKeys = {
  all: ["marketing", "deliverability"] as const,
  brandHealth: (brandId: string): readonly unknown[] =>
    ["marketing", "deliverability", "brand-health", brandId] as const,
  campaignProgress: (campaignId: string): readonly unknown[] =>
    ["marketing", "deliverability", "campaign-progress", campaignId] as const,
  listHealth: (brandId: string): readonly unknown[] =>
    ["marketing", "deliverability", "list-health", brandId] as const,
  peopleStatus: (brandId: string, idsKey: string): readonly unknown[] =>
    ["marketing", "deliverability", "people-status", brandId, idsKey] as const,
  pacingEstimate: (brandId: string, recipients: number): readonly unknown[] =>
    ["marketing", "deliverability", "pacing-estimate", brandId, recipients] as const,
  sendingAddress: (brandId: string): readonly unknown[] =>
    ["marketing", "deliverability", "sending-address", brandId] as const,
};
