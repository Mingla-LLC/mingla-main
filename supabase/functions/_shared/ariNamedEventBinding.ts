/**
 * Issue #4599 — bind an event-scoped read to the event the host named.
 *
 * Production (Harmattan Club, 30 Nov 2026): the host asked how many tickets
 * "Detty December Weekend" had sold. The model had no id for that event in
 * its context and passed another event's id, so Ari answered with "Live
 * payment test (team only)" numbers. The server, not the model, decides which
 * event a named read covers: it resolves the host's words against the brand's
 * real events, rebinds a mismatched id, asks when the name is ambiguous, and
 * leaves a turn that names no event alone.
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

export type AriNamedEventResolution =
  | { kind: "none" }
  | { kind: "named"; candidates: AriBrandEvent[]; confirm: boolean };

export type AriEventReadBinding =
  | { kind: "pass"; title: string | null }
  | {
    kind: "bound";
    args: Record<string, unknown>;
    event: AriBrandEvent;
    rebound: boolean;
  }
  | { kind: "ask"; text: string; candidates: AriBrandEvent[] };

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

type AriEvidence = "exact" | "multi" | "single";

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

/**
 * The brand events the words name, with how strongly: the whole title (case
 * and punctuation insensitive; a longer named title beats one it contains) is
 * "exact"; two meaningful title words, or two adjacent title words, are
 * "multi"; one meaningful word only that title has is "single". The brand's
 * own name is never evidence; a lone common word never names an event.
 */
function namedEvents(
  text: string,
  events: readonly AriBrandEvent[],
  brandTokens: ReadonlySet<string>,
): Array<{ event: AriBrandEvent; evidence: AriEvidence }> {
  if (!text) return [];
  // A title that is only the brand's name, or one common word, is not a name.
  const weakTitle = (title: string) => {
    const tokens = normalize(title).split(" ");
    return tokens.every((token) => brandTokens.has(token)) ||
      (tokens.length === 1 && GENERIC_TOKENS.has(tokens[0]));
  };
  const whole = events.filter((event) =>
    !weakTitle(event.title) && containsPhrase(text, normalize(event.title))
  );
  if (whole.length > 0) {
    const titles = whole.map((event) => normalize(event.title));
    return whole.filter((event) => {
      const title = normalize(event.title);
      return !titles.some((other) =>
        other.length > title.length && containsPhrase(other, title)
      );
    }).map((event) => ({ event, evidence: "exact" as const }));
  }
  const textTokens = text.split(" ");
  const words = new Set(textTokens);
  const tokenOwners = new Map<string, number>();
  for (const event of events) {
    for (const token of meaningfulTokens(event.title, brandTokens)) {
      tokenOwners.set(token, (tokenOwners.get(token) ?? 0) + 1);
    }
  }
  return events.flatMap((
    event,
  ): Array<{ event: AriBrandEvent; evidence: AriEvidence }> => {
    const meaningful = meaningfulTokens(event.title, brandTokens);
    const hits = meaningful.filter((token) => words.has(token));
    if (
      hits.length >= 2 ||
      hasTitleRun(
        textTokens,
        normalize(event.title).split(" "),
        new Set(meaningful),
      )
    ) return [{ event, evidence: "multi" }];
    return hits.some((token) =>
        token.length >= 4 && tokenOwners.get(token) === 1
      )
      ? [{ event, evidence: "single" }]
      : [];
  });
}

/**
 * A self-correction cue that STARTS a clause ("…, sorry I mean Y", "Actually
 * Y", "no, it's Y"). Mid-sentence "actually" ("It's actually bigger than…")
 * is not one.
 */
const CORRECTION_CUE =
  /(?:^|[,.;:!?\u2014]\s*|\s[-\u2013]\s*)(?:(?:sorry,?\s+)?i\s+meant?|actually|rather|correction|no)\b[,:]?\s*(?:i\s+meant?\s+|it'?s\s+|it\s+is\s+|the\s+)?/gi;

/** "not X" (up to the next punctuation) names an event the host ruled out. */
const NEGATED_SEGMENT = /\bnot\s+([^,.;:!?]+)/gi;

/**
 * The event a correction introduces: the clause right after the cue must
 * START with that event's name ("actually Detty…"), not merely mention it.
 */
function correctedEvents(
  ownerText: string,
  events: readonly AriBrandEvent[],
  brandTokens: ReadonlySet<string>,
): AriBrandEvent[] {
  const cues = [...ownerText.matchAll(CORRECTION_CUE)];
  for (const cue of cues.reverse()) {
    if (cue.index === undefined) continue;
    const clause = normalize(
      ownerText.slice(cue.index + cue[0].length).split(/[.;!?\n]/)[0] ?? "",
    );
    const first = clause.split(" ")[0] ?? "";
    if (!first) continue;
    const introduced = namedEvents(clause, events, brandTokens).filter(
      (item) => normalize(item.event.title).split(" ").includes(first),
    ).map((item) => item.event);
    if (introduced.length > 0) return introduced;
  }
  return [];
}

/**
 * Which of the brand's events the host's words name. A correction names the
 * LAST event; an event after "not" is ruled out while another stays named.
 * `confirm` is true when the only evidence is one title word ("rooftop"):
 * Ari asks before moving a read on that alone.
 */
export function resolveAriNamedEvent(
  ownerText: string,
  brandEvents: readonly AriBrandEvent[],
  brandName: string | null = null,
): AriNamedEventResolution {
  const events = cleanEvents(brandEvents);
  if (!ownerText.trim() || events.length === 0) return { kind: "none" };
  const brandTokens = new Set(
    brandName ? normalize(brandName).split(" ").filter(Boolean) : [],
  );
  const corrected = correctedEvents(ownerText, events, brandTokens);
  if (corrected.length > 0) {
    return { kind: "named", candidates: corrected, confirm: false };
  }
  let named = namedEvents(normalize(ownerText), events, brandTokens);
  if (named.length > 1) {
    const ruledOut = new Set(
      [...ownerText.matchAll(NEGATED_SEGMENT)].flatMap((match) =>
        namedEvents(normalize(match[1]), events, brandTokens).map((item) =>
          item.event.id
        )
      ),
    );
    const kept = named.filter((item) => !ruledOut.has(item.event.id));
    if (kept.length > 0) named = kept;
  }
  return named.length > 0
    ? {
      kind: "named",
      candidates: named.map((item) => item.event),
      confirm: named.every((item) => item.evidence === "single"),
    }
    : { kind: "none" };
}

export function ariEventChoiceQuestion(
  candidates: readonly AriBrandEvent[],
): string {
  const titles = [...new Set(candidates.map((event) => event.title))].slice(
    0,
    4,
  );
  if (titles.length <= 1) {
    return `More than one event is called ${
      titles[0] ?? "that"
    }. Which one do you mean? Open it from Events and ask me again, and I'll check that one.`;
  }
  const list = `${titles.slice(0, -1).join(", ")} or ${titles.at(-1)}`;
  return `Which event do you mean: ${list}?`;
}

/**
 * MINGLA-INVARIANT: I-ARI-EVENT-READ-MATCHES-NAMED-EVENT | issue #4599
 * When the host names an event strongly, an event-scoped read runs only on a
 * brand event that name resolves to (several: Ari asks); weak or no evidence
 * keeps the model's id.
 */
export function bindAriEventScopedRead(input: {
  toolName: string;
  args: Record<string, unknown>;
  ownerText: string;
  brandEvents: readonly AriBrandEvent[];
  brandName?: string | null;
}): AriEventReadBinding {
  const events = cleanEvents(input.brandEvents);
  const requestedId = typeof input.args.event_id === "string"
    ? input.args.event_id
    : null;
  const requested = events.find((event) => event.id === requestedId) ?? null;
  if (!ARI_EVENT_SCOPED_READS.has(input.toolName)) {
    return { kind: "pass", title: requested?.title ?? null };
  }
  const named = resolveAriNamedEvent(
    input.ownerText,
    events,
    input.brandName ?? null,
  );
  if (named.kind === "none") {
    return { kind: "pass", title: requested?.title ?? null };
  }
  if (requested && named.candidates.some((event) => event.id === requestedId)) {
    return {
      kind: "bound",
      args: input.args,
      event: requested,
      rebound: false,
    };
  }
  if (named.candidates.length === 1 && named.confirm) {
    return {
      kind: "ask",
      text: `Did you mean ${named.candidates[0].title}?`,
      candidates: named.candidates,
    };
  }
  if (named.candidates.length === 1) {
    const event = named.candidates[0];
    return {
      kind: "bound",
      args: { ...input.args, event_id: event.id },
      event,
      rebound: true,
    };
  }
  return {
    kind: "ask",
    text: ariEventChoiceQuestion(named.candidates),
    candidates: named.candidates,
  };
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

/** ToolError code: the host named an event Ari cannot pin down; ask. */
export const ARI_EVENT_CHOICE_REQUIRED = "EVENT_CHOICE_REQUIRED";

/**
 * This turn's copy of an event-scoped read. Before the read runs, the
 * server resolves the host's words against the brand's events
 * (`loadBrandEvents(event_id)`, a read under the caller's JWT): a mismatched
 * id is replaced by the named event, an ambiguous name throws
 * EVENT_CHOICE_REQUIRED with the question, and the result carries
 * `event_title`. Every other tool is returned unchanged.
 */
export function wrapAriEventScopedTool(
  tool: AgentTool | undefined,
  input: {
    ownerText: string;
    loadBrandEvents: (
      eventId: string | null,
    ) => Promise<
      { brandName: string | null; events: readonly AriBrandEvent[] }
    >;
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
      const binding = bindAriEventScopedRead({
        toolName: tool.name,
        args,
        ownerText: input.ownerText,
        brandEvents: brand.events,
        brandName: brand.brandName,
      });
      if (binding.kind === "ask") {
        throw new ToolError(ARI_EVENT_CHOICE_REQUIRED, binding.text, {
          user_reason: binding.text,
          next_step: null,
        });
      }
      if (binding.kind === "bound" && binding.rebound) {
        console.warn(
          "[agent-chat] event read rebound to the named event",
          JSON.stringify({
            issue: "4599",
            tool_name: tool.name,
            requested_event_id: requestedId,
            bound_event_id: binding.event.id,
          }),
        );
      }
      const boundArgs = binding.kind === "bound" ? binding.args : args;
      const result = await tool.executor(
        boundArgs,
        userClient,
        userId,
        context,
      );
      return withAriEventTitle(
        result,
        binding.kind === "bound" ? binding.event.title : binding.title,
      );
    },
  };
}
