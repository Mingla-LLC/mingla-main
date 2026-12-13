/**
 * Issue #3355 P1 (D-5, D-6, D-32) — the owner copy gate.
 *
 * Owner-visible text (chat replies, proposal cards, renditions, receipts,
 * post-approval lines, reconcile lines) must never carry engine plumbing: tool
 * names, snake_case keys, revisions, hashes, ids, internal codes or engine
 * nouns. Before this gate the owner saw "update brand context", "expected plan
 * revision 7", a 64-character context hash and "I reconciled the expired
 * action".
 *
 * Two strengths:
 *   - "label": titles, eyebrows, field labels and engine-authored lines. Strict:
 *     also refuses the words revision / fingerprint / hash / receipt / tool /
 *     job / durable.
 *   - "prose": model-written replies. Ordinary English words ("a great tool",
 *     "your email receipt") are fine; plumbing tokens are not.
 * Values the owner typed (a field value, a handle such as @seth_ogieva, an
 * email, a URL) are never judged as snake_case.
 *
 * Tool names are generated from the tool registry: agentTools.ts registers
 * every name at load (`registerOwnerCopyToolNames`). This module imports
 * nothing so every boundary can use it without an import cycle.
 */

export type OwnerCopyMode = "label" | "prose";

export type OwnerCopyViolationKind =
  | "tool_name"
  | "snake_case"
  | "internal_key"
  | "uuid"
  | "hex"
  | "code"
  | "engine_noun";

export interface OwnerCopyViolation {
  kind: OwnerCopyViolationKind;
  token: string;
}

let registeredToolNames: ReadonlySet<string> = new Set();

/** Called once by the tool registry; later calls add names. */
export function registerOwnerCopyToolNames(names: Iterable<string>): void {
  const next = new Set(registeredToolNames);
  for (const name of names) {
    if (typeof name === "string" && name.length > 0) next.add(name);
  }
  registeredToolNames = next;
}

export function ownerCopyToolNames(): ReadonlySet<string> {
  return registeredToolNames;
}

const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// ≥16 hex chars with at least one letter and one digit (a hash or id, never a
// phone number or an ordinary word).
const HEX_RUN = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{16,}\b/gi;
const UUID_ONE = new RegExp(UUID.source, "i");
const HEX_ONE = new RegExp(HEX_RUN.source, "i");
const ALL_CAPS_CODE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/**
 * #3355 rework 8 (R8-10): words of Ari's own instructions that the model
 * sometimes repeats to the host ("Verified via canonical Mingla readback",
 * "Human-owned work: None").
 */
function PROMPT_ECHO_WORDS(): RegExp[] {
  return [
    /\bcanonical\b/i,
    /\bread[- ]?backs?\b/i,
    /\bhuman[- ]owned\b/i,
    /\bAri[- ]owned\b/i,
  ];
}

/** "Waiting for approval: None." / "Skipped: none" — an empty category. */
const EMPTY_CATEGORY = /^[\p{L} -]{2,40}:\s*(?:none|n\/a|nothing|-)\s*[.!]?$/iu;
/** "Goal complete." / "Final result confirmed in Mingla system." */
const BARE_STATUS_ECHO =
  /^(?:goal\s+(?:is\s+)?complete(?:d)?|final\s+result\s+confirmed(?:\s+in\s+(?:the\s+)?mingla(?:\s+system)?)?|all\s+steps\s+complete(?:d)?)\s*[.!]?$/i;

/**
 * #3355 rework 8 (R8-10): remove the sentences that repeat Ari's own
 * instructions (they carry no fact for the host), and empty categories.
 * What is left is the plain receipt.
 */
export function stripPromptEcho(text: string): string {
  const echo = PROMPT_ECHO_WORDS();
  const lines: string[] = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) {
      lines.push("");
      continue;
    }
    if (INVENTED_CODE_STEP.test(line.replace(/[*_`]/g, ""))) continue;
    const kept = line.split(/(?<=[.!?])\s+(?=[A-Z])/).filter((sentence) => {
      const plain = sentence.replace(/[*_`]/g, "").replace(/^\s*[-•]\s*/, "")
        .trim();
      if (!plain) return false;
      if (echo.some((pattern) => pattern.test(plain))) return false;
      if (EMPTY_CATEGORY.test(plain) || BARE_STATUS_ECHO.test(plain)) {
        return false;
      }
      return true;
    });
    if (kept.length > 0) lines.push(kept.join(" "));
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Internal keys that are plumbing in any spelling ("plan revision", "state_version"). */
const INTERNAL_KEY_PHRASES: readonly RegExp[] = [
  /\b(?:expected[ _])?(?:plan|context|client|site|draft)[ _]revision\b/i,
  /\bstate[ _]version\b/i,
  /\boperation[ _]id\b/i,
  /\bidempotency[ _]key\b/i,
  /\bedge function\b/i,
  /\bRPC\b/,
  /\bdurable\b/i,
  // #3355 P9 (D-21): places come from the address search; Ari never asks
  // for, or talks about, coordinates.
  /\b(?:latitudes?|longitudes?)\b/i,
  // #3355 rework 8 (R8-10): the continuation prompt's own words.
  ...PROMPT_ECHO_WORDS(),
];

/** Strict-only words: fine in prose, never in a label or engine line. */
const LABEL_ONLY_WORDS: readonly RegExp[] = [
  /\bpending[ _]actions?\b/i,
  /\breconcil(?:e|ed|es|ing|iation)\b/i,
  /\brevisions?\b/i,
  /\bfingerprints?\b/i,
  /\bhash(?:es)?\b/i,
  /\breceipts?\b/i,
  /\btools?\b/i,
  /\bjobs?\b/i,
];

/** Tokens the owner may legitimately write that look like snake_case. */
function isOwnerValueToken(token: string): boolean {
  return token.includes("@") || token.includes("://") ||
    token.startsWith("www.") || token.includes("/") ||
    /\.[a-z]{2,}$/i.test(token) || token.startsWith("#");
}

function stripEdges(token: string): string {
  return token.replace(/^[`'"“”‘’([{<*_]+|[`'"“”‘’)\]}>.,:;!?*]+$/g, "");
}

/** Every plumbing token in `text`. Empty means the copy is owner-safe. */
export function ownerCopyViolations(
  text: string,
  mode: OwnerCopyMode = "label",
): OwnerCopyViolation[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const found: OwnerCopyViolation[] = [];
  for (const match of text.matchAll(UUID)) {
    found.push({ kind: "uuid", token: match[0] });
  }
  const withoutUuids = text.replace(UUID, " ");
  for (const match of withoutUuids.matchAll(HEX_RUN)) {
    found.push({ kind: "hex", token: match[0] });
  }
  for (const match of text.matchAll(ALL_CAPS_CODE)) {
    found.push({ kind: "code", token: match[0] });
  }
  for (const raw of withoutUuids.split(/\s+/)) {
    if (!raw || isOwnerValueToken(raw)) continue;
    const token = stripEdges(raw);
    if (!token) continue;
    if (registeredToolNames.has(token)) {
      found.push({ kind: "tool_name", token });
    } else if (SNAKE.test(token)) {
      found.push({ kind: "snake_case", token });
    }
  }
  for (const phrase of INTERNAL_KEY_PHRASES) {
    const match = text.match(phrase);
    if (match) {
      found.push({
        kind: /durable|edge function|RPC/i.test(match[0])
          ? "engine_noun"
          : "internal_key",
        token: match[0],
      });
    }
  }
  if (mode === "label") {
    for (const word of LABEL_ONLY_WORDS) {
      const match = text.match(word);
      if (match) found.push({ kind: "engine_noun", token: match[0] });
    }
  }
  return found;
}

export function isOwnerSafe(
  text: string,
  mode: OwnerCopyMode = "label",
): boolean {
  return ownerCopyViolations(text, mode).length === 0;
}

/**
 * A field VALUE the owner typed or the server read back. Ids and hashes are
 * always refused. #4599 W4 (I-ARI-NO-RAW-VALUES): a server value is also
 * refused when it is a raw code (ownerValueViolations): with a key, every
 * kind for that key; without one, the kinds no owner types (role keys, IANA
 * zones, minor units, ISO timestamps), so a lowercase title still shows.
 */
export function isOwnerSafeValue(value: string, key?: string): boolean {
  if (typeof value !== "string") return false;
  if (UUID_ONE.test(value) || HEX_ONE.test(value.replace(UUID, " "))) {
    return false;
  }
  const kinds = ownerValueViolations(value, key);
  return key === undefined
    ? !kinds.some((kind) => KEYLESS_REFUSED.has(kind))
    : kinds.length === 0;
}

function logBlocked(surface: string, violations: OwnerCopyViolation[]): void {
  // Structured, token-free log line (the blocked token may be owner data).
  console.warn(
    "[ari-owner-copy]",
    JSON.stringify({
      kind: "copy_gate_blocked",
      surface,
      violations: [...new Set(violations.map((v) => v.kind))],
    }),
  );
}

/**
 * The owner copy gate. Returns `text` when it is owner-safe; otherwise logs
 * `copy_gate_blocked` for `surface` and returns `fallback`.
 */
export function assertOwnerCopy(
  text: string,
  options: { fallback: string; surface: string; mode?: OwnerCopyMode },
): string {
  const violations = ownerCopyViolations(text, options.mode ?? "label");
  if (violations.length === 0) return text;
  logBlocked(options.surface, violations);
  return options.fallback;
}

/**
 * Rewrite plumbing out of model prose before the gate judges it: tool names
 * and snake_case keys become plain words or disappear, ids and hashes are
 * removed. Handles, emails and URLs are left exactly as written.
 */
export function rewriteOwnerProse(
  text: string,
  toolPhrase: (toolName: string) => string | null = () => null,
): string {
  let out = text.replace(UUID, "").replace(HEX_RUN, "");
  out = out.split(/(\s+)/).map((part) => {
    if (!part.trim() || isOwnerValueToken(part)) return part;
    const token = stripEdges(part);
    if (!token || !(registeredToolNames.has(token) || SNAKE.test(token))) {
      return part;
    }
    const lead = part.slice(0, part.indexOf(token));
    const tail = part.slice(part.indexOf(token) + token.length);
    if (registeredToolNames.has(token)) {
      const phrase = toolPhrase(token) ?? "that step";
      return `${lead.replace(/`/g, "")}${phrase}${tail.replace(/`/g, "")}`;
    }
    if (
      /(^|_)(id|ids|uuid|revision|version|hash|digest|fingerprint|key)$/.test(
        token,
      )
    ) {
      return `${lead.replace(/`/g, "")}${tail.replace(/`/g, "")}`;
    }
    return `${lead.replace(/`/g, "")}${token.split("_").join(" ")}${
      tail.replace(/`/g, "")
    }`;
  }).join("");
  return out
    .replace(/\b(?:expected )?(?:plan|context|client) revision\b\s*\S*/gi, "")
    .replace(/\bstate version\b\s*\S*/gi, "")
    .replace(/\bdurable\s+/gi, "")
    .replace(/\b(?:an?\s+|the\s+)?edge functions?\b/gi, "Mingla")
    .replace(/\bRPCs?\b\s*/g, "")
    .replace(/[^\S\r\n]{2,}/g, " ")
    .replace(/\s+([.,:;!?])/g, "$1")
    .trim();
}

/**
 * Model prose at the response boundary: rewrite, then gate. A reply that is
 * still unsafe after the rewrite is replaced by `fallback`.
 */
export function gateOwnerProse(
  text: string,
  options: {
    fallback: string;
    surface: string;
    toolPhrase?: (toolName: string) => string | null;
  },
): string {
  // #4599 W4 (spec §4): no codes in prose, on every model's reply.
  const rewritten = rewriteOwnerProse(
    stripCodesFromProse(text),
    options.toolPhrase,
  );
  return assertOwnerCopy(rewritten, {
    fallback: options.fallback,
    surface: options.surface,
    mode: "prose",
  });
}

// ---------------------------------------------------------------------------
// Engine lines the owner reads (D-7, D-32). One home, all gate-clean.
// ---------------------------------------------------------------------------

export type ReconciledApprovalOutcome =
  | "executed"
  | "failed"
  | "failed_unknown"
  | "cancelled"
  | "expired"
  | "executing"
  | "pending"
  | undefined;

/** What happened to an earlier approval, in plain words. */
export function reconciledApprovalLine(
  outcome: ReconciledApprovalOutcome,
): string {
  switch (outcome) {
    case "executed":
      return "That earlier change finished saving.";
    case "expired":
      return "That earlier approval timed out; nothing was saved.";
    case "cancelled":
      return "That earlier approval was cancelled; nothing was saved.";
    case "failed_unknown":
      return "I couldn't confirm that earlier change saved, so I'm not showing it as done.";
    case "failed":
    default:
      return "That earlier change didn't go through; nothing was saved.";
  }
}

/** What the owner sees when a model reply is still unsafe after the rewrite. */
export const OWNER_PROSE_FALLBACK =
  "I have an answer, but I couldn't put it in plain words. Ask me again and I'll keep it simple.";

/** Post-approval budget stop. Never claims anything was saved for later. */
export const ARI_STOPPED_HERE_LINE =
  "I stopped here. Say 'continue' when you're ready.";

/**
 * #3355 final fix (P3): Ari speaks to the host, never about them ("The host
 * still needs to share this code" → "You still need to share this code"),
 * and never adds a step the product does not have: a discount code is live
 * once it is saved, so "Publish the code" is dropped.
 */
const HOST_THIRD_PERSON: ReadonlyArray<[RegExp, string]> = [
  [/\bThe host still needs to\b/g, "You still need to"],
  [/\bthe host still needs to\b/g, "you still need to"],
  [/\bThe host needs to\b/g, "You need to"],
  [/\bthe host needs to\b/g, "you need to"],
  [/\bThe host has\b/g, "You have"],
  [/\bthe host has\b/g, "you have"],
  [/\bThe host is\b/g, "You are"],
  [/\bthe host is\b/g, "you are"],
  [/\bThe host(?:'|’)s\b/g, "Your"],
  [/\bthe host(?:'|’)s\b/g, "your"],
  [/\bThe host (can|should|will|must|may)\b/g, "You $1"],
  [/\bthe host (can|should|will|must|may)\b/g, "you $1"],
];
const INVENTED_CODE_STEP =
  /^(?:\s*(?:\d+[.)]|[-•*])\s*)?(?:(?:then|next|finally|and)[,\s]+)?(?:you\s+(?:still\s+)?(?:need|have)\s+to\s+)?publish\s+(?:the|your|this)\s+(?:discount\s+|promo\s+)?codes?\b[^.!?\n]*[.!]?\s*$/i;
/**
 * #3355 rework 9 (fix 4, I-ARI-HOST-IS-YOU): a step that sends the reader
 * to "the host" ("You still need to confirm with the host that the discount
 * is live", "Let the host know…") is about a third person who is the reader
 * themself, so the sentence goes. "As the host, you…" is kept.
 */
const HOST_THIRD_PARTY_STEP =
  /\b(?:confirm|check|verify|coordinate|discuss|share|agree|follow\s+up|double[-\s]check|talk|speak|work|sync|align)\s+(?:[\p{L}'’]+\s+){0,4}?with\s+the\s+host\b|\b(?:let|tell|ask|remind|notify|inform|message|email|contact|text|ping|update)\s+the\s+host\b|\b(?:send|forward|pass|give|show)\s+(?:[\p{L}'’]+\s+){0,4}?to\s+the\s+host\b/iu;
/** "the host" left mid-sentence is the reader ("Mingla pays the host" → "pays you"). */
const HOST_OBJECT =
  /(?<!\b[Aa]s\s)\bthe host\b(?!\s*(?:app|web|portal|dashboard)\b)(?!['’]s)/g;

export function speakToHost(text: string): string {
  let out = String(text ?? "");
  for (const [pattern, words] of HOST_THIRD_PERSON) {
    out = out.replace(pattern, words);
  }
  const lines: string[] = [];
  for (const line of out.split("\n")) {
    if (!line.trim()) {
      lines.push(line);
      continue;
    }
    const plainLine = line.replace(/[*_`]/g, "");
    if (INVENTED_CODE_STEP.test(plainLine)) continue;
    if (HOST_THIRD_PARTY_STEP.test(plainLine) && !/[.!?]\s+\S/.test(line)) {
      continue;
    }
    const kept = line.split(/(?<=[.!?])\s+(?=[A-Z])/).filter((sentence) => {
      const plain = sentence.replace(/[*_`]/g, "");
      return !INVENTED_CODE_STEP.test(plain) &&
        !HOST_THIRD_PARTY_STEP.test(plain);
    }).map((sentence) => sentence.replace(HOST_OBJECT, "you"));
    if (kept.length > 0) lines.push(kept.join(" "));
  }
  // Nothing left (the whole reply was a step for "the host"): say it as is.
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() ||
    String(text ?? "").trim();
}

// ---------------------------------------------------------------------------
// #4599 W1 (spec §8): raw values a host should never read. One home for the
// patterns: the quality grader uses them now, and the W4 value gate
// (ownerValueViolations) and prose cleanup reuse them rather than copy them.
// ---------------------------------------------------------------------------

export type AriRawCodeKind =
  | "slug"
  | "role_key"
  | "enum"
  | "iana_zone"
  | "minor_units"
  | "iso_timestamp"
  | "id";

/** Brand team role keys (agentToolHelpers AgentRequiredRole, brand roles). */
export const ARI_ROLE_KEYS: ReadonlySet<string> = new Set([
  "brand_owner",
  "brand_admin",
  "event_manager",
  "finance_manager",
  "marketing_manager",
]);

const IANA_ZONE_CANDIDATE =
  /\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Z][A-Za-z_+-]*(?:\/[A-Z][A-Za-z_-]*)?/g;
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** "minor units", "11020000 kobo", "in cents", "NGN 11020000" amounts. */
const MINOR_UNIT_PHRASE =
  /\bminor[ _-]?units?\b|\b\d[\d,]{2,}\s*(?:kobo|cents)\b|\bin\s+(?:kobo|cents)\b|\b(?:NGN|GBP|USD|EUR|GHS|KES|ZAR|CAD)\s*\d{6,}\b(?![,.]\d)/i;
const MINOR_UNIT_KEY = /^[a-z][a-z0-9_]*_(?:cents|minor)$/;
const SLUG_WORD = /\bslugs?\b/i;
/** "(public, unlisted, private)": an engine enum list read out to the host. */
const ENUM_LIST =
  /\(\s*(?:[*_`]*(?:public|unlisted|private|draft|live|published|archived|scheduled|cancelled|ended)[*_`]*\s*(?:,|\/|\bor\b|\|)\s*){1,}[*_`]*(?:public|unlisted|private|draft|live|published|archived|scheduled|cancelled|ended)[*_`]*\s*\)/i;
/** Upper-case engine codes: EVENT_NOT_FOUND, or a bare status in capitals. */
const CAPS_ENGINE_CODE =
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b(?:PUBLISHED|UNPUBLISHED|DRAFT|UNLISTED|CANCELLED|CANCELED|PENDING|ARCHIVED|SCHEDULED)\b/;
/** A card value or label that is an empty engine value: "Currency: null". */
const EMPTY_ENGINE_VALUE = /(?:^|:\s*)(?:null|undefined|NaN)\s*$/m;
/**
 * A snake_case token that is engine vocabulary rather than a name the host
 * chose ("vibes_only", "harmattan_club" stay): a tool name, a role key, an
 * engine enum, or a key-shaped suffix.
 */
const ENGINE_SNAKE_SUFFIX =
  /_(?:id|ids|key|keys|at|cents|minor|code|codes|status|type|mode|kind|state|version|count|url|slug|flag|enabled|bps)$|^(?:is|has|can|set|get|list|create|update|delete)_/;
/** Quoted spans are the host's own words (event titles): never judged. */
const QUOTED_SPAN = /"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’/g;
/** Links are the host's (or Mingla's) addresses: never judged. */
const LINK = /\bhttps?:\/\/\S+|\b[\w-]+(?:\.[\w-]+)+\/\S*/gi;

function isIanaZone(candidate: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: candidate });
    return true;
  } catch {
    return false;
  }
}

function hasIanaZone(text: string): boolean {
  for (const match of text.matchAll(IANA_ZONE_CANDIDATE)) {
    if (isIanaZone(match[0])) return true;
  }
  return false;
}

/**
 * Every kind of raw value in `text` (a reply, or a card's visible label or
 * value). Owner-typed tokens (handles, emails, links), quoted titles, names
 * the host chose ("vibes_only") and capitalised words such as
 * "Summer_Party" are left alone; "public" in a normal sentence is not an
 * enum, and "Asia/Pacific" is not a time zone.
 */
export function ariRawCodeKinds(text: string): AriRawCodeKind[] {
  if (typeof text !== "string" || text.trim().length === 0) return [];
  const found = new Set<AriRawCodeKind>();
  const unquoted = text.replace(QUOTED_SPAN, " ").replace(LINK, " ");
  if (UUID_ONE.test(unquoted) || HEX_ONE.test(unquoted.replace(UUID, " "))) {
    found.add("id");
  }
  if (hasIanaZone(unquoted)) found.add("iana_zone");
  if (MINOR_UNIT_PHRASE.test(unquoted)) found.add("minor_units");
  if (SLUG_WORD.test(unquoted)) found.add("slug");
  if (ENUM_LIST.test(unquoted)) found.add("enum");
  if (CAPS_ENGINE_CODE.test(unquoted)) found.add("enum");
  if (EMPTY_ENGINE_VALUE.test(unquoted)) found.add("enum");
  for (const raw of unquoted.split(/\s+/)) {
    if (!raw || isOwnerValueToken(raw)) continue;
    const token = stripEdges(raw);
    if (!token) continue;
    if (ISO_DATE.test(token)) {
      found.add("iso_timestamp");
    } else if (ARI_ROLE_KEYS.has(token)) {
      found.add("role_key");
    } else if (MINOR_UNIT_KEY.test(token)) {
      found.add("minor_units");
    } else if (
      SNAKE.test(token) &&
      (registeredToolNames.has(token) || token in ARI_ENUM_WORDS ||
        ENGINE_SNAKE_SUFFIX.test(token))
    ) {
      found.add("enum");
    }
  }
  return [...found];
}

/**
 * #4599 (spec §3 and §8): Ari asking the HOST which of their own brands to
 * work in, or saying no brand is set. Wrong whenever the conversation already
 * has an active brand. #4599 rework (gate P2-2): only the host's operating
 * brand counts. A question about other companies ("Which brand should sponsor
 * the after-party?", "Which brand do you want to approach?") is content.
 */
const BRAND_QUESTION = new RegExp(
  [
    // "Which brand should I use / create this under?", "Which brand?"
    String
      .raw`\b(?:which|what)\s+brand\s*\?`,
    String
      .raw`\b(?:which|what)\s+brand\s+(?:should|shall|do|would|will|can)\s+(?:i|we)\s+(?:use|pick|choose|work\s+(?:in|on|with)|list|create|set|put|add|make|post|run|save|publish|draft|check|show)\b`,
    // "Which brand is this for?", "What brand should this event be under?"
    String
      .raw`\b(?:which|what)\s+brand\s+(?:is|are|should|will)\s+(?:this|that|it|these|the)(?:\s+[\w-]+){0,2}?\s+(?:be\s+)?(?:for|under|on|in)\b`,
    // "Which brand do you want me to use?", "which brand are we working in?"
    String
      .raw`\b(?:which|what)\s+brand\s+(?:do|would)\s+you\s+(?:want|like)\s+(?:me\s+|us\s+)?to\s+(?:use|work\s+(?:in|on|with)|list|create|set\s+(?:it|this)\s+up|post|run|save)\b`,
    String
      .raw`\b(?:which|what)\s+brand\s+are\s+(?:we|you)\s+(?:working|operating)\s+(?:in|on|under)\b`,
    // "For which of your brands", "which of your brands"
    String.raw`\bwhich\s+of\s+your\s+brands\b`,
    String
      .raw`\bfor\s+(?:which|what)\s+brand\s+(?:should|shall|do|would|is|are)\s+(?:i|we|this|it)\b`,
    // "The active brand isn't set", "no brand is selected"
    String
      .raw`\b(?:active|current|selected)\s+brand\s+(?:is\s*n['’]?t|is\s+not|has\s*n['’]?t\s+been|has\s+not\s+been|was\s*n['’]?t|was\s+not)\s+(?:set|selected|chosen|specified)\b`,
    String
      .raw`\bno\s+(?:active\s+|current\s+)?brand\s+(?:is\s+|has\s+been\s+)?(?:set|selected|chosen)\b`,
    String.raw`\bbrand\s+(?:is\s*n['’]?t|is\s+not)\s+(?:set|selected)\b`,
  ].join("|"),
  "i",
);
/** A sentence about other companies: sponsors, partners, collaborations. */
const OTHER_COMPANY =
  /\b(?:sponsor\w*|partner\w*|collab\w*|approach\w*|pitch\w*|competitor\w*|rival\w*|brand\s+deals?|ambassador\w*|endorse\w*|advertis\w*|vendor\w*|supplier\w*)\b/i;

/**
 * #4599 (spec §4.7, P3-1): a question about which brand best fits the
 * host's crowd ("What brand is the best fit for your crowd?") is content,
 * not a question about the host's operating brand.
 */
const FIT_QUESTION =
  /\b(?:best|right|good|great|perfect|natural|strong)\s+(?:fit|match)\b|\bfits?\s+(?:your|the)\s+(?:crowd|audience|guests|vibe|brand)\b/i;

function sentencesOf(text: string): string[] {
  return text.replace(/[*_`]/g, "").split(/(?<=[.!?])\s+|\n+/);
}

/** One sentence (or line) asks the host to pick their operating brand. */
export function asksWhichBrand(text: string): boolean {
  if (typeof text !== "string") return false;
  return sentencesOf(text).some((sentence) =>
    BRAND_QUESTION.test(sentence) && !OTHER_COMPANY.test(sentence) &&
    !FIT_QUESTION.test(sentence)
  );
}

/**
 * #4599 W3 (spec §3, I-ARI-ACTIVE-BRAND-AUTHORITATIVE): the deterministic
 * guard every model's reply passes. While a brand is selected, a sentence
 * asking which brand, or saying the brand is not set, is removed. If nothing
 * would be left, the reply names the brand and the turn's next step.
 */
export function guardActiveBrandQuestion(
  text: string,
  activeBrand: { name: string } | null | undefined,
  nextStep?: string | null,
): { text: string; repaired: boolean } {
  if (!activeBrand?.name || !asksWhichBrand(text)) {
    return { text, repaired: false };
  }
  const lines: string[] = [];
  for (const line of String(text).split("\n")) {
    if (!line.trim()) {
      lines.push(line);
      continue;
    }
    const kept = line.split(/(?<=[.!?])\s+/).filter((sentence) =>
      !asksWhichBrand(sentence)
    );
    if (kept.length > 0) lines.push(kept.join(" "));
  }
  const rest = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (/\p{L}/u.test(rest)) {
    return { text: rest, repaired: true };
  }
  const step = nextStep?.trim() || "What would you like to do next?";
  return { text: `I'll use ${activeBrand.name}. ${step}`, repaired: true };
}

// ---------------------------------------------------------------------------
// #4599 W4 (spec §2, I-ARI-NO-RAW-VALUES): values on cards are words.
// ---------------------------------------------------------------------------

/** Brand roles in words (the invite screen's wording). Unknown roles drop. */
// Null prototype: a value such as "constructor" is never a word.
export const ARI_ROLE_WORDS: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null), {
    brand_owner: "Owner",
    owner: "Owner",
    brand_admin: "Admin",
    admin: "Admin",
    event_manager: "Event manager",
    finance_manager: "Finance manager",
    marketing_manager: "Marketing manager",
    scanner: "Door scanner",
  }),
);

/** Engine enums a host may read, in words. Anything else is dropped. */
// Null prototype: a value such as "constructor" is never a word.
export const ARI_ENUM_WORDS: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null), {
    public: "Anyone can find it",
    unlisted: "Only people with the link",
    private: "Guest list only",
    draft: "Draft",
    published: "Published",
    live: "Live",
    scheduled: "Scheduled",
    cancelled: "Cancelled",
    canceled: "Cancelled",
    ended: "Ended",
    paused: "Paused",
    active: "Active",
    pending: "Pending",
    sold_out: "Sold out",
    in_person: "In person",
    online: "Online",
    hybrid: "In person and online",
    free: "Free",
    paid: "Paid",
  }),
);

const OWNER_TYPED_KEY =
  /^(?:title|name|description|message|body|note|notes|subject)$/i;
const SLUG_KEY = /(?:^|_)slug$|^handle$/i;
const CODE_KEY = /^capability_key$|_key$|_code$/i;
const ENUM_KEY =
  /^(?:visibility|status|state|kind|type|mode|event_type|when_mode|role)$/i;
const KEYLESS_REFUSED: ReadonlySet<AriRawCodeKind> = new Set([
  "role_key",
  "iana_zone",
  "minor_units",
  "iso_timestamp",
  "id",
]);

/** Minor-unit amount keys: price_cents, amount_minor, total_minor … */
export function isMinorUnitKey(key: string): boolean {
  return /(?:_cents|_minor)$|^amount_minor$/i.test(key);
}

/**
 * Every raw-code kind in a value shown on a card. Values under owner-typed
 * keys (title, name, description, message, body, note) are the host's own
 * words and are never judged.
 */
export function ownerValueViolations(
  value: string,
  key?: string,
): AriRawCodeKind[] {
  if (typeof value !== "string") return [];
  if (key && OWNER_TYPED_KEY.test(key)) return [];
  const kinds = new Set(ariRawCodeKinds(value));
  const trimmed = value.trim();
  if (ARI_ROLE_KEYS.has(trimmed)) kinds.add("role_key");
  if (/^[A-Z][A-Za-z]+\/[A-Za-z_+\/-]+$/.test(trimmed) && isIanaZone(trimmed)) {
    kinds.add("iana_zone");
  }
  if (ISO_DATE.test(trimmed)) kinds.add("iso_timestamp");
  if (key) {
    // Key rules judge a raw value only; words a formatter wrote ("Payouts
    // to your bank" for an item_key) are not a code.
    const codeShaped = /^[A-Za-z0-9_.:\/-]+$/.test(trimmed);
    if (SLUG_KEY.test(key) && codeShaped && !trimmed.startsWith("@")) {
      kinds.add("slug");
    }
    if (CODE_KEY.test(key) && codeShaped) kinds.add("enum");
    if (isMinorUnitKey(key) && /^-?\d[\d,]*$/.test(trimmed)) {
      kinds.add("minor_units");
    }
    if (ENUM_KEY.test(key) && /^[a-z][a-z_]*$/.test(trimmed)) {
      kinds.add(key.toLowerCase() === "role" ? "role_key" : "enum");
    }
  }
  return [...kinds];
}

/** Log a value the gate dropped: its kinds only, never the value. */
export function logOwnerValueBlocked(
  surface: string,
  kinds: readonly AriRawCodeKind[],
): void {
  console.warn(
    "[ari-owner-copy]",
    JSON.stringify({
      kind: "copy_gate_blocked",
      surface,
      violations: [...new Set(kinds)],
    }),
  );
}

/**
 * #4599 W4 (spec §2, T8): the host's message is about their brands ("my
 * brands", "my businesses", "switch"). Otherwise, with a brand selected,
 * other brands are not listed.
 */
export function asksAboutBrands(text: string | null | undefined): boolean {
  return /\bbrands?\b|\bmy businesses\b|\bswitch\b/i.test(text ?? "");
}

/** "Lagos time" for Africa/Lagos (the card wording, registry.zoneCityLabel). */
function cityTime(zone: string): string {
  const city = zone.split("/").pop()?.replace(/_/g, " ").trim();
  return city ? `${city} time` : zone;
}

const CURRENCY_CODE = "(?:NGN|GBP|USD|EUR|GHS|KES|ZAR|CAD)";
/**
 * Engine minor-unit artefacts only (#4599 rework, gate P2-1):
 * - a parenthesis that says "minor units": "(NGN 11,020,000 in minor units)";
 * - a figure followed by "minor units": "11020000 minor units";
 * - a currency code with an unformatted integer of six or more digits in
 *   parentheses: "(NGN 11020000)";
 * - a *_minor key with its value: "value_minor: 500".
 * Natural money words ("50 cents", "30 cents per ticket", "500 kobo") are the
 * host's language and are never touched.
 */
const MINOR_ARTEFACTS: readonly RegExp[] = [
  /[^\S\n]*\([^()\n]*\bminor[ _-]?units?\b[^()\n]*\)/gi,
  new RegExp(
    String
      .raw`,?[^\S\n]*(?:or[^\S\n]+|i\.e\.[^\S\n]*)?(?:${CURRENCY_CODE}[^\S\n]*)?\d[\d,]*[^\S\n]*(?:in[^\S\n]+)?minor[ _-]?units?\b`,
    "gi",
  ),
  new RegExp(String.raw`[^\S\n]*\(${CURRENCY_CODE}[^\S\n]*\d{6,}\)`, "g"),
  /,?[^\S\n]*`?\b[a-z][a-z0-9_]*_minor\b`?[^\S\n]*[:=]?[^\S\n]*\d[\d,]*/g,
];
/** "(*public*, *unlisted*, *private*)": the visibility enum read out. */
const ENUM_LIST_CLAUSE =
  /[^\S\n]*\([^\S\n]*(?:[*_`]*(?:public|unlisted|private)[*_`]*[^\S\n]*(?:,|\/|\bor\b)[^\S\n]*){1,}[*_`]*(?:public|unlisted|private)[*_`]*[^\S\n]*\)/gi;
const IANA_IN_PROSE =
  /`?\b((?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Z][A-Za-z_+-]*(?:\/[A-Z][A-Za-z_-]*)?)`?/g;
/** Spans never edited: quotes (the host's titles and words), links, handles. */
const PROTECTED_SPAN =
  /"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|\bhttps?:\/\/\S+|\b[\w-]+(?:\.[\w-]+)+\/\S*|[@#][\w.]+/g;

type Replacer = (match: string, ...groups: never[]) => string;

function countedReplace(
  input: string,
  pattern: RegExp,
  to: string | Replacer,
  count: { removed: number },
): string {
  return input.replace(pattern, (...args: unknown[]) => {
    const match = String(args[0]);
    const replaced = typeof to === "string"
      ? to
      : (to as (...a: unknown[]) => string)(...args);
    if (replaced !== match) count.removed += 1;
    return replaced;
  });
}

function stripSegment(segment: string, count: { removed: number }): string {
  let out = countedReplace(segment, ENUM_LIST_CLAUSE, "", count);
  for (const pattern of MINOR_ARTEFACTS) {
    out = countedReplace(out, pattern, "", count);
  }
  out = countedReplace(
    out,
    IANA_IN_PROSE,
    ((match: string, zone: string) =>
      isIanaZone(zone) ? cityTime(zone) : match) as Replacer,
    count,
  );
  // A role key or engine enum reads as words ("brand_admin" → "Admin"). An
  // unknown engine key is removed only when it is marked up as code or in
  // parentheses ("(`expected_status`)"); a bare word may be the host's own.
  // Tool names are left for rewriteOwnerProse ("that step").
  out = countedReplace(
    out,
    /(\([^\S\n]*)?(`)?\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b(`)?([^\S\n]*\))?/g,
    ((
      match: string,
      open: string | undefined,
      tickOpen: string | undefined,
      token: string,
      tickClose: string | undefined,
      close: string | undefined,
      offset: number,
      whole: string,
    ) => {
      const before = whole.slice(Math.max(0, offset - 1), offset);
      if (/[/@#.:\w-]/.test(before)) return match;
      const role = ARI_ROLE_WORDS[token];
      const enumWord = ARI_ENUM_WORDS[token];
      const word = role ?? (enumWord ? enumWord.toLowerCase() : undefined);
      if (word) return `${open ?? ""}${word}${close ?? ""}`;
      if (registeredToolNames.has(token)) return match;
      const marked = Boolean(tickOpen && tickClose) || Boolean(open && close);
      return marked && ENGINE_SNAKE_SUFFIX.test(token) ? "" : match;
    }) as Replacer,
    count,
  );
  return out;
}

/**
 * #4599 W4 (spec §4, I-ARI-NO-RAW-VALUES), reworked for gate P2-1: engine
 * artefacts leave model prose before the owner gate judges it, and nothing
 * else changes.
 * - Minor-unit artefacts (MINOR_ARTEFACTS) are removed; natural money words
 *   are kept.
 * - IANA zones read as "Lagos time".
 * - Role keys and engine enums read as words; a marked-up engine key is
 *   removed.
 * - Visibility enum lists ("(public, unlisted, private)") are removed.
 * Quoted spans, links and handles are never edited, and each line keeps its
 * leading whitespace (markdown nesting). `removed` counts the edits so the
 * caller can record them (no silent edits).
 */
export function stripCodesFromProseCounted(
  text: string,
): { text: string; removed: number } {
  if (typeof text !== "string" || !text) return { text, removed: 0 };
  const count = { removed: 0 };
  const lines = text.split("\n").map((line) => {
    const indent = /^\s*/.exec(line)?.[0] ?? "";
    const body = line.slice(indent.length);
    let out = "";
    let last = 0;
    const before = count.removed;
    for (const match of body.matchAll(PROTECTED_SPAN)) {
      const at = match.index ?? 0;
      out += stripSegment(body.slice(last, at), count) + match[0];
      last = at + match[0].length;
    }
    out += stripSegment(body.slice(last), count);
    if (count.removed > before) {
      // Tidy only a line that was edited: empty parentheses, doubled spaces
      // and a space left before punctuation.
      out = out.replace(/\([^\S\n]*\)/g, "").replace(/[^\S\n]{2,}/g, " ")
        .replace(/[^\S\n]+([.,;:!?])/g, "$1").trimEnd();
    }
    return indent + out;
  });
  return { text: lines.join("\n"), removed: count.removed };
}

/** stripCodesFromProseCounted's text; logs the edit count when it edits. */
export function stripCodesFromProse(text: string): string {
  const result = stripCodesFromProseCounted(text);
  if (result.removed > 0) {
    console.warn(
      "[ari-owner-copy]",
      JSON.stringify({ kind: "prose_codes_stripped", count: result.removed }),
    );
  }
  return result.text;
}
