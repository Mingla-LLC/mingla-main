// #4452 §5.10 (rework 1, P1-8 / SC-86): the booker's "You're booked in" email.
// Pure (no env, no I/O) so its golden is pinned in _shared/email/__tests__.
// A booked-call confirmation carries the audience's action bar with the app
// button only (the design's noCall): they have already booked the call.
import { renderShell, SHELL_TOKENS } from "../_shared/email/shell.ts";
import { escapeHtml } from "../_shared/email/escape.ts";
import { actionBarCopy } from "../_shared/email/actionBar.ts";

const { BRAND_ORANGE_BUTTON, BRAND_INK, BRAND_MUTED } = SHELL_TOKENS;

export function emailButton(href: string, label: string): string {
  return `<a href="${
    escapeHtml(href)
  }" style="display:inline-block;background:${BRAND_ORANGE_BUTTON};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9999px;font-size:15px;">${
    escapeHtml(label)
  }</a>`;
}

export interface BookingConfirmationInput {
  when: string;
  meetUrl: string | null;
  audience: "host" | "creator" | "local";
  supportEmail: string;
  logoUrl: string;
  footerAddress: string;
  /** #4820: the guests the booker invited (Google sends them the invite). Absent or empty = no line. */
  guests?: readonly string[];
}

export function renderBookingConfirmation(
  input: BookingConfirmationInput,
): { html: string; text: string; preheader: string } {
  const guests = input.guests ?? [];
  const meetBtn = input.meetUrl
    ? `<p style="margin:20px 0 0;">${
      emailButton(input.meetUrl, "Join the Google Meet")
    }</p>`
    : "";
  const bodyHtml = `
    <h1 style="margin:0 0 8px;color:${BRAND_INK};font-size:22px;">You’re booked in ✅</h1>
    <p style="margin:0 0 4px;color:${BRAND_INK};font-size:16px;">Your call with Mingla is confirmed for:</p>
    <p style="margin:0 0 8px;color:${BRAND_INK};font-size:18px;font-weight:700;">${
    escapeHtml(input.when)
  }</p>
    <p style="margin:0;color:${BRAND_MUTED};font-size:14px;">A Google Calendar invite with the Meet link is also on its way. Reply to this email if you need to move it.</p>${
    guests.length
      ? `\n    <p style="margin:8px 0 0;color:${BRAND_MUTED};font-size:14px;">Also invited: ${
        escapeHtml(guests.join(", "))
      }</p>`
      : ""
  }
    ${meetBtn}`;
  // The plain-text part carries the same app link as the HTML bar (P3-D); no call link (they booked one).
  const app = actionBarCopy({ kind: input.audience, noCall: true }).app;
  const text =
    `You're booked in.\n\nYour call with Mingla is confirmed for ${input.when}.\n` +
    `A Google Calendar invite with the Meet link is on its way.` +
    (guests.length ? `\nAlso invited: ${guests.join(", ")}` : "") +
    (input.meetUrl ? `\n\nMeet: ${input.meetUrl}` : "") +
    `\n\n${app.text}: ${app.href}`;
  const preheader = `Confirmed: ${input.when}`;
  const html = renderShell({
    preheader,
    bodyHtml,
    supportEmail: input.supportEmail,
    logoUrl: input.logoUrl,
    footerAddress: input.footerAddress,
    actionBar: { kind: input.audience, noCall: true },
  });
  return { html, text, preheader };
}
