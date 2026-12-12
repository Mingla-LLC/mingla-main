/**
 * #4764: Ari can create a new host's first RSVP.
 *
 * Pure helpers (no I/O) that agent-chat uses before a create card, when the
 * forced-write continuation fails, when a guided setup cannot start, and when
 * a turn is refused. Copy keys C1-C8 are the binding copy from the #4764 spec.
 *
 * I-4764-CREATE-ASKS-ESSENTIALS: a create_event / create_rsvp card never
 * carries a name the host did not give or a missing date; Ari asks first.
 * I-4764-HONEST-CONTINUATION-FALLBACK: a failed continuation never asks
 * "which event" for a create, nor for an edit when the brand has no events.
 */

export const CREATE_ESSENTIALS_COPY = Object.freeze({
  C1: "What should I call it, and what date is it?",
  C2: "What date is it, and what time does it start?",
  C3: "What time does it end?",
  C4: "I couldn't draft that yet. What's it called, and what date is it?",
  C5: "I couldn't draft that yet. What should I call it?",
  C6: "Which event should I use for this change?",
  C7: "You don't have an event yet. Want me to create one?",
  C8: "I couldn't prepare that change. Nothing was changed.",
});

/** Unchanged setup-unavailable line (used when the setup is not a create). */
export const FLOW_START_UNAVAILABLE_TEXT =
  "I couldn't start that setup just now, so nothing was changed. Tell me what you'd like to create and I'll help with it here.";

const EVENT_CREATES = new Set(["create_event", "create_rsvp"]);
const OTHER_CREATES = new Set([
  "create_experience",
  "create_trip",
  "create_venue",
  "create_venue_page",
  "create_stay",
]);

/**
 * Words that never make a name on their own. "Free RSVP", "New Event" or
 * "My First Party" are placeholders, even when the host typed those words.
 */
const GENERIC_TITLE_WORDS = new Set([
  "a",
  "an",
  "the",
  "my",
  "our",
  "new",
  "first",
  "free",
  "paid",
  "rsvp",
  "rsvps",
  "event",
  "events",
  "party",
  "ticket",
  "tickets",
  "ticketed",
  "entry",
  "gathering",
  "draft",
  "untitled",
  "test",
  "sample",
  "placeholder",
  "name",
  "tbd",
  "tbc",
]);

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/)
    .filter(Boolean);
}

function normalized(text: string): string {
  return words(text).join(" ");
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** A title is a real name: not only generic words, and said by the host. */
export function titleIsGrounded(
  title: unknown,
  ownerTexts: readonly string[],
  statedTitle?: unknown,
): boolean {
  if (!nonEmpty(title)) return false;
  const titleWords = words(title);
  if (titleWords.length === 0) return false;
  if (titleWords.every((word) => GENERIC_TITLE_WORDS.has(word))) return false;
  const wanted = normalized(title);
  if (nonEmpty(statedTitle) && normalized(statedTitle) === wanted) return true;
  return ownerTexts.some((text) =>
    ` ${normalized(text)} `.includes(` ${wanted} `)
  );
}

function hasDate(
  toolName: string,
  args: Record<string, unknown>,
  stated: Record<string, unknown> | null | undefined,
): boolean {
  if (toolName === "create_rsvp" && nonEmpty(args.date)) return true;
  if (toolName === "create_event") {
    if (nonEmpty(args.start_at)) return true;
    if (Array.isArray(args.multi_dates) && args.multi_dates.length > 0) {
      return true;
    }
  }
  return nonEmpty(stated?.date) || nonEmpty(stated?.start_date) ||
    nonEmpty(stated?.start_at);
}

/**
 * The one question to ask before a create_event / create_rsvp card, or null
 * when the essentials are there. Order: name (C1), date (C2), end time (C3).
 */
export function createEssentialsQuestion(
  toolName: string,
  args: Record<string, unknown> | null | undefined,
  ownerTexts: readonly string[],
  statedValues?: Record<string, unknown> | null,
): string | null {
  if (!EVENT_CREATES.has(toolName)) return null;
  const input = args ?? {};
  if (!titleIsGrounded(input.title, ownerTexts, statedValues?.title)) {
    return CREATE_ESSENTIALS_COPY.C1;
  }
  if (!hasDate(toolName, input, statedValues)) {
    return CREATE_ESSENTIALS_COPY.C2;
  }
  if (
    toolName === "create_event" && input.when_mode !== "multi_date" &&
    nonEmpty(input.start_at) && !nonEmpty(input.end_at)
  ) {
    return CREATE_ESSENTIALS_COPY.C3;
  }
  return null;
}

const EVENT_EDIT_HINT =
  /event|ticket|tier|rsvp|guest|checkin|check_in|door|schedule|refund|attendee|order/;

/**
 * The reply when the forced-write continuation fails, by the kind of write
 * the turn wanted. brandHasEvents null means "not known this turn": an edit
 * then gets the plain C8 line, never a claim that no event exists.
 */
export function continuationFallbackText(
  writeToolNames: readonly string[],
  brandHasEvents: boolean | null,
): string {
  if (writeToolNames.some((name) => EVENT_CREATES.has(name))) {
    return CREATE_ESSENTIALS_COPY.C4;
  }
  if (writeToolNames.some((name) => OTHER_CREATES.has(name))) {
    return CREATE_ESSENTIALS_COPY.C5;
  }
  if (writeToolNames.some((name) => EVENT_EDIT_HINT.test(name))) {
    if (brandHasEvents === true) return CREATE_ESSENTIALS_COPY.C6;
    if (brandHasEvents === false) return CREATE_ESSENTIALS_COPY.C7;
  }
  return CREATE_ESSENTIALS_COPY.C8;
}

/** Names of every functionCall part in Gemini contents, in first-seen order. */
export function functionCallNamesIn(contents: unknown): string[] {
  const names: string[] = [];
  if (!Array.isArray(contents)) return names;
  for (const content of contents) {
    const parts = (content as { parts?: unknown })?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      for (const key of ["functionCall", "functionResponse"] as const) {
        const name = (part as Record<string, { name?: unknown } | undefined>)
          ?.[key]?.name;
        if (typeof name === "string" && name && !names.includes(name)) {
          names.push(name);
        }
      }
    }
  }
  return names;
}

/**
 * The forced-write continuation's tool set: the write tools plus every tool
 * already called in the contents (declared, so the history is valid), while
 * only the writes may be called (allowed names are a subset of declarations).
 */
export function continuationToolSet<T extends { name: string }>(
  writeTools: readonly T[],
  contents: unknown,
  lookup: (name: string) => T | null | undefined,
): { tools: T[]; allowedFunctionNames: string[] } {
  const tools = [...writeTools];
  const declared = new Set(tools.map((tool) => tool.name));
  for (const name of functionCallNamesIn(contents)) {
    if (declared.has(name)) continue;
    const tool = lookup(name);
    if (!tool) continue;
    tools.push(tool);
    declared.add(name);
  }
  return {
    tools,
    allowedFunctionNames: writeTools.map((tool) => tool.name),
  };
}

export type FlowStartUnavailableReason =
  | "not_allowed"
  | "args_unparsed"
  | "no_active_brand"
  | "engine_none";

export function flowStartUnavailableReason(input: {
  allowed: boolean;
  parsed: boolean;
  hasActiveBrand: boolean;
}): FlowStartUnavailableReason {
  if (!input.hasActiveBrand) return "no_active_brand";
  if (!input.allowed) return "not_allowed";
  if (!input.parsed) return "args_unparsed";
  return "engine_none";
}

/**
 * The reply when a guided setup could not start. A create-event setup (an
 * event or RSVP) asks for its name and date instead, so the host's next
 * answer goes straight to a create card (#4764 failure 4).
 */
export function flowStartUnavailableText(rawArgs: unknown): string {
  const flowKey = (rawArgs as { flow_key?: unknown } | null)?.flow_key;
  return flowKey === "create_event"
    ? CREATE_ESSENTIALS_COPY.C1
    : FLOW_START_UNAVAILABLE_TEXT;
}

/**
 * A refusal reason safe for logs: no quoted values, emails, URLs or digits,
 * at most 120 characters. Never pass host text or args here on purpose.
 */
export function safeRefusalReason(message: unknown): string {
  if (typeof message !== "string") return "";
  return message
    .replace(/https?:\/\/\S+/gi, "<url>")
    .replace(/[^\s@]+@[^\s@]+/g, "<email>")
    .replace(/"[^"]*"|“[^”]*”|‘[^’]*’/g, "<value>")
    .replace(/(^|\s)'[^']*'/g, "$1<value>")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}
