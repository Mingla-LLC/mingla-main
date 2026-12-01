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
  | { kind: "named"; candidates: AriBrandEvent[] };

export type AriEventReadBinding =
  | { kind: "pass"; title: string | null }
  | {
    kind: "bound";
    args: Record<string, unknown>;
    event: AriBrandEvent;
    rebound: boolean;
  }
  | { kind: "ask"; text: string; candidates: AriBrandEvent[] };

/** Words that never identify one event on their own. */
const GENERIC_TOKENS = new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "for",
  "in",
  "of",
  "on",
  "the",
  "to",
  "with",
  "my",
  "our",
  "vol",
  "event",
  "events",
  "ticket",
  "tickets",
  "party",
  "night",
  "nights",
  "live",
  "weekend",
  "day",
  "days",
  "show",
  "session",
  "sessions",
  "test",
  "draft",
  "untitled",
  "trip",
  "experience",
  "rsvp",
  "online",
  "club",
  "room",
  "stream",
  "edition",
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
]);

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, " ")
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

/** Longest contiguous run of title tokens (not all generic) found in text. */
function longestRun(text: string, tokens: readonly string[]): number {
  let best = 0;
  for (let start = 0; start < tokens.length; start += 1) {
    for (let end = start + 2; end <= tokens.length; end += 1) {
      const run = tokens.slice(start, end);
      if (run.every((token) => GENERIC_TOKENS.has(token))) continue;
      if (containsPhrase(text, run.join(" ")) && run.length > best) {
        best = run.length;
      }
    }
  }
  return best;
}

/**
 * Which of the brand's events the host's words name, strongest tier first:
 * the whole title; then the longest run of two or more title words; then one
 * distinctive title word. Generic words (event, tickets, months…) never name
 * an event alone.
 */
export function resolveAriNamedEvent(
  ownerText: string,
  brandEvents: readonly AriBrandEvent[],
): AriNamedEventResolution {
  const text = normalize(ownerText);
  const events = cleanEvents(brandEvents);
  if (!text || events.length === 0) return { kind: "none" };

  const whole = events.filter((event) =>
    containsPhrase(text, normalize(event.title))
  );
  if (whole.length > 0) {
    // "Highlife Live: Room + Stream" beats a shorter title it contains.
    const titles = whole.map((event) => normalize(event.title));
    return {
      kind: "named",
      candidates: whole.filter((event) => {
        const title = normalize(event.title);
        return !titles.some((other) =>
          other !== title && other.length > title.length &&
          containsPhrase(other, title)
        );
      }),
    };
  }

  const runs = events.map((event) => ({
    event,
    run: longestRun(text, normalize(event.title).split(" ")),
  }));
  const bestRun = Math.max(0, ...runs.map((item) => item.run));
  if (bestRun >= 2) {
    return {
      kind: "named",
      candidates: runs.filter((item) => item.run === bestRun).map((item) =>
        item.event
      ),
    };
  }

  const words = new Set(text.split(" "));
  const single = events.filter((event) =>
    normalize(event.title).split(" ").some((token) =>
      token.length >= 4 && !GENERIC_TOKENS.has(token) && words.has(token)
    )
  );
  return single.length > 0
    ? { kind: "named", candidates: single }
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
 * When the host names an event, an event-scoped read runs only on a brand
 * event that name resolves to; otherwise Ari asks which event.
 */
export function bindAriEventScopedRead(input: {
  toolName: string;
  args: Record<string, unknown>;
  ownerText: string;
  brandEvents: readonly AriBrandEvent[];
}): AriEventReadBinding {
  const events = cleanEvents(input.brandEvents);
  const requestedId = typeof input.args.event_id === "string"
    ? input.args.event_id
    : null;
  const requested = events.find((event) => event.id === requestedId) ?? null;
  if (!ARI_EVENT_SCOPED_READS.has(input.toolName)) {
    return { kind: "pass", title: requested?.title ?? null };
  }
  const named = resolveAriNamedEvent(input.ownerText, events);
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
  if (normalize(trimmed).includes(normalize(title))) return text;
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
    ) => Promise<readonly AriBrandEvent[]>;
  },
): AgentTool | undefined {
  if (!tool || !ARI_EVENT_SCOPED_READS.has(tool.name)) return tool;
  return {
    ...tool,
    executor: async (args, userClient, userId, context) => {
      const requestedId = typeof args.event_id === "string"
        ? args.event_id
        : null;
      const brandEvents = await input.loadBrandEvents(requestedId);
      const binding = bindAriEventScopedRead({
        toolName: tool.name,
        args,
        ownerText: input.ownerText,
        brandEvents,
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
