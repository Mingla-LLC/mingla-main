// #4928 S2 — the two unfinished-checkout reminder emails (spec §4.5; copy fixed by Mingla).
//
// Mingla's fixed frame through the shared shell (renderShell): the logo-only header, the serif
// headline (renderHeadline), the facts list (renderFacts), the shared footer with the visible
// Unsubscribe line. ONE button, a solid dark pill with no ring: the shell's own primary button
// carries an orange ring, so this template draws its button here and never edits the shell.
// Every buyer- or host-typed string is escaped.

import { escapeHtml } from "../escape.ts";
import { renderFacts, renderHeadline, renderShell } from "../shell.ts";

export type UnfinishedReminderKind = "reminder_1" | "reminder_2";

export interface UnfinishedReminderInput {
  kind: UnfinishedReminderKind;
  brandName: string;
  eventTitle: string;
  /** The occurrence's own name on a multi-date event, else null. */
  occurrenceName: string | null;
  /** Pre-formatted, e.g. "Sun 20 Dec, 7:00 pm (Lagos time)"; null when unknown. */
  whenLine: string | null;
  /** e.g. "2 × General" (one entry per cart line). */
  ticketsLine: string;
  /** Total quantity across the cart (picks "a ticket" / "2 tickets"). */
  ticketCount: number;
  /** e.g. "₦52,750". */
  totalLine: string;
  firstName: string | null;
  /** The Finish booking link (already carries the token, and &code= when a code is attached). */
  finishUrl: string;
  unsubscribeUrl: string;
  /** Reminder 2 only, when the host picked one of their codes (D4-B). */
  code: { code: string; offLabel: string } | null;
  supportEmail: string;
  footerAddress: string;
}

export interface UnfinishedReminderRender {
  subject: string;
  preheader: string;
  html: string;
  text: string;
}

const INK = "#111110";

/** One solid dark pill, no ring (the fixed frame's single button). */
export function renderSolidButton(label: string, href: string): string {
  return `<a href="${escapeHtml(href)}" style="display:inline-block;padding:13px 22px;border-radius:999px;background:${INK};color:#FFFFFF;border:0;font-family:Geist,Helvetica,Arial,sans-serif;font-size:15px;line-height:20px;font-weight:600;text-decoration:none;">${escapeHtml(label)}</a>`;
}

function clean(value: string | null | undefined, fallback: string): string {
  const v = (value ?? "").trim();
  return v.length > 0 ? v : fallback;
}

function p(html: string): string {
  return `<p style="margin:0 0 16px 0;">${html}</p>`;
}

export function renderUnfinishedCheckoutReminder(
  input: UnfinishedReminderInput,
): UnfinishedReminderRender {
  const brand = clean(input.brandName, "the organiser");
  const event = clean(input.eventTitle, "your event");
  const eventFact = input.occurrenceName && input.occurrenceName.trim().length > 0
    ? `${event} · ${input.occurrenceName.trim()}`
    : event;
  const first = input.firstName && input.firstName.trim().length > 0
    ? input.firstName.trim()
    : null;
  const greeting = first === null ? "Hi there," : `Hi ${first},`;
  const qty = Math.max(1, Math.trunc(input.ticketCount));
  const facts: Array<[string, string]> = [["Event", eventFact]];
  if (input.whenLine) facts.push(["When", input.whenLine]);

  let subject: string;
  let preheader: string;
  let headlineHtml: string;
  let bodyHtml: string;
  let textLines: string[];
  const button = renderSolidButton("Finish booking", input.finishUrl);

  if (input.kind === "reminder_1") {
    subject = `Your ${event} tickets are one tap away`;
    preheader = "We saved your details. Seats aren't held until you pay.";
    headlineHtml = renderHeadline("Your details are saved.", "Finish in one tap.");
    const what = qty === 1 ? "a ticket" : "tickets";
    const intro =
      `${greeting} you started booking ${what} for ${event} with ${brand} but didn't finish. We kept everything, so it takes a few seconds.`;
    facts.push(["Tickets", input.ticketsLine], ["Total", input.totalLine]);
    const note = `Seats aren't held until you pay. Questions? Reply to this email to reach ${brand}.`;
    bodyHtml = [
      headlineHtml,
      p(escapeHtml(intro)),
      renderFacts(facts),
      `<p style="margin:24px 0;">${button}</p>`,
      `<p style="margin:0;font-size:14px;color:#6B6A66;">${escapeHtml(note)}</p>`,
    ].join("");
    textLines = [
      "Your details are saved. Finish in one tap.",
      "",
      intro,
      "",
      ...facts.map(([k, v]) => `${k}: ${v}`),
      "",
      `Finish booking: ${input.finishUrl}`,
      "",
      note,
    ];
  } else {
    subject = `Still coming to ${event}?`;
    preheader = "Your cart is saved for one more day.";
    headlineHtml = renderHeadline(`Still coming to ${event}?`);
    const cart = qty === 1 ? "your ticket is" : `your ${qty} tickets are`;
    const intro = `${greeting} ${cart} still in your cart. This is the last reminder we'll send.`;
    facts.push(["Total", input.totalLine]);
    const codeLine = input.code
      ? `${brand} added a code for you: ${input.code.code}, ${input.code.offLabel}. It's already applied when you tap the button.`
      : null;
    const codeBox = codeLine === null
      ? ""
      : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px 0;"><tr><td style="padding:14px 16px;border:1px dashed #D9D4C7;border-radius:14px;background:#FAF8F3;font-size:15px;line-height:1.5;">${
        escapeHtml(codeLine)
      }</td></tr></table>`;
    bodyHtml = [
      headlineHtml,
      p(escapeHtml(intro)),
      codeBox,
      renderFacts(facts),
      `<p style="margin:24px 0 0 0;">${button}</p>`,
    ].join("");
    textLines = [
      `Still coming to ${event}?`,
      "",
      intro,
      ...(codeLine ? ["", codeLine] : []),
      "",
      ...facts.map(([k, v]) => `${k}: ${v}`),
      "",
      `Finish booking: ${input.finishUrl}`,
    ];
  }

  const sentFor = `Sent for ${brand} because you started a checkout on Mingla.`;
  const html = renderShell({
    preheader,
    bodyHtml,
    supportEmail: input.supportEmail,
    footerAddress: input.footerAddress,
    footerFollowLineHtml: escapeHtml(sentFor),
    unsubscribeUrl: input.unsubscribeUrl,
  });
  const text = [
    ...textLines,
    "",
    "--",
    sentFor,
    `Don't want these emails? Unsubscribe: ${input.unsubscribeUrl}`,
  ].join("\n");
  return { subject, preheader, html, text };
}

/** "Sun 20 Dec, 7:00 pm (Lagos time)" in the event's zone; null when unusable. */
export function formatReminderWhen(startIso: string | null, timeZone: string | null): string | null {
  if (!startIso) return null;
  const d = new Date(startIso);
  if (!Number.isFinite(d.getTime())) return null;
  const tz = timeZone && timeZone.length > 0 ? timeZone : "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(d);
    const get = (t: string): string => parts.find((x) => x.type === t)?.value ?? "";
    const city = (tz.split("/").pop() ?? tz).replace(/_/g, " ");
    return `${get("weekday")} ${get("day")} ${get("month")}, ${get("hour")}:${get("minute")} ${
      get("dayPeriod").toLowerCase()
    } (${city} time)`;
  } catch {
    return null;
  }
}

/** "₦52,750" — whole units when the amount has no minor part. */
export function formatReminderTotal(minor: number, currency: string): string {
  const major = minor / 100;
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: Number.isInteger(major) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    return `${currency} ${major.toFixed(2)}`;
  }
}
