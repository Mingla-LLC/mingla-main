// #3682 wave 3 — the words for a send-now where some recipients were not
// reached. Pure (no client imports) so screens and services share it.

import {
  HOLD_SAVED_BODY,
  HOLD_SAVED_ROW_STATUS,
  HOLD_SAVED_TITLE,
} from "../../features/marketing/deliverabilityLabels";

/**
 * Truthful line for a send where some recipients did not get it. #4892: it
 * never blames "the provider" — Mingla itself holds or refuses most of these
 * (a number that doesn't look right, a country it can't text yet), so the line
 * points the host to the report, where each one is named with its reason.
 */
export function partialSendLine(delivered: number, failed: number): string {
  const people = (n: number): string => `${n} ${n === 1 ? "person" : "people"}`;
  return `Sent to ${people(delivered)}. ${people(failed)} didn't get it. See who in Campaigns.`;
}

const peopleCount = (n: number): string => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * #4273 — the honest reason a reachable phone is not texted: Mingla has no
 * provider rate for that country yet. Null when nobody was skipped for it.
 */
export function unpricedSmsLine(count: number | null | undefined): string | null {
  if (typeof count !== "number" || count <= 0) return null;
  return `${peopleCount(count)} can't be texted: Mingla can't text their country yet.`;
}

/**
 * #4656 — the Ready to send line for a text with photos: who gets the photo
 * inside the text, who gets a link to it, and the monthly texts it uses (a
 * picture text counts 3). Null when the text carries no photo.
 */
export function smsPhotoSplitLine(quote: {
  reachableCount: number;
  mmsCount?: number;
  photoLinkCount?: number;
  allowanceUnits?: number;
} | null | undefined): string | null {
  if (quote === null || quote === undefined) return null;
  const withPhoto = quote.mmsCount ?? 0;
  const asLink = quote.photoLinkCount ?? 0;
  if (withPhoto + asLink === 0) return null;
  const units = quote.allowanceUnits ?? quote.reachableCount + 2 * withPhoto;
  const parts = [
    withPhoto > 0 ? `${withPhoto} with the photo` : null,
    asLink > 0 ? `${asLink} with a link to it` : null,
  ].filter((part): part is string => part !== null);
  return `${parts.join(" · ")}. Uses ${units} of this month's texts${
    withPhoto > 0 ? " (photo texts count as 3)" : ""
  }.`;
}

/**
 * #4273 P2-a — one set of words for a Blast preview that failed on price, for
 * the lead method and for a method sent alongside it. Null when the code is
 * not a pricing failure (the caller keeps its own words).
 */
export function bookPricingErrorCopy(code: string): string | null {
  if (code.includes("RATE_BOOK_EXPIRED")) {
    return "SMS pricing needs a fresh provider rate card before this campaign can be sent.";
  }
  if (code.includes("RATE_BOOK_UNAVAILABLE")) {
    return "SMS pricing is unavailable right now. Mingla needs to refresh the provider rate card before sending.";
  }
  if (code.includes("COST")) {
    return "Provider cost could not be verified. Refresh the preview before confirming.";
  }
  if (code.includes("MMS_MEDIA_INVALID")) {
    return "One of the photos can't be sent. Remove it and add it again.";
  }
  return null;
}

/**
 * #4656 — what happened to ONE method of a sent campaign group. The sent sheet
 * shows one row per method so a held SMS never reads as "goes out in under a
 * minute" just because the email went straight away.
 */
export interface SentChannelResult {
  channel: "email" | "sms" | "push";
  delivered: number;
  deferred: number;
  failed: number;
  /** The host picked a later time; nothing went out yet. */
  scheduled: boolean;
  /** #4972 — saved while the brand's email is paused; it sends once the pause is lifted. */
  held?: boolean;
}

export type SentChannelTone = "ok" | "held" | "warn";

export interface SentChannelRow {
  status: string;
  tone: SentChannelTone;
  detail: string;
}

export function sentChannelRow(result: SentChannelResult): SentChannelRow {
  if (result.held === true) {
    return { status: HOLD_SAVED_ROW_STATUS, tone: "held", detail: `${HOLD_SAVED_TITLE} ${HOLD_SAVED_BODY}` };
  }
  if (result.scheduled) {
    return { status: "Scheduled", tone: "ok", detail: "Goes out at the time you picked." };
  }
  if (result.failed > 0) {
    return { status: "Partly sent", tone: "warn", detail: partialSendLine(result.delivered, result.failed) };
  }
  if (result.deferred > 0 && result.delivered === 0) {
    return {
      status: "Held",
      tone: "held",
      detail: `${peopleCount(result.deferred)} held for allowed local messaging hours. Sends automatically when their window opens.`,
    };
  }
  if (result.deferred > 0) {
    return {
      status: "Sending",
      tone: "held",
      detail: `${peopleCount(result.delivered)} now. ${peopleCount(result.deferred)} held for allowed local messaging hours.`,
    };
  }
  return {
    status: "Sending now",
    tone: "ok",
    detail: result.delivered > 0
      ? `To ${peopleCount(result.delivered)}. Done in under a minute.`
      : "Going out now.",
  };
}

/** #4656 — the sheet's title, from every method's result. */
export function sentGroupTitle(results: readonly SentChannelResult[]): string {
  if (results.length > 0 && results.every((row) => row.held === true)) return HOLD_SAVED_TITLE;
  if (results.length > 0 && results.every((row) => row.scheduled || row.held === true)) return "Scheduled.";
  if (results.some((row) => row.failed > 0)) return "Partly sent.";
  if (results.some((row) => row.deferred > 0)) return "Sending started.";
  return "On the way.";
}

/**
 * #4656 — the SMS card's "+ Event": add the event's link to the end of the
 * text. A link already in the text is never added twice.
 */
export function appendEventLink(body: string, url: string): string {
  if (body.includes(url)) return body;
  const trimmed = body.replace(/\s+$/, "");
  return trimmed.length === 0 ? url : `${trimmed} ${url}`;
}
