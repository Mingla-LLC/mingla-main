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
  replyTo: string;
  replyToIsBrand: boolean;
}

export function brandCampaignSender(brand: {
  name: string | null | undefined;
  slug: string | null | undefined;
  contactEmail: string | null | undefined;
}): BrandCampaignSender {
  const fromDisplay = brand.name ?? "Mingla brand";
  const local = campaignSenderLocalPart(brand.slug ?? fromDisplay);
  if (local.length === 0) throw new Error("campaign_sender_local_part_empty");
  const fromAddress = `${local}@${CAMPAIGN_SENDER_DOMAIN}`;
  const contact = (brand.contactEmail ?? "").trim();
  const replyToIsBrand = contact.includes("@");
  return {
    fromHeader: `${fromDisplay} <${fromAddress}>`,
    fromDisplay,
    fromAddress,
    replyTo: replyToIsBrand ? contact : CAMPAIGN_FALLBACK_REPLY_TO,
    replyToIsBrand,
  };
}
