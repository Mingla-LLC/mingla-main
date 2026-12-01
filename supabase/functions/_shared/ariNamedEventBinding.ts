/**
 * Issue #4599 — the event a read covers is the event the host meant.
 *
 * Production (Harmattan Club, 30 Nov 2026): the host asked how many tickets
 * "Detty December Weekend" had sold. The model had no id for that event in
 * its context (the earlier list was cut from history and the prompt listed
 * only the 12 newest events) and passed another event's id, so Ari answered
 * with "Live payment test (team only)" numbers.
 *
 * Design (retest 16, orchestrator decision):
 * 1. The model gets the ids: events whose titles the host's words touch are
 *    added to the prompt's event list (`ariOfferingsWithNamedEvents`).
 * 2. The server only VERIFIES, it never silently moves a read. When the
 *    read's event is not referred to at all and exactly one other event is
 *    clearly named, no read runs and Ari asks "Did you mean X?", storing X.
 *    The host's "yes" then reads X, whatever id the model passes.
 */

import { type AgentTool, ToolError } from "./agentToolHelpers.ts";

/** Reads that answer about exactly one event, keyed by `event_id`. */
export const ARI_EVENT_SCOPED_READS: ReadonlySet<string> = new Set([
  "get_event_order_reconciliation",
  "get_event_settings",
  "list_event_orders",
  "get_listing_conversion",
  "list_guest_roster",
  "get_trip_order_money",
  "list_trip_installments",
  "get_buyer_notice_status",
]);

export interface AriBrandEvent {
  id: string;
  title: string;
}

/** What the server does with one event-scoped read. */
export type AriEventReadVerdict =
  | { kind: "run"; title: string | null }
  | {
    kind: "confirmed";
    args: Record<string, unknown>;
    event: AriBrandEvent;
  }
  | { kind: "ask"; text: string; candidate: AriBrandEvent };

/**
 * Words that never identify one event on their own: function words, the
 * everyday words hosts use about sales, and words common in event titles
 * (retest 14: "only", "team", "payment" and "fresh" each moved a correct read).
 */
const GENERIC_TOKENS = new Set([
  "a",
  "an",
  "and",
  "any",
  "are",
  "at",
  "be",
  "by",
  "do",
  "does",
  "did",
  "for",
  "from",
  "has",
  "have",
  "how",
  "i",
  "in",
  "is",
  "it",
  "its",
  "me",
  "my",
  "of",
  "on",
  "or",
  "our",
  "so",
  "the",
  "this",
  "that",
  "to",
  "we",
  "what",
  "with",
  "you",
  "your",
  "only",
  "team",
  "test",
  "testing",
  "payment",
  "payments",
  "paid",
  "live",
  "event",
  "events",
  "weekend",
  "night",
  "nights",
  "party",
  "show",
  "draft",
  "drafts",
  "fresh",
  "issue",
  "vol",
  "volume",
  "part",
  "edition",
  "special",
  "ticket",
  "tickets",
  "sale",
  "sales",
  "sold",
  "sell",
  "selling",
  "count",
  "numbers",
  "status",
  "guest",
  "guests",
  "list",
  "new",
  "next",
  "last",
  "first",
  "upcoming",
  "day",
  "days",
  "session",
  "sessions",
  "untitled",
  "trip",
  "trips",
  "experience",
  "experiences",
  "rsvp",
  "online",
  "club",
  "room",
  "stream",
  "table",
  "members",
  "member",
  "upload",
  "capture",
  "matrix",
  "brunch",
  "dinner",
  "lunch",
  "concert",
  "festival",
  "gig",
  "tour",
  "launch",
  "evening",
  "morning",
  "afternoon",
  "social",
  "meetup",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "jan",
  "feb",
  "mar",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "sept",
  "oct",
  "nov",
  "dec",
  "xmas",
  "christmas",
  "easter",
]);

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsPhrase(haystack: string, phrase: string): boolean {
  if (!phrase) return false;
  return ` ${haystack} `.includes(` ${phrase} `);
}

function cleanEvents(events: readonly AriBrandEvent[]): AriBrandEvent[] {
  return events.flatMap((event) =>
    typeof event?.id === "string" && typeof event.title === "string" &&
      event.title.trim()
      ? [{ id: event.id, title: event.title.trim() }]
      : []
  );
}

/** Title words that can identify an event: not generic, not the brand's. */
function meaningfulTokens(
  title: string,
  brandTokens: ReadonlySet<string>,
): string[] {
  return [
    ...new Set(
      normalize(title).split(" ").filter((token) =>
        token.length >= 3 && !/^\d+$/.test(token) &&
        !GENERIC_TOKENS.has(token) && !brandTokens.has(token)
      ),
    ),
  ];
}

/**
 * Two adjacent title words in the text, the second possibly shortened
 * ("Detty Dec", "sunday rooftop"), with at least one meaningful word.
 */
function hasTitleRun(
  textTokens: readonly string[],
  titleTokens: readonly string[],
  meaningful: ReadonlySet<string>,
): boolean {
  for (let i = 0; i + 1 < titleTokens.length; i += 1) {
    const [first, second] = [titleTokens[i], titleTokens[i + 1]];
    if (!meaningful.has(first) && !meaningful.has(second)) continue;
    for (let j = 0; j + 1 < textTokens.length; j += 1) {
      const next = textTokens[j + 1];
      if (
        textTokens[j] === first &&
        (next === second || (next.length >= 3 && second.startsWith(next)))
      ) return true;
    }
  }
  return false;
}

type AriEvidence = "exact" | "multi" | "single";

/**
 * How each brand event is referred to by the words, judged per event: the
 * whole title (case and punctuation insensitive; a title inside a longer
 * named title does not count) is "exact"; two meaningful title words, or two
 * adjacent title words ("Detty Dec"), are "multi"; one meaningful word only
 * that title has is "single". The brand's own name and common words are
 * never evidence.
 */
function eventEvidence(
  ownerText: string,
  events: readonly AriBrandEvent[],
  brandName: string | null,
): Map<string, AriEvidence> {
  const text = normalize(ownerText);
  const evidence = new Map<string, AriEvidence>();
  if (!text) return evidence;
  const brandTokens = new Set(
    brandName ? normalize(brandName).split(" ").filter(Boolean) : [],
  );
  // A title that is only the brand's name, or one common word, is not a name.
  const weakTitle = (title: string) => {
    const tokens = normalize(title).split(" ");
    return tokens.every((token) => brandTokens.has(token)) ||
      (tokens.length === 1 && GENERIC_TOKENS.has(tokens[0]));
  };
  const wholeTitles = events.filter((event) =>
    !weakTitle(event.title) && containsPhrase(text, normalize(event.title))
  ).map((event) => normalize(event.title));
  const textTokens = text.split(" ");
  const words = new Set(textTokens);
  const tokenOwners = new Map<string, number>();
  for (const event of events) {
    for (const token of meaningfulTokens(event.title, brandTokens)) {
      tokenOwners.set(token, (tokenOwners.get(token) ?? 0) + 1);
    }
  }
  for (const event of events) {
    const title = normalize(event.title);
    if (
      wholeTitles.includes(title) &&
      !wholeTitles.some((other) =>
        other.length > title.length && containsPhrase(other, title)
      )
    ) {
      evidence.set(event.id, "exact");
      continue;
    }
    const meaningful = meaningfulTokens(event.title, brandTokens);
    const hits = meaningful.filter((token) => words.has(token));
    if (
      hits.length >= 2 ||
      hasTitleRun(textTokens, title.split(" "), new Set(meaningful))
    ) {
      evidence.set(event.id, "multi");
    } else if (
      hits.some((token) => token.length >= 4 && tokenOwners.get(token) === 1)
    ) {
      evidence.set(event.id, "single");
    }
  }
  return evidence;
}

/**
 * MINGLA-INVARIANT: I-ARI-EVENT-READ-MATCHES-NAMED-EVENT | issue #4599
 * Verify-only: the read runs as the model asked unless its event is not
 * referred to and exactly one other event is clearly named (then ask); a
 * stored, confirmed choice is the only thing that changes the event read.
 */
export function verifyAriEventScopedRead(input: {
  toolName: string;
  args: Record<string, unknown>;
  ownerText: string;
  brandEvents: readonly AriBrandEvent[];
  brandName?: string | null;
  /** The event the host just confirmed with "yes" ("Did you mean X?"). */
  confirmedEventId?: string | null;
}): AriEventReadVerdict {
  const events = cleanEvents(input.brandEvents);
  const requestedId = typeof input.args.event_id === "string"
    ? input.args.event_id
    : null;
  const requested = events.find((event) => event.id === requestedId) ?? null;
  if (!ARI_EVENT_SCOPED_READS.has(input.toolName)) {
    return { kind: "run", title: requested?.title ?? null };
  }
  const confirmed = input.confirmedEventId
    ? events.find((event) => event.id === input.confirmedEventId) ?? null
    : null;
  if (confirmed) {
    return {
      kind: "confirmed",
      args: { ...input.args, event_id: confirmed.id },
      event: confirmed,
    };
  }
  const evidence = eventEvidence(
    input.ownerText,
    events,
    input.brandName ?? null,
  );
  if (requested && evidence.has(requested.id)) {
    return { kind: "run", title: requested.title };
  }
  const clearlyNamed = events.filter((event) =>
    event.id !== requestedId &&
    (evidence.get(event.id) === "exact" || evidence.get(event.id) === "multi")
  );
  if (clearlyNamed.length === 1) {
    return {
      kind: "ask",
      text: `Did you mean ${clearlyNamed[0].title}?`,
      candidate: clearlyNamed[0],
    };
  }
  return { kind: "run", title: requested?.title ?? null };
}

/**
 * Root fix: the prompt's event list (the 12 newest) gains every brand event
 * the host's words refer to, with its id, so the model can pass the right id.
 */
export function ariOfferingsWithNamedEvents<
  T extends { id: string; title: string },
  E extends AriBrandEvent,
>(input: {
  offerings: readonly T[];
  brandEvents: readonly E[];
  ownerText: string;
  brandName?: string | null;
  toOffering: (event: E) => T;
  max?: number;
}): T[] {
  const evidence = eventEvidence(
    input.ownerText,
    cleanEvents(input.brandEvents),
    input.brandName ?? null,
  );
  const present = new Set(input.offerings.map((offering) => offering.id));
  const added = input.brandEvents.filter((event) =>
    evidence.has(event.id) && !present.has(event.id)
  ).slice(0, input.max ?? 8);
  return [...input.offerings, ...added.map(input.toOffering)];
}

/** Structured payload stored on the "Did you mean X?" answer. */
export interface AriEventChoicePayload {
  v: 1;
  event_id: string;
  title: string;
  tool_name: string;
}

const AFFIRMATION =
  /^\s*(?:yes|yeah|yea|yep|yup|correct|right|exactly|sure|ok|okay|that one|that's it|that's the one|that's right)(?:[\s,]+(?:please|thanks|thank you|that one|it is|i do|that's it|correct))*[\s.!]*$/i;

export function isAriAffirmation(text: string): boolean {
  return AFFIRMATION.test(text.replace(/[’]/g, "'"));
}

/**
 * The event the host just confirmed: the latest assistant row stored a
 * choice and this owner turn is a plain "yes". Anything else: null.
 */
export function ariConfirmedEventChoice(
  ownerText: string,
  history: ReadonlyArray<{ role?: unknown; content?: unknown }>,
): AriEventChoicePayload | null {
  if (!isAriAffirmation(ownerText)) return null;
  const last = [...history].reverse().find((row) => row.role === "assistant");
  const choice = (last?.content as
    | { structured?: { ari_event_choice?: unknown } }
    | null
    | undefined)?.structured?.ari_event_choice as
      | Partial<AriEventChoicePayload>
      | undefined;
  return choice?.v === 1 && typeof choice.event_id === "string" &&
      typeof choice.title === "string" &&
      typeof choice.tool_name === "string"
    ? choice as AriEventChoicePayload
    : null;
}

/** The read's result, carrying the title of the event it actually covered. */
export function withAriEventTitle(
  result: unknown,
  title: string | null,
): unknown {
  if (
    !title || !result || typeof result !== "object" || Array.isArray(result)
  ) return result;
  return { ...(result as Record<string, unknown>), event_title: title };
}

/**
 * The reply names the event the data came from. A reply that already names
 * it is kept; otherwise the title leads it.
 */
export function ariReplyNamesEvent(text: string, result: unknown): string {
  const title = result && typeof result === "object" &&
      !Array.isArray(result) &&
      typeof (result as { event_title?: unknown }).event_title === "string"
    ? (result as { event_title: string }).event_title.trim()
    : "";
  const trimmed = text.trim();
  if (!title || !trimmed) return text;
  // Already named, even partly or in another case ("Detty December has…").
  const reply = normalize(trimmed);
  if (containsPhrase(reply, normalize(title))) return text;
  const replyWords = new Set(reply.split(" "));
  if (
    meaningfulTokens(title, new Set()).some((token) =>
      token.length >= 4 && replyWords.has(token)
    )
  ) return text;
  // Never glue the title onto a markdown list, heading, table or quote.
  if (/^(?:[-*+]\s|\d+[.)]\s|#|\||>)/.test(trimmed)) {
    return `${title}\n\n${trimmed}`;
  }
  return `${title}: ${trimmed}`;
}

/** ToolError code: Ari asks "Did you mean X?" before reading. */
export const ARI_EVENT_CHOICE_REQUIRED = "EVENT_CHOICE_REQUIRED";

/**
 * This turn's copy of an event-scoped read. Before it runs, the server reads
 * the brand's events (`loadBrandEvents(event_id)`, under the caller's JWT)
 * and verifies it: a confirmed choice reads that event; an unreferred event
 * with exactly one other clearly named event throws EVENT_CHOICE_REQUIRED
 * (and reports the candidate through `onChoice`); otherwise the model's read
 * runs unchanged. The result carries `event_title`.
 */
export function wrapAriEventScopedTool(
  tool: AgentTool | undefined,
  input: {
    ownerText: string;
    confirmedEventId?: string | null;
    loadBrandEvents: (
      eventId: string | null,
    ) => Promise<
      { brandName: string | null; events: readonly AriBrandEvent[] }
    >;
    onChoice?: (choice: AriEventChoicePayload) => void;
  },
): AgentTool | undefined {
  if (!tool || !ARI_EVENT_SCOPED_READS.has(tool.name)) return tool;
  return {
    ...tool,
    executor: async (args, userClient, userId, context) => {
      const requestedId = typeof args.event_id === "string"
        ? args.event_id
        : null;
      const brand = await input.loadBrandEvents(requestedId);
      const verdict = verifyAriEventScopedRead({
        toolName: tool.name,
        args,
        ownerText: input.ownerText,
        brandEvents: brand.events,
        brandName: brand.brandName,
        confirmedEventId: input.confirmedEventId ?? null,
      });
      if (verdict.kind === "ask") {
        input.onChoice?.({
          v: 1,
          event_id: verdict.candidate.id,
          title: verdict.candidate.title,
          tool_name: tool.name,
        });
        throw new ToolError(ARI_EVENT_CHOICE_REQUIRED, verdict.text, {
          user_reason: verdict.text,
          next_step: null,
        });
      }
      const result = await tool.executor(
        verdict.kind === "confirmed" ? verdict.args : args,
        userClient,
        userId,
        context,
      );
      return withAriEventTitle(
        result,
        verdict.kind === "confirmed" ? verdict.event.title : verdict.title,
      );
    },
  };
}
