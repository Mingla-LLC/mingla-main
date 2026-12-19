/**
 * #4273 wave B — the Blast composer's selection model: which groups, which
 * methods, and which sealed lane a campaign travels on. Pure functions only.
 *
 * Every count the host reads comes from the server. Nothing here adds rows up.
 */

import { inviteesSourceKey } from "./inviteesAudience";
import { gsmSeptets } from "../../utils/smsCost";

export type BlastChannel = "email" | "sms" | "push";

/** Display order of the "Send by" chips, and the order a lead is chosen in. */
export const BLAST_CHANNEL_ORDER: readonly BlastChannel[] = ["email", "sms", "push"];

export const BLAST_CHANNEL_CHIP_LABEL: Record<BlastChannel, string> = {
  email: "Email",
  sms: "SMS",
  push: "Push · free",
};

/** Today's limit message, shown on the Push chip. */
export const PUSH_AUDIENCE_LIMIT = "pick Your Book, Followers or a saved group";

export function sortBlastChannels(channels: Iterable<BlastChannel>): BlastChannel[] {
  const set = new Set(channels);
  return BLAST_CHANNEL_ORDER.filter((channel) => set.has(channel));
}

/** The method whose draft leads the campaign group. */
export function leadBlastChannel(channels: Iterable<BlastChannel>): BlastChannel {
  return sortBlastChannels(channels)[0] ?? "email";
}

/** Toggles one method. Returns null when that would leave none ticked. */
export function toggleBlastChannel(
  channels: readonly BlastChannel[],
  channel: BlastChannel,
): BlastChannel[] | null {
  const next = channels.includes(channel)
    ? channels.filter((value) => value !== channel)
    : [...channels, channel];
  return next.length === 0 ? null : sortBlastChannels(next);
}

export const isBuyerSourceKey = (key: string): boolean =>
  key === "brand_buyers" || key.startsWith("event:");

export interface BlastAudienceOptionLike {
  kind:
    | "brand_buyers"
    | "event_buyers"
    | "event_invitees"
    | "all_brand_people"
    | "manual_group"
    | "brand_followers"
    | "brand_circle_extended";
  target_id: string;
}

/** The server's key for one picker row. */
export function sourceKeyForOption(option: BlastAudienceOptionLike): string {
  switch (option.kind) {
    case "all_brand_people":
      return "book";
    case "brand_followers":
      return "followers";
    case "brand_circle_extended":
      return "extended";
    case "manual_group":
      return `group:${option.target_id}`;
    case "brand_buyers":
      return "brand_buyers";
    case "event_buyers":
      return `event:${option.target_id}`;
    case "event_invitees":
      return inviteesSourceKey(option.target_id);
    default: {
      const unreachable: never = option.kind;
      return unreachable;
    }
  }
}

/** The source key behind a saved audience's query definition. */
export function sourceKeysForDefinition(
  audienceId: string,
  definition: { kind?: unknown; brand_id?: unknown; event_id?: unknown; sources?: unknown } | null,
): string[] {
  switch (definition?.kind) {
    case "combined_sources":
      return Array.isArray(definition.sources)
        ? definition.sources.filter((key): key is string => typeof key === "string")
        : [];
    case "all_brand_people":
      return ["book"];
    case "brand_followers":
      return ["followers"];
    case "brand_circle_extended":
      return ["extended"];
    case "manual_group":
      return [`group:${audienceId}`];
    case "brand_buyers":
      return ["brand_buyers"];
    case "event_buyers":
      return typeof definition.event_id === "string" ? [`event:${definition.event_id}`] : [];
    default:
      return [];
  }
}

/**
 * One group by one method keeps its existing lane unchanged. Anything wider
 * travels on the combined lane, which is what counts each person once. Followers
 * who are all in the Book also need it: the old follower lane leaves them out.
 * #4596: every event audience rides the combined lane: it is the only lane that
 * counts an event's RSVP guests, quotes them and refuses a blast to nobody.
 */
export function needsCombinedLane(
  sourceKeys: readonly string[],
  channels: readonly BlastChannel[],
  followersAlsoInBook = 0,
): boolean {
  if (sourceKeys.length === 0) return false;
  if (sourceKeys.some((key) => key.startsWith("event:"))) return true;
  // #4764 C6 — the event's invitees ride the combined lane too.
  if (sourceKeys.some((key) => key.startsWith("invitees:"))) return true;
  if (sourceKeys.length > 1 || channels.length > 1) return true;
  return sourceKeys[0] === "followers" && followersAlsoInBook > 0;
}

export interface SendByRules {
  sourceKeys: readonly string[];
  /** The combined lane is live for this host (false keeps one method at a time). */
  combinedAllowed: boolean;
  /** The sealed Book, group or follower lanes accept this audience on their own. */
  sealedAudience: boolean;
  lead: BlastChannel;
  /** Delivery switches per picked Mingla-reach source, by method. */
  followersEnabled?: Partial<Record<BlastChannel, boolean>>;
  extendedEnabled?: Partial<Record<BlastChannel, boolean>>;
  /** Display names of the picked buyer lists, the names the audience button uses. */
  buyerListNames?: readonly string[];
}

/**
 * Why Push is off while a buyer list is picked, naming those lists. The old
 * advice ("pick Your Book, Followers or a saved group") was wrong when the host
 * had already picked Your Book: it is the buyer list that turns Push off.
 */
export function pushBuyerListReason(names: readonly string[]): string {
  const base = "reaches Mingla accounts only, so it's off while";
  if (names.length === 0) return `${base} a buyer list is picked`;
  if (names.length === 1) return `${base} ${names[0]} is picked`;
  if (names.length === 2) return `${base} ${names[0]} and ${names[1]} are picked`;
  const more = names.length - 2;
  return `${base} ${names[0]}, ${names[1]} and ${more} more buyer ${more === 1 ? "list" : "lists"} are picked`;
}

/** Why each chip cannot be ticked right now. */
export function sendByUnavailable(rules: SendByRules): Partial<Record<BlastChannel, string>> {
  const reasons: Partial<Record<BlastChannel, string>> = {};
  for (const channel of BLAST_CHANNEL_ORDER) {
    if (rules.sourceKeys.includes("followers") && rules.followersEnabled?.[channel] === false) {
      reasons[channel] = "this isn't switched on for Followers yet";
    }
    if (rules.sourceKeys.includes("extended") && rules.extendedEnabled?.[channel] === false) {
      reasons[channel] = "this isn't switched on for Friends of your followers yet";
    }
    if (!rules.combinedAllowed && !rules.sealedAudience && channel !== rules.lead) {
      reasons[channel] = PUSH_AUDIENCE_LIMIT;
    }
  }
  // Unchanged rule, now on the chip: a buyer list has no Mingla account
  // guarantee, so Push is off for the whole selection, never for a subset.
  if (rules.sourceKeys.some(isBuyerSourceKey)) {
    reasons.push = pushBuyerListReason(rules.buyerListNames ?? []);
  }
  return reasons;
}

/**
 * Takes a method off when it stopped being available. At least one stays on: if
 * every ticked method went away, the first available one takes over.
 */
export function reconcileBlastChannels(
  channels: readonly BlastChannel[],
  unavailable: Partial<Record<BlastChannel, string>>,
): BlastChannel[] {
  const kept = sortBlastChannels(channels.filter((channel) => unavailable[channel] === undefined));
  if (kept.length > 0) return kept;
  const fallback = BLAST_CHANNEL_ORDER.find((channel) => unavailable[channel] === undefined);
  return [fallback ?? channels[0] ?? "email"];
}

// ── The cost line on the review sheet ───────────────────────────────────────

export interface SmsCostQuoteLike {
  costKind: "provider_estimate" | "not_metered";
  estimatedCostMinor: number | null;
  currency: string | null;
  costBreakdown?: ReadonlyArray<{
    currency: string;
    providerCostMinor: number;
    convertedCostMinor: number;
  }>;
}

const minorAmount = (minor: number): string => (minor / 100).toFixed(2);

/**
 * #4273 — the estimated provider cost, for one method's row or the total.
 * Information only: SMS is free to hosts under the monthly text cap. A total
 * across provider currencies was converted into the brand's currency at quote
 * time, so it reads "About" and lists the parts it was made of.
 */
export function smsCostLabel(quote: SmsCostQuoteLike, variant: "row" | "total"): string {
  if (quote.costKind !== "provider_estimate") return "Free";
  // #4273 — every text was skipped (e.g. no rate for their country): there is
  // nothing to price, which is not the same as a cost we could not work out.
  if (quote.estimatedCostMinor === 0 && quote.currency === null) return "No texts to pay for";
  if (quote.estimatedCostMinor === null || quote.currency === null) return "Cost unavailable";
  const amount = `${quote.currency} ${minorAmount(quote.estimatedCostMinor)}`;
  const parts = quote.costBreakdown ?? [];
  if (parts.length <= 1) {
    return variant === "row" ? `${amount} estimated` : `${amount} estimated provider cost`;
  }
  if (variant === "row") return `About ${amount} estimated`;
  const listed = parts
    .map((part) => `${part.currency} ${minorAmount(part.providerCostMinor)}`)
    .join(" + ");
  return `About ${amount} estimated provider cost (${listed}, converted at today's exchange rate)`;
}

/**
 * #4273 P2-a — the review's total cost. A ticked SMS method without a priced
 * preview means the total is unknown: never "Free", which would read as if the
 * texts cost nothing.
 */
export function reviewTotalCostLabel(
  figures: SmsCostQuoteLike,
  smsTicked: boolean,
  smsPriced: boolean,
): string {
  if (smsTicked && !smsPriced) return "Cost unavailable";
  return figures.costKind === "not_metered" ? "Free" : smsCostLabel(figures, "total");
}

/**
 * #4273 P2-a — Send waits until every ticked method has its own preview.
 * Null when every method is priced. Each entry is a method sent alongside the
 * lead; the lead has its own hold (getBookBlastDisabledReason).
 */
export function reviewSendHold(
  extras: ReadonlyArray<{ channel: BlastChannel; priced: boolean; pending: boolean }>,
): string | null {
  const waiting = extras.filter((extra) => !extra.priced);
  if (waiting.length === 0) return null;
  if (waiting.some((extra) => extra.pending)) return "Checking reach and cost for every method…";
  const names = waiting.map((extra) => METHOD_NAME[extra.channel]).join(" and ");
  return `${names} ${waiting.length === 1 ? "has" : "have"} no preview yet. Refresh the preview before sending.`;
}

/** "Your Book + Followers", shortened so the button stays one line. */
export function audienceButtonName(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length <= 3) return names.join(" + ");
  return `${names.slice(0, 2).join(" + ")} + ${names.length - 2} more`;
}

const people = (count: number): string => (count === 1 ? "1 person" : `${count} people`);

/** #4962 D5 — how many each method reaches, in the method's own words. */
const METHOD_REACH_WORD: Record<BlastChannel, string> = {
  email: "by email",
  sms: "by text",
  push: "on the app",
};
export function methodReachLabel(channel: BlastChannel, count: number): string {
  return `${count} ${METHOD_REACH_WORD[channel]}`;
}

/**
 * #4962 D5 — the composer's audience line: "48 people · 41 by email", with each
 * ticked method's reach ("· 6 by text"). Push reaches everyone on the app, so a
 * push-only send is just "3 people". A method whose reach is still unknown is
 * left out rather than guessed. Null until the total is known.
 */
export function audienceMethodLine(input: {
  total: number | null;
  channels: readonly BlastChannel[];
  reach: Partial<Record<BlastChannel, number | null>>;
}): string | null {
  if (input.total === null) return null;
  const parts = [people(input.total)];
  for (const channel of sortBlastChannels(input.channels)) {
    if (channel === "push") continue;
    const count = input.reach[channel];
    if (typeof count === "number") parts.push(methodReachLabel(channel, count));
  }
  return parts.join(" · ");
}

/**
 * The picker's Done count. While the server recounts, the last number stays
 * (#4962: dimmed, never a flicker to "Counting…"); `last` is null before the
 * first answer.
 */
export type PickerCountState =
  | { state: "none" }
  | { state: "counting"; last?: number | null }
  | { state: "ready"; people: number }
  | { state: "unavailable" };

export function pickerDoneLabel(count: PickerCountState): string {
  switch (count.state) {
    case "none":
      return "Pick at least one group";
    case "counting":
      return typeof count.last === "number" ? `Done · ${people(count.last)}` : "Counting…";
    case "ready":
      return `Done · ${people(count.people)}`;
    case "unavailable":
      // Never a sum of rows: the review sheet still shows the server's total.
      return "Done";
    default: {
      const unreachable: never = count;
      return unreachable;
    }
  }
}

/**
 * AUDIENCE block detail for one group, from the server's totals. #4962: the
 * overlap is said once ("Nobody gets it twice"), so no "also in Your Book".
 */
export function audienceSourceDetail(source: {
  key: string;
  count: number;
  alsoInBookCount?: number;
}): string {
  return people(source.count);
}

// ── Pre-fill: one message, written once ─────────────────────────────────────

const REMOVABLE_TOKEN =
  /\{\{event:[^}]*\}\}|\{(?:first_name|event_name|event_date|event_date_short|event_time|doors_open|ends_at|event_url|spots_left|previous_event_name|next_event_name|event_id|brand_name)\}/;

/** A name of only spaces or invisible characters is no name. */
function visibleBrandName(name: string | null): string {
  const trimmed = name?.trim() ?? "";
  return trimmed.replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "").length > 0 ? trimmed : "";
}

/**
 * SMS and push have no personalization step on the way out (only email's send
 * loop substitutes), so a token would reach the guest as raw "{first_name}".
 * The brand name is known here and is written in; the rest are removed.
 *
 * This runs on what the host typed, so it touches ONLY the spot a token held:
 * the space and punctuation a removal would strand. Everything else, emoticons,
 * lists, "...", "!!!", line breaks, comes back exactly as written.
 */
export function stripUnsupportedTokens(text: string, brandName: string | null): string {
  const brand = visibleBrandName(brandName);
  // A blank name falls through to the removal below; a token never goes out raw.
  let out = brand.length > 0 ? text.split("{brand_name}").join(brand) : text;
  for (;;) {
    const match = REMOVABLE_TOKEN.exec(out);
    if (match === null) return out;
    out = removeTokenAt(out, match.index, match[0].length);
  }
}

function removeTokenAt(text: string, start: number, length: number): string {
  let before = text.slice(0, start);
  let after = text.slice(start + length);
  const spaceBefore = /[ \t]+$/.test(before);
  const spaceAfter = /^[ \t]+/.test(after);
  before = before.replace(/[ \t]+$/, "");
  after = after.replace(/^[ \t]+/, "");
  const lineStart = before.length === 0 || before.endsWith("\n");
  const closing = /^[,.!?;:]+/.exec(after)?.[0] ?? "";
  if (lineStart) {
    // Nothing is left for the punctuation to close.
    return before + after.slice(closing.length).replace(/^[ \t]+/, "");
  }
  if (closing.length > 0) {
    // "Friday, {first_name}." reads "Friday.", never "Friday,."
    return before.replace(/[,;:]$/, "") + after;
  }
  if (after.length === 0 || after.startsWith("\n")) return before + after;
  return `${before}${spaceBefore || spaceAfter ? " " : ""}${after}`;
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201D", ldquo: "\u201C",
  sbquo: "\u201A", bdquo: "\u201E", prime: "\u2032", Prime: "\u2033",
  mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", bull: "\u2022", middot: "\u00B7",
  copy: "\u00A9", reg: "\u00AE", trade: "\u2122", deg: "\u00B0", para: "\u00B6", sect: "\u00A7",
  euro: "\u20AC", pound: "\u00A3", yen: "\u00A5", cent: "\u00A2", curren: "\u00A4",
  times: "\u00D7", divide: "\u00F7", plusmn: "\u00B1", frac12: "\u00BD", frac14: "\u00BC", frac34: "\u00BE",
  iexcl: "\u00A1", iquest: "\u00BF", laquo: "\u00AB", raquo: "\u00BB", shy: "", zwj: "\u200D", zwnj: "\u200C",
  aacute: "\u00E1", agrave: "\u00E0", acirc: "\u00E2", atilde: "\u00E3", auml: "\u00E4", aring: "\u00E5", aelig: "\u00E6",
  ccedil: "\u00E7", eacute: "\u00E9", egrave: "\u00E8", ecirc: "\u00EA", euml: "\u00EB",
  iacute: "\u00ED", igrave: "\u00EC", icirc: "\u00EE", iuml: "\u00EF", ntilde: "\u00F1",
  oacute: "\u00F3", ograve: "\u00F2", ocirc: "\u00F4", otilde: "\u00F5", ouml: "\u00F6", oslash: "\u00F8",
  uacute: "\u00FA", ugrave: "\u00F9", ucirc: "\u00FB", uuml: "\u00FC", yacute: "\u00FD", yuml: "\u00FF", szlig: "\u00DF",
  Aacute: "\u00C1", Agrave: "\u00C0", Auml: "\u00C4", Eacute: "\u00C9", Egrave: "\u00C8", Ntilde: "\u00D1", Ouml: "\u00D6", Uuml: "\u00DC",
};

/** One pass only, so "&amp;lt;" reads "&lt;" as the author wrote it. */
function decodeEntities(text: string): string {
  return text.replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{0,31});/g, (whole, code: string) => {
    if (code.startsWith("#")) {
      const value = /^#[xX]/.test(code)
        ? Number.parseInt(code.slice(2), 16)
        : Number.parseInt(code.slice(1), 10);
      const valid = value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff);
      return valid ? String.fromCodePoint(value) : " ";
    }
    // An unknown name is markup, not words: it never reaches a guest as text.
    return NAMED_ENTITIES[code] ?? (/^[a-zA-Z]+[0-9]*$/.test(code) ? " " : whole);
  });
}

/** The email body as one line of plain words: no HTML, no event cards. */
export function emailBodyToPlainText(bodyHtml: string): string {
  return decodeEntities(
    bodyHtml
      .replace(/\{\{event:[^}]*\}\}/g, " ")
      // #4656 — a photo has no words for a text or a push.
      .replace(/\{\{image:[^}]*\}\}/g, " ")
      .replace(/<\s*(style|script)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Filled-in text is ours to tidy; what the host typed never comes through here. */
function tidyFilledText(text: string): string {
  return text
    .replace(/[ \t]+([,.!?;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t,.;:!?-]+/, "")
    .trim();
}

/** Marks that attach to the character before them, so a cut cannot land there. */
const ATTACHES_TO_PREVIOUS = /^[\u0300-\u036F\u200D\uFE0E\uFE0F\u20E3]|^\uD83C[\uDFFB-\uDFFF]|^\uDB40[\uDC20-\uDC7F]/;

/** The longest whole-character prefix within `units`. Never half an emoji. */
function cutAtCharacter(text: string, units: number): string {
  let end = Math.min(units, text.length);
  for (;;) {
    if (end <= 0) return "";
    const last = text.charCodeAt(end - 1);
    const isHalfPair = last >= 0xd800 && last <= 0xdbff;
    const rest = text.slice(end);
    if (!isHalfPair && !ATTACHES_TO_PREVIOUS.test(rest) && last !== 0x200d) {
      return text.slice(0, end);
    }
    end -= 1;
  }
}

function fitToLength(
  text: string,
  max: number,
  measure: (value: string) => number = (value) => value.length,
): string {
  if (measure(text) <= max) return text;
  const room = max - measure("...");
  let cut = cutAtCharacter(text, room);
  while (measure(cut) > room) cut = cutAtCharacter(cut, cut.length - 1);
  const lastSpace = cut.lastIndexOf(" ");
  // Back up to a whole word unless that would throw away most of the room.
  const end = lastSpace >= cut.length * 0.6 ? lastSpace : cut.length;
  return `${cut.slice(0, end).replace(/[\s,.;:!?-]+$/, "")}...`;
}

/** The STOP footer the adapter adds on its own line: "\n\nReply STOP to opt out." */
const SMS_FOOTER_LENGTH = 24;
/**
 * Auto-filled SMS fits ONE segment with the footer, so filling in never makes a
 * Blast cost more than one text per person. The host can write longer, and the
 * reach, encoding and segment estimate on the card stays visible either way.
 */
export const SMS_PREFILL_MAX_GSM = 160 - SMS_FOOTER_LENGTH;
export const SMS_PREFILL_MAX_UCS2 = 70 - SMS_FOOTER_LENGTH;
export const PUSH_PREFILL_MAX = 120;
export const PUSH_TITLE_MAX = 80;

// Same alphabet test as the send path (utils/smsCost.isGsm7), after its folding.
export interface SmsMeasure {
  isGsm7: (text: string) => boolean;
  sanitizeGsm7: (text: string) => string;
}

export function prefillSmsFromEmail(
  input: { subject: string; bodyHtml: string; brandName: string | null },
  measure: SmsMeasure,
): string {
  const subject = tidyFilledText(stripUnsupportedTokens(input.subject, input.brandName));
  const body = tidyFilledText(stripUnsupportedTokens(emailBodyToPlainText(input.bodyHtml), input.brandName));
  if (subject.length === 0 && body.length === 0) return "";
  const headline = subject.length === 0 || /[.!?:]$/.test(subject) ? subject : `${subject}.`;
  const words = [headline, body].filter((part) => part.length > 0).join(" ");
  const brand = visibleBrandName(input.brandName);
  const full = brand.length > 0 ? `${brand}: ${words}` : words;
  const folded = measure.sanitizeGsm7(full);
  return measure.isGsm7(folded)
    ? fitToLength(folded, SMS_PREFILL_MAX_GSM, gsmSeptets)
    : fitToLength(folded, SMS_PREFILL_MAX_UCS2);
}

export function prefillPushFromEmail(input: { bodyHtml: string; brandName: string | null }): string {
  const body = tidyFilledText(stripUnsupportedTokens(emailBodyToPlainText(input.bodyHtml), input.brandName));
  return fitToLength(body, PUSH_PREFILL_MAX);
}

/** The email subject feeds the push title. */
export function pushTitleFromSubject(subject: string, brandName: string | null): string {
  return fitToLength(tidyFilledText(stripUnsupportedTokens(subject, brandName)), PUSH_TITLE_MAX);
}

// ── Plain sentences for choices made on the host's behalf ───────────────────

const METHOD_NAME: Record<BlastChannel, string> = { email: "Email", sms: "SMS", push: "Push" };

/**
 * A method the host ticked went away because of the groups they picked. Says so
 * in a sentence, because a chip going grey is easy to miss when the Blast then
 * goes out by a method they never chose.
 *
 * #4273 P3-d — `current` is what is ticked NOW. The sentence is re-read from
 * it on every render, so unticking a method afterwards (or ticking a dropped
 * one back) never leaves it naming a method that is no longer going out.
 * Defaults to `after`, the methods right after the automatic change.
 */
export function blastFallbackSentence(
  before: readonly BlastChannel[],
  after: readonly BlastChannel[],
  sourceKeys: readonly string[],
  current: readonly BlastChannel[] = after,
): string | null {
  const dropped = before.filter((channel) =>
    !after.includes(channel) && !current.includes(channel)
  );
  if (dropped.length === 0 || current.length === 0) return null;
  const names = dropped.map((channel) => METHOD_NAME[channel]).join(" and ");
  const who = dropped.includes("push") && sourceKeys.some(isBuyerSourceKey)
    ? "a buyer list"
    : "these groups";
  const replacement = after.filter((channel) =>
    !before.includes(channel) && current.includes(channel)
  );
  const method = (replacement.length > 0 ? replacement : current)
    .map((channel) => METHOD_NAME[channel]).join(" and ");
  return replacement.length > 0
    ? `${names} can't reach ${who}, so this will go by ${method} instead.`
    : `${names} can't reach ${who}, so this will go by ${method} only.`;
}

/**
 * A method nobody can receive on must not hold back the others: when the lead
 * reaches no one and another method reaches someone, the lead steps aside.
 */
export function leadStepsAside(
  leadReachable: number | null,
  siblingReachable: readonly (number | null)[],
): boolean {
  return leadReachable === 0 && siblingReachable.some((count) => (count ?? 0) > 0);
}

/** The SMS card's reach line when there is no number yet. */
export function smsReachNote(state: "none_picked" | "loading" | "unavailable"): string {
  switch (state) {
    case "none_picked":
      return "Pick who gets this to see reach";
    case "loading":
      return "Loading reach…";
    case "unavailable":
      return "Reach shows on review";
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

// #4596 — the event-audience copy (guests / buyers / people) lives in its own
// dependency-free module: the eager Audiences tab names event rows with it, and
// importing this whole composer model there would put it on the boot path.
export * from "./eventAudienceCopy";

// Lives in its own tiny module: the campaigns list and campaign screen import
// it without pulling this model into their chunks.
export { campaignFailureCopy } from "./campaignFailureCopy";
