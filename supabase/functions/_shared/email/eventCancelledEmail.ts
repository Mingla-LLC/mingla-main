// Issue #4931 — what a guest is told when a host or Mingla cancels a whole
// event, or one of its dates: the email, and the short line for push and the
// in-app inbox.
//
// Body only: `renderShell` builds the document and every dynamic string goes
// through `escapeHtml`. The money sentence says only what happens today:
//   review_email — an online payment whose refund Mingla checks, and whose
//                  refund is followed by an email to this address;
//   review       — the same, where nothing emails the guest afterwards;
//   host         — nothing is refunded by the cancellation (one date), or the
//                  host took the money at the door: the guest asks the host;
//   none         — nothing was paid.
// No address, venue or price is ever printed.

import { escapeHtml } from "./escape.ts";
import { renderShell, SHELL_TOKENS } from "./shell.ts";
import { EMAIL_SENDERS } from "./senders.ts";
import {
  cleanLine,
  type EventUpdatedEmailResult,
  eventUpdateReplyTo,
  sanitiseEditReason,
} from "./eventUpdatedEmail.ts";
import { minglaLogoUrl } from "../brandAssets.ts";
import { formatMessageTime } from "../messageTime.ts";
import { resolveRuntimeString } from "../runtimeConfig.ts";

const { BRAND_ORANGE, BRAND_ORANGE_BUTTON, BRAND_INK, BRAND_MUTED, BRAND_BG_SOFT } = SHELL_TOKENS;
const DEFAULT_SUPPORT_EMAIL = "support@usemingla.com";

export type EventCancelledType = "event" | "rsvp" | "experience" | "trip";
export type EventCancelledMoney = "review_email" | "review" | "host" | "none";

export interface EventCancelledFacts {
  scope: "event" | "date";
  type: EventCancelledType;
  eventName: string;
  brandName: string;
  timezone: string | null;
  /** The first date still to come (whole event), or the cancelled date. */
  startAt: string | null;
  /** How many dates the cancellation took away. */
  datesCount: number;
  /** One date: how many other dates are still on. */
  otherDatesCount: number;
  reason: string | null;
}

export interface EventCancelledEmailInput extends EventCancelledFacts {
  recipientName: string | null;
  money: EventCancelledMoney;
  /** The guest holds an RSVP rather than a ticket or booking. */
  holdsRsvp: boolean;
  brandContactEmail: string | null;
  /** Null when no page opens: the email then has no button. */
  link: { url: string; label: string } | null;
  supportEmail?: string;
}

const NOUN: Record<EventCancelledType, string> = {
  event: "event",
  rsvp: "event",
  experience: "experience",
  trip: "trip",
};

/** "Sat 18 May" and "Sat 18 May, 9:00 PM" (a trip has no start time to say). */
export function cancelledWhen(
  facts: Pick<EventCancelledFacts, "startAt" | "timezone" | "type">,
  now: Date = new Date(),
): { date: string; time: string; full: string } | null {
  if (!facts.startAt) return null;
  const when = formatMessageTime(facts.startAt, facts.timezone, now);
  if (!when) return null;
  const time = facts.type === "trip" ? "" : when.time;
  return { date: when.date, time, full: time ? `${when.date}, ${time}` : when.date };
}

function names(facts: EventCancelledFacts): { event: string; brand: string } {
  return {
    event: cleanLine(facts.eventName, 160) || `your ${NOUN[facts.type]}`,
    brand: cleanLine(facts.brandName, 120) || "The host",
  };
}

/** One date says which one: the event itself is still on. */
export function eventCancelledTitle(facts: EventCancelledFacts, now: Date = new Date()): string {
  return `Cancelled: ${eventCancelledName(facts, now)}`;
}
export function eventCancelledName(facts: EventCancelledFacts, now: Date = new Date()): string {
  const name = cleanLine(facts.eventName, 120) || `your ${NOUN[facts.type]}`;
  const when = facts.scope === "date" ? cancelledWhen(facts, now) : null;
  return when ? `${name}, ${when.date}` : name;
}

/** The sentence that says what was cancelled. */
export function eventCancelledSentence(facts: EventCancelledFacts, now: Date = new Date()): string {
  const { event, brand } = names(facts);
  const when = cancelledWhen(facts, now);
  if (facts.scope === "date") {
    const what = when ? `the ${when.full} date` : "one date";
    const others = facts.otherDatesCount > 1
      ? " The other dates are still on."
      : facts.otherDatesCount === 1
      ? " The other date is still on."
      : "";
    return `${brand} has cancelled ${what} of ${event}.${others}`;
  }
  // Mingla can cancel a whole event too, so these never say who did it.
  if (facts.datesCount > 1) {
    return `All ${facts.datesCount} dates of ${event} have been cancelled.`;
  }
  return when ? `${event} on ${when.full} has been cancelled.` : `${event} has been cancelled.`;
}

/** The last sentence: what happens to the guest's money, or nothing to do. */
export function eventCancelledMoneyLine(
  money: EventCancelledMoney,
  brandName: string,
  repliesReachBrand: boolean,
): string {
  switch (money) {
    case "review_email":
      return "You paid for this, so your refund is being checked. We'll email you when it's on its way.";
    case "review":
      return "You paid for this, so your refund is being checked.";
    case "host":
      return repliesReachBrand
        ? `Reply to this email to ask ${cleanLine(brandName, 120) || "the host"} about your refund.`
        : "Reply to this email to ask about your refund.";
    case "none":
      return "There's nothing you need to do.";
    default: {
      const unreachable: never = money;
      throw new Error(`event_cancelled_money_unknown:${String(unreachable)}`);
    }
  }
}

/** Push and in-app: what happens to the money, without "reply to this email". */
export function eventCancelledShortMoney(money: EventCancelledMoney): string {
  return money === "review_email" || money === "review"
    ? "Your refund is being checked."
    : money === "host"
    ? "Ask the host about your refund."
    : "";
}

export function renderEventCancelledEmail(
  input: EventCancelledEmailInput,
  now: Date = new Date(),
): EventUpdatedEmailResult & { replyTo: string } {
  const supportEmail = input.supportEmail ?? Deno.env.get("SUPPORT_EMAIL") ?? DEFAULT_SUPPORT_EMAIL;
  const footerAddress = (
    resolveRuntimeString("mingla_footer_address", "MINGLA_FOOTER_ADDRESS") ?? ""
  ).trim() ||
    (Deno.env.get("DENO_TESTING") === "1" ? "Mingla, hello@usemingla.com" : "");
  if (footerAddress.length === 0) throw new Error("email_env_missing:MINGLA_FOOTER_ADDRESS");

  const { brand } = names(input);
  const noun = NOUN[input.type];
  const recipientName = cleanLine(input.recipientName, 80);
  const greeting = recipientName.length > 0 ? `Hi ${recipientName},` : "Hi,";
  const heading = input.scope === "date" ? "One date is cancelled" : `This ${noun} is cancelled`;
  const sentence = eventCancelledSentence(input, now);
  const reason = sanitiseEditReason(input.reason);
  const replyTo = eventUpdateReplyTo(input.brandContactEmail, supportEmail);
  const moneyLine = eventCancelledMoneyLine(input.money, input.brandName, replyTo !== supportEmail);
  const helpLine = `For help, reply to this email or write to ${supportEmail}.`;
  const because = input.holdsRsvp
    ? `because you RSVP'd to this ${noun}`
    : input.type === "experience" || input.type === "trip"
    ? `because you booked this ${noun}`
    : `because you have a ticket for this ${noun}`;

  const paragraph = (text: string): string =>
    `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.55;color:${BRAND_INK};">${escapeHtml(text)}</p>`;
  const reasonHtml = reason
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 20px 0;">
                  <tr>
                    <td style="padding:14px 18px;background:${BRAND_BG_SOFT};border-left:3px solid ${BRAND_ORANGE};border-radius:8px;">
                      <p style="margin:0 0 6px 0;font-size:12px;line-height:1.4;color:${BRAND_MUTED};font-weight:600;">Reason given by ${
      escapeHtml(brand)
    }</p>
                      <p style="margin:0;font-size:15px;line-height:1.55;color:${BRAND_INK};">&ldquo;${
      escapeHtml(reason)
    }&rdquo;</p>
                    </td>
                  </tr>
                </table>`
    : "";
  const buttonHtml = input.link
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
                  <tr>
                    <td style="background:${BRAND_ORANGE_BUTTON};border-radius:999px;">
                      <a href="${
      escapeHtml(input.link.url)
    }" style="display:inline-block;padding:12px 22px;color:#FFFFFF;font-size:14px;font-weight:600;text-decoration:none;">${
      escapeHtml(input.link.label)
    }</a>
                    </td>
                  </tr>
                </table>`
    : "";
  const greetingHtml = paragraph(greeting);
  const sentenceHtml = paragraph(sentence);
  const moneyLineHtml = paragraph(moneyLine);
  const bodyHtml =
    `<p style="margin:0 0 6px 0;font-size:13px;line-height:1.4;color:${BRAND_MUTED};">Update from ${
      escapeHtml(brand)
    }</p>
                <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:${BRAND_INK};font-weight:700;">${
      escapeHtml(heading)
    }</h1>
                ${greetingHtml}
                ${sentenceHtml}
                ${reasonHtml}
                ${moneyLineHtml}
                ${buttonHtml}
                <p style="margin:24px 0 0 0;font-size:14px;line-height:1.55;color:${BRAND_MUTED};">${
      escapeHtml(helpLine)
    }</p>
                <p style="margin:14px 0 0 0;font-size:13px;line-height:1.55;color:${BRAND_MUTED};">Sent by Mingla on behalf of ${
      escapeHtml(brand)
    }, ${escapeHtml(because)}.</p>`;

  return {
    subject: eventCancelledTitle(input, now),
    preheader: `${sentence} ${moneyLine}`,
    html: renderShell({
      preheader: `${sentence} ${moneyLine}`,
      bodyHtml,
      supportEmail,
      logoUrl: minglaLogoUrl(),
      footerAddress,
    }),
    text: [
      `Update from ${brand}`,
      heading,
      "",
      greeting,
      "",
      sentence,
      ...(reason ? ["", `Reason given by ${brand}:`, `"${reason}"`] : []),
      "",
      moneyLine,
      ...(input.link ? ["", `${input.link.label}: ${input.link.url}`] : []),
      "",
      helpLine,
      "",
      `Sent by Mingla on behalf of ${brand}, ${because}.`,
      footerAddress,
    ].join("\n"),
    from: EMAIL_SENDERS.tickets,
    replyTo,
  };
}
