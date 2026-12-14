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

/**
 * #4764 F4: lower-cased words with accents folded ("Café" and "cafe" are the
 * same word), so a name the model accented or un-accented still matches.
 */
function words(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/)
    .filter(Boolean);
}

function normalized(text: string): string {
  return words(text).join(" ");
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Date and time words never make a name on their own: "Friday Social" for
 * "an event on friday" is still a name Ari made up.
 */
const DATE_WORDS = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "mon",
  "tue",
  "tues",
  "wed",
  "thu",
  "thur",
  "thurs",
  "fri",
  "sat",
  "sun",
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
  "today",
  "tonight",
  "tomorrow",
  "weekend",
  "week",
  "next",
  "this",
  "night",
  "morning",
  "afternoon",
  "evening",
  "am",
  "pm",
]);

/** A short yes to Ari's suggested name ("yes", "go", "sounds good"). */
const ACCEPTS_SUGGESTION =
  /^\s*(yes|yeah|yep|yup|sure|ok|okay|go|go ahead|do it|sounds good|perfect|great|love it|that works|lets go|let s go|use that|that one|correct|fine)\b/;

/**
 * Context for the name check (#4764 F4), from the conversation:
 * - lastAssistantText: Ari's message right before the host's current one, so
 *   a name Ari suggested and the host accepted counts as the host's;
 * - nameAlreadyAsked: Ari already asked for the name (C1 or C4) in this draft,
 *   so it never asks again (no loop) and takes the host's answer.
 */
export interface CreateEssentialsContext {
  lastAssistantText?: string | null;
  nameAlreadyAsked?: boolean;
}

/**
 * A title is a real name: not only generic words, and given by the host.
 * Given means one of:
 * - the host said it (case, punctuation and accents ignored);
 * - Ari only added or reordered words around words the host said: at least
 *   half of the name's non-generic words are the host's, and one of them is
 *   not a date word ("Friday Jazz Night" for "jazz night on
 *   friday", "Jazz Night Live" for "call it jazz night");
 * - Ari suggested it and the host's current message accepts it ("yes, go").
 */
export function titleIsGrounded(
  title: unknown,
  ownerTexts: readonly string[],
  statedTitle?: unknown,
  context?: CreateEssentialsContext | null,
): boolean {
  if (!nonEmpty(title)) return false;
  const titleWords = words(title);
  if (titleWords.length === 0) return false;
  if (titleWords.every((word) => GENERIC_TITLE_WORDS.has(word))) return false;
  const wanted = normalized(title);
  if (nonEmpty(statedTitle) && normalized(statedTitle) === wanted) return true;
  if (
    ownerTexts.some((text) => ` ${normalized(text)} `.includes(` ${wanted} `))
  ) return true;

  // Ari only added words: the host's own (non-generic, non-date) words carry
  // the name.
  const ownerWords = new Set(ownerTexts.flatMap((text) => words(text)));
  const content = titleWords.filter((word) => !GENERIC_TITLE_WORDS.has(word));
  const fromHost = content.filter((word) => ownerWords.has(word));
  const namesSomething = fromHost.some((word) => !DATE_WORDS.has(word));
  if (namesSomething && fromHost.length * 2 >= content.length) return true;

  // Ari suggested the name and the host said yes to it.
  const suggested = context?.lastAssistantText;
  const reply = ownerTexts[ownerTexts.length - 1];
  if (
    nonEmpty(suggested) && nonEmpty(reply) &&
    ` ${normalized(suggested)} `.includes(` ${wanted} `) &&
    ACCEPTS_SUGGESTION.test(normalized(reply))
  ) return true;
  return false;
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
  context?: CreateEssentialsContext | null,
): string | null {
  if (!EVENT_CREATES.has(toolName)) return null;
  const input = args ?? {};
  // #4764 F4: the name is asked at most once per draft. Once asked, a
  // non-generic title is taken (the host still checks it on the card).
  const nameTaken = context?.nameAlreadyAsked === true &&
    nonEmpty(input.title) &&
    !words(input.title).every((word) => GENERIC_TITLE_WORDS.has(word));
  if (
    !nameTaken &&
    !titleIsGrounded(input.title, ownerTexts, statedValues?.title, context)
  ) {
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

/**
 * #4764 F4 (tester note): the title Ari chose itself, or null. After Ari has
 * asked for the name once (C1/C4) a non-generic title is taken so the ask
 * never loops, even when the host said "you pick". That title is Ari's, not
 * the host's: it is never treated as host-confirmed, and the proposal says it
 * out loud (ariPickedNameLead) so the host accepts it on the card or changes it.
 */
export function ariPickedCreateTitle(
  toolName: string,
  args: Record<string, unknown> | null | undefined,
  ownerTexts: readonly string[],
  statedValues?: Record<string, unknown> | null,
  context?: CreateEssentialsContext | null,
): string | null {
  if (!EVENT_CREATES.has(toolName)) return null;
  const title = args?.title;
  if (!nonEmpty(title)) return null;
  if (words(title).every((word) => GENERIC_TITLE_WORDS.has(word))) return null;
  if (titleIsGrounded(title, ownerTexts, statedValues?.title, context)) {
    return null;
  }
  return (title as string).trim();
}

/** #4764 F4: the proposal lead names the title Ari picked, for the host to accept. */
export function ariPickedNameLead(
  lead: string,
  pickedTitle: string | null,
): string {
  if (!nonEmpty(pickedTitle)) return lead;
  const name = pickedTitle.replace(/[<>"“”]/g, "").trim().slice(0, 80);
  if (!name) return lead;
  const note =
    `I picked the name "${name}". Confirm it on the card or tell me another.`;
  return nonEmpty(lead) ? `${lead.trim()} ${note}` : note;
}

function rowText(row: { content?: unknown }): string {
  const content = row.content;
  if (typeof content === "string") return content;
  const text = (content as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text : "";
}

/**
 * #4764 F4: the name-check context from recent history (newest last): Ari's
 * last message, and whether Ari asked for the name (C1 or C4) within the last
 * `limit` rows. An earlier create_event / create_rsvp card ends that draft,
 * so asks before it do not count.
 */
export function createEssentialsContextFrom(
  history: ReadonlyArray<
    { role?: unknown; content?: unknown; tool_calls?: unknown }
  >,
  limit = 12,
): CreateEssentialsContext {
  let lastAssistantText: string | null = null;
  let nameAlreadyAsked = false;
  const nameAsks = [CREATE_ESSENTIALS_COPY.C1, CREATE_ESSENTIALS_COPY.C4];
  let seen = 0;
  for (let index = history.length - 1; index >= 0 && seen < limit; index -= 1) {
    const row = history[index];
    seen += 1;
    if (row.role !== "assistant") continue;
    const toolName = (row.tool_calls as { tool_name?: unknown } | null)
      ?.tool_name;
    if (typeof toolName === "string" && EVENT_CREATES.has(toolName)) break;
    const text = rowText(row);
    if (lastAssistantText === null && text.trim()) lastAssistantText = text;
    if (nameAsks.some((ask) => text.includes(ask))) nameAlreadyAsked = true;
  }
  return { lastAssistantText, nameAlreadyAsked };
}

/**
 * #4764 F2 (spec S5): Ari's new RSVP follows the app's default. When the host
 * did not choose who can see it, it is "Only people with the link".
 */
export function withRsvpCreateDefaults(
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (nonEmpty(args.requested_visibility)) return args;
  return { ...args, requested_visibility: "unlisted" };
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

/**
 * The reply when the forced-write continuation fails (I-ARI-HINT-READ-NEVER-FORCES-WRITE):
 * a create or edit question only when the host's own words ask for a write;
 * otherwise null, so the turn answers from its read (deterministic read answer).
 */
export function continuationFailureText(
  writeToolNames: readonly string[],
  brandHasEvents: boolean | null,
  hostAskedWrite: boolean,
): string | null {
  if (!hostAskedWrite) return null;
  return continuationFallbackText(writeToolNames, brandHasEvents);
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
 * #4599 P3 (I-ARI-CONTINUATION-ONE-WRITE): the single write the forced-write
 * continuation may call. The first candidate (the route's target tool, the
 * intent read's target, the setup's create tool, the hint's tool, in that
 * order) that is one of the turn's writes wins; a candidate outside the
 * turn's set counts when `lookup` finds it and `isWrite` says it writes. With
 * no named candidate, a turn that offers exactly one write uses it. Otherwise
 * null: no single write can be named, so the caller skips the forced call.
 */
export function continuationWriteTarget<T extends { name: string }>(args: {
  writeTools: readonly T[];
  candidates: ReadonlyArray<string | null | undefined>;
  lookup?: (name: string) => T | null | undefined;
  isWrite?: (name: string) => boolean;
}): T | null {
  const names = args.candidates.filter((name): name is string =>
    typeof name === "string" && name.trim().length > 0
  );
  for (const name of names) {
    const tool = args.writeTools.find((item) => item.name === name);
    if (tool) return tool;
  }
  if (args.lookup && args.isWrite) {
    for (const name of names) {
      if (!args.isWrite(name)) continue;
      const tool = args.lookup(name);
      if (tool) return tool;
    }
  }
  return args.writeTools.length === 1 ? args.writeTools[0] : null;
}

/**
 * The forced-write continuation's tool set: exactly ONE callable write (the
 * turn's named target, see continuationWriteTarget) plus every tool already
 * called in the contents (declared, so the history is valid). Gemini rejects
 * a forced call whose allowed names span many write schemas ("too many
 * states", HTTP 400), so several writes are never offered together. Null when
 * no single write can be named: the caller then asks or starts the setup.
 */
export function continuationToolSet<T extends { name: string }>(
  writeTools: readonly T[],
  contents: unknown,
  lookup: (name: string) => T | null | undefined,
  target: {
    candidates?: ReadonlyArray<string | null | undefined>;
    isWrite?: (name: string) => boolean;
  } = {},
): { tools: T[]; allowedFunctionNames: string[] } | null {
  const write = continuationWriteTarget({
    writeTools,
    candidates: target.candidates ?? [],
    lookup,
    isWrite: target.isWrite,
  });
  if (!write) return null;
  const tools = [write];
  const declared = new Set([write.name]);
  for (const name of functionCallNamesIn(contents)) {
    if (declared.has(name)) continue;
    const tool = lookup(name);
    if (!tool) continue;
    tools.push(tool);
    declared.add(name);
  }
  return { tools, allowedFunctionNames: [write.name] };
}

/**
 * #4599 P3: the one plain question when the host asked for a change but no
 * single write can be named. No forced call ran, so nothing failed, and the
 * words follow what the host asked, never the tools the turn happened to load.
 */
export const CONTINUATION_QUESTION =
  "What would you like me to create or change?";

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

/** Plain words a refusal may keep around codes and field names. */
const REFUSAL_GRAMMAR = new Set([
  "is",
  "are",
  "was",
  "be",
  "must",
  "not",
  "no",
  "and",
  "or",
  "of",
  "for",
  "to",
  "a",
  "an",
  "the",
  "required",
  "missing",
  "invalid",
  "unknown",
  "allowed",
  "expected",
  "too",
  "long",
  "short",
  "empty",
  "null",
  "type",
  "format",
  "field",
  "fields",
  "value",
  "values",
  "already",
  "exists",
  "duplicate",
  "key",
  "violates",
  "unique",
  "constraint",
  "check",
  "failed",
  "denied",
  "permission",
  "forbidden",
  "found",
  "needs",
  "need",
  "only",
  "one",
  "at",
  "least",
  "most",
  "than",
  "less",
  "greater",
  "after",
  "before",
  "date",
  "time",
  "start",
  "end",
  "brand",
  "event",
  "rsvp",
  "ticket",
  "tickets",
  "tier",
  "tiers",
  "title",
  "name",
  "capacity",
  "price",
  "visibility",
  "timezone",
  "description",
  "slug",
  "status",
  "email",
  "phone",
  "url",
  "id",
]);

const CODE_TOKEN = /^[A-Z][A-Z0-9_]{2,}$/;
const FIELD_PATH = /^[a-z][a-z0-9_]*(\[#?\])?(\.[a-z][a-z0-9_]*(\[#?\])?)*$/;

/**
 * #4764 F5 (tester note): the only UPPER_SNAKE codes a refusal log may carry.
 * A code-shaped token outside this list is dropped: a value such as a slug
 * "SUMMER_PARTY" or "VIP_2" is shaped like a code but is the host's data.
 */
export const REFUSAL_LOG_CODES: ReadonlySet<string> = new Set([
  "RPC_FAILED",
  "VALIDATION_FAILED",
  "INVALID_ARGS",
  "INVALID_STATE",
  "INVALID_VISIBILITY",
  "BAD_REQUEST",
  "NOT_FOUND",
  "NOT_CONFIGURED",
  "PERMISSION_DENIED",
  "INSUFFICIENT_PERMISSION",
  "BRAND_ACCESS_DENIED",
  "OWNERSHIP_DENIED",
  "ROLE_DENIED",
  "FORBIDDEN",
  "UNAUTHORIZED",
  "UNAUTHENTICATED",
  "RATE_LIMITED",
  "DRAFT_EXISTS",
  "IDEMPOTENCY_CONFLICT",
  "VERSION_CONFLICT",
  "WRONG_STATE",
  "STALE_PROPOSAL",
  "PROPOSAL_EXPIRED",
  "CHOICE_STALE",
  "EXECUTION_FAILED",
  "EXECUTION_IN_PROGRESS",
  "HANDLER_THREW",
  "EDGE_FAILED",
  "DEPENDENCY_UNAVAILABLE",
  "PROVIDER_UNAVAILABLE",
  "DEADLINE_EXCEEDED",
  "MODEL_ERROR",
  "MODEL_TIMEOUT",
  "MODEL_UNAVAILABLE",
  "MODEL_RATE_LIMITED",
  "MODEL_SCHEMA_INVALID",
  "MALFORMED_FUNCTION_CALL",
  "MESSAGE_TOO_LONG",
  "CONTEXT_LIMIT_EXCEEDED",
  "CREATE_ESSENTIALS_NEEDED",
  "EVENT_CURRENCY_REQUIRED",
  "PRIVATE_VISIBILITY_UNAVAILABLE",
  "PRIVATE_ACCESS_NOT_READY",
  "BRAND_CONTEXT_REQUIRED",
  "CONVERSATION_NOT_FOUND",
  "OPERATION_IN_PROGRESS",
]);

/**
 * #4764 F5 (tester note): the only snake_case field names a refusal log may
 * carry, alone or as a segment of a dotted / indexed path. Any other word with
 * an underscore is dropped, since it may be a value (a slug "my_party").
 */
export const REFUSAL_LOG_FIELDS: ReadonlySet<string> = new Set([
  "brand_id",
  "event_id",
  "rsvp_id",
  "offering_id",
  "conversation_id",
  "idempotency_key",
  "start_at",
  "end_at",
  "start_date",
  "end_date",
  "start_time",
  "end_time",
  "when_mode",
  "multi_dates",
  "tickets",
  "ticket_tiers",
  "tiers",
  "capacity",
  "price",
  "price_cents",
  "currency",
  "title",
  "name",
  "date",
  "description",
  "visibility",
  "timezone",
  "slug",
  "status",
  "venue",
  "venue_name",
  "location",
  "address",
  "cover_image",
  "cover_image_url",
  "category",
  "require_approval",
  "rsvp_capacity",
  "rsvp_discoverable",
  "allow_plus_ones",
  "waitlist_enabled",
  "hide_remaining_count",
  "private_guest_list",
  "min_age",
  "dress_code",
  "tool_name",
  "args",
]);

function allowedFieldPath(token: string): boolean {
  return token.split(".").every((segment) =>
    REFUSAL_LOG_FIELDS.has(segment.replace(/\[#?\]$/, ""))
  );
}

/**
 * A refusal reason safe for logs (#4764 F5): only codes from
 * REFUSAL_LOG_CODES, field names and paths built from REFUSAL_LOG_FIELDS, and
 * a fixed list of plain words. Every other word is dropped, so titles, names,
 * phones, emails, URLs, slugs and free text never reach function logs, quoted
 * or not, code-shaped or snake_case (a Postgres "Key (slug)=(my-party)" keeps
 * only "slug"; "SUMMER_PARTY" or "my_party" is dropped). Digits become "#".
 * At most 120 characters. Never pass host text or args here on purpose.
 */
export function safeRefusalReason(message: unknown): string {
  if (typeof message !== "string") return "";
  const cleaned = message
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[^\s@]+@[^\s@]+/g, " ")
    .replace(/"[^"]*"|“[^”]*”|‘[^’]*’/g, " ")
    .replace(/(^|\s)'[^']*'/g, " ")
    .replace(/[=]\s*\([^)]*\)/g, " ")
    .replace(/\d+/g, "#");
  const kept: string[] = [];
  for (const raw of cleaned.split(/\s+/)) {
    const token = raw.replace(/^[(\[{]+/, "").replace(/[)\]},:;.!?]+$/, "");
    if (!token) continue;
    if (CODE_TOKEN.test(token)) {
      if (REFUSAL_LOG_CODES.has(token)) kept.push(token);
      continue;
    }
    if (!FIELD_PATH.test(token)) continue;
    const isPath = /[_.[]/.test(token);
    if (isPath ? allowedFieldPath(token) : REFUSAL_GRAMMAR.has(token)) {
      kept.push(token);
    }
  }
  return kept.join(" ").slice(0, 120);
}
