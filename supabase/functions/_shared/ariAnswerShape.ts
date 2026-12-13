/** Issue #4637 — deterministic host-answer shape and repair helpers. */

import { ariReplyNamesEvent } from "./ariNamedEventBinding.ts";
import { hostAsksForWrite } from "./ariClaimCheck.ts";
import {
  eventListModel,
  eventListSentence,
  eventSalesFacts,
  eventSalesSentence,
} from "./ariEventCards.ts";

export const ARI_FILLER_REPLIES = Object.freeze([
  "here's what i found",
  "here you go",
  "here are the results",
  "here's what i see",
  "done",
]);

export type AriAnswerShapeIssue =
  | "EMPTY_TEXT"
  | "FILLER_ONLY"
  | "ACTION_ENDED_ON_READ"
  | "CARD_WITHOUT_PROSE"
  | "KNOWN_SLOT_ASKED"
  | "MULTIPLE_SLOT_QUESTIONS";

export interface AriKnownSlots {
  brand?: string | null;
  payout_country?: string | null;
  currency?: string | null;
  event?: string | null;
}

function normalizedReply(text: string): string {
  return text.trim().toLocaleLowerCase().replace(/[.!?]+$/g, "").trim();
}

export function isAriFillerOnly(text: string): boolean {
  return ARI_FILLER_REPLIES.includes(normalizedReply(text));
}

/**
 * MINGLA-INVARIANT: I-ARI-HINT-READ-NEVER-FORCES-WRITE | issue #4764 | When the model intent read fell back to hints, a hint-only wantsAction never counts as the host asking for an action; only a model-read wantsAction or the host's own write words (hostAsksForWrite) do, so a plain read such as "List my events" never forces a write continuation or a create question.
 */
export function answerShapeHostAskedAction(input: {
  source: "model" | "hints";
  wantsAction: boolean;
  message: string;
}): boolean {
  return (input.source === "model" && input.wantsAction) ||
    hostAsksForWrite(input.message);
}

export function checkAnswerShape(input: {
  text: string;
  hasCard?: boolean;
  lastStepWasRead?: boolean;
  hostAskedAction?: boolean;
  hasProposal?: boolean;
  knownSlots?: AriKnownSlots;
}): AriAnswerShapeIssue | null {
  if (!input.text.trim()) {
    return input.hasCard ? "CARD_WITHOUT_PROSE" : "EMPTY_TEXT";
  }
  if (isAriFillerOnly(input.text)) return "FILLER_ONLY";
  if (
    input.lastStepWasRead && input.hostAskedAction && !input.hasProposal &&
    !asksOneQuestion(input.text)
  ) return "ACTION_ENDED_ON_READ";
  if (input.knownSlots && asksForKnown(input.text, input.knownSlots)) {
    return "KNOWN_SLOT_ASKED";
  }
  if (questionSentences(input.text).length > 1) {
    return "MULTIPLE_SLOT_QUESTIONS";
  }
  return null;
}

export function answerShapeRepairInstruction(
  issue: AriAnswerShapeIssue,
): string {
  switch (issue) {
    case "EMPTY_TEXT":
    case "FILLER_ONLY":
      return "Answer the owner directly with the key result in the first sentence. Do not use a filler sentence by itself.";
    case "ACTION_ENDED_ON_READ":
      return "The owner asked for an action. Make the protected write proposal now, or ask exactly one question for the first missing value.";
    case "CARD_WITHOUT_PROSE":
      return "Write one plain sentence explaining the card and what confirming it will do.";
    case "KNOWN_SLOT_ASKED":
      return "Do not ask for a value already present in the turn context. State the known value and continue.";
    case "MULTIPLE_SLOT_QUESTIONS":
      return "Ask exactly one question for the first missing value.";
  }
}

const SLOT_PATTERNS: Readonly<Record<keyof AriKnownSlots, RegExp>> = {
  brand: /\b(?:which|what)\s+(?:brand|business)\b|\bbrand\s+should\b/i,
  payout_country:
    /\b(?:which|what)\s+(?:bank|payout)\s+country\b|\bwhere\s+is\s+your\s+bank\b/i,
  currency: /\b(?:which|what)\s+currency\b/i,
  event: /\b(?:which|what)\s+event\b|\bevent\s+should\b/i,
};

export function asksForKnown(
  text: string,
  known: AriKnownSlots,
): { slot: keyof AriKnownSlots; value: string } | null {
  for (const slot of Object.keys(SLOT_PATTERNS) as (keyof AriKnownSlots)[]) {
    const value = known[slot];
    if (
      typeof value === "string" && value.trim() &&
      SLOT_PATTERNS[slot].test(text)
    ) return { slot, value: value.trim() };
  }
  return null;
}

const QUESTION_SLOT_PATTERNS: readonly RegExp[] = [
  /\b(?:brand|business)\b/i,
  /\b(?:bank|payout)\s+country\b/i,
  /\bcurrency\b/i,
  /\bevent\b/i,
  /\b(?:date|day|time|when)\b/i,
  /\b(?:place|venue|location|where)\b/i,
  /\b(?:price|amount|percent|percentage|cost)\b/i,
  /\b(?:name|title|code)\b/i,
];

function questionSentences(text: string): string[] {
  return text.match(/[^?]+\?/g)?.map((part) => part.trim()).filter(Boolean) ??
    [];
}

export function asksOneQuestion(text: string): boolean {
  return questionSentences(text).length === 1;
}

export function questionSlotCount(text: string): number {
  const slots = new Set<number>();
  for (const question of questionSentences(text)) {
    QUESTION_SLOT_PATTERNS.forEach((pattern, index) => {
      if (pattern.test(question)) slots.add(index);
    });
  }
  return slots.size;
}

function ownerSubject(toolName: string): string {
  const fixed: Record<string, string> = {
    list_brands: "your brands",
    list_events: "your events",
    get_event_settings: "the event settings",
    list_discounts: "the discount codes",
    list_event_orders: "the event orders",
    list_brand_team: "the brand team",
    list_memory_notes: "your saved Ari notes",
    get_brand_site: "the website",
    get_operator_snapshot: "your workspace",
  };
  return fixed[toolName] ?? "your workspace";
}

function resultRows(result: unknown): unknown[] | null {
  if (Array.isArray(result)) return result;
  if (!result || typeof result !== "object") return null;
  for (
    const key of ["rows", "items", "events", "brands", "orders", "discounts"]
  ) {
    const value = (result as Record<string, unknown>)[key];
    if (Array.isArray(value)) return value;
  }
  return null;
}

const EMPTY_NOUN: Readonly<Record<string, string>> = {
  list_brands: "brands",
  list_events: "events",
  list_discounts: "discount codes",
  list_event_orders: "orders",
  list_brand_team: "team members",
  list_memory_notes: "saved Ari notes",
};

/** Last-resort read answer: specific enough to replace filler, never invented. */
export function deterministicReadAnswer(
  toolName: string,
  result: unknown,
  brandName: string | null = null,
  now: Date = new Date(),
  titles: ReadonlyMap<string, string> = new Map(),
): string {
  const subject = ownerSubject(toolName);
  // #4599: a sales read states the number and names the event it actually
  // covered (by id), never only a pointer at the card.
  if (toolName === "get_event_order_reconciliation") {
    const sales = eventSalesFacts(result, titles);
    if (sales) return eventSalesSentence(sales);
  }
  // #4599: a list of events states the counts by group.
  if (toolName === "list_events") {
    const model = eventListModel(result, now);
    if (model) return eventListSentence(model);
  }
  const rows = resultRows(result);
  if (rows) {
    if (rows.length === 0) {
      const noun = EMPTY_NOUN[toolName] ?? "matching records";
      const brand = brandName?.trim();
      return brand && toolName !== "list_brands"
        ? `I couldn't find any ${noun} for ${brand}.`
        : `I couldn't find any ${noun}.`;
    }
    return `I checked ${subject} and found ${rows.length}. The details are in the card below.`;
  }
  if (result === null || result === undefined) {
    return `I checked ${subject}, but there was no saved result to show. Want me to try a different route?`;
  }
  return `I checked ${subject}. The current details are in the card below.`;
}

export function confirmKnownSlotSentence(
  known: { slot: keyof AriKnownSlots; value: string },
): string {
  const noun: Record<keyof AriKnownSlots, string> = {
    brand: "brand",
    payout_country: "bank country",
    currency: "currency",
    event: "event",
  };
  return `I'll use ${known.value} as the ${noun[known.slot]}.`;
}

const SETTINGS_REQUEST =
  /\b(?:actual\s+)?settings?\b|\b(?:refund\s+policy|door\s+sales?|instalments?|installments?|payment\s+plans?|transfers?|ticket\s+settings?|capacity)\b/i;

export function isEventSettingsRequest(text: string): boolean {
  if (!SETTINGS_REQUEST.test(text)) return false;
  return /\b(?:event|ticket|refund|door\s+sales?|instalments?|installments?|payment\s+plans?|transfers?|capacity|most\s+recent|latest)\b/i
    .test(
      text,
    ) || /\b[A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+)+\s+settings\b/.test(text);
}

const COMPOUND_EVENT_WORK =
  /\b(?:calculate|compare|create|draft|make|prepare|publish|repl(?:y|ies)|reschedul\w*|update|work\s+out|write)\b|\b(?:guest|holding|public)\s+(?:notice|post|repl(?:y|ies))\b/i;

/**
 * A direct settings question may finish from the deterministic settings read.
 * Compound host work still gets that read as evidence, then returns to Ari so
 * calculations, drafts and every other requested part are completed.
 */
export function isDirectEventSettingsRequest(text: string): boolean {
  return isEventSettingsRequest(text) && !COMPOUND_EVENT_WORK.test(text);
}

/** Always-on first read for settings truth, independent of prompt rollout. */
export function eventSettingsInitialRead(
  ownerText: string,
  brandId: string | null,
): { name: "list_events"; args: Record<string, unknown> } | null {
  return brandId && isEventSettingsRequest(ownerText)
    ? {
      name: "list_events",
      args: { brand_id: brandId, upcoming_only: false, limit: 50 },
    }
    : null;
}

interface EventListRow {
  id?: unknown;
  title?: unknown;
  updated_at?: unknown;
}

export interface AriEventSettingsSelection {
  eventId: string;
  title: string;
}

/**
 * The previous settings read is durable conversation evidence. Referential
 * follow-ups may reuse its event identity, but `eventSettingsReadAfterList`
 * still requires that identity to be present in a fresh caller-authorized
 * event list before another read is planned.
 */
export function previousEventSettingsSelection(
  history: readonly unknown[],
): AriEventSettingsSelection | null {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const row = history[index];
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const toolResults = (row as { tool_results?: unknown }).tool_results;
    if (
      !toolResults || typeof toolResults !== "object" ||
      Array.isArray(toolResults)
    ) continue;
    const tool = toolResults as Record<string, unknown>;
    if (tool.tool_name !== "get_event_settings") continue;
    const result = tool.result && typeof tool.result === "object" &&
        !Array.isArray(tool.result)
      ? tool.result as Record<string, unknown>
      : null;
    const event = result?.event && typeof result.event === "object" &&
        !Array.isArray(result.event)
      ? result.event as Record<string, unknown>
      : null;
    if (
      typeof event?.id === "string" && typeof event.title === "string" &&
      event.title.trim()
    ) {
      return { eventId: event.id, title: event.title.trim() };
    }
  }
  return null;
}

function escapeTitlePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function eventSettingsReadAfterList(
  ownerText: string,
  result: unknown,
  previousSelection: AriEventSettingsSelection | null = null,
):
  | { kind: "read"; eventId: string; title: string }
  | { kind: "clarify"; text: string }
  | null {
  if (!isEventSettingsRequest(ownerText)) return null;
  const rows = result && typeof result === "object" && !Array.isArray(result) &&
      Array.isArray((result as { events?: unknown }).events)
    ? (result as { events: EventListRow[] }).events.flatMap((row) =>
      typeof row.id === "string" && typeof row.title === "string"
        ? [{
          id: row.id,
          title: row.title.trim(),
          updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
        }]
        : []
    )
    : [];
  if (rows.length === 0) {
    return {
      kind: "clarify",
      text:
        "I couldn't find an event in this brand whose settings I can confirm. Which event should I check?",
    };
  }
  const normalizedOwner = ownerText.toLocaleLowerCase().replace(/\s+/g, " ");
  const titleMatches = rows.filter((row) => {
    const title = row.title.toLocaleLowerCase().replace(/\s+/g, " ");
    return new RegExp(
      `(?:^|[^\\p{L}\\p{N}])${escapeTitlePattern(title)}(?:$|[^\\p{L}\\p{N}])`,
      "u",
    ).test(normalizedOwner);
  });
  const longestLength = Math.max(
    0,
    ...titleMatches.map((row) => row.title.length),
  );
  const exact = titleMatches.filter((row) =>
    row.title.length === longestLength
  );
  if (exact.length === 1) {
    return { kind: "read", eventId: exact[0].id, title: exact[0].title };
  }
  if (/\b(?:most\s+recent|latest)\b/i.test(ownerText)) {
    const first = rows[0];
    const second = rows[1];
    if (
      !second ||
      (first.updatedAt && second.updatedAt &&
        first.updatedAt !== second.updatedAt)
    ) {
      return { kind: "read", eventId: first.id, title: first.title };
    }
  }
  const refersToPreviousRead =
    /\b(?:which exact event|did you (?:inspect|check|read)|that event|this event|same event|those settings|each setting|evidence supports|what you (?:inspected|checked|read))\b/i
      .test(ownerText);
  if (refersToPreviousRead && previousSelection) {
    const stillAuthorized = rows.find((row) =>
      row.id === previousSelection.eventId
    );
    if (stillAuthorized) {
      return {
        kind: "read",
        eventId: stillAuthorized.id,
        title: stillAuthorized.title,
      };
    }
  }
  return {
    kind: "clarify",
    text: `Which event should I check: ${
      rows.slice(0, 3).map((row) => row.title).join(", ")
    }?`,
  };
}

export interface AriEventSettingsEvidence {
  title: string;
  rows: Array<{ label: string; value: string }>;
}

/**
 * One owner-facing evidence model for both prose and the structured card.
 * Missing fields remain explicit gaps; a card can no longer imply a different
 * set of facts from the words directly above it.
 */
export function eventSettingsEvidence(
  result: unknown,
): AriEventSettingsEvidence | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return null;
  }
  const data = result as Record<string, unknown>;
  const event = data.event && typeof data.event === "object" &&
      !Array.isArray(data.event)
    ? data.event as Record<string, unknown>
    : {};
  const title = typeof event.title === "string" && event.title.trim()
    ? event.title.trim()
    : "Event";
  const tiers = Array.isArray(data.tiers)
    ? data.tiers.filter((row): row is Record<string, unknown> =>
      !!row && typeof row === "object" && !Array.isArray(row)
    )
    : [];
  const tierGap = "Not in records: no ticket tiers returned";
  // `payment_plan` is only read for trips (agentDomainTools readEventSettings),
  // so a null on any other event type is "not offered", never "not set".
  const eventType = typeof event.type === "string" ? event.type : null;
  const countState = (
    key: "sells_at_door" | "payment_plan",
    enabled: (value: unknown) => boolean,
  ): string => {
    if (tiers.length === 0) return tierGap;
    const known = tiers.filter((tier) => tier[key] !== undefined);
    if (known.length !== tiers.length) return "Not confirmed for every tier";
    const enabledCount = known.filter((tier) => enabled(tier[key])).length;
    if (enabledCount === 0) return "Not set on any tier";
    if (enabledCount === tiers.length) return "Set on all tiers";
    return `Set on ${enabledCount} of ${tiers.length} tiers`;
  };
  const rows: Array<{ label: string; value: string }> = [
    {
      label: "Door sales",
      value: countState("sells_at_door", (value) => value === true),
    },
    {
      label: "Transfers",
      value: "Unavailable in Mingla Host",
    },
    {
      label: "Refunds",
      value: data.refund_policy_set === true
        ? "Policy set"
        : data.refund_policy_set === false
        ? "Policy not set"
        : "Not confirmed",
    },
    {
      label: "Deposits or instalments",
      value: eventType !== null && eventType !== "trip"
        ? "Not offered for this event type"
        : countState(
          "payment_plan",
          (value) => !!value && typeof value === "object",
        ),
    },
    {
      label: "Payouts",
      value: "Not in this event-settings read",
    },
  ];
  const headcount = data.headcount && typeof data.headcount === "object" &&
      !Array.isArray(data.headcount)
    ? data.headcount as Record<string, unknown>
    : null;
  if (headcount) {
    rows.push({
      label: "Capacity",
      value: typeof headcount.capacity_total === "number"
        ? String(headcount.capacity_total)
        : "Not confirmed",
    });
    rows.push({
      label: "Tickets issued",
      value: headcount.tickets_held_known === true &&
          typeof headcount.tickets_held === "number"
        ? String(headcount.tickets_held)
        : "Not confirmed",
    });
  }
  return { title, rows };
}

/** A settings-specific fallback that reports only fields the read returned. */
export function deterministicEventSettingsAnswer(result: unknown): string {
  const evidence = eventSettingsEvidence(result);
  if (!evidence) {
    return "I couldn't confirm that event's settings, and nothing changed.";
  }
  return `${evidence.title}:\n${
    evidence.rows.map((row) => `- ${row.label}: ${row.value}`).join("\n")
  }`;
}

const OWNER_HEDGE =
  /\b(?:probably|maybe|might|may|on hold|proposed|tbc|not confirmed|unconfirmed|not sure)\b/i;
const INVENTED_ACTION =
  /[^.!?\n]*(?:\b(?:i|ari|we|(?:our|the)\s+team)\b(?:\s*['’](?:m|s|re|ve|ll)|\s+(?:am|is|are|has|have|will))?(?:\s+been)?(?:\s+(?:already|currently|closely|actively|just|now|still))*\s+(?:monitor(?:s|ing|ed)?|check(?:s|ing|ed)?|contact(?:s|ing|ed)?|ask(?:s|ing|ed)?|investigat(?:e|es|ing|ed)|email(?:s|ing|ed)?|reach(?:es|ing|ed)?\s+out|notif(?:y|ies|ying|ied)|send(?:s|ing)?|sent|messag(?:e|es|ing|ed)|call(?:s|ing|ed)?|tell(?:s|ing)?|told|promis(?:e|es|ing|ed)|updat(?:e|es|ing|ed)|refund(?:s|ing|ed)?|publish(?:es|ing|ed)?|post(?:s|ing|ed)?))\b[^.!?\n]*[.!?]?/gi;
const NO_ACTION_EVIDENCE =
  "Unconfirmed: I don't have evidence that anyone took that action.";

/** Always-on prose safety: preserve owner uncertainty and strip invented work. */
export function preserveOwnerUncertainty(input: {
  ownerText: string;
  answerText: string;
  hasActionEvidence?: boolean;
}): string {
  let text = input.answerText.trim();
  if (!input.hasActionEvidence) {
    INVENTED_ACTION.lastIndex = 0;
    // #4599: collapse horizontal whitespace only; newlines carry the
    // host-visible markdown list/heading structure.
    const kept: string[] = [];
    for (const line of text.split("\n")) {
      INVENTED_ACTION.lastIndex = 0;
      const stripped = line.replace(INVENTED_ACTION, " ");
      // A line the removal emptied (or left holding only a list marker) goes,
      // so a list is never split by a blank line.
      if (
        line.trim() && stripped !== line &&
        !stripped.replace(/^\s*(?:[-*•]|\d+[.)])?\s*/, "").trim()
      ) continue;
      kept.push(stripped);
    }
    text = kept.join("\n")
      .replace(/(\S)[^\S\n]+/g, "$1 ")
      .replace(/ +\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!text && input.answerText.trim()) text = NO_ACTION_EVIDENCE;
  }
  INVENTED_ACTION.lastIndex = 0;
  if (!OWNER_HEDGE.test(input.ownerText)) return text;
  text = text
    .replace(
      /\b(?:we|the\s+event|the\s+venue)\s+(?:is|are)\s+currently\s+experiencing\b/gi,
      "The event may be experiencing",
    )
    .replace(
      /\bcurrently\s+(?:experiencing|unavailable)\b/gi,
      "may be experiencing",
    )
    .replace(/\bpower\s+is\s+unavailable\b/gi, "power may be unavailable")
    .replace(/\bPower\s+Interruption\b/g, "Possible Power Interruption");
  if (
    /\bpower\b/i.test(input.ownerText) &&
    /\b(?:power disruption|power interruption)\b/i.test(text) &&
    !OWNER_HEDGE.test(text)
  ) {
    text = `Unconfirmed: ${text}`;
  }
  // A hedge can qualify any subject, not only the production power fixture.
  // Prefix the whole answer when provider prose removed that uncertainty;
  // this fails safe even when the subject is novel (weather, cancellation,
  // access, a venue condition, or anything added later).
  if (
    text &&
    !/^(?:unconfirmed|not confirmed|possible|probably|maybe|may|might|proposed|tbc)\b/i
      .test(text)
  ) {
    text = `Unconfirmed: ${text}`;
  }
  return text;
}

/**
 * #4599: a sentence that states absence ("I couldn't find any events for
 * Lagos Live.") is backed when a read in this same turn succeeded and
 * returned an empty collection. The claim check must never drop it, or the
 * owner is left with only an offer question.
 */
const ABSENCE_SENTENCE =
  /\bfound\s+(?:none|nothing|no\b|0\b)|\b(?:could\s*n['’]?o?t|can\s*n?['’]?o?t|did\s*n['’]?o?t)\s+find\s+any\b|\b(?:there\s+(?:are|were|is)|you\s+have)\s+no\b|\b(?:do|does|don['’]t|doesn['’]t)\s+(?:not\s+)?have\s+any\b|\bno\s+\w+(?:\s+\w+)?\s+yet\b/i;

/** An absence sentence that also carries another claim is checked as usual. */
const ABSENCE_RIDER =
  /\b(?:but|however|although|though|while|except|because|since|so|also|plus)\b|[,;:]|\s[—–-]\s|[—–]|\d/i;

/**
 * "I checked your events and found none." is one claim; any other "and"
 * joins a second claim ("You have no events and your payouts are paused.")
 * that the claim check must see.
 */
const ABSENCE_LEAD_AND =
  /^I\s+(?:checked|looked\s+(?:at|through))\s+[^.!?]{1,60}?\s+and\s+(?=found\s)/i;

/** "found nothing wrong with X" is a judgement, not an empty read. */
const FOUND_NOTHING_QUALIFIED =
  /\bfound\s+(?:none|nothing)\b(?!\s*(?:[.!]|$))/i;

export interface AriReadObservationLike {
  tool: string;
  result?: unknown;
  error?: unknown;
}

function emptyReadTools(
  observations: readonly AriReadObservationLike[],
): string[] {
  return observations.flatMap((item) => {
    if (item.error) return [];
    const rows = resultRows(item.result);
    return rows !== null && rows.length === 0 ? [item.tool] : [];
  });
}

function sentencesOf(text: string): string[] {
  return text.match(/[^.!?\n]+(?:[.!?]+|$)/g)?.map((part) => part.trim())
    .filter(Boolean) ?? [];
}

function absenceMatchesTool(sentence: string, tool: string): boolean {
  // #4599 tester: an empty read only backs absence of its own noun; a tool
  // with no known noun backs nothing.
  const noun = EMPTY_NOUN[tool];
  if (!noun) return false;
  const stem = noun.split(" ").pop()?.replace(/s$/, "") ?? noun;
  return new RegExp(`\\b${stem}`, "i").test(sentence);
}

function isSingleAbsenceClaim(sentence: string): boolean {
  if (sentence.length > 160 || /\?\s*$/.test(sentence)) return false;
  if (!ABSENCE_SENTENCE.test(sentence)) return false;
  if (FOUND_NOTHING_QUALIFIED.test(sentence)) return false;
  const body = sentence.replace(ABSENCE_LEAD_AND, "");
  return !ABSENCE_RIDER.test(body) && !/\band\b/i.test(body);
}

/**
 * Splits a reply into absence sentences an empty read in this turn backs
 * (kept verbatim, outside the claim check) and the rest (checked as usual).
 */
export function splitBackedAbsence(
  text: string,
  observations: readonly AriReadObservationLike[],
): { backed: string[]; rest: string } {
  const tools = emptyReadTools(observations);
  if (tools.length === 0 || !text.trim()) return { backed: [], rest: text };
  const backed: string[] = [];
  const rest: string[] = [];
  for (const line of text.split("\n")) {
    const kept: string[] = [];
    for (const sentence of sentencesOf(line)) {
      if (
        isSingleAbsenceClaim(sentence) &&
        tools.some((tool) => absenceMatchesTool(sentence, tool))
      ) {
        backed.push(sentence);
      } else {
        kept.push(sentence);
      }
    }
    rest.push(kept.join(" "));
  }
  return {
    backed,
    rest: rest.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
  };
}

/** #4599: a sentence that only points at the card answers nothing. */
const CARD_POINTER = [
  /^(?:the\s+)?(?:current\s+)?details\s+are\s+in\s+the\s+card\s+below\.?$/i,
  /^see\s+the\s+card\s+below\.?$/i,
];

const GENERIC_OFFER =
  /^(?:(?:do\s+you\s+)?want\s+me\s+to|would\s+you\s+like\s+(?:me\s+to|to)|shall\s+i|should\s+i|can\s+i|anything\s+else)\b[^?]{0,80}\??$/i;

/**
 * #4599: a read reply with no fact left in it (empty, filler, or only a
 * generic offer question) is not an answer.
 */
export function isAriFillerOrOfferOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (isAriFillerOnly(trimmed)) return true;
  const sentences = sentencesOf(trimmed);
  return sentences.length > 0 &&
    sentences.every((sentence) =>
      isAriFillerOnly(sentence) || GENERIC_OFFER.test(sentence) ||
      CARD_POINTER.some((pattern) => pattern.test(sentence))
    );
}

/** A line's text without its list marker, number, heading or emphasis marks. */
function listLineHead(line: string): string {
  return line.replace(/^[\s>#*_+\u2022-]*(?:\d+[.)])?[\s*_]*/, "")
    .toLocaleLowerCase();
}

/** Words a plain "list my events" ask is made of. Anything else is a filter. */
const PLAIN_LIST_ASK_WORDS: ReadonlySet<string> = new Set([
  "a",
  "all",
  "and",
  "are",
  "ari",
  "can",
  "could",
  "display",
  "do",
  "event",
  "events",
  "for",
  "get",
  "give",
  "got",
  "have",
  "hello",
  "hey",
  "hi",
  "i",
  "id",
  "in",
  "like",
  "list",
  "me",
  "my",
  "of",
  "ok",
  "okay",
  "on",
  "our",
  "please",
  "pull",
  "see",
  "show",
  "thanks",
  "the",
  "there",
  "to",
  "under",
  "up",
  "view",
  "want",
  "we",
  "what",
  "whats",
  "which",
  "would",
  "yes",
  "you",
]);

/**
 * #4599: true when the host asked for their events with no filter ("List my
 * events", "Yes, list my Harmattan Club events", "what events do I have?").
 * It is an allow-list: every word must be a plain list-ask word or part of
 * the chat's brand name. One other word ("drafts", "December", "sold",
 * "upcoming", "next") makes it a specific question, whose prose is the answer.
 */
export function isUnfilteredEventListAsk(
  hostText: string,
  brandName: string | null = null,
): boolean {
  const words = (text: string) =>
    text.toLocaleLowerCase().replace(/['\u2019]/g, "").split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const asked = words(hostText);
  if (asked.length === 0 || asked.length > 14) return false;
  if (!asked.includes("events") && !asked.includes("event")) return false;
  const brand = new Set(words(brandName ?? ""));
  return asked.every((word) =>
    PLAIN_LIST_ASK_WORDS.has(word) || brand.has(word)
  );
}

/**
 * #4599: true when a `list_events` reply writes the events out again, one per
 * line ("1. **Title** …", "- Title", or a bare "**Title**" line under its
 * number). The events card already carries every row, so that prose is a
 * second copy of the card. Two cases:
 * - every listed event heads a line of its own, whatever the host asked;
 * - the host asked for their events with no filter (`hostText`, see
 *   `isUnfilteredEventListAsk`) and two or more listed events head a line,
 *   even when the model left some out.
 * A specific question answered with some of the events, or events named
 * inside a sentence, is an answer and is kept.
 */
export function replyRepeatsEventList(
  text: string,
  result: unknown,
  now: Date = new Date(),
  hostText: string | null = null,
  brandName: string | null = null,
): boolean {
  const model = eventListModel(result, now);
  if (!model) return false;
  const titles = [
    ...new Set(
      model.groups.flatMap((group) =>
        group.rows.map((row) => row.title.toLocaleLowerCase())
      ),
    ),
  ];
  if (titles.length < 2) return false;
  const heads = text.split("\n").map(listLineHead).filter(Boolean);
  const listed =
    titles.filter((title) => heads.some((head) => head.startsWith(title)))
      .length;
  if (listed === titles.length) return true;
  return listed >= 2 && hostText !== null &&
    isUnfilteredEventListAsk(hostText, brandName);
}

/**
 * After claim checking on a read-answer path: a reply left with no fact is
 * replaced by the deterministic answer for the read that ran. #4599: so is a
 * `list_events` reply that repeats the events card as a prose list.
 */
export function repairReadReply(args: {
  text: string;
  toolName: string;
  result: unknown;
  brandName?: string | null;
  emptyAfterCheckText?: string;
  /** #4599: event titles by id for a sales answer. */
  eventTitles?: ReadonlyMap<string, string>;
  /** #4599: the host's words this turn, to tell a plain list ask from a filter. */
  hostText?: string | null;
}): string {
  if (
    !isAriFillerOrOfferOnly(args.text) &&
    args.text.trim() !== args.emptyAfterCheckText?.trim() &&
    !(args.toolName === "list_events" &&
      replyRepeatsEventList(
        args.text,
        args.result,
        new Date(),
        args.hostText ?? null,
        args.brandName ?? null,
      ))
  ) return ariReplyNamesEvent(args.text, args.result);
  return ariReplyNamesEvent(
    args.toolName === "get_event_settings"
      ? deterministicEventSettingsAnswer(args.result)
      : deterministicReadAnswer(
        args.toolName,
        args.result,
        args.brandName ?? null,
        new Date(),
        args.eventTitles,
      ),
    args.result,
  );
}
