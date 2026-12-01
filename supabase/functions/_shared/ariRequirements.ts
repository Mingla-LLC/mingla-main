/** Issue #4637: money-affecting proposals may not widen stated scope. */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ARI_REQUIREMENT_KINDS,
  type AriIntentRequirement,
} from "./ariIntentRead.ts";
import { isGenericTicketLead } from "./ariDiscountArgs.ts";

export type AriStatedScopeKind =
  | "ticket_type"
  | "event"
  | "listing_kind"
  | "brand";

export interface AriStatedScope {
  kind: AriStatedScopeKind;
  name?: string;
  /** Canonical ids resolved from the owner's named scope. A name alone is not identity proof. */
  targetIds?: readonly string[];
  /** The named event/listing itself when targetIds also includes its tiers. */
  primaryTargetId?: string;
  /** Exclusions cannot be represented by today's positive discount targets. */
  mode?: "include" | "exclude";
  /** #4599 retest 18 (P1c): the event each named ticket type belongs to. */
  tierEventIds?: Readonly<Record<string, string>>;
  /** #4599 retest 18 (P1c): events the owner's words name. */
  eventIds?: readonly string[];
  /**
   * #4599 hotfix: the "for … tickets" words end in a buying verb,
   * preposition or possessive ("when purchasing tickets"), so they may mean
   * tickets in general. resolveAriStatedScope decides against the brand's
   * real ticket types.
   */
  generic?: boolean;
}

/**
 * #4599 retest 18 (P1c): a targeted ticket type belongs to the event the
 * code is for: the proposal's own event, else the event the owner named,
 * else the one event that has the named type. A same-named type on another
 * event of the brand never passes; several candidate events fail closed.
 */
function ticketTargetsOnCodeEvent(
  targetIds: readonly string[],
  stated: AriStatedScope,
  codeEventIds?: readonly string[],
): boolean {
  const tierEvents = stated.tierEventIds;
  if (!tierEvents) return true;
  const candidates = new Set(
    (stated.targetIds ?? []).map((id) => tierEvents[id]).filter(Boolean),
  );
  const allowed = codeEventIds && codeEventIds.length > 0
    ? new Set(codeEventIds)
    : stated.eventIds && stated.eventIds.length > 0
    ? new Set(stated.eventIds)
    : candidates.size === 1
    ? candidates
    : null;
  if (!allowed) return false;
  return targetIds.every((id) => {
    const event = tierEvents[id];
    return typeof event === "string" && allowed.has(event);
  });
}

export interface AriScopeIssue {
  code: "SCOPE_BROADER_THAN_STATED";
  message: string;
}

export interface AriScopeHistoryLine {
  role: "user" | "assistant" | string;
  text: string;
  /** The proposal or receipt tool this row carries (tool_calls / tool_results). */
  toolName?: string | null;
}

/** #4599 retest 19: one stored agent_messages row as a scope-history line. */
export function ariScopeHistoryLine(row: {
  role?: unknown;
  content?: unknown;
  tool_calls?: unknown;
  tool_results?: unknown;
}): AriScopeHistoryLine {
  const text = (row.content as { text?: unknown } | null)?.text;
  const call = row.tool_calls as { tool_name?: unknown } | null | undefined;
  const result = row.tool_results as
    | { tool_name?: unknown }
    | null
    | undefined;
  const toolName = typeof call?.tool_name === "string"
    ? call.tool_name
    : typeof result?.tool_name === "string"
    ? result.tool_name
    : null;
  return {
    role: typeof row.role === "string" ? row.role : "",
    text: typeof text === "string" ? text : "",
    toolName,
  };
}

export interface AriRequirementReconciliation extends AriIntentRequirement {
  status: "satisfied" | "needs_review";
  matched_fields: string[];
}

export interface AriStructuredReconciliationV1 {
  v: 1;
  status: "complete" | "partial" | "not_checked";
  covered: Array<{ text: string }>;
  not_covered: Array<{
    text: string;
    reason: "not_supported" | "needs_value" | "not_saved" | "not_checked";
    where?: string;
  }>;
}

/** #4637 F.6 wire shape. It never upgrades an uncertain match into coverage. */
export function ariStructuredReconciliation(
  requirements: readonly AriRequirementReconciliation[],
  options: { phase?: "proposal" | "receipt" } = {},
): AriStructuredReconciliationV1 {
  const phase = options.phase ?? "proposal";
  const covered = requirements.filter((item) => item.status === "satisfied")
    .map((item) => ({ text: item.text.slice(0, 120) }));
  const not_covered = requirements.filter((item) =>
    item.status === "needs_review"
  ).map((item) => ({
    text: item.text.slice(0, 120),
    reason:
      (phase === "receipt"
        ? "not_saved"
        : item.kind === "scope" || item.kind === "limit"
        ? "needs_value"
        : "not_checked") as "not_saved" | "needs_value" | "not_checked",
  }));
  return {
    v: 1,
    status: not_covered.length === 0
      ? "complete"
      : phase === "receipt" || covered.length > 0
      ? "partial"
      : "not_checked",
    covered,
    not_covered,
  };
}

/** Canonical scope is evidence only when the proposal targets exactly it. */
export function ariProposalMatchesStatedScope(
  args: Record<string, unknown>,
  stated: AriStatedScope | null,
  codeEventIds?: readonly string[],
): boolean {
  const canonical = new Set(
    (stated?.targetIds ?? []).filter((id) => typeof id === "string" && id),
  );
  if (!stated || canonical.size === 0) return false;
  const allowed = stated.kind === "ticket_type"
    ? new Set(["ticket_type_id", "tier_id", "target_id"])
    : new Set([
      "event_id",
      "experience_id",
      "trip_id",
      "venue_id",
      "listing_id",
      "target_id",
    ]);
  const proposal = new Set<string>();
  let hasDirectListingId = false;
  for (const item of requirementScalars(args)) {
    const key = item.path.split(".").at(-1)?.replace(/\[\d+\]$/, "") ?? "";
    if (!allowed.has(key) || !item.value) continue;
    proposal.add(item.value);
    if (key !== "target_id") hasDirectListingId = true;
  }
  if (proposal.size === 0) return false;
  if (stated.kind === "event") {
    const primary = stated.primaryTargetId ?? stated.targetIds?.[0] ?? null;
    if (!primary) return false;
    if (hasDirectListingId || proposal.has(primary)) {
      return proposal.size === 1 && proposal.has(primary);
    }
    const tierIds = new Set([...canonical].filter((id) => id !== primary));
    return tierIds.size > 0 && proposal.size === tierIds.size &&
      [...proposal].every((id) => tierIds.has(id));
  }
  // #4599 B4: a named ticket type can exist once per event; targeting it on
  // the event the code is for is the stated scope.
  if (stated.kind === "ticket_type") {
    return [...proposal].every((id) => canonical.has(id)) &&
      ticketTargetsOnCodeEvent([...proposal], stated, codeEventIds);
  }
  return proposal.size === canonical.size &&
    [...proposal].every((id) => canonical.has(id));
}

export function blockingAriRequirement(
  toolName: string,
  reconciliation: readonly AriRequirementReconciliation[],
): AriRequirementReconciliation | null {
  if (
    ![
      "create_discount",
      "update_discount",
      "create_referral_offer",
      "update_referral_offer",
    ].includes(toolName)
  ) return null;
  return reconciliation.find((item) =>
    item.status === "needs_review" &&
    (item.kind === "scope" || item.kind === "limit")
  ) ?? null;
}

export function ariRequirementClarification(
  requirement: AriRequirementReconciliation,
): string {
  return requirement.kind === "scope"
    ? `I can't safely map “${requirement.text}” to an exact event, listing, or ticket type yet. Which exact one should this apply to?`
    : `I can't safely map the limit “${requirement.text}” to this offer yet. What exact limit should I use?`;
}

export function ariProposalLeadWithRequirements(
  lead: string,
  reconciliation: readonly AriRequirementReconciliation[],
): string {
  const uncovered = reconciliation.filter((item) =>
    item.status === "needs_review"
  ).map((item) => item.text);
  return uncovered.length > 0
    ? `${lead} Needs review: ${uncovered.join("; ")}.`
    : lead;
}

function requirementScalars(
  value: unknown,
  path = "",
): Array<{ path: string; value: string }> {
  if (value === null || value === undefined) return [];
  if (["string", "number", "boolean"].includes(typeof value)) {
    return [{ path, value: String(value) }];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      requirementScalars(item, `${path}[${index}]`)
    );
  }
  if (typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([key, item]) =>
      key === "__proposal_context"
        ? []
        : requirementScalars(item, path ? `${path}.${key}` : key),
  );
}

function requirementTokens(text: string): string[] {
  const stop = new Set([
    "a",
    "an",
    "and",
    "at",
    "be",
    "for",
    "in",
    "is",
    "it",
    "of",
    "on",
    "only",
    "or",
    "the",
    "this",
    "to",
    "with",
  ]);
  return [
    ...new Set(
      text.toLocaleLowerCase().match(/[a-z0-9][a-z0-9_-]*/g)?.filter((token) =>
        token.length > 1 && !stop.has(token)
      ) ?? [],
    ),
  ];
}

function clockMinutes(value: string): number | null {
  const match = value.trim().toLocaleLowerCase().match(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/,
  );
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (minute > 59 || hour > (match[3] ? 12 : 23)) return null;
  if (match[3]) {
    hour %= 12;
    if (match[3] === "pm") hour += 12;
  }
  return hour * 60 + minute;
}

function directValueMatchesRequirement(
  value: string,
  requirementText: string,
): boolean {
  const normalizedValue = value.trim().toLocaleLowerCase();
  const normalizedText = requirementText.toLocaleLowerCase();
  if (!normalizedValue) return false;
  if (normalizedValue === "true") {
    return /\b(?:true|yes|on|enabled|allow(?:ed)?|required)\b/i.test(
      normalizedText,
    );
  }
  if (normalizedValue === "false") {
    return /\b(?:false|no|off|disabled|not allowed|not required)\b/i.test(
      normalizedText,
    );
  }
  if (/^-?\d+(?:\.\d+)?$/.test(normalizedValue)) {
    return new RegExp(
      `(^|[^0-9.])${normalizedValue.replace(".", "\\.")}([^0-9.]|$)`,
    ).test(normalizedText);
  }
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(normalizedValue)) {
    const expected = clockMinutes(normalizedValue);
    const stated = clockMinutes(normalizedText);
    return expected !== null && stated === expected;
  }
  return normalizedText.includes(normalizedValue);
}

/**
 * Map the owner's explicit conditions to the exact proposal arguments. A
 * condition is never called satisfied merely because a tool was selected;
 * it needs a named field/value match (including percent basis-point mapping).
 */
export function reconcileAriRequirements(
  requirements: readonly AriIntentRequirement[],
  toolName: string,
  args: Record<string, unknown>,
  evidence: { satisfiedKeys?: readonly string[] } = {},
): AriRequirementReconciliation[] {
  const scalars = requirementScalars(args);
  const satisfiedKeys = new Set(evidence.satisfiedKeys ?? []);
  const haystack = scalars.map((item) => item.value.toLocaleLowerCase()).join(
    " ",
  );
  return requirements.slice(0, 8).map((requirement) => {
    const direct = scalars.filter((item) =>
      (item.path === requirement.key ||
        item.path.endsWith(`.${requirement.key}`)) &&
      directValueMatchesRequirement(item.value, requirement.text)
    );
    const percent = requirement.text.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/);
    const percentMatches = percent
      ? scalars.filter((item) => {
        const key = item.path.split(".").at(-1);
        const numeric = Number(item.value);
        if (!Number.isFinite(numeric)) return false;
        return key === "value_bps"
          ? Number(percent[1]) === numeric / 100
          : key === "percent_off"
          ? Number(percent[1]) === numeric
          : false;
      })
      : [];
    const discountTool = ["create_discount", "update_discount"].includes(
      toolName,
    );
    const codeMatches = discountTool && requirement.kind === "value" &&
        /\b(?:code|promo|coupon|voucher)\b/i.test(requirement.text)
      ? scalars.filter((item) =>
        item.path.split(".").at(-1) === "code" &&
        directValueMatchesRequirement(item.value, requirement.text)
      )
      : [];
    const limitNumber = requirement.kind === "limit"
      ? requirement.text.match(/\b(\d+)\b/)?.[1]
      : undefined;
    const perBuyer =
      /\b(?:per|each)\s+(?:buyer|customer|person)|\bper\s+user\b/i.test(
        requirement.text,
      );
    const ticketCount = /\btickets?\b/i.test(requirement.text);
    const totalUses =
      /\b(?:uses?|times|checkouts?|people\s+can\s+use|persons?\s+can\s+use)\b/i
        .test(requirement.text);
    const limitField = !discountTool || !limitNumber
      ? null
      : perBuyer && ticketCount
      ? null
      : perBuyer
      ? "max_uses_per_buyer"
      : ticketCount
      ? "ends_after_count"
      : totalUses
      ? "max_total_uses"
      : null;
    const limitMatches = limitField
      ? scalars.filter((item) =>
        item.path.split(".").at(-1) === limitField &&
        Number(item.value) === Number(limitNumber)
      )
      : [];
    const tokens = requirementTokens(requirement.text);
    const tokenMatch = tokens.length > 0 &&
      tokens.every((token) => haystack.includes(token));
    const deliverableMatch = requirement.kind === "deliverable" &&
      requirementTokens(requirement.text).some((token) =>
        toolName.toLocaleLowerCase().includes(token)
      );
    const matched = [
      ...direct.map((item) => item.path),
      ...(satisfiedKeys.has(requirement.key) ? ["server_evidence"] : []),
      ...percentMatches.map((item) => item.path),
      ...codeMatches.map((item) => item.path),
      ...limitMatches.map((item) => item.path),
      ...(tokenMatch ? ["values"] : []),
      ...(deliverableMatch ? ["tool_name"] : []),
    ];
    return {
      ...requirement,
      status: matched.length > 0 ? "satisfied" : "needs_review",
      matched_fields: [...new Set(matched)],
    };
  });
}

/** Read only the bounded owner requirements from server-owned proposal data. */
export function ariRequirementsFromProposalArgs(
  args: Record<string, unknown>,
): AriIntentRequirement[] {
  const context = args.__proposal_context;
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    return [];
  }
  const rows = (context as Record<string, unknown>).ari_requirements;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 8).flatMap((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const item = row as Record<string, unknown>;
    if (
      typeof item.key !== "string" ||
      !/^[a-z][a-z0-9_]{0,39}$/i.test(item.key) ||
      typeof item.text !== "string" || !item.text.trim() ||
      typeof item.kind !== "string" ||
      !(ARI_REQUIREMENT_KINDS as readonly string[]).includes(item.kind)
    ) return [];
    return [{
      key: item.key.toLowerCase(),
      text: item.text.replace(/\s+/g, " ").trim().slice(0, 120),
      kind: item.kind as AriIntentRequirement["kind"],
    }];
  });
}

/**
 * #4599 retest 20: a size guard only, never a scope cutoff. The scope window
 * runs from the last discount or referral card to now; this caps how many
 * owner turns are joined (the history readers load at most 128 rows, the
 * agent-chat history loader's own cap). Older words can only narrow a code
 * or make Ari ask, so carrying them is safe.
 */
export const ARI_SCOPE_MAX_OWNER_TURNS = 30;

/** A proposal or receipt for one of these ends the scope window. */
const SCOPE_BOUNDARY_TOOLS: ReadonlySet<string> = new Set([
  "create_discount",
  "update_discount",
  "pause_discount",
  "resume_discount",
  "end_discount",
  "create_referral_offer",
  "update_referral_offer",
  "propose_batch",
]);

/**
 * The owner words a money proposal's scope is judged by: every owner message
 * since the last discount or referral proposal in this conversation
 * (committed, cancelled or pending: its card is the boundary), oldest
 * first, ending with this turn (ARI_SCOPE_MAX_OWNER_TURNS is only a size
 * guard). Ari's own follow-up ("Which event?") never drops a ticket type the
 * host named a turn earlier. A turn that states its own ticket-type scope or
 * exclusion stands alone (the host changed their mind).
 */
export function ariScopeTextForTurn(
  history: readonly AriScopeHistoryLine[],
  currentText: string,
  window: number = ARI_SCOPE_MAX_OWNER_TURNS,
): string {
  const own = deterministicStatedScope(currentText);
  if (
    own &&
    ((own.kind === "ticket_type" && !own.generic) || own.mode === "exclude")
  ) {
    return currentText;
  }
  const prior = [...history];
  const last = prior.at(-1);
  if (last?.role === "user" && last.text.trim() === currentText.trim()) {
    prior.pop();
  }
  const owners: string[] = [];
  for (let i = prior.length - 1; i >= 0; i -= 1) {
    if (owners.length >= Math.max(0, window - 1)) break;
    const line = prior[i];
    if (line.toolName && SCOPE_BOUNDARY_TOOLS.has(line.toolName)) break;
    if (line.role === "user" && line.text.trim()) owners.unshift(line.text);
  }
  return [...owners, currentText].join("\n");
}

function normalizedName(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

/**
 * A ticket count is a limit, not the name of a ticket type. Keep real names
 * such as "Regular", "Early Bird" and "VIP10", but discard captures made
 * only from discount/count words ("100% off, 5 free", "first 20", "30").
 */
function ticketScopeName(value: string | undefined): string | undefined {
  const name = value?.trim().replace(/^(?:all|every|only|just)\s+/i, "");
  if (!name) return undefined;
  const noise = new Set([
    "all",
    "each",
    "every",
    "first",
    "free",
    "just",
    "last",
    "limit",
    "limited",
    "max",
    "maximum",
    "min",
    "minimum",
    "off",
    "only",
    "per",
    "person",
    "people",
    "the",
    "to",
    "up",
  ]);
  const meaningful = name.toLocaleLowerCase().match(/[a-z0-9]+/g)?.some(
    (token) => !/^\d+$/.test(token) && !noise.has(token),
  );
  return meaningful ? name : undefined;
}

const EVENT_TITLE_COMMON = new Set([
  "the",
  "and",
  "event",
  "events",
  "night",
  "party",
  "weekend",
  "show",
  "live",
  "edition",
  "special",
  "ticket",
  "tickets",
  "regular",
  "vip",
]);

/** #4599 retest 18 (P1c): events whose title (or a distinctive title word) the words name. */
function eventsNamedIn(
  text: string,
  events: ReadonlyArray<{ id: string; title: string }>,
): string[] {
  const words = ` ${
    normalizedName(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  } `;
  return events.filter((event) => {
    const title = normalizedName(event.title).replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
    if (!title) return false;
    if (words.includes(` ${title} `)) return true;
    return title.split(" ").some((token) =>
      token.length >= 4 && !EVENT_TITLE_COMMON.has(token) &&
      words.includes(` ${token} `) &&
      events.filter((other) =>
          ` ${normalizedName(other.title)} `.includes(` ${token} `)
        ).length === 1
    );
  }).map((event) => event.id);
}

/** Resolve a named owner scope against canonical rows; ambiguity fails closed. */
export async function resolveAriStatedScope(
  client: SupabaseClient,
  brandId: string | null,
  text: string,
  structured?: {
    kind: AriStatedScopeKind;
    name: string;
  } | null,
): Promise<AriStatedScope | null> {
  const stated = deterministicStatedScope(text) ?? (structured?.name.trim()
    ? {
      kind: structured.kind,
      name: structured.name.trim(),
      mode: "include" as const,
    }
    : null);
  if (!stated?.name) return stated;
  if (!brandId) return { ...stated, targetIds: [] };
  const { data: eventRows, error: eventError } = await client.from("events")
    .select("id,title")
    .eq("brand_id", brandId)
    .is("deleted_at", null)
    .limit(200);
  if (eventError) return { ...stated, targetIds: [] };
  const events = (eventRows ?? []).flatMap((row) =>
    typeof row.id === "string" && typeof row.title === "string"
      ? [{ id: row.id, title: row.title }]
      : []
  );
  const name = normalizedName(stated.name);
  if (stated.kind === "event") {
    const matches = events.filter((event) =>
      normalizedName(event.title) === name
    );
    if (matches.length !== 1) return { ...stated, targetIds: [] };
    const { data: tiers, error: tierError } = await client.from("ticket_types")
      .select("id")
      .eq("event_id", matches[0].id)
      .is("deleted_at", null)
      .limit(200);
    if (tierError) return { ...stated, targetIds: [] };
    return {
      ...stated,
      primaryTargetId: matches[0].id,
      targetIds: [
        matches[0].id,
        ...(tiers ?? []).flatMap((row) =>
          typeof row.id === "string" ? [row.id] : []
        ),
      ],
    };
  }
  if (stated.kind === "ticket_type") {
    const eventIds = events.map((event) => event.id);
    if (eventIds.length === 0) {
      return stated.generic ? null : { ...stated, targetIds: [] };
    }
    const { data: tiers, error: tierError } = await client.from("ticket_types")
      .select("id,name,event_id")
      .in("event_id", eventIds)
      .is("deleted_at", null)
      .limit(500);
    if (tierError) return { ...stated, targetIds: [] };
    const rows = (tiers ?? []).flatMap((row) =>
      typeof row.id === "string" && typeof row.name === "string" &&
        typeof row.event_id === "string" && normalizedName(row.name)
        ? [{
          id: row.id,
          name: normalizedName(row.name),
          event_id: row.event_id,
        }]
        : []
    );
    // #4599 B4: the stated words may carry more than the tier name ("work
    // for the regular"); a brand with several events has one "Regular" per
    // event, so each match keeps its event (retest 18 P1c).
    // #4599 hotfix: generic ticket words ("…when purchasing tickets") are
    // tickets in general unless a real ticket-type name of the brand is in
    // the owner's words ("for VIP guests buying tickets").
    const exact = stated.generic ? [] : rows.filter((row) => row.name === name);
    const words = ` ${
      normalizedName(stated.generic ? text : name).replace(
        /[^\p{L}\p{N}]+/gu,
        " ",
      ).trim()
    } `;
    const contained = rows.filter((row) =>
      words.includes(` ${row.name.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `)
    );
    if (stated.generic && contained.length === 0) return null;
    const longest = Math.max(0, ...contained.map((row) => row.name.length));
    const namedEvents = eventsNamedIn(text, events);
    const matches = (exact.length > 0
      ? exact
      : stated.generic
      ? contained
      : contained.filter((row) =>
        row.name.length === longest
      )).filter((
        row,
      ) => namedEvents.length === 0 || namedEvents.includes(row.event_id));
    const tierEventIds: Record<string, string> = {};
    for (const row of matches) tierEventIds[row.id] = row.event_id;
    return {
      ...stated,
      targetIds: matches.map((row) => row.id),
      tierEventIds,
      eventIds: namedEvents,
    };
  }
  return stated;
}

export function deterministicStatedScope(text: string): AriStatedScope | null {
  const restrictive = /\b(?:only|just|except|limited to)\b/i;
  const sentences = String(text ?? "").split(/(?<=[.!?])\s+/);
  const sentence = sentences.find((part) =>
    restrictive.test(part) &&
    /\b(?:tickets?|tiers?|events?|experiences?|trips?|venues?)\b/i.test(part)
  );
  if (!sentence) {
    const direct = sentences.find((part) =>
      /\b(?:tickets?|tiers?|events?|experiences?|trips?|venues?)\b/i.test(
        part,
      )
    );
    if (!direct) return null;
    const directName = (
      noun: "ticket" | "event",
    ): string | undefined => {
      const nouns = noun === "ticket"
        ? "tickets?|tiers?"
        : "events?|experiences?|trips?|venues?";
      // Prefer the nearest explicit preposition. This keeps imperative prose
      // ("Create an offer for Friday Dinner event") out of the entity name.
      const preposition = direct.match(
        new RegExp(
          `\\b(?:for|to|on)\\s+(?:the\\s+)?(.{1,60}?)\\s+(?:${nouns})\\b`,
          "i",
        ),
      )?.[1];
      const imperative = direct.match(
        new RegExp(
          `^\\s*(?:please\\s+)?(?:give|discount|apply(?:\\s+[^.!?]{0,30}?\\s+to)?)\\s+(?:the\\s+)?(.{1,60}?)\\s+(?:${nouns})\\b`,
          "i",
        ),
      )?.[1];
      const name = noun === "ticket"
        ? ticketScopeName(preposition ?? imperative)
        : (preposition ?? imperative)?.trim().replace(
          /^(?:all|every|only|just)\s+/i,
          "",
        );
      return name &&
          !/^(?:a|an|the|this|that|my|our|all|every)$/i.test(name)
        ? name
        : undefined;
    };
    if (/\b(?:tickets?|tiers?)\b/i.test(direct)) {
      const name = directName("ticket");
      if (!name) return null;
      return isGenericTicketLead(name.split(/\s+/).at(-1))
        ? { kind: "ticket_type", name, mode: "include", generic: true }
        : { kind: "ticket_type", name, mode: "include" };
    }
    const name = directName("event");
    return name ? { kind: "event", name, mode: "include" } : null;
  }
  const mode = /\bexcept\b/i.test(sentence) ? "exclude" : "include";
  if (!/\b(?:tickets?|tiers?)\b/i.test(sentence)) {
    const genericKind = sentence.match(
      /(?:only|just|except|limited to)(?:\s+for)?\s+(?:the\s+)?(events?|experiences?|trips?|venues?)\s*[.!?]*$/i,
    )?.[1]?.toLocaleLowerCase().replace(/s$/, "");
    if (genericKind) {
      return { kind: "listing_kind", name: genericKind, mode };
    }
    const eventName = sentence.match(
      /(?:only|just|except|limited to)(?:\s+for)?\s+(?:the\s+)?(.{1,60}?)\s+(?:events?|experiences?|trips?|venues?)\b/i,
    )?.[1]?.trim();
    return {
      kind: "event",
      ...(eventName ? { name: eventName } : {}),
      mode,
    };
  }
  const named = ticketScopeName(
    sentence.match(
      /(?:only|just|except|limited to)(?:\s+for)?\s+(?:the\s+)?(.{1,60}?)\s+(?:tickets?|tiers?)\b/i,
    )?.[1],
  );
  if (
    !named &&
    /\b(?:only|just|limited to)\s+(?:(?:the\s+)?first\s+|up\s+to\s+|(?:a\s+)?max(?:imum)?\s+(?:of\s+)?)?\d+\s+(?:free\s+)?tickets?\b/i
      .test(sentence)
  ) return null;
  return {
    kind: "ticket_type",
    ...(named ? { name: named } : {}),
    mode,
  };
}

function discountHonoursScope(
  args: Record<string, unknown>,
  stated: AriStatedScope,
  codeEventIds?: readonly string[],
): boolean {
  const targets = Array.isArray(args.targets)
    ? args.targets.filter((target): target is Record<string, unknown> =>
      target !== null && typeof target === "object" && !Array.isArray(target)
    )
    : [];
  if (stated.kind === "brand") return true;
  const namedIds = stated.name && stated.kind !== "listing_kind"
    ? new Set((stated.targetIds ?? []).filter((id) => id.length > 0))
    : null;
  // A model-selected UUID cannot prove it belongs to the entity the owner
  // named. Callers must pass ids from a canonical read or fail closed.
  if (namedIds && namedIds.size === 0) return false;
  if (stated.kind === "ticket_type") {
    return targets.length > 0 &&
      targets.every((target) =>
        target.target_kind === "ticket_type" &&
        typeof target.target_id === "string" &&
        (!namedIds || namedIds.has(target.target_id))
      ) &&
      (!namedIds ||
        ticketTargetsOnCodeEvent(
          targets.map((target) => String(target.target_id)),
          stated,
          codeEventIds,
        ));
  }
  if (stated.kind === "event") {
    if (!namedIds) {
      return targets.length > 0 &&
        targets.every((target) =>
          (target.target_kind === "event" ||
            target.target_kind === "ticket_type") &&
          typeof target.target_id === "string"
        );
    }
    const primary = stated.primaryTargetId ?? stated.targetIds?.[0] ?? null;
    if (!primary) return false;
    const eventTargets = targets.filter((target) =>
      target.target_kind === "event" && typeof target.target_id === "string"
    );
    if (eventTargets.length > 0) {
      return targets.length === 1 && eventTargets[0].target_id === primary;
    }
    const tierIds = new Set([...namedIds].filter((id) => id !== primary));
    const proposedTierIds = new Set(
      targets.flatMap((target) =>
        target.target_kind === "ticket_type" &&
          typeof target.target_id === "string"
          ? [target.target_id]
          : []
      ),
    );
    return tierIds.size > 0 && targets.length === proposedTierIds.size &&
      proposedTierIds.size === tierIds.size &&
      [...proposedTierIds].every((id) => tierIds.has(id));
  }
  return targets.length > 0 &&
    targets.every((target) =>
      target.target_kind === "listing_kind" &&
      target.listing_kind === stated.name
    );
}

function referralHonoursScope(
  args: Record<string, unknown>,
  stated: AriStatedScope,
): boolean {
  if (stated.kind === "brand") return true;
  const listings = Array.isArray(args.listings)
    ? args.listings.filter((listing): listing is Record<string, unknown> =>
      listing !== null && typeof listing === "object" &&
      !Array.isArray(listing)
    )
    : [];
  if (
    stated.kind === "ticket_type" || args.scope_kind !== "listings" ||
    listings.length === 0
  ) {
    return false;
  }
  const namedIds = stated.name && stated.kind !== "listing_kind"
    ? new Set((stated.targetIds ?? []).filter((id) => id.length > 0))
    : null;
  if (namedIds && namedIds.size === 0) return false;
  if (stated.kind === "event") {
    return listings.every((listing) =>
      listing.listing_kind === "event" &&
      typeof listing.listing_id === "string" &&
      (!namedIds || namedIds.has(listing.listing_id))
    );
  }
  const kind = stated.name?.trim().toLowerCase().replace(/s$/, "");
  return Boolean(kind) &&
    listings.every((listing) => listing.listing_kind === kind);
}

export function proposalScopeIssue(input: {
  toolName: string;
  args: Record<string, unknown>;
  hostText?: string;
  statedScope?: AriStatedScope | null;
  scopeReadFailed?: boolean;
  /** #4599 retest 18 (P1c): the events the proposal was for, before narrowing. */
  codeEventIds?: readonly string[];
}): AriScopeIssue | null {
  if (
    ![
      "create_discount",
      "update_discount",
      "create_referral_offer",
      "update_referral_offer",
    ].includes(input.toolName)
  ) {
    return null;
  }
  if (input.scopeReadFailed) {
    return {
      code: "SCOPE_BROADER_THAN_STATED",
      message:
        "I couldn't safely verify the scope from the prior turn. Ask which event, listing, or ticket type should receive the change.",
    };
  }
  // #4599 hotfix: a resolved null (generic ticket words, no ticket type of
  // the brand named) is no stated scope; only an unresolved call re-reads.
  const stated = input.statedScope !== undefined
    ? input.statedScope
    : deterministicStatedScope(input.hostText ?? "");
  if (!stated) return null;
  const safe = stated.mode === "exclude"
    ? false
    : ["create_discount", "update_discount"].includes(input.toolName)
    ? discountHonoursScope(input.args, stated, input.codeEventIds)
    : referralHonoursScope(input.args, stated);
  return safe ? null : {
    code: "SCOPE_BROADER_THAN_STATED",
    message: stated.mode === "exclude"
      ? "The owner excluded part of this scope. Ask which ticket types should receive the change before proposing it."
      : stated.kind === "ticket_type"
      ? "The owner limited this to a ticket type. Target only that ticket type, or ask which ticket type before proposing the change."
      : "The proposed scope is broader than the owner stated. Narrow it to the stated event or listing before proposing the change.",
  };
}
