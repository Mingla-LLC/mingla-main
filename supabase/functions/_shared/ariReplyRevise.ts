// Issue #4599 R2/R3 (I-ARI-ONE-CHECKED-ANSWER): a flagged reply is rewritten
// once by the model from the checked facts, instead of having sentences cut
// out or swapped for canned lines. This module is the pure part: the issue
// list, the rewrite request, the plain-words fix labels, the partial-read
// scope, and the fallback's gap closing. agent-chat owns the calls.

import type { AriReplyFix, AriReplyScope } from "./agentReliabilityHttp.ts";

/** One edit a check made to a reply (the input of the rewrite). */
export interface AriReplyEdit {
  source: "claim_replaced" | "claim_removed" | "truth" | "scope";
  /** The reply's own words the edit is about. */
  quote: string;
  /** claim_replaced: the server's true-state sentence for that claim. */
  replacement?: string;
  /** truth: the verifier's reason code. */
  reason?: string;
  /** The host's real brand total, when a read gave it. */
  brandTotal?: number | null;
  /** scope: the brands this turn's reads covered. */
  checked?: readonly string[];
}

/** Below this much turn time left, the rewrite is skipped for the fallback. */
export const ARI_REVISE_MIN_MS = 6_000;
/** The rewrite call's own cap. */
export const ARI_REVISE_TIMEOUT_MS = 5_000;
const MAX_ISSUES = 6;
const MAX_QUOTE = 300;

const BRAND_REASON = /brand/i;
const COUNT_REASON =
  /^(?:count_corrected|unsupported_count_figure|unverified_count_figure)$/;
const ASKS_WHICH = /which one do you mean\??\s*$/i;

function clip(text: string, max = MAX_QUOTE): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function brandsWord(count: number): string {
  return count === 1 ? "1 brand" : `${count} brands`;
}

/** What the model must know to fix one flagged sentence. */
export function ariReplyIssueFact(edit: AriReplyEdit): string {
  if (edit.source === "scope") {
    const names = (edit.checked ?? []).join(", ") || "one brand";
    return `This turn only checked ${names}. Say plainly which brand you checked and offer to check the others. Don't answer for brands you didn't check.`;
  }
  if (edit.source === "claim_replaced" && edit.replacement) {
    if (ASKS_WHICH.test(edit.replacement)) {
      return "No record matches what this sentence names. Leave it out unless the host asked about it; never ask the host about it unprompted.";
    }
    return `The records say: "${
      clip(edit.replacement)
    }" Say that in your own words, or leave the point out if the host didn't ask about it.`;
  }
  if (
    edit.source === "truth" && edit.reason && BRAND_REASON.test(edit.reason)
  ) {
    return typeof edit.brandTotal === "number"
      ? `The host has ${
        brandsWord(edit.brandTotal)
      } in total, and any earlier reply that said ${edit.brandTotal} was right. Don't correct or doubt that total, and don't count brands from a partial list.`
      : "Don't correct or doubt an earlier brand total, and don't count brands from a partial list.";
  }
  if (
    edit.source === "truth" && edit.reason && COUNT_REASON.test(edit.reason)
  ) {
    return "This number isn't what this turn's reads show. Use the number the reads give, or give no number.";
  }
  return "Nothing this turn read backs this. Leave it out, or say only what the reads show.";
}

/** The plain words the host sees in the work trail for one fix. */
export function ariReplyFixLabel(edit: AriReplyEdit): string {
  if (edit.source === "scope") {
    const count = edit.checked?.length ?? 1;
    return `Fixed: it spoke for all your brands after checking ${
      count === 1 ? "one" : count
    }`;
  }
  if (
    edit.source === "truth" && edit.reason && BRAND_REASON.test(edit.reason)
  ) {
    return typeof edit.brandTotal === "number"
      ? `Fixed 1 detail before answering: your brand total (${edit.brandTotal})`
      : "Fixed 1 detail before answering: your brand total";
  }
  if (
    edit.source === "truth" && edit.reason && COUNT_REASON.test(edit.reason)
  ) {
    return "Fixed: a number the records didn't back";
  }
  if (
    edit.source === "claim_replaced" && edit.replacement &&
    ASKS_WHICH.test(edit.replacement)
  ) {
    return "Fixed: left out a question that didn't apply";
  }
  if (edit.source === "claim_replaced") {
    return "Fixed: a status the records didn't back";
  }
  return "Fixed: a line the records didn't back";
}

/** The work-trail rows for a reply the rewrite fixed. */
export function ariReplyFixedRows(
  edits: readonly AriReplyEdit[],
): AriReplyFix[] {
  const seen = new Set<string>();
  return edits.flatMap((edit) => {
    const label = ariReplyFixLabel(edit);
    if (seen.has(label)) return [];
    seen.add(label);
    return [{ label, kind: "fixed" as const }];
  }).slice(0, 6);
}

/**
 * The work-trail rows when the rewrite could not run or failed and the
 * deterministic edits stand: in-place swaps are fixes, removals are left out.
 */
export function ariReplyFallbackRows(
  edits: readonly AriReplyEdit[],
): AriReplyFix[] {
  const inPlace = edits.filter((edit) =>
    edit.source === "claim_replaced" ||
    (edit.source === "truth" && edit.reason === "count_corrected")
  );
  const removed = edits.filter((edit) =>
    edit.source !== "scope" && !inPlace.includes(edit)
  );
  return [
    ...ariReplyFixedRows(inPlace),
    ...(removed.length > 0
      ? [{
        label: removed.length === 1
          ? "Left out 1 line I couldn't double-check in time"
          : `Left out ${removed.length} lines I couldn't double-check in time`,
        kind: "left_out" as const,
      }]
      : []),
  ];
}

export const ARI_REVISE_SCHEMA: Readonly<Record<string, unknown>> = Object
  .freeze({
    type: "object",
    properties: { reply: { type: "string" } },
    required: ["reply"],
  });

const REVISE_SYSTEM_PROMPT =
  `You are Ari, the assistant inside Mingla Host. You wrote the DRAFT reply below to an event host. A fact check found problems in the FLAGGED sentences. Rewrite the whole reply once so every flagged sentence is right, using only the FACTS given for it.

Rules:
- Keep everything that was not flagged: same meaning, order, tone and format (paragraphs, lists, bold).
- Start from the SAFE VERSION, which already has the problem lines taken out, and put back what the host needs in correct words.
- Add no new numbers, names, dates, statuses, links or offers beyond the draft and the FACTS.
- Never mention the check, a correction, a mistake, or that you rewrote anything. Never start with "Correction", "Actually" or "Sorry".
- Speak to the host as "you".
Return JSON: {"reply": "<the full rewritten reply>"}`;

/** The rewrite request: the draft, the safe version and one fact per issue. */
export function ariReviseRequest(args: {
  ownerText: string;
  draft: string;
  safe: string;
  edits: readonly AriReplyEdit[];
}): {
  systemPrompt: string;
  contents: Array<{ role: "user"; parts: Array<{ text: string }> }>;
  schema: Readonly<Record<string, unknown>>;
} {
  const flagged = args.edits.slice(0, MAX_ISSUES).map((edit, index) =>
    `${index + 1}. "${clip(edit.quote)}"\n   FACT: ${ariReplyIssueFact(edit)}`
  ).join("\n");
  const text = [
    `HOST ASKED:\n${clip(args.ownerText, 1_200)}`,
    `DRAFT:\n${args.draft}`,
    `SAFE VERSION:\n${args.safe.trim() || "(empty)"}`,
    `FLAGGED:\n${flagged}`,
  ].join("\n\n");
  return {
    systemPrompt: REVISE_SYSTEM_PROMPT,
    contents: [{ role: "user", parts: [{ text }] }],
    schema: ARI_REVISE_SCHEMA,
  };
}

/** The rewritten reply, or null when the model's answer is unusable. */
export function ariRevisedReply(value: unknown, draft: string): string | null {
  const reply = value && typeof value === "object" && !Array.isArray(value)
    ? (value as { reply?: unknown }).reply
    : null;
  if (typeof reply !== "string") return null;
  const text = reply.trim();
  if (text.length < 2 || text.length > Math.max(4_000, draft.length * 2)) {
    return null;
  }
  // A rewrite that announces itself is the scar this step exists to remove.
  if (/^\s*(?:\**)?(?:correction|actually|sorry|my mistake)\b/i.test(text)) {
    return null;
  }
  return text;
}

const LEADING_CONNECTIVE =
  /^(\s*(?:[-*•]\s+|\d{1,3}[.)]\s+)?(?:\*\*)?)(?:but|and|so|however|also|though|although|yet|still|plus)\b[,:]?\s+(\S)/i;

/**
 * The fallback's gap closing: a paragraph the checks edited never starts
 * with a dangling connective ("But only 14 …" after its lead was cut).
 * Paragraphs the draft had verbatim are left exactly as they were.
 */
export function ariCloseEditedGaps(draft: string, edited: string): string {
  const original = new Set(
    draft.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean),
  );
  return edited.split(/(\n{2,})/).map((part) => {
    if (/^\n+$/.test(part) || original.has(part.trim())) return part;
    return part.replace(
      LEADING_CONNECTIVE,
      (_match, lead: string, first: string) => `${lead}${first.toUpperCase()}`,
    );
  }).join("");
}

/** The host asked about their brands as a group. */
const BRANDS_QUESTION =
  /\b(?:my|our)\s+(?:\w+\s+)?brands\b|\bwhich of my\b|\bacross (?:all )?(?:of )?(?:my|our)\b|\ball (?:of )?(?:my|our) brands\b/i;
/** A sentence that answers for the host's brands as a group. */
const SPEAKS_FOR_ALL_BRANDS =
  /\b(?:none|all|any|each|every one|most|several|some) of (?:your|the) (?:\d[\d,]* )?brands\b|\byour brands (?:have|has|had|don['’]?t|do not|haven['’]?t|aren['’]?t|are not)\b|\bno (?:other )?brands? (?:of yours )?(?:has|have)\b|\bacross (?:all )?(?:of )?your brands\b/i;

/** #4599 R3: the host asked about their brands as a group (cheap pre-check). */
export function ariAsksAboutBrandsGroup(ownerText: string): boolean {
  return BRANDS_QUESTION.test(ownerText);
}

/**
 * #4599 R3: the scope of a turn that asked about the host's brands but read
 * fewer than all of them, and the sentence (if any) that answers for all.
 */
export function ariReplyScope(args: {
  ownerText: string;
  text: string;
  readBrandIds: ReadonlySet<string>;
  brands: ReadonlyArray<{ id: string; name: string }>;
}): { scope: AriReplyScope | null; edit: AriReplyEdit | null } {
  if (!BRANDS_QUESTION.test(args.ownerText)) return { scope: null, edit: null };
  if (args.readBrandIds.size === 0) return { scope: null, edit: null };
  const total = args.brands.length;
  const checked = args.brands.filter((brand) => args.readBrandIds.has(brand.id))
    .map((brand) => brand.name);
  if (checked.length === 0 || checked.length >= total) {
    return { scope: null, edit: null };
  }
  const scope: AriReplyScope = {
    checked: checked.slice(0, 12),
    total,
    message: `Check all ${total} of my brands for that.`,
  };
  const sentence = args.text.split(/(?<=[.!?])\s+|\n+/).find((part) =>
    SPEAKS_FOR_ALL_BRANDS.test(part)
  );
  return {
    scope,
    edit: sentence
      ? { source: "scope", quote: sentence.trim(), checked: scope.checked }
      : null,
  };
}

/**
 * #4599 (P8): a sentence that speaks for the host's brands as a group
 * ("None of your brands have events", "any of your brands", "all your
 * brands"), whatever the host asked.
 */
const SCOPE_CLAIM =
  /\b(?:none|all|any|each|every\s+one|neither|either)\s+of\s+(?:your|the)\s+(?:\d[\d,]*\s+)?brands\b|\ball\s+(?:of\s+)?your\s+brands\b|\byour\s+brands\b|\bno\s+(?:other\s+)?brands?\s+(?:of\s+yours\s+)?(?:has|have)\b|\bacross\s+(?:all\s+)?(?:of\s+)?your\s+brands\b/i;

/**
 * A question, an offer, or an honest scope note ("I only checked Harmattan
 * Club, not your other brands") does not speak for every brand.
 */
const SCOPE_NOT_A_CLAIM =
  /\?\s*$|^\s*(?:want\s+me|would\s+you|shall\s+i|should\s+i|can\s+i|i\s+can|let\s+me|if\s+you)\b|\bonly\s+(?:checked|looked|read)\b|\bchecked\s+only\b|\bnot\s+(?:all|every|each)\b|\bother\s+brands\b|\bwhich\s+of\s+your\s+brands\b/i;

/** Cheap pre-check: the text may speak for the host's brands as a group. */
export function ariScopeClaimCandidate(text: string): boolean {
  return SCOPE_CLAIM.test(text);
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One sentence that names the brands that were read instead of all of them. */
function rescopeSentence(sentence: string, names: readonly string[]): string {
  const subject = joinNames(names);
  const one = names.length === 1;
  const has = one ? "has" : "have";
  const is = one ? "is" : "are";
  const rules: Array<[RegExp, (...m: string[]) => string]> = [
    [
      /\b(?:none|neither)\s+of\s+(?:your|the)\s+(?:\d[\d,]*\s+)?brands\s+(?:has|have)\s+(?:any\s+)?/i,
      () => `${subject} ${has} no `,
    ],
    [
      /\b(?:none|neither)\s+of\s+(?:your|the)\s+(?:\d[\d,]*\s+)?brands\s+(?:is|are)\s+/i,
      () => `${subject} ${one ? "isn't" : "aren't"} `,
    ],
    [
      /\b(?:none|neither)\s+of\s+(?:your|the)\s+(?:\d[\d,]*\s+)?brands\s+(\w+)/i,
      (_m, verb) => `${subject} ${one ? "doesn't" : "don't"} ${verb.replace(/s$/, "")}`,
    ],
    [
      /\bno\s+(?:other\s+)?brands?\s+(?:of\s+yours\s+)?(?:has|have)\s+(?:any\s+)?/i,
      () => `${subject} ${has} no `,
    ],
    [
      /\byour\s+brands\s+(?:don['’]?t|do\s+not|haven['’]?t|have\s+not)\s+(?:have\s+)?(?:any\s+)?/i,
      () => `${subject} ${has} no `,
    ],
    [
      /\b(?:all|each|every\s+one)\s+(?:of\s+)?your\s+(?:\d[\d,]*\s+)?brands\s+(?:has|have)\b/i,
      () => `${subject} ${has}`,
    ],
    [
      /\b(?:all|each|every\s+one)\s+(?:of\s+)?your\s+(?:\d[\d,]*\s+)?brands\s+(?:is|are)\b/i,
      () => `${subject} ${is}`,
    ],
    [
      /\byour\s+brands\s+(?:has|have)\b/i,
      () => `${subject} ${has}`,
    ],
    [
      /\byour\s+brands\s+(?:is|are)\b/i,
      () => `${subject} ${is}`,
    ],
    [
      /\b(?:for|on|in|across|from)\s+(?:any|all|each|either)\s+(?:of\s+)?(?:your|the)\s+(?:\d[\d,]*\s+)?brands\b/i,
      () => `for ${subject}`,
    ],
    [
      /\bacross\s+(?:all\s+)?(?:of\s+)?your\s+brands\b/i,
      () => `for ${subject}`,
    ],
    [
      /\b(?:any|all|either)\s+of\s+(?:your|the)\s+(?:\d[\d,]*\s+)?brands\b/i,
      () => subject,
    ],
  ];
  for (const [pattern, replace] of rules) {
    if (pattern.test(sentence)) {
      const out = sentence.replace(pattern, replace as never).trim();
      return out.charAt(0).toUpperCase() + out.slice(1);
    }
  }
  return `I only checked ${subject}, so I can't say that for your other brands.`;
}

/**
 * MINGLA-INVARIANT: I-ARI-SCOPE-CLAIM-MATCHES-READS | issue #4599 | A reply sentence that speaks for the host's brands as a group ("your brands", "any of your brands", "all your brands", "none of your brands") stands only when this turn's reads cover every accessible brand; otherwise it is rewritten to name the brand or brands that were read, whatever the host asked.
 */
export function ariScopeClaimFix(args: {
  text: string;
  readBrandIds: ReadonlySet<string>;
  brands: ReadonlyArray<{ id: string; name: string }>;
}): { text: string; rewritten: string[] } {
  if (!SCOPE_CLAIM.test(args.text) || args.readBrandIds.size === 0) {
    return { text: args.text, rewritten: [] };
  }
  const checked = args.brands.filter((brand) => args.readBrandIds.has(brand.id))
    .map((brand) => brand.name.trim()).filter(Boolean);
  if (checked.length === 0 || checked.length >= args.brands.length) {
    return { text: args.text, rewritten: [] };
  }
  const rewritten: string[] = [];
  const text = args.text.split("\n").map((line) =>
    line.replace(/[^.!?\n]+(?:[.!?]+|$)/g, (sentence) => {
      if (!SCOPE_CLAIM.test(sentence) || SCOPE_NOT_A_CLAIM.test(sentence)) {
        return sentence;
      }
      const lead = sentence.match(/^\s*/)?.[0] ?? "";
      const fixed = rescopeSentence(sentence.trim(), checked);
      rewritten.push(sentence.trim());
      return `${lead}${fixed}`;
    })
  ).join("\n");
  return { text, rewritten };
}

/** The outcome signal of one guarded reply (R0). */
export type AriReviseOutcome =
  | "clean"
  | "reply_revised"
  | "revise_skipped_budget"
  | "revise_failed";

/**
 * #4599 R2 (I-ARI-ONE-CHECKED-ANSWER): the decision, with the model call and
 * the re-check injected. No issue: the checked text as is. Issues: one
 * rewrite when there is time; it is taken only when the same checks pass it
 * clean. Otherwise the checks' own edits stand with their gaps closed.
 */
export async function runAriReplyRevise(args: {
  draft: string;
  /** The checks' output for the draft. */
  checked: string;
  /** The checks' edits to the draft. */
  edits: readonly AriReplyEdit[];
  /** R3: the sentence that answered for unread brands, if any. */
  scopeEdit: AriReplyEdit | null;
  msLeft: number;
  onRevising?: (issues: number) => Promise<void>;
  revise: (
    edits: readonly AriReplyEdit[],
    timeoutMs: number,
  ) => Promise<string | null>;
  recheck: (text: string) => Promise<{ text: string; flagged: number }>;
}): Promise<{ text: string; outcome: AriReviseOutcome; fixes: AriReplyFix[] }> {
  const issues = args.scopeEdit ? [...args.edits, args.scopeEdit] : [
    ...args.edits,
  ];
  if (issues.length === 0) {
    return { text: args.checked, outcome: "clean", fixes: [] };
  }
  const fallback = (outcome: AriReviseOutcome) => ({
    text: args.edits.length > 0
      ? ariCloseEditedGaps(args.draft, args.checked)
      : args.checked,
    outcome,
    fixes: ariReplyFallbackRows(args.edits),
  });
  if (args.msLeft < ARI_REVISE_MIN_MS) return fallback("revise_skipped_budget");
  await args.onRevising?.(issues.length);
  let revised: string | null = null;
  try {
    revised = await args.revise(
      issues,
      Math.min(ARI_REVISE_TIMEOUT_MS, args.msLeft - 2_500),
    );
  } catch {
    revised = null;
  }
  if (!revised) return fallback("revise_failed");
  let second: { text: string; flagged: number };
  try {
    second = await args.recheck(revised);
  } catch {
    return fallback("revise_failed");
  }
  if (second.flagged > 0) return fallback("revise_failed");
  return {
    text: second.text,
    outcome: "reply_revised",
    fixes: ariReplyFixedRows(issues),
  };
}
