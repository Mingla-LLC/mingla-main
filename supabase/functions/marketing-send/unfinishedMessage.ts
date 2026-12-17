// #4928 S4 — Message / Message all to unfinished checkouts (D11-A), the send_unfinished_v1 action.
//
// Its own lane on purpose: every other Blast audience keeps its sealed quote / confirm / claim path
// byte for byte. Here the host never sees a contact (D6-B):
//   1. prepare (SQL, service role) checks the Blast rank and the switch, and makes one campaign per
//      method left on, in one group whose id is the client request id (a repeat is a replay);
//   2. for each campaign, the service role resolves the people whose best method among the group's
//      methods is this one (push, then email, then SMS), with only that address;
//   3. each person is claimed under their record's lock just before the provider call (still
//      waiting, unpaid, still this method, one per person per group), which writes the ledger row,
//      a marketing_messages row with NO contact, and skips their next automatic reminder;
//   4. the provider answer is recorded (a failure puts the skipped reminder back), then the
//      campaign is closed sent / failed.
// The Finish booking link is a fresh resume token per person, behind a Mingla short link whose
// click row is link_kind 'finish' (campaign members read only 'content' rows, so the token never
// reaches a host).
import { escapeHtml } from "../_shared/email/escape.ts";
import { renderShell } from "../_shared/email/shell.ts";
import {
  formatReminderWhen,
  renderSolidButton,
} from "../_shared/email/templates/unfinishedCheckoutReminder.ts";

export type UnfinishedMethod = "push" | "email" | "sms";
export const UNFINISHED_METHOD_ORDER: readonly UnfinishedMethod[] = ["push", "email", "sms"];

export interface UnfinishedMethodsInput {
  email?: { subject: string; body: string };
  sms?: { body: string };
  push?: { title: string; body: string };
}

export interface UnfinishedSendBody {
  client_request_id: string;
  event_id: string;
  unfinished_ids: string[] | null;
  methods: UnfinishedMethodsInput;
}

export interface UnfinishedRecipient {
  unfinishedId: string;
  channel: UnfinishedMethod;
  firstName: string | null;
  email: string | null;
  phone: string | null;
  userId: string | null;
  eventId: string;
  eventTitle: string | null;
  eventTimezone: string | null;
  eventSlug: string | null;
  startsAt: string | null;
  cartLabel: string;
  brandId: string;
  brandName: string | null;
  brandSlug: string | null;
  brandContactEmail: string | null;
}

export interface PreparedGroup {
  replay: boolean;
  groupId: string;
  campaigns: Array<{ id: string; channel: UnfinishedMethod; status: string }>;
}

export type ProviderAnswer = { ok: true } | { ok: false; error: string };

export interface UnfinishedDeps {
  prepare(actorId: string, body: UnfinishedSendBody): Promise<PreparedGroup>;
  recipients(campaignId: string): Promise<UnfinishedRecipient[]>;
  begin(campaignId: string, unfinishedId: string, tokenHash: string): Promise<
    { ledgerId: string; messageId: string | null } | null
  >;
  finish(ledgerId: string, ok: boolean, reason: string | null): Promise<void>;
  finalize(campaignId: string): Promise<string>;
  /** A short link (link_kind 'finish') to the Finish booking URL, tied to the message row. */
  shortLink(campaignId: string, messageId: string | null, destination: string): Promise<string>;
  signUnsubscribe(email: string, brandId: string, ledgerId: string): Promise<string>;
  sendEmail(input: {
    to: string;
    from: string;
    replyTo: string;
    subject: string;
    html: string;
    text: string;
    unsubscribeUrl: string;
    idempotencyKey: string;
  }): Promise<ProviderAnswer>;
  sendSms(input: { to: string; brandName: string; message: string }): Promise<ProviderAnswer>;
  sendPush(input: {
    userId: string;
    title: string;
    body: string;
    brandName: string;
    brandSlug: string | null;
    eventSlug: string | null;
    campaignId: string;
  }): Promise<ProviderAnswer>;
  sender(brand: { name: string; slug: string | null; contactEmail: string | null }): {
    fromHeader: string;
    replyTo: string;
  };
  live: boolean;
  webOrigin: string;
  unsubscribeOrigin: string;
  randomToken(): string;
  sha256Hex(input: string): Promise<string>;
  log(message: string): void;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FOOTER_ADDRESS = "700 Corporate Center Dr, Raleigh, NC 27607, USA";
export const SUPPORT_EMAIL = "support@usemingla.com";

/** Validates the request body. Returns null when anything is off (the caller answers 400). */
export function parseUnfinishedSendBody(raw: unknown): UnfinishedSendBody | null {
  if (raw === null || typeof raw !== "object") return null;
  const b = raw as Record<string, unknown>;
  if (typeof b.client_request_id !== "string" || !UUID_RE.test(b.client_request_id)) return null;
  if (typeof b.event_id !== "string" || !UUID_RE.test(b.event_id)) return null;
  let ids: string[] | null = null;
  if (b.unfinished_ids !== undefined && b.unfinished_ids !== null) {
    if (
      !Array.isArray(b.unfinished_ids) || b.unfinished_ids.length === 0 ||
      b.unfinished_ids.length > 500 ||
      !b.unfinished_ids.every((id) => typeof id === "string" && UUID_RE.test(id))
    ) return null;
    ids = b.unfinished_ids as string[];
  }
  const m = b.methods;
  if (m === null || typeof m !== "object") return null;
  const methods: UnfinishedMethodsInput = {};
  const mm = m as Record<string, unknown>;
  for (const key of Object.keys(mm)) {
    if (!UNFINISHED_METHOD_ORDER.includes(key as UnfinishedMethod)) return null;
  }
  const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
  if (mm.email !== undefined) {
    const e = mm.email as Record<string, unknown> | null;
    const subject = str(e?.subject);
    const body = str(e?.body);
    if (subject === null || body === null || subject.trim() === "" || body.trim() === "") return null;
    methods.email = { subject, body };
  }
  if (mm.sms !== undefined) {
    const body = str((mm.sms as Record<string, unknown> | null)?.body);
    if (body === null || body.trim() === "") return null;
    methods.sms = { body };
  }
  if (mm.push !== undefined) {
    const p = mm.push as Record<string, unknown> | null;
    const body = str(p?.body);
    const title = str(p?.title) ?? "";
    if (body === null || body.trim() === "") return null;
    methods.push = { title, body };
  }
  if (Object.keys(methods).length === 0) return null;
  return { client_request_id: b.client_request_id, event_id: b.event_id, unfinished_ids: ids, methods };
}

export interface TokenValues {
  first_name: string;
  event: string;
  date: string;
  cart: string;
  brand: string;
  finish_link: string;
}

export function tokenValues(r: UnfinishedRecipient, finishLink: string): TokenValues {
  const when = formatReminderWhen(r.startsAt, r.eventTimezone);
  return {
    first_name: r.firstName && r.firstName.trim().length > 0 ? r.firstName.trim() : "there",
    event: r.eventTitle && r.eventTitle.trim().length > 0 ? r.eventTitle.trim() : "your event",
    date: when ?? "the day",
    cart: r.cartLabel,
    brand: r.brandName && r.brandName.trim().length > 0 ? r.brandName.trim() : "the organiser",
    finish_link: finishLink,
  };
}

/** Replaces {first_name} {event} {date} {cart} {brand} {finish_link}; any other brace stays as typed. */
export function fillTokens(text: string, values: TokenValues, encode: (v: string) => string = (v) => v): string {
  return text.replace(/\{(first_name|event|date|cart|brand|finish_link)\}/g, (_m, key: keyof TokenValues) =>
    encode(values[key])
  );
}

/** The host's email in Mingla's fixed frame: paragraphs, and the link as the one solid button. */
export function renderUnfinishedMessageEmail(input: {
  subject: string;
  body: string;
  values: TokenValues;
  brandName: string;
  unsubscribeUrl: string;
}): { subject: string; html: string; text: string } {
  const subject = fillTokens(input.subject, input.values).replace(/[\r\n]+/g, " ").trim();
  const paragraphs = input.body.replace(/\r\n/g, "\n").split(/\n{2,}/).map((p) => p.trim()).filter((p) => p.length > 0);
  let button = false;
  const htmlParts = paragraphs.map((p) => {
    if (p === "{finish_link}") {
      button = true;
      return `<p style="margin:24px 0;">${renderSolidButton("Finish booking", input.values.finish_link)}</p>`;
    }
    const inner = escapeHtml(p).replace(/\n/g, "<br>").replace(
      /\{(first_name|event|date|cart|brand|finish_link)\}/g,
      (_m, key: keyof TokenValues) =>
        key === "finish_link"
          ? `<a href="${escapeHtml(input.values.finish_link)}" style="color:#111110;font-weight:600;">Finish booking</a>`
          : escapeHtml(input.values[key]),
    );
    return `<p style="margin:0 0 16px 0;">${inner}</p>`;
  });
  if (!button && !input.body.includes("{finish_link}")) {
    htmlParts.push(`<p style="margin:24px 0;">${renderSolidButton("Finish booking", input.values.finish_link)}</p>`);
  }
  const sentFor = `Sent for ${input.brandName} because you started a checkout on Mingla.`;
  const html = renderShell({
    preheader: subject,
    bodyHtml: htmlParts.join(""),
    supportEmail: SUPPORT_EMAIL,
    footerAddress: FOOTER_ADDRESS,
    footerFollowLineHtml: escapeHtml(sentFor),
    unsubscribeUrl: input.unsubscribeUrl,
  });
  const textBody = fillTokens(input.body, input.values);
  const text = [
    textBody.includes(input.values.finish_link) ? textBody : `${textBody}\n\nFinish booking: ${input.values.finish_link}`,
    "",
    "--",
    sentFor,
    `Don't want these emails? Unsubscribe: ${input.unsubscribeUrl}`,
  ].join("\n");
  return { subject, html, text };
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes, base64url (43 characters; the resume function accepts 32 to 200). */
export function randomResumeToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export interface UnfinishedSendResult {
  groupId: string;
  replay: boolean;
  sent: number;
  failed: number;
  dropped: number;
  previewSkipped: number;
  byMethod: Record<UnfinishedMethod, number>;
}

/**
 * Runs one Message / Message all. Throws only before anything is sent (prepare); every per-person
 * failure is recorded and counted, never thrown.
 */
export async function runUnfinishedSend(
  actorId: string,
  body: UnfinishedSendBody,
  deps: UnfinishedDeps,
): Promise<UnfinishedSendResult> {
  const group = await deps.prepare(actorId, body);
  const result: UnfinishedSendResult = {
    groupId: group.groupId,
    replay: group.replay,
    sent: 0,
    failed: 0,
    dropped: 0,
    previewSkipped: 0,
    byMethod: { push: 0, email: 0, sms: 0 },
  };
  if (group.replay) return result;
  // Push first, then email, then SMS: the order of the best method.
  const campaigns = [...group.campaigns].sort((a, b) =>
    UNFINISHED_METHOD_ORDER.indexOf(a.channel) - UNFINISHED_METHOD_ORDER.indexOf(b.channel)
  );
  for (const campaign of campaigns) {
    let people: UnfinishedRecipient[] = [];
    try {
      people = await deps.recipients(campaign.id);
    } catch (error) {
      deps.log(`[marketing-send:unfinished] recipients_failed ${campaign.id} ${String(error)}`);
    }
    for (const person of people) {
      if (person.channel !== campaign.channel) continue;
      const token = deps.randomToken();
      const finishUrl = `${deps.webOrigin.replace(/\/+$/, "")}/checkout/${person.eventId}?resume=${token}`;
      let claim: { ledgerId: string; messageId: string | null } | null = null;
      try {
        claim = await deps.begin(campaign.id, person.unfinishedId, await deps.sha256Hex(token));
      } catch (error) {
        deps.log(`[marketing-send:unfinished] begin_failed ${String(error)}`);
      }
      if (claim === null) {
        // Paid, stopped being reachable by this method, already messaged in this group, or out
        // of texts since the recipients were read: nothing is sent (SC-F3).
        result.dropped += 1;
        continue;
      }
      if (!deps.live) {
        await deps.finish(claim.ledgerId, false, "preview_skipped");
        result.previewSkipped += 1;
        continue;
      }
      let answer: ProviderAnswer = { ok: false, error: "provider_failed" };
      try {
        const brandName = person.brandName ?? "Mingla";
        if (campaign.channel === "email" && body.methods.email && person.email) {
          const link = await deps.shortLink(campaign.id, claim.messageId, finishUrl);
          const values = tokenValues(person, link);
          const unsubscribeUrl = `${deps.unsubscribeOrigin.replace(/\/+$/, "")}/${await deps.signUnsubscribe(
            person.email,
            person.brandId,
            claim.ledgerId,
          )}`;
          const rendered = renderUnfinishedMessageEmail({
            subject: body.methods.email.subject,
            body: body.methods.email.body,
            values,
            brandName,
            unsubscribeUrl,
          });
          const sender = deps.sender({ name: brandName, slug: person.brandSlug, contactEmail: person.brandContactEmail });
          answer = await deps.sendEmail({
            to: person.email,
            from: sender.fromHeader,
            replyTo: sender.replyTo,
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
            unsubscribeUrl,
            idempotencyKey: `unfinished-message-${claim.ledgerId}`,
          });
        } else if (campaign.channel === "sms" && body.methods.sms && person.phone) {
          const link = await deps.shortLink(campaign.id, claim.messageId, finishUrl);
          answer = await deps.sendSms({
            to: person.phone,
            brandName,
            message: fillTokens(body.methods.sms.body, tokenValues(person, link)).trim(),
          });
        } else if (campaign.channel === "push" && body.methods.push && person.userId) {
          const values = tokenValues(person, finishUrl);
          answer = await deps.sendPush({
            userId: person.userId,
            title: fillTokens(body.methods.push.title, values).trim() || values.event,
            body: fillTokens(body.methods.push.body, { ...values, finish_link: "" }).trim(),
            brandName,
            brandSlug: person.brandSlug,
            eventSlug: person.eventSlug,
            campaignId: campaign.id,
          });
        } else {
          answer = { ok: false, error: "no_address" };
        }
      } catch (error) {
        deps.log(`[marketing-send:unfinished] provider_threw ${String(error)}`);
        answer = { ok: false, error: "provider_failed" };
      }
      await deps.finish(claim.ledgerId, answer.ok, answer.ok ? null : answer.error);
      if (answer.ok) {
        result.sent += 1;
        result.byMethod[campaign.channel] += 1;
      } else {
        result.failed += 1;
      }
    }
    await deps.finalize(campaign.id);
  }
  return result;
}
