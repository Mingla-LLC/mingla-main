// #4928 — the brand's own campaign sender, lifted out of marketing-send so Blasts and the
// unfinished-checkout reminders share one copy (spec §4.0 (c)). It lives beside senders.ts, not
// inside it: senders.ts resolves Mingla's own senders from env at import time, and marketing-send
// must load without env access (its CI suites run without --allow-env). No env, no I/O here.
//
// From: "{Brand} <{slug}@campaigns.usemingla.com>" on the dedicated campaign domain (transactional
// mail stays on the apex domain). Reply-To: the brand's contact_email when it has one, else Mingla
// support (#2485: a reply must reach a human, never the unmonitored campaign alias).

export const CAMPAIGN_SENDER_DOMAIN = "campaigns.usemingla.com";
export const CAMPAIGN_FALLBACK_REPLY_TO = "support@usemingla.com";

// #4962 (D12) — the stable two-tier set for host promotional mail. Established brands send from
// campaigns.; new brands and brands on probation after a hold from updates. Mingla's own Admin
// campaigns go from news. when news_domain_mode is on. Nothing is rotated, per blast or per host.
// INVARIANT I-SENDER-DOMAIN-ALLOWLIST: every campaign-path From domain comes from
// CAMPAIGN_SENDER_DOMAINS or NEWS_SENDER_DOMAIN (Deno suite
// marketing-send/issue_4962_deliverability_paths.implementor.test.ts S-1 and S-2; SQL CHECKs refuse
// any other value).
export const UPDATES_SENDER_DOMAIN = "updates.usemingla.com";
export const CAMPAIGN_SENDER_DOMAINS = [CAMPAIGN_SENDER_DOMAIN, UPDATES_SENDER_DOMAIN] as const;
export type CampaignSenderDomain = typeof CAMPAIGN_SENDER_DOMAINS[number];
export const NEWS_SENDER_DOMAIN = "news.usemingla.com";

/** True when `value` is one of the host promotional sending domains. */
export function isCampaignSenderDomain(value: unknown): value is CampaignSenderDomain {
  return typeof value === "string" &&
    (CAMPAIGN_SENDER_DOMAINS as readonly string[]).includes(value);
}

/** Non-alphanumeric runs removed, lower-cased, at most 32 characters. */
export function campaignSenderLocalPart(input: string | null | undefined): string {
  const raw = (input ?? "").toLowerCase().trim();
  return raw.replace(/[^a-z0-9]+/g, "").slice(0, 32);
}

export interface BrandCampaignSender {
  /** RFC 5322 From header (`Name <addr>`), not HTML. */
  fromHeader: string;
  fromDisplay: string;
  fromAddress: string;
  /** #4962 — the sending domain the From uses (one of CAMPAIGN_SENDER_DOMAINS). */
  domain: CampaignSenderDomain;
  replyTo: string;
  replyToIsBrand: boolean;
}

export function brandCampaignSender(brand: {
  name: string | null | undefined;
  slug: string | null | undefined;
  contactEmail: string | null | undefined;
}, domain: string = CAMPAIGN_SENDER_DOMAIN): BrandCampaignSender {
  if (!isCampaignSenderDomain(domain)) throw new Error("campaign_sender_domain_not_allowed");
  const fromDisplay = brand.name ?? "Mingla brand";
  const local = campaignSenderLocalPart(brand.slug ?? fromDisplay);
  if (local.length === 0) throw new Error("campaign_sender_local_part_empty");
  const fromAddress = `${local}@${domain}`;
  const contact = (brand.contactEmail ?? "").trim();
  const replyToIsBrand = contact.includes("@");
  return {
    fromHeader: `${fromDisplay} <${fromAddress}>`,
    fromDisplay,
    fromAddress,
    domain,
    replyTo: replyToIsBrand ? contact : CAMPAIGN_FALLBACK_REPLY_TO,
    replyToIsBrand,
  };
}
