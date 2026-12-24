/**
 * #4928 S4 — the words of Message / Message all (design §3 "Message all, in Blast", spec §4.9).
 * Pure, so the composer's every answer is tested without rendering: each refusal the server can
 * give has its own sentence (no silent failure), and every person who was not sent to is said.
 */
import type {
  UnfinishedDropReason,
  UnfinishedMessageErrorCode,
  UnfinishedMessageQuote,
  UnfinishedMessageResult,
} from "../../services/unfinishedMessageService";

/** Composer header: "To: Unfinished checkouts · {Event}" (locked; the host cannot change it). */
export const composerAudienceLabel = (eventTitle: string | null): string =>
  `Unfinished checkouts · ${eventTitle !== null && eventTitle.trim().length > 0 ? eventTitle.trim() : "This event"}`;

/** Composer header chips (design: "3 still waiting", "1 by push", "1 by email", "1 by SMS"). */
export const composerChips = (quote: UnfinishedMessageQuote): string[] => {
  const chips = [`${quote.reachable} still waiting`];
  if (quote.byPush > 0) chips.push(`${quote.byPush} by push`);
  if (quote.byEmail > 0) chips.push(`${quote.byEmail} by email`);
  if (quote.bySms > 0) chips.push(`${quote.bySms} by SMS`);
  return chips;
};

/** Under the chips, only when someone is left out (never a contact, never a name). */
export const composerLeftOutNote = (quote: UnfinishedMessageQuote): string | null => {
  const parts: string[] = [];
  if (quote.unsubscribed > 0) parts.push(`${quote.unsubscribed} unsubscribed`);
  if (quote.recentlyMessaged > 0) parts.push(`${quote.recentlyMessaged} messaged in the last 24 hours`);
  const noWay = quote.leftOut - quote.unsubscribed;
  if (noWay > 0) parts.push(`${noWay} with no way to reach them`);
  return parts.length === 0 ? null : `Left out: ${parts.join(", ")}.`;
};

export const COMPOSER_HINT =
  "Only people who have not finished. Each gets one message, by the best way we have: push, then email, then SMS. Anyone who pays before it sends is dropped automatically.";

/** The words for a refused send. `partial` is what already went out before it stopped. */
export const sendErrorMessage = (code: UnfinishedMessageErrorCode, partial: UnfinishedMessageResult | null): string => {
  const sofar = partial !== null && partial.sent > 0 ? `Sent to ${partial.sent} so far. ` : "";
  switch (code) {
    case "UNFINISHED_MESSAGE_FORBIDDEN":
      return "Only marketing managers and above can message unfinished checkouts.";
    case "UNFINISHED_MESSAGE_OFF":
      return "Messaging unfinished checkouts is switched off right now. Nothing was sent.";
    case "UNFINISHED_MESSAGE_INVALID":
      return "Something in this message isn't right. Check every method has words, then try again.";
    case "UNFINISHED_MESSAGE_NETWORK":
      return `${sofar}No connection. Try again: nobody gets it twice.`;
    case "UNFINISHED_MESSAGE_INCOMPLETE":
      return `${sofar}It's a big list and it's still going. Tap Send again to carry on: nobody gets it twice.`;
    case "UNFINISHED_MESSAGE_FAILED":
      return `${sofar}Couldn't send. Try again: nobody gets it twice.`;
    default: {
      const never: never = code;
      return never;
    }
  }
};

/** The words for the people a send did not reach, by reason, in a fixed order. */
export const droppedLines = (result: UnfinishedMessageResult): string[] => {
  const r = result.droppedReasons;
  const n = (...keys: UnfinishedDropReason[]): number => keys.reduce((sum, key) => sum + (r[key] ?? 0), 0);
  const lines: string[] = [];
  const paid = n("paid", "not_waiting");
  if (paid > 0) lines.push(`${paid} paid or left before it went.`);
  const recent = n("recently_messaged", "already_in_group");
  if (recent > 0) lines.push(`${recent} already got a message from you in the last 24 hours.`);
  const allowance = n("allowance");
  if (allowance > 0) lines.push(`${allowance} not sent: this month's allowance is used up.`);
  const unreachable = n("not_reachable");
  if (unreachable > 0) lines.push(`${unreachable} can't be reached any more.`);
  const cantReceive = n("undeliverable", "opted_out");
  if (cantReceive > 0) lines.push(`${cantReceive} skipped: can't receive email.`);
  const eventStarted = n("event_started");
  if (eventStarted > 0) lines.push(`${eventStarted} not sent: the event had started.`);
  // #4972 — when the headline already says it (nothing sent yet), the line only adds why.
  const waiting = result.emailWaitingCount ?? 0;
  if (result.emailWaiting === "paced") {
    lines.push(
      result.sent > 0 && waiting > 0
        ? `${waiting} more ${waiting === 1 ? "email goes" : "emails go"} out gradually to protect inbox placement. Nobody gets it twice.`
        : "The emails go out gradually to protect inbox placement. Nobody gets it twice.",
    );
  } else if (result.emailWaiting === "held") {
    lines.push(
      result.sent > 0 && waiting > 0
        ? `${waiting} ${waiting === 1 ? "email is" : "emails are"} saved and will send once the pause is lifted.`
        : "The emails are saved and will send once the pause is lifted.",
    );
  }
  const texts = result.textWaitingCount ?? 0;
  if (texts > 0) {
    lines.push(`${texts} ${texts === 1 ? "text goes" : "texts go"} out at 8 AM Nigerian time: networks there don't deliver our texts at night. Nothing more to do.`);
  }
  const other = n("flag_off", "campaign_closed", "claim_failed");
  if (other > 0) lines.push(`${other} couldn't be sent. Try again.`);
  if (result.failed > 0) lines.push(`${result.failed} didn't go through.`);
  if (result.previewSkipped > 0) lines.push(`${result.previewSkipped} skipped: sending is off on this server.`);
  return lines;
};

const people = (n: number): string => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * The result headline. #4972: emails queued by pacing or saved while the brand is paused are
 * not "Nobody was messaged"; that is said only when nothing was sent, queued or saved.
 */
export const sentHeadline = (result: UnfinishedMessageResult): string => {
  if (result.sent > 0) return `Sent to ${people(result.sent)}`;
  const waiting = result.emailWaitingCount ?? 0;
  if (result.emailWaiting === "paced") {
    return waiting > 0 ? `Emails queued for ${people(waiting)}` : "Emails queued";
  }
  if (result.emailWaiting === "held") {
    return waiting > 0
      ? `Saved for ${people(waiting)}, sends when the pause lifts`
      : "Saved, sends when the pause lifts";
  }
  const texts = result.textWaitingCount ?? 0;
  if (texts > 0) return `Texts queued for ${people(texts)}`;
  return "Nobody was messaged";
};

/** Quote refused or failed. */
export const quoteErrorMessage = (forbidden: boolean): string =>
  forbidden
    ? "Only marketing managers and above can message unfinished checkouts."
    : "We couldn't load who is still waiting.";
