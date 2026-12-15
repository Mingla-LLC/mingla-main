/** Issue #4637 — deterministic conversation brief and owner-turn history. */

import type { AriIntentRequirement } from "./ariIntentRead.ts";

export interface AriConversationBrief {
  schema_version: 1;
  brand: { id: string; name: string };
  open_request?: string;
  last_object?: {
    kind: "event" | "listing" | "ticket";
    id: string;
    title: string;
  };
  done: string[];
  waiting?: { tool: string; title: string };
  requirement_task?: string;
  requirements: AriIntentRequirement[];
  /**
   * #4599 P7 (I-ARI-TICKET-SCOPE-REMEMBERED): the host's own sentence that
   * limited a discount to some tickets ("regular tickets only"), kept until
   * a write is done or the host names tickets again without a limit.
   */
  ticket_scope?: { text: string };
}

/** A limit on which tickets (only / just / except / limited to …). */
const TICKET_WORD = /\b(?:tickets?|tiers?|ticket types?)\b/i;
const RESTRICTIVE = /\b(?:only|just|except|excluding|limited to|not (?:for|on))\b/i;

/**
 * #4599 P7: what this owner message says about which tickets a discount
 * covers: the limiting sentence, null when it names tickets with no limit
 * (a new, wider ask), undefined when it says nothing about tickets.
 */
export function ariTicketScopeUpdate(
  ownerText: string | null | undefined,
): string | null | undefined {
  const text = String(ownerText ?? "").replace(/\s+/g, " ").trim();
  if (!text || !TICKET_WORD.test(text)) return undefined;
  const sentence = text.split(/(?<=[.!?])\s+/).find((part) =>
    TICKET_WORD.test(part) && RESTRICTIVE.test(part)
  );
  return sentence ? sentence.slice(0, 160) : null;
}

/**
 * #4599 P7: the owner words a discount's ticket scope is checked against:
 * the turn's own words, plus the remembered limit when those words do not
 * name tickets themselves ("ok make it" after "regular tickets only").
 */
export function ariScopeTextWithTicketScope(
  scopeText: string,
  remembered: string | null | undefined,
): string {
  const kept = typeof remembered === "string" ? remembered.trim() : "";
  if (!kept) return scopeText;
  const lines = scopeText.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const update = ariTicketScopeUpdate(lines[index]);
    if (update !== undefined) return scopeText;
  }
  return `${scopeText}\n${kept}`;
}

/** The remembered ticket limit of a brief for this brand, if any. */
export function ariBriefTicketScope(
  brief: unknown,
  brandId: string | null,
): string | null {
  if (!brief || typeof brief !== "object" || Array.isArray(brief)) return null;
  const row = brief as Partial<AriConversationBrief>;
  if (!brandId || row.brand?.id !== brandId) return null;
  const text = row.ticket_scope?.text;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

export interface AriBriefOffering {
  id: string;
  title: string;
  kind?: string | null;
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

export function buildAriConversationBrief(input: {
  previous?: unknown;
  brand: { id: string; name: string };
  openRequest?: string | null;
  lastObject?: AriConversationBrief["last_object"] | null;
  done?: readonly string[];
  waiting?: AriConversationBrief["waiting"] | null;
  requirements?: readonly AriIntentRequirement[] | null;
  requirementTask?: string | null;
  /** A fresh request for the same tool replaces prior request conditions. */
  replaceRequirements?: boolean;
  /**
   * #4599 P7: this turn's owner words. A ticket limit they state is kept; a
   * ticket ask with no limit clears it; words about other things keep it.
   */
  ticketScopeFrom?: string | null;
  /** #4599 P7: drop the remembered ticket limit (a write was done). */
  clearTicketScope?: boolean;
}): AriConversationBrief {
  const candidate = input.previous && typeof input.previous === "object" &&
      !Array.isArray(input.previous)
    ? input.previous as Partial<AriConversationBrief>
    : {};
  // A brief is never carried across brands, even when a caller accidentally
  // supplies the previous conversation value while rebinding the turn.
  const previous = candidate.schema_version === 1 &&
      candidate.brand?.id === input.brand.id
    ? candidate
    : {};
  const priorDone = Array.isArray(previous.done) ? previous.done : [];
  const done = [...priorDone, ...(input.done ?? [])].flatMap((item) => {
    const value = clean(item, 160);
    return value ? [value] : [];
  }).slice(-10);
  const priorRequirementTask = clean(previous.requirement_task, 100);
  const requirementTask = input.requirementTask == null
    ? priorRequirementTask
    : clean(input.requirementTask, 100);
  const taskChanged = Boolean(
    requirementTask && priorRequirementTask &&
      requirementTask !== priorRequirementTask,
  );
  const priorRequirements = !taskChanged && !input.replaceRequirements &&
      Array.isArray(previous.requirements)
    ? previous.requirements
    : [];
  const requirementInput = input.requirements === null
    ? []
    : input.requirements === undefined
    ? priorRequirements
    : [...priorRequirements, ...input.requirements];
  const requirementsByKey = new Map<string, AriIntentRequirement>();
  for (const item of requirementInput) {
    const key = clean(item.key, 40);
    const text = clean(item.text, 120);
    if (key && text) {
      requirementsByKey.set(key, { key, text, kind: item.kind });
    }
  }
  const requirements = [...requirementsByKey.values()].slice(-8);
  const priorOpenRequest = clean(previous.open_request, 240);
  const openRequest = input.openRequest === undefined
    ? priorOpenRequest
    : clean(input.openRequest, 240);
  const brandName = clean(input.brand.name, 120) ?? "This brand";
  const waiting = input.waiting === undefined
    ? cleanWaiting(previous.waiting)
    : cleanWaiting(input.waiting);
  const lastObject = input.lastObject === undefined
    ? cleanLastObject(previous.last_object)
    : cleanLastObject(input.lastObject);
  const priorTicketScope = clean(previous.ticket_scope?.text, 160);
  const ticketUpdate = ariTicketScopeUpdate(input.ticketScopeFrom);
  const ticketScope = input.clearTicketScope
    ? null
    : ticketUpdate === undefined
    ? priorTicketScope
    : ticketUpdate;
  return {
    schema_version: 1,
    brand: { id: input.brand.id, name: brandName },
    ...(openRequest ? { open_request: openRequest } : {}),
    ...(lastObject ? { last_object: lastObject } : {}),
    done,
    ...(waiting ? { waiting } : {}),
    ...(input.requirements === null
      ? {}
      : requirementTask
      ? { requirement_task: requirementTask }
      : {}),
    requirements,
    ...(ticketScope ? { ticket_scope: { text: ticketScope } } : {}),
  };
}

function cleanWaiting(
  value: AriConversationBrief["waiting"] | null | undefined,
): AriConversationBrief["waiting"] | null {
  if (!value) return null;
  const tool = clean(value.tool, 100);
  const title = clean(value.title, 160);
  return tool && title ? { tool, title } : null;
}

function cleanLastObject(
  value: AriConversationBrief["last_object"] | null | undefined,
): AriConversationBrief["last_object"] | null {
  if (!value || !["event", "listing", "ticket"].includes(value.kind)) {
    return null;
  }
  const id = clean(value.id, 120);
  const title = clean(value.title, 160);
  return id && title ? { kind: value.kind, id, title } : null;
}

function normalizedTitle(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim()
    .toLocaleLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match exactly one caller-readable offering title named in the owner turn. */
export function findAriNamedOffering(
  ownerText: string,
  offerings: readonly AriBriefOffering[],
): AriConversationBrief["last_object"] | null {
  const haystack = normalizedTitle(ownerText);
  const matches = offerings.flatMap((offering) => {
    const title = clean(offering.title, 160);
    const id = clean(offering.id, 120);
    if (!title || !id) return [];
    const needle = normalizedTitle(title);
    if (
      !needle ||
      !new RegExp(
        `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`,
        "u",
      ).test(haystack)
    ) return [];
    return [{
      kind: offering.kind === "ticket"
        ? "ticket" as const
        : offering.kind === "event"
        ? "event" as const
        : "listing" as const,
      id,
      title,
    }];
  });
  return matches.length === 1 ? matches[0] : null;
}

export function ariBriefWithWaiting(input: {
  previous: unknown;
  brandId: string | null;
  tool: string;
  title: string;
}): AriConversationBrief | null {
  const previous = ariConversationBriefForPrompt({
    brief: input.previous,
    briefBrandId: input.brandId,
    activeBrandId: input.brandId,
  });
  if (!previous) return null;
  return buildAriConversationBrief({
    previous,
    brand: previous.brand,
    waiting: { tool: input.tool, title: input.title },
  });
}

export function ariBriefAfterOutcome(input: {
  previous: unknown;
  brandId: string | null;
  outcome: "executed" | "failed" | "cancelled" | "expired";
  receiptTitle?: string | null;
  lastObject?: AriConversationBrief["last_object"] | null;
  nextWaiting?: AriConversationBrief["waiting"] | null;
}): AriConversationBrief | null {
  const previous = ariConversationBriefForPrompt({
    brief: input.previous,
    briefBrandId: input.brandId,
    activeBrandId: input.brandId,
  });
  if (!previous) return null;
  return buildAriConversationBrief({
    previous,
    brand: previous.brand,
    done: input.outcome === "executed" && input.receiptTitle
      ? [input.receiptTitle]
      : [],
    waiting: input.nextWaiting ?? null,
    requirements: null,
    requirementTask: null,
    // #4599 P7: a done write ends the ask its ticket limit belonged to.
    clearTicketScope: input.outcome === "executed",
    ...(input.lastObject !== undefined ? { lastObject: input.lastObject } : {}),
  });
}

/** MINGLA-INVARIANT: I-ARI-BRIEF-BRAND-PROVENANCE | issue #4637 */
export function ariConversationBriefForPrompt(input: {
  brief: unknown;
  briefBrandId: unknown;
  activeBrandId: string | null;
}): AriConversationBrief | null {
  if (
    !input.activeBrandId || input.briefBrandId !== input.activeBrandId ||
    !input.brief || typeof input.brief !== "object" ||
    Array.isArray(input.brief)
  ) return null;
  const brief = input.brief as Partial<AriConversationBrief>;
  if (
    brief.schema_version !== 1 || !brief.brand ||
    brief.brand.id !== input.activeBrandId ||
    typeof brief.brand.name !== "string" || !Array.isArray(brief.done) ||
    !Array.isArray(brief.requirements)
  ) return null;
  return brief as AriConversationBrief;
}

export function renderAriConversationBrief(
  brief: AriConversationBrief | null,
): string | null {
  if (!brief) return null;
  return JSON.stringify({
    brand: brief.brand.name,
    ...(brief.open_request ? { open_request: brief.open_request } : {}),
    ...(brief.last_object
      ? {
        last_object: {
          kind: brief.last_object.kind,
          title: brief.last_object.title,
        },
      }
      : {}),
    done: brief.done,
    ...(brief.waiting ? { waiting: brief.waiting.title } : {}),
    requirements: brief.requirements.map((item) => item.text),
    ...(brief.ticket_scope ? { ticket_limit: brief.ticket_scope.text } : {}),
  }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

export interface AriHistoryRow {
  role?: unknown;
  content?: unknown;
  tool_calls?: unknown;
  tool_results?: unknown;
  prompt_version?: unknown;
  created_at?: unknown;
  [key: string]: unknown;
}

/** Add the explicit owner-boundary read to the bounded recent transcript. */
export function mergeAriHistoryRows(
  recent: readonly AriHistoryRow[],
  ownerBoundaries: readonly AriHistoryRow[],
): AriHistoryRow[] {
  const keyed = new Map<string, AriHistoryRow>();
  for (const row of [...ownerBoundaries, ...recent]) {
    const key = JSON.stringify([
      row.created_at ?? null,
      row.role ?? null,
      row.content ?? null,
    ]);
    keyed.set(key, row);
  }
  return [...keyed.values()].sort((left, right) => {
    const a = typeof left.created_at === "string" ? left.created_at : "";
    const b = typeof right.created_at === "string" ? right.created_at : "";
    return a.localeCompare(b);
  });
}

/**
 * #4599 R1 (I-ARI-ONE-CHECKED-ANSWER): a message cut for the model's history
 * says so. A bare "…" read as the real size: on 12-12 Ari said "I listed 20"
 * after listing 50, because its own reply had been cut at 1,500 characters.
 */
export const ARI_HISTORY_REPLY_CUT_NOTE =
  "[Shortened for chat history. The full reply was longer and said everything it says it said, including every item it listed.]";
export const ARI_HISTORY_MESSAGE_CUT_NOTE =
  "[Shortened for chat history. The full message was longer.]";

function boundedHistoryValue(
  value: unknown,
  maxChars = 1_500,
  cutNote = ARI_HISTORY_MESSAGE_CUT_NOTE,
): unknown {
  if (value === undefined) return value;
  const serialized = JSON.stringify(value);
  if (serialized.length <= maxChars) return value;
  if (
    value && typeof value === "object" && !Array.isArray(value) &&
    typeof (value as { text?: unknown }).text === "string"
  ) {
    const keep = Math.max(0, maxChars - 80 - cutNote.length);
    return {
      ...(value as Record<string, unknown>),
      text: `${(value as { text: string }).text.slice(0, keep)}…\n${cutNote}`,
    };
  }
  return { summary: `${serialized.slice(0, maxChars - 40)}…` };
}

/** Item fields an earlier list keeps once trimmed: who and what, not detail. */
const HISTORY_ITEM_KEYS = [
  "id",
  "name",
  "title",
  "status",
  "role",
  "kind",
  "event_type",
] as const;
const HISTORY_SHORT_TEXT = 80;
const HISTORY_TRIM_NOTE =
  "Shortened copy kept for chat history. The original read returned every item, and the reply at the time was written from the full read. Every count and flag here is complete; lists keep ids and names only, and items_not_copied_to_history counts the items left out of this copy only.";

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** A number, boolean, null or short string: a fact the next turn may need. */
function historyScalar(value: unknown): boolean {
  return value === null || typeof value === "number" ||
    typeof value === "boolean" ||
    (typeof value === "string" && value.length <= HISTORY_SHORT_TEXT);
}

function historyItem(value: unknown): unknown {
  if (historyScalar(value)) return value;
  const item = plainObject(value);
  if (!item) return null;
  const kept: Record<string, unknown> = {};
  for (const key of HISTORY_ITEM_KEYS) {
    const field = item[key];
    if (typeof field === "string") {
      kept[key] = field.trim().slice(0, HISTORY_SHORT_TEXT);
    } else if (typeof field === "number" || typeof field === "boolean") {
      kept[key] = field;
    }
  }
  return Object.keys(kept).length > 0 ? kept : null;
}

/**
 * #4599 (I-ARI-HISTORY-KEEPS-EVERY-READ): a tool row over the cap used to
 * become `{ summary }` with no tool_name, and agent-chat skips a row with no
 * tool_name, so the next turn never saw the read at all (88% of list_brands
 * reads in 30 days) and Ari "corrected" a right total it could no longer
 * back. Every tool row keeps its tool_name and, in this order while they fit:
 * every top-level number, flag and short text of its result (total,
 * has_more, status, id…), the same of each nested object, then each list's
 * items as id/name/title/status with the count left out.
 */
function boundedToolResults(value: unknown, maxChars = 1_500): unknown {
  if (value === undefined) return value;
  if (JSON.stringify(value).length <= maxChars) return value;
  const row = plainObject(value);
  if (!row || typeof row.tool_name !== "string") {
    return boundedHistoryValue(value, maxChars);
  }
  const toolName = row.tool_name.slice(0, HISTORY_SHORT_TEXT);
  const source = plainObject(row.result);
  const result: Record<string, unknown> = {};
  const notCopied: Record<string, number> = {};
  const compact = () => ({
    tool_name: toolName,
    result: {
      ...result,
      ...(Object.keys(notCopied).length > 0
        ? { items_not_copied_to_history: notCopied }
        : {}),
      note: HISTORY_TRIM_NOTE,
    },
  });
  const fits = () => JSON.stringify(compact()).length <= maxChars;
  if (!source) {
    const text = typeof row.result === "string"
      ? row.result
      : JSON.stringify(row.result ?? null);
    result.summary = text.slice(0, Math.max(0, maxChars - 300));
    while (!fits() && (result.summary as string).length > 0) {
      result.summary = (result.summary as string).slice(0, -100);
    }
    return compact();
  }
  const entries = Object.entries(source);
  // Numbers and flags first: they are the counts a later turn is checked on.
  const facts = [
    ...entries.filter(([, field]) =>
      typeof field === "number" || typeof field === "boolean" ||
      field === null
    ),
    ...entries.filter(([, field]) =>
      typeof field === "string" && field.length <= HISTORY_SHORT_TEXT
    ),
  ];
  for (const [key, field] of facts) {
    result[key] = field;
    if (!fits()) delete result[key];
  }
  for (const [key, field] of entries) {
    const nested = plainObject(field);
    if (!nested) continue;
    const kept: Record<string, unknown> = {};
    for (const [nestedKey, nestedField] of Object.entries(nested)) {
      if (historyScalar(nestedField)) kept[nestedKey] = nestedField;
    }
    if (Object.keys(kept).length === 0) continue;
    result[key] = kept;
    if (!fits()) delete result[key];
  }
  for (const [key, field] of entries) {
    if (!Array.isArray(field)) continue;
    const items: unknown[] = [];
    result[key] = items;
    if (!fits()) {
      delete result[key];
      notCopied[key] = field.length;
      continue;
    }
    for (const entry of field) {
      const item = historyItem(entry);
      if (item === null) continue;
      items.push(item);
      if (!fits()) {
        items.pop();
        break;
      }
    }
    if (items.length < field.length) {
      notCopied[key] = field.length - items.length;
      if (!fits()) {
        // The count itself must fit; give back items until it does.
        while (items.length > 0 && !fits()) items.pop();
        notCopied[key] = field.length - items.length;
      }
    }
  }
  return compact();
}

/** Last eight owner turns and their following rows, within 24k characters. */
export function selectAriHistoryWindow(
  rows: readonly AriHistoryRow[],
  options: { ownerTurns?: number; totalChars?: number } = {},
): AriHistoryRow[] {
  const ownerTurns = options.ownerTurns ?? 8;
  const totalChars = options.totalChars ?? 24_000;
  let seenOwners = 0;
  let start = rows.length;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index].role === "user") seenOwners += 1;
    start = index;
    if (seenOwners >= ownerTurns) break;
  }
  const selected = rows.slice(start).map((row) => ({
    ...row,
    content: boundedHistoryValue(
      row.content,
      row.role === "user" ? 1_200 : 1_500,
      row.role === "assistant"
        ? ARI_HISTORY_REPLY_CUT_NOTE
        : ARI_HISTORY_MESSAGE_CUT_NOTE,
    ),
    tool_calls: boundedHistoryValue(row.tool_calls),
    tool_results: boundedToolResults(row.tool_results),
  }));
  let chars = selected.reduce(
    (sum, row) => sum + JSON.stringify(row).length,
    0,
  );
  while (chars > totalChars) {
    const removable = selected.findIndex((row) => row.role !== "user");
    if (removable < 0) break;
    chars -= JSON.stringify(selected[removable]).length;
    selected.splice(removable, 1);
  }
  return selected;
}
