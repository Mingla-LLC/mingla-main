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
// Invariant I-4959-CAMPAIGN-DOMAIN (declared in issue_4959_email_audiences.implementor.test.ts): every campaign
// From is on campaigns.usemingla.com and comes from this server-built list only.
import { allowedFrom, type SenderChoices } from "./gmailSend.ts";
import { FALLBACK_REPLY_TO, TEAM_MAILBOXES_EXIST } from "../_shared/formsSenders.ts";
import { CAMPAIGN_SENDER_DOMAIN, campaignSenderLocalPart } from "../_shared/email/brandCampaignSender.ts";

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

function campaignAddress(local: string): string | null {
  const part = campaignSenderLocalPart(local);
  return part ? `${part}@${CAMPAIGN_SENDER_DOMAIN}` : null;
}

function teamReplyTo(local: string): string {
  return TEAM_MAILBOXES_EXIST ? `${local}@usemingla.com` : FALLBACK_REPLY_TO;
}

/** The sender options for one person, in display order. Mingla is always first. */
export function campaignSenderOptions(input: {
  callerEmail: string | null | undefined;
  choices: SenderChoices | null;
}): CampaignSenderOption[] {
  const caller = String(input.callerEmail ?? "").trim().toLowerCase();
  const out: CampaignSenderOption[] = [{
    key: DEFAULT_SENDER_KEY,
    label: "Mingla",
    from_name: "Mingla",
    from_email: `hello@${CAMPAIGN_SENDER_DOMAIN}`,
    reply_to: "noreply@usemingla.com",
    kind: "mingla",
  }];
  for (const named of NAMED) {
    out.push({
      key: named.key,
      label: named.name,
      from_name: named.name,
      from_email: `${named.local}@${CAMPAIGN_SENDER_DOMAIN}`,
      reply_to: teamReplyTo(named.local),
      kind: "named",
    });
  }
  if (caller === SETH_ADDRESS) {
    out.push({
      key: "seth",
      label: "Seth at Mingla",
      from_name: "Seth at Mingla",
      from_email: `seth@${CAMPAIGN_SENDER_DOMAIN}`,
      reply_to: SETH_ADDRESS,
      kind: "named",
    });
  }
  // Own and shared: the same rule card email uses (allowedFrom: company domain only, shared ones switched on).
  for (const choice of allowedFrom(input.choices)) {
    const email = campaignAddress(choice.address.split("@")[0]);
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
    const expected = campaignAddress(senderEmail.split("@")[0]);
    return Boolean(expected) && expected === String(stored.from_email ?? "").trim().toLowerCase();
  }
  if (key.startsWith("shared:")) return facts.enabledShared.has(key.slice("shared:".length));
  return false;
}

/** Does this stored key need the creator's address or the shared list to be re-checked? */
export function senderNeedsFacts(fromKey: string | null | undefined): boolean {
  const key = String(fromKey ?? "");
  return key === "seth" || key === "own" || key.startsWith("shared:");
}
