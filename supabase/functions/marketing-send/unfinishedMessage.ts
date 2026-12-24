// #4928 S4 — Message / Message all to unfinished checkouts (D11-A), the send_unfinished_v1 action.
//
// Its own lane on purpose: every other Blast audience keeps its sealed quote / confirm / claim path
// byte for byte. Here the host never sees a contact (D6-B):
//   1. prepare (SQL, service role) checks the Blast rank and the switch, and makes one campaign per
//      method left on, in one group whose id is the client request id. The same id again is a
//      replay (also when two requests race: the second one's 23505 is answered as a replay): it
//      answers every campaign with its status, and any campaign still 'sending' is continued;
//   2. for each campaign still sending, the service role resolves, a page at a time in id order,
//      the people whose best method among the group's methods is this one (push, then email, then
//      SMS), who are not already in this group's ledger and were not messaged by the host in the
//      last unfinished_checkout_host_message_window() (24 h, pending Seth), with only that address;
//   3. each person is claimed under the brand's blast_cap lock and their record's lock just before
//      the provider call (still waiting, unpaid, still this method, inside the allowance, one per
//      person per group and per window), which writes the ledger row, a marketing_messages row
//      with NO contact, and skips their next automatic reminder; a Nigerian text waits for
//      8 AM while its networks drop texts, and the server then sends it (#4931);
//   4. the provider answer is recorded (a failure puts the skipped reminder back), and a campaign
//      with nobody left is closed: sent, failed (every try failed) or cancelled (nobody to try).
// A run stops starting new people when its time budget is spent and answers done:false; the
// client repeats the same request id, which continues where it stopped (nobody is sent twice).
// The Finish booking link (email, SMS) is a fresh resume token per person, behind a Mingla short
// link whose click row is link_kind 'finish' (campaign members read only 'content' rows, so the
// token never reaches a host). Push carries no token: it opens the event in the app.
import { escapeHtml } from "../_shared/email/escape.ts";
import { renderShell } from "../_shared/email/shell.ts";
import {
  formatReminderWhen,
  renderSolidButton,
} from "../_shared/email/templates/unfinishedCheckoutReminder.ts";
import { smsMarketingCountry } from "../_shared/e164Country.ts";
import { ngTextHeldUntil } from "../_shared/ngSmsEmbargo.ts";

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
  /**
   * `payload` is the campaign's stored channel_payload: the words this group was created with.
   * Every run (first or replay) sends those, never the words of the request in hand (S4 test P3-5).
   */
  campaigns: Array<{ id: string; channel: UnfinishedMethod; status: string; payload?: unknown }>;
}

/**
 * The group's own words, by method, from each campaign's stored payload (email: subject and
 * body_text; SMS: body; push: title and body). A method whose campaign carries no readable payload
 * has no words here, so nobody is sent anything by it.
 */
export function groupMethods(group: PreparedGroup): UnfinishedMethodsInput {
  const out: UnfinishedMethodsInput = {};
  const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
  for (const campaign of group.campaigns) {
    const p = campaign.payload !== null && typeof campaign.payload === "object"
      ? campaign.payload as Record<string, unknown>
      : null;
    if (p === null) continue;
    if (campaign.channel === "email") {
      const subject = str(p.subject);
      const body = str(p.body_text) ?? str(p.body_html);
      if (subject !== null && body !== null) out.email = { subject, body };
    } else if (campaign.channel === "sms") {
      const body = str(p.body);
      if (body !== null) out.sms = { body };
    } else if (campaign.channel === "push") {
      const body = str(p.body);
      if (body !== null) out.push = { title: str(p.title) ?? "", body };
    }
  }
  return out;
}

/**
 * #4962 — `providerId` is Resend's email id (email only). The person's message row carries no contact
 * (D6-B), so this id is what lets a bounce, complaint or unsubscribe reach the brand's reputation.
 */
export type ProviderAnswer = { ok: true; providerId?: string | null } | { ok: false; error: string };

/** Why a person resolved for a campaign was not sent this run. */
export type UnfinishedSkipReason =
  | "campaign_closed"
  | "flag_off"
  | "allowance"
  | "not_waiting"
  | "paid"
  | "already_in_group"
  | "recently_messaged"
  | "not_reachable"
  | "quiet_hours"
  | "claim_failed"
  // #4962 — the send-time guard: the address bounced / was suppressed, or opted out.
  | "undeliverable"
  | "opted_out"
  // #4962 (D4) — a paced Message reached its event's start (2 h before): not sent.
  | "event_started";

export type UnfinishedClaim =
  | { ledgerId: string; messageId: string | null }
  | { skipped: UnfinishedSkipReason };

export interface GroupTotals {
  sent: number;
  failed: number;
  byMethod: Record<UnfinishedMethod, number>;
}

/**
 * #4962 — one page's email gate (spec §4.3, D3: host "Message all" is paced and holdable).
 * `blocked`: lower-cased addresses the send-time guard removes. `allowed`: how many of the page's
 * email addresses may go now (null = no limit). `stop`: the campaign waits (held, paced) and is not
 * finalized; the client's repeat of the same request continues it.
 */
export interface UnfinishedEmailGate {
  blocked: Map<string, "undeliverable" | "opted_out">;
  /** Lower-cased addresses that may go now; null = no pacing limit. */
  allowed: Set<string> | null;
  stop: null | "held" | "past_event" | "gate_failed";
  /** When the ones held back may try again (ISO), when the grant named it. */
  nextAt?: string | null;
}

/** #4962 — how long a Message waits when its gate could not be read, or its hold is re-checked. */
export const UNFINISHED_GATE_RETRY_MS = 5 * 60 * 1000;
export const UNFINISHED_HELD_RECHECK_MS = 60 * 60 * 1000;
export const UNFINISHED_PACED_FALLBACK_MS = 60 * 60 * 1000;

export interface UnfinishedDeps {
  prepare(actorId: string, body: UnfinishedSendBody): Promise<PreparedGroup>;
  /** One page of recipients in id order after `after`. */
  recipients(campaignId: string, after: string | null, limit: number): Promise<UnfinishedRecipient[]>;
  /** tokenHash is null for push (no Finish booking link). */
  begin(campaignId: string, unfinishedId: string, tokenHash: string | null): Promise<UnfinishedClaim>;
  finish(ledgerId: string, ok: boolean, reason: string | null, providerMessageId?: string | null): Promise<void>;
  finalize(campaignId: string): Promise<string>;
  groupTotals(groupId: string): Promise<GroupTotals>;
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
  sender(brand: { name: string; slug: string | null; contactEmail: string | null }, domain?: string): {
    fromHeader: string;
    replyTo: string;
  };
  /** #4962 (D12) — the brand's sending domain (campaigns. when absent or sending tiers are off). */
  senderDomain?(brandId: string, campaignId: string): Promise<string>;
  /** #4962 — the page's email gate (absent: no gate, today's behaviour). */
  emailGate?(campaignId: string, brandId: string, emails: string[]): Promise<UnfinishedEmailGate>;
  /**
   * #4962 — records that this Message's email waits (the minute cron resumes it at `nextAt`:
   * mkt_unfinished_email_wait_v1), or with 'done' that nothing waits, plus how many the event
   * deadline cut (D4). A failure is logged by the implementation, never thrown.
   */
  emailWait?(
    campaignId: string,
    reason: "paced" | "held" | "retry" | "done",
    nextAt: string | null,
    eventStarted: number,
  ): Promise<void>;
  live: boolean;
  webOrigin: string;
  unsubscribeOrigin: string;
  randomToken(): string;
  sha256Hex(input: string): Promise<string>;
  now(): number;
  log(message: string): void;
}

/** A run stops starting new people after this long; the client repeats the request to continue. */
export const UNFINISHED_SEND_BUDGET_MS = 40_000;
/** Recipients read per page. */
export const UNFINISHED_SEND_PAGE = 100;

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
  /** False when the time budget ran out with people left: repeat the same request id. */
  done: boolean;
  /** The whole group so far (every run and replay): people reached and sends that failed. */
  sent: number;
  failed: number;
  byMethod: Record<UnfinishedMethod, number>;
  /** People this run did not send to, and why. */
  dropped: number;
  droppedReasons: Partial<Record<UnfinishedSkipReason, number>>;
  previewSkipped: number;
  /** #4962 — the email campaign is waiting (held for review, or paced) and was not finalized. */
  emailWaiting?: "held" | "paced";
  /**
   * #4972 — how many people's email waits (queued by pacing, or saved while the brand's emails are
   * held), so the result can say "Emails queued for 228" instead of "Nobody was messaged". Set
   * whenever emailWaiting is.
   */
  emailWaitingCount?: number;
  /**
   * #4931 — Nigerian texts waiting for 8 AM, when their networks carry texts again. The server sends
   * them, so `done` stays true and the client does not repeat the request for them.
   */
  textWaitingCount?: number;
  /**
   * #4962 — this run stopped before every part was tried (time budget, or recipients unreadable).
   * The client keeps repeating the same request id while this is true, even when the email waits:
   * only the waiting email is the server's to resume; texts and pushes are not.
   */
  moreToSend?: true;
}

/**
 * Runs one Message / Message all, or continues it (same request id). Throws only before anything
 * is sent (prepare); every per-person outcome is recorded and counted, never thrown.
 */
export async function runUnfinishedSend(
  actorId: string,
  body: UnfinishedSendBody,
  deps: UnfinishedDeps,
  options: { budgetMs?: number; pageSize?: number } = {},
): Promise<UnfinishedSendResult> {
  const started = deps.now();
  const budgetMs = options.budgetMs ?? UNFINISHED_SEND_BUDGET_MS;
  const pageSize = options.pageSize ?? UNFINISHED_SEND_PAGE;
  const outOfTime = (): boolean => deps.now() - started >= budgetMs;
  const group = await deps.prepare(actorId, body);
  // The words stored for this group. On a replay the request's own methods are ignored; on the
  // first run they are the same words (prepare just stored them), kept as the fallback.
  const methods: UnfinishedMethodsInput = group.replay
    ? groupMethods(group)
    : { ...body.methods, ...groupMethods(group) };
  const result: UnfinishedSendResult = {
    groupId: group.groupId,
    replay: group.replay,
    done: true,
    sent: 0,
    failed: 0,
    byMethod: { push: 0, email: 0, sms: 0 },
    dropped: 0,
    droppedReasons: {},
    previewSkipped: 0,
  };
  const drop = (reason: UnfinishedSkipReason): void => {
    result.dropped += 1;
    result.droppedReasons[reason] = (result.droppedReasons[reason] ?? 0) + 1;
  };
  const wait = (kind: "held" | "paced", people: number): void => {
    // A hold outranks pacing in the answer (the host is told it is paused).
    result.emailWaiting = result.emailWaiting === "held" ? "held" : kind;
    result.emailWaitingCount = (result.emailWaitingCount ?? 0) + people;
  };
  const startedAlready = (person: UnfinishedRecipient): boolean => {
    const start = person.startsAt === null ? NaN : Date.parse(person.startsAt);
    return Number.isFinite(start) && start <= deps.now();
  };
  // Push first, then email, then SMS: the order of the best method. Only campaigns still sending
  // (a replay of a finished group sends nothing and reports its totals).
  const campaigns = [...group.campaigns]
    .filter((c) => c.status === "sending")
    .sort((a, b) => UNFINISHED_METHOD_ORDER.indexOf(a.channel) - UNFINISHED_METHOD_ORDER.indexOf(b.channel));
  campaignLoop: for (const campaign of campaigns) {
    let after: string | null = null;
    // #4962 — someone in this campaign waited for pacing: it is continued (by the server), not
    // finalized. The earliest slot any page's grant named is when the cron picks it up again.
    let pacedSomeone = false;
    let pacedCount = 0;
    // #4972 — people whose email would wait but whose event has already started: a later send is
    // no use to them (their Finish booking link never outlives the start), so they are counted
    // now as "not sent: the event had started", never reported as going out gradually.
    let startedCut = 0;
    let pacedNextAt: string | null = null;
    // #4931 — Nigerian texts waiting for their networks, and when those carry texts again.
    let textsWaiting = 0;
    let textsGoAt: Date | null = null;
    const isoIn = (ms: number): string => new Date(deps.now() + ms).toISOString();
    for (;;) {
      if (outOfTime()) {
        result.done = false;
        result.moreToSend = true;
        break campaignLoop;
      }
      let page: UnfinishedRecipient[];
      try {
        page = await deps.recipients(campaign.id, after, pageSize);
      } catch (error) {
        // Not finalized: the campaign stays sending and the client's repeat continues it.
        deps.log(`[marketing-send:unfinished] recipients_failed ${campaign.id} ${String(error)}`);
        result.done = false;
        result.moreToSend = true;
        break campaignLoop;
      }
      if (page.length === 0) break;
      // #4962 — the email gate, once per page (guard + pacing / hold). Never sends unchecked.
      let gate: UnfinishedEmailGate | null = null;
      if (campaign.channel === "email" && deps.emailGate !== undefined) {
        const emailPeople = page.filter((p) => p.channel === "email" && p.email !== null);
        if (emailPeople.length > 0) {
          try {
            gate = await deps.emailGate(
              campaign.id,
              emailPeople[0].brandId,
              emailPeople.map((p) => (p.email as string).toLowerCase().trim()),
            );
          } catch (error) {
            deps.log(`[marketing-send:unfinished] email_gate_failed ${campaign.id} ${String(error)}`);
            gate = { blocked: new Map(), allowed: new Set(), stop: "gate_failed" };
          }
          if (gate.stop === "past_event") {
            // D4: a paced Message reached the event deadline; nobody else is sent this. Everyone
            // it had not reached is counted by name (the host sees it), then the campaign closes.
            let cut = 0;
            let rest: UnfinishedRecipient[] = page;
            let more = true;
            while (more) {
              for (const person of rest) {
                after = person.unfinishedId;
                if (person.channel === "email" && person.email !== null) {
                  cut += 1;
                  drop("event_started");
                }
              }
              more = rest.length >= pageSize && !outOfTime();
              if (more) {
                rest = await deps.recipients(campaign.id, after, pageSize).catch(() => []);
                more = rest.length > 0;
              }
            }
            await deps.emailWait?.(campaign.id, "done", null, cut);
            break;
          }
          if (gate.stop !== null) {
            // Held, or the gate is unreadable: nothing more from this campaign now; it waits and the
            // minute cron resumes it (a hold is checked again hourly, an unreadable gate in 5 min).
            // Every email person still to go is counted (this page and the rest) for the answer.
            let waiting = 0;
            let rest: UnfinishedRecipient[] = page;
            let more = true;
            while (more) {
              for (const person of rest) {
                after = person.unfinishedId;
                if (person.channel !== "email" || person.email === null) continue;
                if (startedAlready(person)) {
                  // #4972 — a saved email would only go after the start: not sent, said now.
                  startedCut += 1;
                  drop("event_started");
                } else {
                  waiting += 1;
                }
              }
              more = rest.length >= pageSize && !outOfTime();
              if (more) {
                rest = await deps.recipients(campaign.id, after, pageSize).catch(() => []);
                more = rest.length > 0;
              }
            }
            if (waiting === 0 && !pacedSomeone) {
              // Everyone left was cut by the event start: nothing waits; close it.
              await deps.emailWait?.(campaign.id, "done", null, startedCut);
              await deps.finalize(campaign.id);
              continue campaignLoop;
            }
            result.done = false;
            // Earlier pages' paced people wait with them (this run ends the campaign here).
            wait(gate.stop === "held" ? "held" : "paced", waiting + pacedCount);
            await deps.emailWait?.(
              campaign.id,
              gate.stop === "held" ? "held" : "retry",
              gate.stop === "held"
                ? (gate.nextAt ?? isoIn(UNFINISHED_HELD_RECHECK_MS))
                : isoIn(UNFINISHED_GATE_RETRY_MS),
              startedCut,
            );
            continue campaignLoop;
          }
          if (gate.allowed !== null && typeof gate.nextAt === "string" &&
            (pacedNextAt === null || gate.nextAt < pacedNextAt)) {
            pacedNextAt = gate.nextAt;
          }
        }
      }
      for (const person of page) {
        if (outOfTime()) {
          result.done = false;
          result.moreToSend = true;
          break campaignLoop;
        }
        after = person.unfinishedId;
        if (person.channel !== campaign.channel) continue;
        if (campaign.channel === "sms" && person.phone !== null) {
          const until = ngTextHeldUntil(smsMarketingCountry(person.phone), new Date(deps.now()));
          if (until !== null) {
            const start = person.startsAt === null ? NaN : Date.parse(person.startsAt);
            if (Number.isFinite(start) && start <= until.getTime()) {
              // It would only arrive after the event has started: not sent, said now.
              startedCut += 1;
              drop("event_started");
            } else {
              textsWaiting += 1;
              textsGoAt = until;
            }
            continue;
          }
        }
        if (gate !== null && person.channel === "email" && person.email !== null) {
          const blocked = gate.blocked.get(person.email.toLowerCase().trim());
          if (blocked !== undefined) {
            drop(blocked);
            continue;
          }
          if (gate.allowed !== null && !gate.allowed.has(person.email.toLowerCase().trim())) {
            if (startedAlready(person)) {
              // #4972 — the event has started: waiting would never reach them. Said at once.
              startedCut += 1;
              drop("event_started");
              continue;
            }
            // Queue, never refuse: this person waits for a later run (same request id); not in the
            // ledger, so the repeat picks them up.
            pacedSomeone = true;
            pacedCount += 1;
            continue;
          }
        }
        const token = campaign.channel === "push" ? null : deps.randomToken();
        const finishUrl = token === null
          ? null
          : `${deps.webOrigin.replace(/\/+$/, "")}/checkout/${person.eventId}?resume=${token}`;
        let claim: UnfinishedClaim;
        try {
          claim = await deps.begin(campaign.id, person.unfinishedId, token === null ? null : await deps.sha256Hex(token));
        } catch (error) {
          deps.log(`[marketing-send:unfinished] begin_failed ${String(error)}`);
          claim = { skipped: "claim_failed" };
        }
        if ("skipped" in claim) {
          // Paid, no longer reachable by this method, already messaged (this group or the window),
          // or out of allowance since the recipients were read: nothing is sent (SC-F3).
          drop(claim.skipped);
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
          if (campaign.channel === "email" && methods.email && person.email && finishUrl !== null) {
            const link = await deps.shortLink(campaign.id, claim.messageId, finishUrl);
            const values = tokenValues(person, link);
            const unsubscribeUrl = `${deps.unsubscribeOrigin.replace(/\/+$/, "")}/${await deps.signUnsubscribe(
              person.email,
              person.brandId,
              claim.ledgerId,
            )}`;
            const rendered = renderUnfinishedMessageEmail({
              subject: methods.email.subject,
              body: methods.email.body,
              values,
              brandName,
              unsubscribeUrl,
            });
            const sender = deps.senderDomain === undefined
              ? deps.sender({ name: brandName, slug: person.brandSlug, contactEmail: person.brandContactEmail })
              : deps.sender(
                { name: brandName, slug: person.brandSlug, contactEmail: person.brandContactEmail },
                await deps.senderDomain(person.brandId, campaign.id),
              );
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
          } else if (campaign.channel === "sms" && methods.sms && person.phone && finishUrl !== null) {
            const link = await deps.shortLink(campaign.id, claim.messageId, finishUrl);
            answer = await deps.sendSms({
              to: person.phone,
              brandName,
              message: fillTokens(methods.sms.body, tokenValues(person, link)).trim(),
            });
          } else if (campaign.channel === "push" && methods.push && person.userId) {
            // Push opens the event in the app (campaignPushLink); it carries no Finish booking token.
            const values = tokenValues(person, "");
            answer = await deps.sendPush({
              userId: person.userId,
              title: fillTokens(methods.push.title, values).trim() || values.event,
              body: fillTokens(methods.push.body, values).replace(/\s{2,}/g, " ").trim(),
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
        await deps.finish(
          claim.ledgerId,
          answer.ok,
          answer.ok ? null : answer.error,
          answer.ok ? answer.providerId ?? null : null,
        );
      }
      if (page.length < pageSize) break;
    }
    if (pacedSomeone) {
      result.done = false;
      wait("paced", pacedCount);
      await deps.emailWait?.(campaign.id, "paced", pacedNextAt ?? isoIn(UNFINISHED_PACED_FALLBACK_MS), startedCut);
      continue;
    }
    if (textsGoAt !== null) {
      result.textWaitingCount = (result.textWaitingCount ?? 0) + textsWaiting;
      await deps.emailWait?.(campaign.id, "retry", textsGoAt.toISOString(), startedCut);
      continue;
    }
    // #4972 — the ones the event start cut are recorded on the campaign (its report shows them).
    if (startedCut > 0) await deps.emailWait?.(campaign.id, "done", null, startedCut);
    // Everyone this campaign can reach was tried: close it.
    await deps.finalize(campaign.id);
  }
  try {
    const totals = await deps.groupTotals(group.groupId);
    result.sent = totals.sent;
    result.failed = totals.failed;
    result.byMethod = totals.byMethod;
  } catch (error) {
    deps.log(`[marketing-send:unfinished] totals_failed ${String(error)}`);
  }
  return result;
}
