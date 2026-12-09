// ORCH-0785 — Ticket confirmation body renderer.
// Renders the buyer-facing email body (hero, event meta, line items, ticket
// block). All caller-supplied strings flow through escapeHtml first.

import {
  appCtaHeadlineFor,
  appCtaTextLine,
  renderAppCtaHtml,
} from "./appLink.ts";
import { escapeHtml } from "./escape.ts";
import { formatEventDateLine } from "./dateLine.ts";
import { formatMoneyFromCents, formatMoneyOrFree } from "./currency.ts";
import { SHELL_TOKENS } from "./shell.ts";
import { ticketCopyFor } from "./copy.ts";
import { buildCalendarLinks, renderCalendarBlockHtml } from "./calendar.ts";
import {
  renderTicketFollowBlockHtml,
  ticketFollowTextLines,
} from "./ticketFollow.ts";
import type { TicketBodyInput } from "./types.ts";

const { BRAND_ORANGE, BRAND_INK, BRAND_MUTED, BRAND_BG_SOFT, BRAND_BORDER } =
  SHELL_TOKENS;

function isRenderableImage(
  url: string | null,
  type: "image" | "video" | "gif" | null,
): boolean {
  if (!url) return false;
  if (type === null) return true; // legacy rows pre-cover_media_type
  return type === "image";
}

function renderHero(input: TicketBodyInput): string {
  const { event } = input;
  if (isRenderableImage(event.coverMediaUrl, event.coverMediaType)) {
    return `<img src="${escapeHtml(event.coverMediaUrl!)}" alt="${
      escapeHtml(
        event.title,
      )
    }" width="600" style="display:block;width:100%;max-width:600px;height:auto;border-radius:12px;border:0;outline:none;text-decoration:none;" />`;
  }
  // Branded fallback — orange-tinted block + event title centred. No <img> tag,
  // no <video> tag, no broken-image marker.
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND_BG_SOFT};border-radius:12px;">
    <tr>
      <td align="center" style="padding:48px 24px;border:1px solid ${BRAND_BORDER};border-radius:12px;">
        <p style="margin:0;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:${BRAND_ORANGE};font-weight:700;">Mingla event</p>
        <p style="margin:12px 0 0 0;font-size:22px;font-weight:700;color:${BRAND_INK};">${
    escapeHtml(
      input.event.title,
    )
  }</p>
      </td>
    </tr>
  </table>`;
}

function renderLocationLine(event: TicketBodyInput["event"]): string {
  if (event.isOnline) {
    return `<p style="margin:6px 0 0 0;font-size:14px;color:${BRAND_MUTED};">Online event</p>`;
  }
  if (event.locationText && event.locationText.trim().length > 0) {
    return `<p style="margin:6px 0 0 0;font-size:14px;color:${BRAND_MUTED};">${
      escapeHtml(
        event.locationText,
      )
    }</p>`;
  }
  return `<p style="margin:6px 0 0 0;font-size:14px;color:${BRAND_MUTED};font-style:italic;">Location revealed after confirmation</p>`;
}

function renderDateLine(event: TicketBodyInput["event"]): string {
  const multi = Array.isArray(event.dateLines)
    ? event.dateLines.filter(
      (line) => typeof line === "string" && line.trim().length > 0,
    )
    : [];
  if (multi.length > 0) {
    return multi
      .map(
        (line, index) =>
          `<p style="margin:${
            index === 0 ? "6px" : "2px"
          } 0 0 0;font-size:14px;color:${BRAND_MUTED};">${
            escapeHtml(line)
          }</p>`,
      )
      .join("");
  }
  const dateLine = formatEventDateLine(
    event.startAt,
    event.endAt,
    event.timezone,
  );
  if (!dateLine) return "";
  return `<p style="margin:6px 0 0 0;font-size:14px;color:${BRAND_MUTED};">${
    escapeHtml(
      dateLine,
    )
  }</p>`;
}

function renderLineItems(order: TicketBodyInput["order"]): string {
  const rows = order.lineItems
    .map((item) => {
      // #4830 — a free line reads "Free × N" at 0 in the order's currency
      // (formatMoneyFromCents, never formatMoneyOrFree).
      const qtyName = item.free === true
        ? `Free × ${item.quantity}`
        : `${item.quantity}× ${item.ticketName}`;
      const unit = item.free === true
        ? formatMoneyFromCents(0, order.currency)
        : formatMoneyOrFree(item.unitPriceCents, order.currency);
      const lineTotal = item.free === true
        ? formatMoneyFromCents(0, order.currency)
        : formatMoneyOrFree(item.totalCents, order.currency);
      return `<tr>
      <td style="padding:10px 0;font-size:14px;color:${BRAND_INK};border-bottom:1px solid ${BRAND_BORDER};">${
        escapeHtml(
          qtyName,
        )
      }</td>
      <td align="right" style="padding:10px 0;font-size:14px;color:${BRAND_MUTED};border-bottom:1px solid ${BRAND_BORDER};">${
        escapeHtml(
          unit,
        )
      }</td>
      <td align="right" style="padding:10px 0;font-size:14px;color:${BRAND_INK};border-bottom:1px solid ${BRAND_BORDER};font-weight:600;">${
        escapeHtml(
          lineTotal,
        )
      }</td>
    </tr>`;
    })
    .join("");
  // ORCH-1006 Surface 7 (§7.2): UK inclusive-VAT presentation. The VAT is
  // INSIDE the total (extracted, not added), so it renders as a quiet
  // "Includes £X VAT" NOTE under the Total — NOT a separate added line that
  // sums on top. The passed Mingla platform fee is folded into the ticket
  // subtotal (operator decision); only the disclosed Service fee, if it ever
  // appears as its own line item, stays itemized. Pre-deploy orders with no
  // VAT computed simply omit the note (never "Includes £0.00 VAT").
  const taxAmountCents = Number(order.taxAmountCents ?? 0);
  const totalLabel = order.totalCents > 0
    ? formatMoneyFromCents(order.totalCents, order.currency)
    : "Free";
  const vatNoteRow = taxAmountCents > 0
    ? `<tr>
      <td colspan="3" style="padding:4px 0 0 0;font-size:13px;color:${BRAND_MUTED};">Includes ${
      escapeHtml(
        formatMoneyFromCents(taxAmountCents, order.currency),
      )
    } VAT</td>
    </tr>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;border-top:1px solid ${BRAND_BORDER};">
    ${rows}
    <tr>
      <td style="padding:14px 0 0 0;font-size:15px;color:${BRAND_INK};font-weight:700;">Total</td>
      <td></td>
      <td align="right" style="padding:14px 0 0 0;font-size:15px;color:${BRAND_INK};font-weight:700;">${
    escapeHtml(
      totalLabel,
    )
  }</td>
    </tr>
    ${vatNoteRow}
  </table>`;
}

function renderTicketBlock(
  order: TicketBodyInput["order"],
  badge: string,
): string {
  if (order.tickets.length === 0) return "";
  const rows = order.tickets
    .map((t) => {
      return `<tr>
      <td style="padding:12px 16px;border:1px solid ${BRAND_BORDER};border-radius:10px;">
        <p style="margin:0;font-size:14px;font-weight:600;color:${BRAND_INK};">${
        escapeHtml(
          t.ticketName,
        )
      }</p>
        <p style="margin:4px 0 0 0;font-size:12px;color:${BRAND_ORANGE};font-weight:600;letter-spacing:0.04em;text-transform:uppercase;">${
        escapeHtml(
          badge,
        )
      }</p>
      </td>
    </tr>
    <tr><td style="height:8px;line-height:8px;font-size:0;">&nbsp;</td></tr>`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
    ${rows}
  </table>`;
}

function renderCalendarSection(input: TicketBodyInput): string {
  const legacyFree = input.variant === "ticket_confirmation_free";
  const links = buildCalendarLinks({
    title: input.event.title,
    startAtIso: input.event.startAt,
    // ORCH-0877 — pass real master end_at instead of fabricating a 3h default.
    // Closes Constitution #9 violation flagged in ORCH-0877 investigation.
    endAtIso: input.event.endAt,
    locationText: input.event.locationText,
    isOnline: input.event.isOnline,
    description: legacyFree
      ? `${input.event.title} — hosted by ${input.brand.name}. Order #${input.order.shortId}. Tickets attached to your confirmation email.`
      : `${input.event.title} — hosted by ${input.brand.name}. Order #${input.order.shortId}. Tickets are in the Mingla app.`,
    legacyRandomUid: legacyFree,
  });
  if (!links) return "";
  return renderCalendarBlockHtml(links);
}

// #2240 — the destination and the markup both come from appLink.ts. The order id
// used to be interpolated into an /orders/{id}/chat path on the marketing host
// that has never existed (HTTP 404).
//
// #3524 FOLLOW-UP — the CTA is now per-order when the caller has a minted claim
// URL, and this email's ONLY call to action. `appLink.ts` still owns both the
// markup and the fallback destination: what is threaded through here is the
// already-minted URL, never a path this file builds.
//
// #3827 Q-A3 — "who's going" drops out when the host made the guest list private.
function renderDownloadAppCta(
  privateGuestList: boolean | undefined,
  appCtaClaimUrl?: string | null,
): string {
  return renderAppCtaHtml(
    appCtaHeadlineFor("event", privateGuestList),
    appCtaClaimUrl,
  );
}

/**
 * `appCtaClaimUrl` — the per-order attendance claim URL, when the caller has
 * one. It is a SECOND PARAMETER rather than a field on `TicketBodyInput` because
 * it is not part of the order's content: the same body input renders with or
 * without it, and `TicketBodyInput` is shared with the PDF and SMS paths that
 * carry no link at all. Omit it and the button falls back to the download page.
 */
export function renderTicketBody(
  input: TicketBodyInput,
  appCtaClaimUrl?: string | null,
): {
  html: string;
  text: string;
  subject: string;
  preheader: string;
} {
  const copy = ticketCopyFor(input.variant);
  const dateLine = formatEventDateLine(
    input.event.startAt,
    input.event.endAt,
    input.event.timezone,
  );
  const heroHtml = renderHero(input);
  const orderShortLineHtml =
    `<p style="margin:24px 0 0 0;font-size:12px;color:${BRAND_MUTED};letter-spacing:0.04em;">Order #${
      escapeHtml(
        input.order.shortId,
      )
    }</p>`;
  const greeting = input.order.buyerName
    ? `<p style="margin:0 0 8px 0;font-size:14px;color:${BRAND_MUTED};">Hi ${
      escapeHtml(
        input.order.buyerName,
      )
    },</p>`
    : "";
  // issue #3827 — the guest-list party line. Empty string when unset, so the
  // email is byte-identical for every other order.
  const partyLineHtml = input.order.partyLine
    ? `<p style="margin:8px 0 0 0;font-size:15px;line-height:1.55;color:${BRAND_INK};font-weight:600;">${
      escapeHtml(
        input.order.partyLine,
      )
    }</p>`
    : "";
  const body = `${heroHtml}
    <div style="margin-top:24px;">
      ${greeting}
      <h1 style="margin:0;font-size:24px;line-height:1.25;color:${BRAND_INK};font-weight:700;">${
    escapeHtml(
      copy.heading,
    )
  }</h1>
      <p style="margin:8px 0 0 0;font-size:15px;line-height:1.55;color:${BRAND_MUTED};">${
    escapeHtml(
      copy.intro,
    )
  }</p>${partyLineHtml}
    </div>
    <div style="margin-top:24px;padding-top:20px;border-top:1px solid ${BRAND_BORDER};">
      <h2 style="margin:0;font-size:18px;color:${BRAND_INK};font-weight:700;">${
    escapeHtml(
      input.event.title,
    )
  }</h2>
      <p style="margin:6px 0 0 0;font-size:14px;color:${BRAND_MUTED};">Hosted by ${
    escapeHtml(
      input.brand.name,
    )
  }</p>
      ${renderDateLine(input.event)}
      ${renderLocationLine(input.event)}
    </div>
    ${renderTicketBlock(input.order, copy.deliveryBadge)}
    ${renderLineItems(input.order)}
    ${orderShortLineHtml}
    ${renderCalendarSection(input)}
    ${
    input.follow
      ? renderTicketFollowBlockHtml({
        brandName: input.brand.name,
        unfollowUrl: input.follow.unfollowUrl,
        followUrl: input.follow.followUrl,
        reason: input.follow.reason,
      })
      : ""
  }
    ${renderDownloadAppCta(input.event.privateGuestList, appCtaClaimUrl)}`;

  const totalText = input.order.totalCents > 0
    ? formatMoneyFromCents(input.order.totalCents, input.order.currency)
    : "Free";
  // ORCH-1006 Surface 7 (§7.2): inclusive-VAT note, mirroring the HTML body —
  // the VAT is inside the Total, restated as a note, not added on top.
  const vatNoteText = Number(input.order.taxAmountCents ?? 0) > 0
    ? `Includes ${
      formatMoneyFromCents(
        Number(input.order.taxAmountCents ?? 0),
        input.order.currency,
      )
    } VAT`
    : null;
  const textLines = [
    copy.heading,
    ...(input.order.partyLine ? [input.order.partyLine] : []),
    "",
    input.event.title,
    `Hosted by ${input.brand.name}`,
    dateLine,
    input.event.isOnline ? "Online event" : (input.event.locationText ?? ""),
    "",
    ...input.order.lineItems.map(
      (li) =>
        li.free === true
          ? `Free × ${li.quantity} — ${formatMoneyFromCents(0, input.order.currency)}`
          : `${li.quantity}× ${li.ticketName} — ${
            formatMoneyOrFree(
              li.totalCents,
              input.order.currency,
            )
          }`,
    ),
    `Total: ${totalText}`,
    vatNoteText,
    "",
    `Order #${input.order.shortId}`,
    ...(input.follow
      ? [
        "",
        ...ticketFollowTextLines({
          brandName: input.brand.name,
          unfollowUrl: input.follow.unfollowUrl,
          followUrl: input.follow.followUrl,
          reason: input.follow.reason,
        }),
      ]
      : []),
    // #2240 — the SAME working link the HTML body carries, from the same
    // resolver and the same `appCtaClaimUrl`, so the two bodies cannot diverge.
    appCtaTextLine(
      appCtaHeadlineFor("event", input.event.privateGuestList),
      appCtaClaimUrl,
    ),
    "",
    input.variant === "ticket_confirmation_free"
      ? "Your tickets are attached as a PDF — each one has a unique QR code for entry."
      : "Your tickets are waiting in the Mingla app.",
  ].filter((line) => line !== null && line !== undefined);

  return {
    html: body,
    text: textLines.join("\n"),
    subject: copy.subjectFor(input.event.title),
    preheader: copy.preheader,
  };
}

/** Issue #871 dedicated attendance-link email. This is intentionally separate
 * from ticket confirmation so a delivery retry cannot resend tickets/receipts. */
export function renderAttendanceClaimAvailableEmail(input: {
  eventTitle: string;
  claimUrl: string;
  rsvpPassUrl?: string;
}): { subject: string; html: string; text: string } {
  const title = escapeHtml(input.eventTitle);
  const claimUrl = escapeHtml(input.claimUrl);
  const passBlock = input.rsvpPassUrl
    ? `<p style="margin:16px 0 0"><a href="${
      escapeHtml(input.rsvpPassUrl)
    }">Open your RSVP pass</a></p>`
    : "";
  const passText = input.rsvpPassUrl
    ? `\n\nOpen your RSVP pass: ${input.rsvpPassUrl}`
    : "";
  return {
    subject: `Connect your attendance for ${input.eventTitle}`,
    html:
      `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#111827">
      <h1 style="font-size:24px">Connect your attendance</h1>
      <p>Your place at <strong>${title}</strong> is confirmed. Connect it to your Mingla account to see who’s going.</p>
      <p style="margin:24px 0"><a href="${claimUrl}" style="display:inline-block;padding:14px 20px;background:#eb7825;color:#111827;border-radius:12px;text-decoration:none;font-weight:700">Connect attendance</a></p>
      ${passBlock}
    </div>`,
    text:
      `Your place at ${input.eventTitle} is confirmed. Connect it to your Mingla account to see who’s going: ${input.claimUrl}${passText}`,
  };
}
