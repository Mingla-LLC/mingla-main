// #4959 §9 — who an Admin campaign may be sent from. The server builds the list for the caller on every
// from_options, create, test send and claim; anything else is refused (from_not_allowed). Nothing here sends.
//
// Every option sends From "<name> <<local>@campaigns.usemingla.com>", the domain whose opens and clicks are
// tracked (#2714, #4419), with a Reply-To that reaches a person (#2485):
//   mingla (default)   Mingla <hello@campaigns…>            replies noreply@usemingla.com (unchanged)
//   creators/locals/   Mingla Creators / Locals / Hosts      replies the team inbox once it exists
//   hosts                                                    (TEAM_MAILBOXES_EXIST), else info@usemingla.com
//   seth               Seth at Mingla <seth@campaigns…>      replies seth@usemingla.com; offered ONLY to
//                                                            seth@usemingla.com (Seth, 18 Dec, Q1)
//   own                You (<name>)                          replies the person's own usemingla.com address
//   shared:<address>   <label>                               replies that address (switched on by an admin)
//
// Invariant I-4959-CAMPAIGN-DOMAIN (declared in issue_4959_email_audiences.implementor.test.ts), re-declared by
// #4962 (Q3/D12): an Admin campaign From is on news.usemingla.com when news_domain_mode is on, else on
// campaigns.usemingla.com; never the apex, never a host-controlled domain; and it comes from this server-built
// list only. The domain is a parameter here (the caller reads the setting); the default is campaigns.
import { allowedFrom, type SenderChoices } from "./gmailSend.ts";
import { FALLBACK_REPLY_TO, TEAM_MAILBOXES_EXIST } from "../_shared/formsSenders.ts";
import {
  CAMPAIGN_SENDER_DOMAIN,
  campaignSenderLocalPart,
  NEWS_SENDER_DOMAIN,
} from "../_shared/email/brandCampaignSender.ts";

/** #4962 — the two domains an Admin campaign may send from. */
export type AdminCampaignDomain = typeof CAMPAIGN_SENDER_DOMAIN | typeof NEWS_SENDER_DOMAIN;
export function adminCampaignDomain(newsDomainOn: boolean): AdminCampaignDomain {
  return newsDomainOn ? NEWS_SENDER_DOMAIN : CAMPAIGN_SENDER_DOMAIN;
}

export const DEFAULT_SENDER_KEY = "mingla";
export const SETH_ADDRESS = "seth@usemingla.com";
export const MANAGE_SENDERS_HREF = "#/work-settings?tab=senders";

export type CampaignSenderKind = "mingla" | "named" | "own" | "shared";

export interface CampaignSenderOption {
  key: string;
  label: string;
  from_name: string;
  from_email: string;
  reply_to: string;
  kind: CampaignSenderKind;
}

const NAMED: Array<{ key: string; name: string; local: string }> = [
  { key: "creators", name: "Mingla Creators", local: "creators" },
  { key: "locals", name: "Mingla Locals", local: "locals" },
  // The Admin label ("Mingla Hosts"), not formsSenders' "Mingla" (spec C15).
  { key: "hosts", name: "Mingla Hosts", local: "hosts" },
];

function campaignAddress(local: string, domain: AdminCampaignDomain = CAMPAIGN_SENDER_DOMAIN): string | null {
  const part = campaignSenderLocalPart(local);
  return part ? `${part}@${domain}` : null;
}

function teamReplyTo(local: string): string {
  return TEAM_MAILBOXES_EXIST ? `${local}@usemingla.com` : FALLBACK_REPLY_TO;
}

/** The sender options for one person, in display order. Mingla is always first. */
export function campaignSenderOptions(input: {
  callerEmail: string | null | undefined;
  choices: SenderChoices | null;
  /** #4962 — campaigns. (default) or news. (news_domain_mode on). */
  domain?: AdminCampaignDomain;
}): CampaignSenderOption[] {
  const caller = String(input.callerEmail ?? "").trim().toLowerCase();
  const domain: AdminCampaignDomain = input.domain === NEWS_SENDER_DOMAIN ? NEWS_SENDER_DOMAIN : CAMPAIGN_SENDER_DOMAIN;
  const out: CampaignSenderOption[] = [{
    key: DEFAULT_SENDER_KEY,
    label: "Mingla",
    from_name: "Mingla",
    from_email: `hello@${domain}`,
    reply_to: "noreply@usemingla.com",
    kind: "mingla",
  }];
  for (const named of NAMED) {
    out.push({
      key: named.key,
      label: named.name,
      from_name: named.name,
      from_email: `${named.local}@${domain}`,
      reply_to: teamReplyTo(named.local),
      kind: "named",
    });
  }
  if (caller === SETH_ADDRESS) {
    out.push({
      key: "seth",
      label: "Seth at Mingla",
      from_name: "Seth at Mingla",
      from_email: `seth@${domain}`,
      reply_to: SETH_ADDRESS,
      kind: "named",
    });
  }
  // Own and shared: the same rule card email uses (allowedFrom: company domain only, shared ones switched on).
  for (const choice of allowedFrom(input.choices)) {
    const email = campaignAddress(choice.address.split("@")[0], domain);
    if (!email) continue;
    if (choice.kind === "own") {
      out.push({
        key: "own",
        label: `You (${choice.name})`,
        from_name: choice.name,
        from_email: email,
        reply_to: choice.address,
        kind: "own",
      });
    } else {
      out.push({
        key: `shared:${choice.address}`,
        label: choice.name,
        from_name: choice.name,
        from_email: email,
        reply_to: choice.address,
        kind: "shared",
      });
    }
  }
  return out;
}

/** The option asked for, or from_not_allowed. Nothing asked: Mingla. */
export function resolveCampaignSender(
  asked: unknown,
  options: CampaignSenderOption[],
): CampaignSenderOption {
  const key = asked === undefined || asked === null || asked === ""
    ? DEFAULT_SENDER_KEY
    : typeof asked === "string" ? asked.trim().toLowerCase() : "";
  const hit = options.find((option) => option.key === key);
  if (!hit) throw new Error("from_not_allowed");
  return hit;
}

/**
 * §9.3 — before each batch: is the sender this campaign was reviewed with still allowed for the person who
 * created it? Mingla and the three team names always are; Seth at Mingla only for Seth; own while it is still
 * their own address; shared while an admin keeps it switched on. Never a fallback to another sender.
 */
export function senderStillAllowed(
  stored: { from_key?: string | null; from_email?: string | null },
  facts: { senderEmail: string | null; enabledShared: ReadonlySet<string> },
): boolean {
  const key = String(stored.from_key ?? "");
  if (!key || key === DEFAULT_SENDER_KEY) return true;
  if (NAMED.some((named) => named.key === key)) return true;
  const senderEmail = String(facts.senderEmail ?? "").trim().toLowerCase();
  if (key === "seth") return senderEmail === SETH_ADDRESS;
  if (key === "own") {
    if (!/^[a-z0-9._%+-]+@usemingla\.com$/.test(senderEmail)) return false;
    // #4962 — a campaign reviewed before or after news. went on keeps the domain it was reviewed with.
    const storedEmail = String(stored.from_email ?? "").trim().toLowerCase();
    return ([CAMPAIGN_SENDER_DOMAIN, NEWS_SENDER_DOMAIN] as const).some((domain) => {
      const expected = campaignAddress(senderEmail.split("@")[0], domain);
      return Boolean(expected) && expected === storedEmail;
    });
  }
  if (key.startsWith("shared:")) return facts.enabledShared.has(key.slice("shared:".length));
  return false;
}

/** Does this stored key need the creator's address or the shared list to be re-checked? */
export function senderNeedsFacts(fromKey: string | null | undefined): boolean {
  const key = String(fromKey ?? "");
  return key === "seth" || key === "own" || key.startsWith("shared:");
}
