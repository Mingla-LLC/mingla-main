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

function boundedHistoryValue(value: unknown, maxChars = 1_500): unknown {
  if (value === undefined) return value;
  const serialized = JSON.stringify(value);
  if (serialized.length <= maxChars) return value;
  if (
    value && typeof value === "object" && !Array.isArray(value) &&
    typeof (value as { text?: unknown }).text === "string"
  ) {
    return {
      ...(value as Record<string, unknown>),
      text: `${(value as { text: string }).text.slice(0, maxChars - 80)}…`,
    };
  }
  return { summary: `${serialized.slice(0, maxChars - 40)}…` };
}

/**
 * #4599: an oversized list_events result used to become `{ summary }`, which
 * dropped `tool_name`, so the whole read vanished from the model's history and
 * the next turn had no id for any event the host then named. Keep the tool
 * name and the id/title pairs, still within the same per-payload cap.
 */
function boundedToolResults(value: unknown, maxChars = 1_500): unknown {
  if (value === undefined) return value;
  if (JSON.stringify(value).length <= maxChars) return value;
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? value as { tool_name?: unknown; result?: unknown }
    : null;
  const events = row && typeof row.tool_name === "string" &&
      row.result && typeof row.result === "object" &&
      Array.isArray((row.result as { events?: unknown }).events)
    ? (row.result as { events: unknown[] }).events
    : null;
  if (!row || !events) return boundedHistoryValue(value, maxChars);
  const pairs: Array<{ id: string; title: string }> = [];
  const compact = () => ({
    tool_name: row.tool_name,
    result: {
      events: pairs,
      ...(pairs.length < events.length
        ? { omitted: events.length - pairs.length }
        : {}),
      note: "Only event ids and titles are kept from this earlier read.",
    },
  });
  for (const event of events) {
    const id = (event as { id?: unknown } | null)?.id;
    const title = (event as { title?: unknown } | null)?.title;
    if (typeof id !== "string" || typeof title !== "string") continue;
    pairs.push({ id: id.slice(0, 64), title: title.trim().slice(0, 80) });
    if (JSON.stringify(compact()).length > maxChars) {
      pairs.pop();
      break;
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
