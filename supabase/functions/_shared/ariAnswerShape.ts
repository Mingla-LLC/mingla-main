/** Issue #4637 — deterministic host-answer shape and repair helpers. */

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

/** Last-resort read answer: specific enough to replace filler, never invented. */
export function deterministicReadAnswer(
  toolName: string,
  result: unknown,
): string {
  const subject = ownerSubject(toolName);
  const rows = resultRows(result);
  if (rows) {
    if (rows.length === 0) {
      return `I checked ${subject} and found none. Want me to help with the next step?`;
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

function escapeTitlePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function eventSettingsReadAfterList(
  ownerText: string,
  result: unknown,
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
  return {
    kind: "clarify",
    text: `Which event should I check: ${
      rows.slice(0, 3).map((row) => row.title).join(", ")
    }?`,
  };
}

function yesNo(value: unknown): string {
  return value === true ? "yes" : value === false ? "no" : "not confirmed";
}

/** A settings-specific fallback that reports only fields the read returned. */
export function deterministicEventSettingsAnswer(result: unknown): string {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return "I couldn't confirm that event's settings, and nothing changed.";
  }
  const data = result as Record<string, unknown>;
  const event = data.event && typeof data.event === "object" &&
      !Array.isArray(data.event)
    ? data.event as Record<string, unknown>
    : {};
  const title = typeof event.title === "string" && event.title.trim()
    ? event.title.trim()
    : "that event";
  const lines: string[] = [];
  const starts = typeof event.starts_at === "string" ? event.starts_at : null;
  const ends = typeof event.ends_at === "string" ? event.ends_at : null;
  if (starts || ends) {
    lines.push(
      `Dates: ${starts ?? "not confirmed"} to ${ends ?? "not confirmed"}.`,
    );
  }
  lines.push(
    data.refund_policy_set === true
      ? "Refund policy: set in Mingla."
      : "Refund policy: not set in Mingla.",
  );
  const tiers = Array.isArray(data.tiers)
    ? data.tiers.filter((row): row is Record<string, unknown> =>
      !!row && typeof row === "object" && !Array.isArray(row)
    )
    : [];
  if (tiers.length > 0) {
    const tierLines = tiers.slice(0, 8).map((tier) => {
      const name = typeof tier.name === "string" ? tier.name : "Ticket";
      return `${name}: online ${yesNo(tier.sells_online)}, door ${
        yesNo(tier.sells_at_door)
      }, approval ${yesNo(tier.requires_approval)}, payment plan ${
        tier.payment_plan ? "set" : "not set"
      }`;
    });
    lines.push(`Ticket settings: ${tierLines.join("; ")}.`);
  } else {
    lines.push("Ticket settings: no ticket tiers were returned.");
  }
  // The stored tier flag is not product availability; #4599's tool contract
  // deliberately keeps host transfers unavailable until the Feature Guide is live.
  lines.push("Transfers: not available in Mingla Host yet.");
  const headcount = data.headcount && typeof data.headcount === "object" &&
      !Array.isArray(data.headcount)
    ? data.headcount as Record<string, unknown>
    : {};
  const capacity = typeof headcount.capacity_total === "number"
    ? headcount.capacity_total
    : null;
  const held = headcount.tickets_held_known === true &&
      typeof headcount.tickets_held === "number"
    ? headcount.tickets_held
    : null;
  lines.push(
    `Capacity: ${capacity ?? "not confirmed"}; tickets issued: ${
      held ?? "not confirmed"
    }.`,
  );
  return `${title}: ${lines.join(" ")}`;
}

const OWNER_HEDGE =
  /\b(?:probably|maybe|might|may|on hold|proposed|tbc|not confirmed|unconfirmed|not sure)\b/i;
const INVENTED_ACTION =
  /[^.!?]*(?:\b(?:i|ari|we|(?:our|the)\s+team)\b(?:\s*['’](?:m|s|re|ve|ll)|\s+(?:am|is|are|has|have|will))?(?:\s+been)?(?:\s+(?:already|currently|closely|actively|just|now|still))*\s+(?:monitor(?:s|ing|ed)?|check(?:s|ing|ed)?|contact(?:s|ing|ed)?|ask(?:s|ing|ed)?|investigat(?:e|es|ing|ed)|email(?:s|ing|ed)?|reach(?:es|ing|ed)?\s+out|notif(?:y|ies|ying|ied)|send(?:s|ing)?|sent|messag(?:e|es|ing|ed)|call(?:s|ing|ed)?|tell(?:s|ing)?|told|promis(?:e|es|ing|ed)|updat(?:e|es|ing|ed)|refund(?:s|ing|ed)?|publish(?:es|ing|ed)?|post(?:s|ing|ed)?))\b[^.!?]*[.!?]?/gi;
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
    text = text.replace(INVENTED_ACTION, " ").replace(/\s+/g, " ").trim();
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
