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
  // #4599 (P1): the model's id is not one of the brand's events (a misspelt
  // name, so the read would fail INVALID_ARGS). Ask about the one event the
  // host's words nearly name instead of failing the turn.
  if (!requested) {
    const near = ariNearMatchEvent(input.ownerText, events);
    if (near) {
      return { kind: "ask", text: `Did you mean ${near.title}?`, candidate: near };
    }
  }
  return { kind: "run", title: requested?.title ?? null };
}

/** Edit distance of at most one (a typo, a dropped or doubled letter). */
function withinOneEdit(left: string, right: string): boolean {
  if (left === right) return true;
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (left.length - i) + (right.length - j) <= 1;
}

/** A host word that nearly matches a title word. */
function nearToken(word: string, titleToken: string): boolean {
  if (word === titleToken) return true;
  if (word.length >= 3 && titleToken.startsWith(word)) return true;
  return word.length >= 4 && titleToken.length >= 4 &&
    withinOneEdit(word, titleToken);
}

/** The share of a title's words the host's words nearly match (0 to 1). */
export function ariTitleTokenOverlap(ownerText: string, title: string): number {
  const titleTokens = normalize(title).split(" ").filter(Boolean);
  if (titleTokens.length === 0) return 0;
  const words = normalize(ownerText).split(" ").filter(Boolean);
  const hits = titleTokens.filter((token) =>
    words.some((word) => nearToken(word, token))
  ).length;
  return hits / titleTokens.length;
}

/**
 * MINGLA-INVARIANT: I-ARI-NEAR-MATCH-ASKS | issue #4599 | When an event-scoped read names no event of the brand, the one brand event whose title the host's words nearly match (token overlap at least 0.8, typos within one letter, at least two title words and one distinctive word) is offered as "Did you mean <name>?" before the read runs; a tie or a weak match never asks.
 */
export function ariNearMatchEvent(
  ownerText: string,
  brandEvents: readonly AriBrandEvent[],
): AriBrandEvent | null {
  const events = cleanEvents(brandEvents);
  const words = normalize(ownerText).split(" ").filter(Boolean);
  const scored = events.flatMap((event) => {
    const tokens = normalize(event.title).split(" ").filter(Boolean);
    if (tokens.length < 2) return [];
    const distinctive = tokens.some((token) =>
      token.length >= 4 && !GENERIC_TOKENS.has(token) &&
      words.some((word) => nearToken(word, token))
    );
    if (!distinctive) return [];
    const score = ariTitleTokenOverlap(ownerText, event.title);
    return score >= 0.8 ? [{ event, score }] : [];
  }).sort((left, right) => right.score - left.score);
  if (scored.length === 0) return null;
  if (scored.length > 1 && scored[1].score === scored[0].score) return null;
  return scored[0].event;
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

/** ToolError code: Ari asks "Did you mean X?" before reading (an event, or since #4599 B3 the chat's brand). */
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

// ── #4599 B3: brand reads run on the chat's brand ───────────────────────────
//
// Production (Tinoe's Yard, Nov 2026): list_discounts came back empty four
// times while a code was live, and list_events listed no events, on a turn
// whose brand was Tinoe's Yard. The host belongs to many brands; agent-chat
// filled brand_id only when the model left it out and never checked one the
// model supplied. The server verifies every brand_id: a read the host did not
// aim at another brand runs on the chat's brand (logged), anything else asks.
// Brand scope never widens.

/** Reads (and proposals) scoped by `brand_id`. */
export const ARI_BRAND_SCOPED_READS: ReadonlySet<string> = new Set([
  "list_events",
  "list_discounts",
  "list_event_orders",
  "get_operator_snapshot",
  "get_brand_site",
  "get_site_workspace",
]);

export interface AriActiveBrand {
  id: string;
  name: string | null;
}

/** Structured payload stored on the "Did you mean <brand>?" answer. */
export interface AriBrandChoicePayload {
  v: 1;
  brand_id: string;
  tool_name: string;
}

/** True when the host's words name this brand (whole name or a distinctive word). */
export function ariHostNamesBrand(
  ownerText: string,
  brandName: string | null,
  activeBrandName?: string | null,
): boolean {
  if (!brandName) return false;
  const text = normalize(ownerText);
  const name = normalize(brandName);
  if (!text || !name) return false;
  if (containsPhrase(text, name)) return true;
  const active = new Set(
    activeBrandName ? normalize(activeBrandName).split(" ") : [],
  );
  const words = new Set(text.split(" "));
  return name.split(" ").some((token) =>
    token.length >= 4 && !GENERIC_TOKENS.has(token) && !active.has(token) &&
    words.has(token)
  );
}

/** What the server does with one brand-scoped call. */
export type AriBrandCallVerdict =
  | {
    kind: "run";
    args: Record<string, unknown>;
    matchesActive: boolean;
    /** The read was moved from the model's brand_id onto the chat's brand. */
    rescoped?: true;
  }
  | { kind: "ask"; text: string };

/**
 * I-ARI-BRAND-READ-MATCHES-ACTIVE-BRAND (#4599, declared in its test): a
 * brand-scoped call naming another brand than the chat's runs on that brand
 * only when the host's words name it. Otherwise a read-only call runs on the
 * chat's brand (the model picked a wrong id; the chat's scope is the
 * authority and never widens), and anything that is not read-only asks. A
 * plain "yes" to an earlier question reads the chat's brand. No active
 * brand: unchanged.
 */
export function verifyAriBrandScopedCall(input: {
  toolName: string;
  args: Record<string, unknown>;
  ownerText: string;
  activeBrand: AriActiveBrand | null;
  /** The other brand's name (null when it can't be read). */
  requestedBrandName: string | null;
  /** The host just said "yes" to "Did you mean <active brand>?". */
  confirmedActive?: boolean;
  /** Only a read-only call is moved onto the chat's brand without asking. */
  readOnly?: boolean;
}): AriBrandCallVerdict {
  const requested = typeof input.args.brand_id === "string"
    ? input.args.brand_id
    : null;
  if (
    !ARI_BRAND_SCOPED_READS.has(input.toolName) || !input.activeBrand ||
    !requested || requested === input.activeBrand.id
  ) {
    return { kind: "run", args: input.args, matchesActive: true };
  }
  if (input.confirmedActive) {
    return {
      kind: "run",
      args: { ...input.args, brand_id: input.activeBrand.id },
      matchesActive: true,
    };
  }
  if (
    ariHostNamesBrand(
      input.ownerText,
      input.requestedBrandName,
      input.activeBrand.name,
    )
  ) {
    return { kind: "run", args: input.args, matchesActive: false };
  }
  if (input.readOnly) {
    return {
      kind: "run",
      args: { ...input.args, brand_id: input.activeBrand.id },
      matchesActive: true,
      rescoped: true,
    };
  }
  const active = input.activeBrand.name?.trim() || "this brand";
  return {
    kind: "ask",
    text:
      `Did you mean ${active}? This chat is on ${active}, so I haven't checked another brand.`,
  };
}

/** The host just confirmed the chat's brand ("Did you mean X?" → "yes"). */
export function ariConfirmedBrandChoice(
  ownerText: string,
  history: ReadonlyArray<{ role?: unknown; content?: unknown }>,
): AriBrandChoicePayload | null {
  if (!isAriAffirmation(ownerText)) return null;
  const last = [...history].reverse().find((row) => row.role === "assistant");
  const choice = (last?.content as
    | { structured?: { ari_brand_choice?: unknown } }
    | null
    | undefined)?.structured?.ari_brand_choice as
      | Partial<AriBrandChoicePayload>
      | undefined;
  return choice?.v === 1 && typeof choice.brand_id === "string" &&
      typeof choice.tool_name === "string"
    ? choice as AriBrandChoicePayload
    : null;
}

/** Brand ids only: whether a brand-scoped read ran on the chat's brand. */
export function ariBrandScopeDetail(
  toolName: string,
  args: Record<string, unknown>,
  activeBrandId: string | null | undefined,
): { brand_matches_active: boolean } | Record<string, never> {
  if (!activeBrandId || !ARI_BRAND_SCOPED_READS.has(toolName)) return {};
  const requested = typeof args.brand_id === "string" ? args.brand_id : null;
  return { brand_matches_active: !requested || requested === activeBrandId };
}

/**
 * This turn's copy of a brand-scoped read. A different brand_id the host
 * didn't name is replaced by the chat's brand when the call is read-only
 * (`isReadOnly`), and the read runs there; a call that is not read-only
 * throws the scope-choice ToolError (Ari asks, nothing runs) and reports the
 * choice through `onChoice`. Every check is reported through `onCheck` with
 * brand ids only, so a moved read is never silent.
 */
export function wrapAriBrandScopedTool(
  tool: AgentTool | undefined,
  input: {
    ownerText: string;
    activeBrand: AriActiveBrand | null;
    confirmedActive?: boolean;
    loadBrandName: (brandId: string) => Promise<string | null>;
    onChoice?: (choice: AriBrandChoicePayload) => void;
    onCheck?: (check: {
      tool_name: string;
      active_brand_id: string;
      requested_brand_id: string;
      outcome: "run_named" | "run_confirmed" | "run_rescoped" | "ask";
    }) => void;
    /** Whether this call only reads. Absent: nothing is moved, Ari asks. */
    isReadOnly?: (toolName: string, args: Record<string, unknown>) => boolean;
  },
): AgentTool | undefined {
  if (!tool || !ARI_BRAND_SCOPED_READS.has(tool.name) || !input.activeBrand) {
    return tool;
  }
  const activeBrand = input.activeBrand;
  return {
    ...tool,
    executor: async (args, userClient, userId, context) => {
      const requested = typeof args.brand_id === "string"
        ? args.brand_id
        : null;
      if (!requested || requested === activeBrand.id) {
        return await tool.executor(args, userClient, userId, context);
      }
      const verdict = verifyAriBrandScopedCall({
        toolName: tool.name,
        args,
        ownerText: input.ownerText,
        activeBrand,
        requestedBrandName: input.confirmedActive
          ? null
          : await input.loadBrandName(requested),
        confirmedActive: input.confirmedActive,
        readOnly: input.isReadOnly?.(tool.name, args) === true,
      });
      input.onCheck?.({
        tool_name: tool.name,
        active_brand_id: activeBrand.id,
        requested_brand_id: requested,
        outcome: verdict.kind === "ask"
          ? "ask"
          : input.confirmedActive
          ? "run_confirmed"
          : verdict.rescoped
          ? "run_rescoped"
          : "run_named",
      });
      if (verdict.kind === "ask") {
        input.onChoice?.({
          v: 1,
          brand_id: activeBrand.id,
          tool_name: tool.name,
        });
        throw new ToolError(ARI_EVENT_CHOICE_REQUIRED, verdict.text, {
          user_reason: verdict.text,
          next_step: null,
        });
      }
      return await tool.executor(verdict.args, userClient, userId, context);
    },
  };
}
