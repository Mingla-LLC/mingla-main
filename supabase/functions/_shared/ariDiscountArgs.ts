// #4304 — Ari discount proposals are shaped to the SQL contract before a card.
//
// Production 2026-11-06 17:19 UTC: Ari proposed WYTHE20 with a target carrying
// BOTH `target_id` and `listing_kind` ({target_kind:"event", listing_kind:
// "event", target_id}). `brand_discount_targets.bdt_shape` allows exactly one
// of the two, so the INSERT inside issue_3872_upsert_discount violated the
// check, the edge writer answered 500 and the Host saw "EDGE_FAILED".
//
// This canonicaliser runs where every Ari proposal is canonicalised
// (agent-chat before the card, agent-confirm-action before execution, and the
// executor itself), so the stored proposal, the edited proposal and the write
// all carry the one shape SQL accepts:
//   - a specific listing:   target_kind + target_id, never listing_kind
//   - a whole listing kind: target_kind "listing_kind" + listing_kind, never
//                           target_id
//   - percent:              value_bps only
//   - amount / set_price:   value_minor only
//   - code:                 uppercased, spaces/dashes removed, 4-16 letters or
//                           numbers (bd_code_shape) — refused in plain words
//                           BEFORE any card when it cannot fit.
// It is idempotent: canonical args come back unchanged.

import { ToolError } from "./agentToolHelpers.ts";

/** Said to the Host as plain words before any card (OWNER_SPOKEN). */
export const DISCOUNT_PROPOSAL_REFUSED_CODE = "DISCOUNT_PROPOSAL_INVALID";

export const DISCOUNT_CODE_PATTERN = /^[A-Z0-9]{4,16}$/;

const LISTING_KINDS = new Set([
  "event",
  "experience",
  "trip",
  "venue_order",
  "reservation_deposit",
]);

/**
 * The kinds as hosts (and Flash) say them. #3355 rework 3b: Flash also writes
 * "event_ticket", "event_tickets" and "ticketed_events" for the event kind.
 */
const LISTING_KIND_WORDS: Readonly<Record<string, string>> = Object.freeze({
  events: "event",
  event_ticket: "event",
  event_tickets: "event",
  ticketed_event: "event",
  ticketed_events: "event",
  ticket: "event",
  tickets: "event",
  experiences: "experience",
  trips: "trip",
  tour: "trip",
  tours: "trip",
});

/**
 * #3355 rework 3b: words that name no kind at all ("all", "everything"). A
 * target written with one of these, or with no kind and no listing, is
 * UNSPECIFIED: agent-chat resolves it from the host's words and the brand's
 * listings (resolveDiscountTargetDefault) before the canonicaliser runs.
 * Any other unknown kind is still refused (#4304).
 */
const UNSPECIFIED_KIND_WORDS: ReadonlySet<string> = new Set([
  "all",
  "any",
  "every",
  "everything",
  "all_listings",
  "all_kinds",
  "brand",
  "brand_wide",
  "listing",
  "listings",
  "listing_kind",
]);

/** A listing kind word, canonical: the kind, "unspecified", or null (invalid). */
export function readListingKindWord(raw: unknown): string | null {
  if (raw === undefined || raw === null) return "unspecified";
  if (typeof raw !== "string") return null;
  const word = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (word === "") return "unspecified";
  if (LISTING_KINDS.has(word)) return word;
  if (LISTING_KIND_WORDS[word]) return LISTING_KIND_WORDS[word];
  if (UNSPECIFIED_KIND_WORDS.has(word)) return "unspecified";
  return null;
}

/** Target kinds that name one listing (they need a target_id). */
const SPECIFIC_TARGET_KINDS: ReadonlySet<string> = new Set([
  "event",
  "ticket_type",
  "venue_menu",
  "menu_item",
  "venue_deposit",
]);

/**
 * How one raw target reads before canonicalising: "ok" (valid as is or by a
 * synonym), "unspecified" (no kind named), or "invalid" (a kind word Ari does
 * not know — still refused).
 */
function targetReading(raw: unknown): "ok" | "unspecified" | "invalid" {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return "unspecified";
  }
  const target = raw as Record<string, unknown>;
  if (target.target_kind === "listing_kind") {
    const kind = readListingKindWord(target.listing_kind);
    return kind === null
      ? "invalid"
      : kind === "unspecified"
      ? "unspecified"
      : "ok";
  }
  if (hasListingId(target.target_id)) return "ok";
  if (hasValue(target.listing_kind)) {
    const kind = readListingKindWord(target.listing_kind);
    if (kind === null) return "invalid";
    if (kind !== "unspecified") return "ok";
  }
  // A specific kind with no listing named ("event" with no id) names no
  // listing: #4304 refuses it on its own; agent-chat binds it from the host's
  // words and the brand's listings. A target kind Ari does not know stays
  // invalid.
  if (typeof target.target_kind === "string") {
    const word = target.target_kind.trim().toLowerCase();
    if (SPECIFIC_TARGET_KINDS.has(word)) return "unspecified";
    if (readListingKindWord(word) === null) return "invalid";
  }
  return "unspecified";
}

/**
 * #3355 rework 3b: true when a create_discount proposal names no listing kind
 * for one of its targets (or a listing-scoped code has no targets at all),
 * so the server must resolve the kind before any card.
 */
export function discountTargetsNeedDefault(
  args: Record<string, unknown>,
): boolean {
  if (args.kind === "sale_price" || args.value_type === "set_price") {
    return false;
  }
  const targets = Array.isArray(args.targets) ? args.targets : null;
  if (!targets || targets.length === 0) {
    return args.scope_kind === "listing_kinds" ||
      args.scope_kind === "listings";
  }
  return targets.some((raw) => targetReading(raw) === "unspecified");
}

/**
 * #3355 rework 4 (R4-3): the kinds a host names in their own words. Venue
 * kinds come ONLY from explicit phrases ("venue orders", "menu orders",
 * "food and drink orders", "table deposits"); bare "orders" ("10% off all
 * orders over ₦10,000", "the first 20 orders") and bare "deposit" ("no
 * deposit needed") never pick a kind. A phrase after "no", "not",
 * "without", "except" or "excluding" never selects.
 */
const HOST_KIND_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ["event", /\b(?:events?|concerts?)\b/gi],
  ["experience", /\bexperiences?\b/gi],
  ["trip", /\btrips?\b/gi],
  [
    "venue_order",
    /\b(?:venue|menu|food|drinks?|bar|food\s+and\s+drinks?|food\s*(?:&|\/)\s*drinks?)\s+orders?\b/gi,
  ],
  [
    "reservation_deposit",
    /\b(?:table|reservation|booking)\s+deposits?\b|\btable\s+(?:reservations?|bookings?)\b/gi,
  ],
];

/**
 * Words that name a kind only when the brand sells it: "tickets" (events,
 * or a brand with no listings yet) and "tour" (trips; "the whole tour" on an
 * events brand is an event tour).
 */
const WEAK_KIND_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ["event", /\btickets?\b/gi],
  ["trip", /\btours?\b/gi],
];

const NEGATED_BEFORE =
  /\b(?:no|not|without|except|excluding|exclude|never|but\s+not)\s+(?:\S+\s+){0,2}$/i;

function namedKinds(
  patterns: ReadonlyArray<[string, RegExp]>,
  text: string,
): string[] {
  const out: string[] = [];
  for (const [kind, pattern] of patterns) {
    for (const match of text.matchAll(pattern)) {
      const before = text.slice(
        Math.max(0, (match.index ?? 0) - 40),
        match.index,
      );
      if (NEGATED_BEFORE.test(before)) continue;
      if (!out.includes(kind)) out.push(kind);
      break;
    }
  }
  return out;
}

export function hostNamedListingKinds(text: string): string[] {
  return namedKinds(HOST_KIND_PATTERNS, text);
}

const VENUE_KINDS: ReadonlySet<string> = new Set([
  "venue_order",
  "reservation_deposit",
]);

const KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  event: "events",
  experience: "experiences",
  trip: "trips",
  venue_order: "venue orders",
  reservation_deposit: "table deposits",
});

export type DiscountTargetDefault =
  | { kind: "default"; listingKinds: string[]; reason: string }
  | { kind: "ask"; listingKinds: string[]; notSold?: string[] };

/**
 * #3355 rework 3b / rework 4: the listing kind for a discount whose target
 * the model left unspecified. In order:
 *   1. the kinds the host named in their own words, when the brand sells
 *      them (venue orders and table deposits are taken as named; "tickets"
 *      and "tour" count only for a brand that sells events / trips). A kind
 *      the host named that the brand does not sell, while it sells other
 *      kinds, asks one question;
 *   2. the brand's only kind;
 *   3. events, when the brand has no listings yet;
 *   4. otherwise (R4-11, the brand sells several kinds and the host named
 *      none) ONE question listing the brand's kinds. Ari never assumes
 *      events for a brand that also sells trips or experiences.
 */
export function resolveDiscountTargetDefault(
  brandKinds: readonly string[],
  hostText: string,
  /** R5-5: the code being bound; its own clause of the message decides. */
  code?: string | null,
): DiscountTargetDefault {
  const kinds = [
    ...new Set(brandKinds.filter((kind) => LISTING_KINDS.has(kind))),
  ];
  const namedIn = (text: string): string[] => [
    ...new Set([
      ...hostNamedListingKinds(text),
      ...namedKinds(WEAK_KIND_PATTERNS, text).filter((kind) =>
        kinds.includes(kind) || (kinds.length === 0 && kind === "event")
      ),
    ]),
  ];
  // R5-5: with several codes in the message and no code given, kinds named
  // for different codes are not merged: ask.
  const codes = codesNamedIn(hostText);
  if (!code && codes.length >= 2) {
    const per = codes.map((each) => namedIn(codeClause(hostText, each)).join());
    if (new Set(per.filter(Boolean)).size > 1) {
      return {
        kind: "ask",
        listingKinds: kinds.length > 0 ? kinds : ["event"],
      };
    }
  }
  const text = code ? codeClause(hostText, code) : hostText;
  const strong = hostNamedListingKinds(text);
  const weak = namedKinds(WEAK_KIND_PATTERNS, text).filter((kind) =>
    kinds.includes(kind) || (kinds.length === 0 && kind === "event")
  );
  const named = [...new Set([...strong, ...weak])];
  if (named.length > 0) {
    if (kinds.length === 0) {
      return { kind: "default", listingKinds: named, reason: "host_named" };
    }
    const notSold = named.filter((kind) =>
      !kinds.includes(kind) && !VENUE_KINDS.has(kind)
    );
    if (notSold.length === 0) {
      return { kind: "default", listingKinds: named, reason: "host_named" };
    }
    return { kind: "ask", listingKinds: kinds, notSold };
  }
  if (kinds.length === 1) {
    return { kind: "default", listingKinds: kinds, reason: "brand_only_kind" };
  }
  if (kinds.length === 0) {
    return {
      kind: "default",
      listingKinds: ["event"],
      reason: "brand_no_listings",
    };
  }
  return { kind: "ask", listingKinds: kinds };
}

/**
 * #3355 rework 5 (R5-5): the codes a host message names (upper-case words
 * with a digit, "FAVY10", "GIRLS20"), in order of first mention.
 */
const CODE_TOKEN =
  /(?<![\p{L}\p{N}])[A-Za-z][A-Za-z0-9]{3,15}(?![\p{L}\p{N}])/gu;
function codesNamedIn(text: string, also?: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(CODE_TOKEN)) {
    const upper = match[0].toUpperCase();
    const coded = /\d/.test(match[0]) && /^[A-Z0-9]+$/.test(match[0]);
    if ((coded || upper === also) && !out.includes(upper)) out.push(upper);
  }
  return out;
}

/**
 * #3355 rework 5 (R5-5): the part of the host's message that is about one
 * code. "FAVY10 10% off, and GIRLS20 20% off orders over ₦10,000": FAVY10's
 * clause is "FAVY10 10% off, and", so GIRLS20's minimum is not FAVY10's.
 * The words before the first code are shared ("For orders over ₦5,000 make
 * FAVY10 and GIRLS20"), a code listed straight into the next ("FAVY10 and
 * GIRLS20, both for orders over ₦5,000") shares that clause, and a clause
 * saying "both", "all", "each" or "every" is shared. With one code (or the
 * code not in the message) the whole message is its clause.
 */
export function codeClause(text: string, code: string | null): string {
  if (!code) return text;
  const target = normaliseAriDiscountCode(code);
  const hits = [...text.matchAll(CODE_TOKEN)].filter((match) => {
    const upper = match[0].toUpperCase();
    return upper === target ||
      (/\d/.test(match[0]) && /^[A-Z0-9]+$/.test(match[0]));
  });
  const codes = new Set(hits.map((match) => match[0].toUpperCase()));
  if (codes.size < 2 || !codes.has(target)) return text;
  const segments = hits.map((match, index) => ({
    code: match[0].toUpperCase(),
    text: text.slice(
      match.index ?? 0,
      hits[index + 1]?.index ?? text.length,
    ),
  }));
  const content = (segment: { code: string; text: string }) =>
    segment.text.slice(segment.code.length).replace(
      /[^\p{L}\p{N}₦$£€%]+/gu,
      " ",
    )
      .trim().toLowerCase();
  const parts = [text.slice(0, hits[0].index ?? 0)];
  segments.forEach((segment, index) => {
    if (segment.code === target) {
      parts.push(segment.text);
      // Listed straight into the next code: the next clause is shared.
      let next = index;
      while (
        /^(?:|and|plus|or|&)$/.test(content(segments[next])) &&
        segments[next + 1]
      ) {
        next++;
        parts.push(segments[next].text);
      }
    } else if (/\b(?:both|all|each|every|either)\b/i.test(segment.text)) {
      parts.push(segment.text);
    }
  });
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * #3355 rework 4 (R4-3) / rework 5 (R5-4): "10% off all orders over
 * ₦10,000", "minimum order ₦5,000", "when they spend over 10k" set the
 * minimum order (minor units), never the target kind. Only a currency amount
 * counts: a currency mark or code ("₦", "NGN", "$", "naira") or "k". A count
 * ("orders over 10 tickets", "bookings over 4 guests") is not money, and
 * spaced thousands ("₦10 000") are read whole.
 */
const MINIMUM_LEAD = String
  .raw`\b(?:(?:orders?|purchases?|baskets?|carts?|bookings?|spend(?:ing)?|spends?|buy(?:ing)?)\s+(?:of\s+|worth\s+|totalling\s+|totaling\s+)?(?:over|above|more\s+than|at\s+least|of\s+at\s+least|from)|minimum\s+(?:order|spend|purchase)(?:\s+(?:of|is|value))?|min\.?\s+(?:order|spend)(?:\s+of)?)`;
const MINIMUM_ORDER = new RegExp(
  String
    .raw`${MINIMUM_LEAD}\s*(₦|NGN|N(?=\d)|US\$|\$|USD|£|GBP|€|EUR|CA\$|CAD|GH₵|GHS|KSh|KES)?\s*(\d{1,3}(?:[, ]\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(k)?(?:\s*(naira|ngn|dollars?|usd|pounds?|gbp|euros?|eur|cedis?|ghs|shillings?|kes))?(?![\w%])(\s+(?:tickets?|guests?|people|persons?|seats?|items?|pax|tables?|spots?|places?|attendees?|bookings?|orders?|units?|heads?|passes?|nights?|rooms?))?`,
  "i",
);

const CURRENCY_OF: ReadonlyArray<[RegExp, string]> = [
  [/^(?:₦|ngn|n|naira)$/i, "NGN"],
  [/^(?:us\$|\$|usd|dollars?)$/i, "USD"],
  [/^(?:ca\$|cad)$/i, "CAD"],
  [/^(?:£|gbp|pounds?)$/i, "GBP"],
  [/^(?:€|eur|euros?)$/i, "EUR"],
  [/^(?:gh₵|ghs|cedis?)$/i, "GHS"],
  [/^(?:ksh|kes|shillings?)$/i, "KES"],
];

function currencyOf(mark: string | undefined): string | null {
  if (!mark) return null;
  return CURRENCY_OF.find(([pattern]) => pattern.test(mark.trim()))?.[1] ??
    null;
}

/** What the host stated as a minimum order. */
export type StatedMinimum =
  | { kind: "amount"; minor: number; currency: string | null }
  | { kind: "count"; count: number; noun: string }
  | { kind: "no_currency"; amount: number }
  | { kind: "currency_mismatch"; currency: string };

export function parseStatedMinimumOrder(
  text: string,
  brandCurrency?: string | null,
): StatedMinimum | null {
  const match = MINIMUM_ORDER.exec(text);
  if (!match) return null;
  const [, prefix, whole, cents, thousands, suffix, count] = match;
  const number = Number(whole.replace(/[, ]/g, "")) +
    (cents ? Number(`0.${cents}`) : 0);
  if (!Number.isFinite(number) || number <= 0) return null;
  if (count) {
    return { kind: "count", count: number, noun: count.trim().toLowerCase() };
  }
  const currency = currencyOf(prefix) ?? currencyOf(suffix);
  if (!currency && !thousands) return { kind: "no_currency", amount: number };
  const brand = brandCurrency ? brandCurrency.trim().toUpperCase() : null;
  if (currency && brand && currency !== brand) {
    return { kind: "currency_mismatch", currency };
  }
  const major = number * (thousands ? 1_000 : 1);
  return { kind: "amount", minor: Math.round(major * 100), currency };
}

function countNoun(noun: string): string {
  if (/^(?:people|pax|persons?)$/.test(noun)) return "people";
  return /s$/.test(noun) ? noun : `${noun}s`;
}

export function statedMinimumOrderMinor(
  text: string,
  brandCurrency?: string | null,
): number | null {
  const stated = parseStatedMinimumOrder(text, brandCurrency);
  return stated?.kind === "amount" ? stated.minor : null;
}

/**
 * Fills min_subtotal_minor from the host's words (the code's own clause,
 * R5-5) when the model left it out. A ticket or guest count, a number with
 * no currency, or a currency other than the brand's is asked about in one
 * plain question before any card (R5-4); Mingla minimums are amounts only.
 */
export function applyStatedMinimumOrder(
  args: Record<string, unknown>,
  hostText: string,
  brandCurrency?: string | null,
): Record<string, unknown> {
  if (args.kind === "sale_price" || args.value_type === "set_price") {
    return args;
  }
  const code = typeof args.code === "string" && args.code.trim()
    ? normaliseAriDiscountCode(args.code)
    : null;
  const stated = parseStatedMinimumOrder(
    codeClause(hostText, code),
    brandCurrency,
  );
  if (!stated) return args;
  const subject = code ?? "this discount";
  if (stated.kind === "count") {
    return refuse(
      `Mingla discounts can have a minimum order amount, but not a minimum number of ${
        countNoun(stated.noun)
      }. Should ${subject} have a minimum order amount instead, or no minimum? Tell me and I'll set it up.`,
    );
  }
  if (hasValue(args.min_subtotal_minor)) return args;
  if (stated.kind === "no_currency") {
    return refuse(
      `Is the minimum order for ${subject} ${
        stated.amount.toLocaleString("en-US")
      } in your brand's currency? Tell me the amount with its currency and I'll set it up.`,
    );
  }
  if (stated.kind === "currency_mismatch") {
    return refuse(
      `Your brand sells in ${
        (brandCurrency ?? "").toUpperCase()
      }, so the minimum order for ${subject} has to be in ${
        (brandCurrency ?? "").toUpperCase()
      } too. What should it be? Tell me and I'll set it up.`,
    );
  }
  return { ...args, min_subtotal_minor: stated.minor };
}

function listInWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/**
 * Applies the resolved default to every unspecified target (valid targets
 * are kept as they are). An "ask" throws one plain question listing the
 * brand's kinds (DISCOUNT_PROPOSAL_INVALID, said before any card).
 */
export function applyDiscountTargetDefault(
  args: Record<string, unknown>,
  resolved: DiscountTargetDefault,
): Record<string, unknown> {
  if (resolved.kind === "ask") {
    const labels = resolved.listingKinds.map((kind) =>
      `your ${KIND_LABELS[kind] ?? kind}`
    );
    const code = typeof args.code === "string" && args.code.trim()
      ? normaliseAriDiscountCode(args.code)
      : null;
    const subject = code ? code : "this discount";
    if (resolved.notSold && resolved.notSold.length > 0) {
      const missing = listInWords(
        resolved.notSold.map((kind) => KIND_LABELS[kind] ?? kind),
      );
      return refuse(
        `You don't have any ${missing} yet. Should ${subject} be for ${
          listInWords(labels)
        }? Tell me and I'll set it up.`,
      );
    }
    return refuse(
      `Which listings is ${subject} for: ${
        listInWords(labels)
      }? Tell me and I'll set it up.`,
    );
  }
  const defaults = resolved.listingKinds.map((kind) => ({
    target_kind: "listing_kind",
    listing_kind: kind,
  }));
  const targets = Array.isArray(args.targets) ? args.targets : [];
  const kept = targets.filter((raw) => targetReading(raw) !== "unspecified");
  const out: Record<string, unknown> = {
    ...args,
    targets: [...kept, ...defaults],
  };
  if (kept.length === 0) out.scope_kind = "listing_kinds";
  return out;
}

const refuse = (message: string): never => {
  throw new ToolError(DISCOUNT_PROPOSAL_REFUSED_CODE, message);
};

const hasValue = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== "";

/**
 * #3355 rework 5 (R5-18): a listing id that names a listing. The nil UUID
 * (`00000000-0000-0000-0000-000000000000`, a model placeholder) names none:
 * the target is unspecified, so the server fill-in binds it.
 */
const NIL_UUID = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;
const hasListingId = (value: unknown): boolean =>
  hasValue(value) &&
  !(typeof value === "string" && NIL_UUID.test(value.trim()));

/** Uppercase and strip spaces / dashes, exactly as the SQL writer does. */
export function normaliseAriDiscountCode(raw: unknown): string {
  return typeof raw === "string"
    ? raw.trim().replace(/[\s-]/g, "").toUpperCase()
    : "";
}

interface AriGroundedDiscountValues {
  code?: string;
  value_bps?: number;
  ends_after_count?: number;
  max_total_uses?: number;
  max_uses_per_buyer?: number;
  codes?: string[];
  per_code?: Record<string, unknown>;
  conflicts?: unknown[];
}

/**
 * #4637: recover a missing model tool call only when the owner's words
 * already ground one unambiguous percentage-code proposal. The returned
 * args still go through target binding, stated-slot reconciliation,
 * authorization, preflight and the ordinary confirmation-card writer.
 */
export function groundedDiscountProposalArgs(
  stated: AriGroundedDiscountValues,
  ownerText: string,
  hedgedKeys: readonly string[] = [],
  activeBrandId: string | null = null,
): Record<string, unknown> | null {
  if (
    /\b(?:maybe|probably|proposed|not sure|tbc|might)\b/i.test(ownerText) ||
    hedgedKeys.some((key) =>
      ["code", "percent_off", "ends_after_count"].includes(key)
    ) ||
    (stated.codes?.length ?? 0) > 1 ||
    Object.keys(stated.per_code ?? {}).length > 1 ||
    (stated.conflicts?.length ?? 0) > 0
  ) return null;

  const code = normaliseAriDiscountCode(stated.code);
  const valueBps = Number(stated.value_bps);
  if (
    !DISCOUNT_CODE_PATTERN.test(code) || !Number.isInteger(valueBps) ||
    valueBps <= 0 || valueBps > 10_000
  ) return null;

  const positiveInteger = (value: unknown): number | null => {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : null;
  };
  const endsAfterCount = positiveInteger(stated.ends_after_count);
  const maxTotalUses = positiveInteger(stated.max_total_uses);
  const maxUsesPerBuyer = positiveInteger(stated.max_uses_per_buyer);
  return {
    kind: "code",
    name: code,
    code,
    ...(activeBrandId ? { brand_id: activeBrandId } : {}),
    scope_kind: "listing_kinds",
    value_type: "percent",
    value_bps: valueBps,
    ...(endsAfterCount !== null ? { ends_after_count: endsAfterCount } : {}),
    ...(maxTotalUses !== null ? { max_total_uses: maxTotalUses } : {}),
    ...(maxUsesPerBuyer !== null
      ? { max_uses_per_buyer: maxUsesPerBuyer }
      : {}),
  };
}

function canonicalTarget(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return refuse(
      "I couldn't tell which listing this discount is for. Tell me the event, experience or trip, or say it's for everything of one kind.",
    );
  }
  const target = raw as Record<string, unknown>;
  const targetKind = target.target_kind;
  const listingKind = target.listing_kind;
  const targetId = target.target_id;

  if (targetKind === "listing_kind") {
    // #3355 Wave F / rework 3b (live eval): Flash writes the kind as the host
    // says it ("events", "tickets", "event_ticket"). Those name the same
    // kind; anything else is still refused in plain words.
    const spoken = readListingKindWord(listingKind);
    if (spoken !== null && LISTING_KINDS.has(spoken)) {
      return { target_kind: "listing_kind", listing_kind: spoken };
    }
    return refuse(
      "I couldn't tell which kind of listing this discount is for. Say events, experiences or trips and I'll set it up.",
    );
  }
  if (typeof targetKind !== "string" || targetKind.length === 0) {
    return refuse(
      "I couldn't tell which listing this discount is for. Tell me the event, experience or trip, or say it's for everything of one kind.",
    );
  }
  if (hasListingId(targetId)) {
    // A specific listing: the id names it; listing_kind would break bdt_shape.
    return { target_kind: targetKind, target_id: targetId };
  }
  const spokenKind = readListingKindWord(listingKind);
  if (spokenKind !== null && LISTING_KINDS.has(spokenKind)) {
    // No id but a kind: the Host meant every listing of that kind.
    return { target_kind: "listing_kind", listing_kind: spokenKind };
  }
  return refuse(
    "I couldn't tell which listing this discount is for. Tell me the event, experience or trip, or say it's for everything of one kind.",
  );
}

/**
 * #3355 rework 7 (R7-11): the host typed a valid code ("Create a discount
 * code FAVY10…") but the model's proposal carries a code that is not one
 * (mangled, with a symbol, too long). The host's own code is used, exactly
 * as they wrote it (normalised the way the SQL writer does), so the refusal
 * never tells the host their valid code is invalid. Any other proposal is
 * unchanged.
 */
export function withHostStatedDiscountCode(
  toolName: string,
  args: Record<string, unknown>,
  hostCode: string | null | undefined,
): Record<string, unknown> {
  if (toolName !== "create_discount" || args.kind !== "code") return args;
  const host = normaliseAriDiscountCode(hostCode);
  if (!DISCOUNT_CODE_PATTERN.test(host)) return args;
  if (DISCOUNT_CODE_PATTERN.test(normaliseAriDiscountCode(args.code))) {
    return args;
  }
  return { ...args, code: host };
}

/**
 * Canonical `create_discount` args. Throws DISCOUNT_PROPOSAL_INVALID with an
 * owner sentence when the proposal cannot be made valid without guessing.
 */
export function canonicalizeCreateDiscountArgs(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };

  if (typeof out.name === "string") out.name = out.name.trim();
  if (typeof out.name === "string" && out.name.length > 60) {
    refuse(
      "Discount names can be up to 60 characters. Give me a shorter name and I'll set it up.",
    );
  }

  if (out.kind === "code") {
    const code = normaliseAriDiscountCode(out.code);
    if (!DISCOUNT_CODE_PATTERN.test(code)) {
      refuse(
        "Discount codes need 4 to 16 letters or numbers, with no symbols (for example SUMMER20). Tell me the code you'd like and I'll set it up.",
      );
    }
    out.code = code;
  } else {
    delete out.code;
  }

  if (out.value_type === "percent") {
    delete out.value_minor;
    if (!hasValue(out.value_bps)) {
      refuse("How much off should this be? Tell me the percentage.");
    }
  } else if (out.value_type === "amount" || out.value_type === "set_price") {
    delete out.value_bps;
    if (!hasValue(out.value_minor)) {
      refuse(
        out.value_type === "amount"
          ? "How much off should this be? Tell me the amount."
          : "What should the sale price be? Tell me the amount.",
      );
    }
  }

  if (Array.isArray(out.targets)) {
    const seen = new Set<string>();
    const targets: Record<string, unknown>[] = [];
    for (const raw of out.targets) {
      const target = canonicalTarget(raw);
      const key = target.target_kind === "listing_kind"
        ? `kind:${String(target.listing_kind)}`
        : `${String(target.target_kind)}:${String(target.target_id)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push(target);
    }
    out.targets = targets;
    // #4599 B4: a ticket type is an item. The SQL target guard refuses a
    // ticket_type target on a "listings" discount (listings_target_invalid).
    if (
      out.scope_kind === "listings" &&
      targets.some((target) =>
        target.target_kind === "ticket_type" ||
        target.target_kind === "menu_item"
      )
    ) {
      out.scope_kind = "items";
    }
  }
  return out;
}

// ── #3355 rework 9 (fix 2): "from now" is as soon as the host confirms ──────

/**
 * MINGLA-INVARIANT: I-ARI-NOW-MEANS-ON-CONFIRM | issue #3355 | On a create_discount or create_referral_offer proposal (both start when saved when no start is given), a starts_at that is already past, a bare date of the current day, or any start when the host's words say now / immediately / from today (with no start day stated) is removed, so the card says "Starts: As soon as you confirm"; a future start the host stated is kept exactly (enforced by supabase/functions/_shared/__tests__/issue_3355_rework_9.implementor.test.ts).
 */
export const ARI_START_ON_SAVE_TOOLS: ReadonlySet<string> = new Set([
  "create_discount",
  "create_referral_offer",
]);

const START_NOW_WORDS =
  /\b(?:from|starting|starts?|beginning|begins?|effective|valid|live|running|runs?|active)\s+(?:from\s+)?(?:right\s+)?(?:now|today|immediately|straight\s+away|right\s+away|tonight)\b|\b(?:as\s+of|effective)\s+(?:right\s+)?(?:now|today)\b|\b(?:immediately|right\s+away|straight\s+away|right\s+now)\b/i;

/** The host's words say the thing starts now (or today, with no time). */
export function hostMeansStartNow(messages: readonly string[]): boolean {
  return messages.some((message) => START_NOW_WORDS.test(String(message)));
}

const BARE_DATE =
  /^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/;

function dayIn(ms: number, timezone: string | null | undefined): string {
  const date = new Date(ms);
  if (!timezone) return date.toISOString().slice(0, 10);
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch (_error) {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * A start that means "as soon as you confirm" is removed: already past, a
 * bare date (or midnight) of today, or any start when the host said now
 * and stated no start day. `statedStart`: the host's words name a start
 * day (preserveStatedSlots already bound it); then only a past or bare
 * today start goes. Any other tool, or no start, is unchanged.
 */
export function withImmediateStart(args: {
  toolName: string;
  toolArgs: Record<string, unknown>;
  ownerMessages: readonly string[];
  statedStart: boolean;
  timezone?: string | null;
  now?: Date;
}): { args: Record<string, unknown>; dropped: boolean } {
  const unchanged = { args: args.toolArgs, dropped: false };
  if (!ARI_START_ON_SAVE_TOOLS.has(args.toolName)) return unchanged;
  const raw = args.toolArgs.starts_at;
  if (raw === undefined || raw === null || raw === "") return unchanged;
  if (typeof raw !== "string") return unchanged;
  const nowMs = (args.now ?? new Date()).getTime();
  const at = Date.parse(raw.trim());
  const bare = BARE_DATE.exec(raw.trim());
  const today = bare !== null && (
    bare[1] === dayIn(nowMs, null) || bare[1] === dayIn(nowMs, args.timezone)
  );
  const past = Number.isFinite(at) && at <= nowMs;
  const saidNow = !args.statedStart && hostMeansStartNow(args.ownerMessages);
  if (!past && !today && !saidNow) return unchanged;
  const { starts_at: _dropped, ...rest } = args.toolArgs;
  return { args: rest, dropped: true };
}

// ── #4599 B4: a code the host limits to a ticket type covers only it ────────

/**
 * Production (Tinoe's Yard, Nov 2026): the host asked for 100% codes "for
 * regular tickets only"; every code Ari created targeted the whole event, so
 * any ticket type could be discounted. The server now reads the targeted
 * event's ticket types and, when the host's words name one, the proposal
 * targets exactly that ticket type (narrowing only), or Ari asks.
 */
export interface DiscountEventTier {
  id: string;
  name: string;
  event_id: string;
}

export type DiscountTicketScopeVerdict =
  | { kind: "unchanged" }
  | {
    kind: "retarget";
    args: Record<string, unknown>;
    tiers: DiscountEventTier[];
  }
  | {
    kind: "ask";
    message: string;
    reason:
      | "excluded_tier"
      | "unknown_tier"
      | "other_tier"
      | "not_event_target"
      | "tier_not_in_event";
  };

function scopeWords(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "regulars" and "regular's" (apostrophe already dropped) read as "regular". */
function singular(word: string): string {
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
    ? word.slice(0, -1)
    : word;
}

/**
 * #4599 hotfix (plain codes): the word right before "tickets" that makes it
 * tickets in general, never a ticket type's name: a buying verb ("when
 * purchasing tickets", "people buying tickets"), a preposition ("discounts
 * on tickets") or a possessive ("their tickets").
 */
const GENERIC_TICKET_LEAD: ReadonlySet<string> = new Set([
  "buy",
  "buys",
  "buying",
  "bought",
  "purchase",
  "purchases",
  "purchasing",
  "purchased",
  "book",
  "books",
  "booking",
  "booked",
  "get",
  "gets",
  "getting",
  "got",
  "order",
  "ordering",
  "ordered",
  "sell",
  "selling",
  "sold",
  "grab",
  "grabbing",
  "pay",
  "paying",
  "redeem",
  "redeeming",
  "using",
  "on",
  "for",
  "to",
  "of",
  "with",
  "at",
  "in",
  "by",
  "from",
  "when",
  "while",
  "their",
  "your",
  "my",
  "our",
  "his",
  "her",
]);

/** True when `word` (the one right before "tickets") means tickets in general. */
export function isGenericTicketLead(word: string | undefined): boolean {
  return GENERIC_TICKET_LEAD.has(scopeWords(word ?? ""));
}

const TIER_EXCLUDED_BEFORE =
  /\b(?:except|excluding|exclude|not|but not|apart from|other than|besides|but)\s+(?:(?:for|on|the|our|my|your)\s+)*$/;
const TIER_TICKET_AFTER =
  /^\s*(?:tickets?|tiers?|ticket (?:class|classes|type|types)|class|only|ones?|guests?)\b/;
const TIER_ONLY_BEFORE =
  /\b(?:only|just|exclusively|limited to)\s+(?:(?:for|on|to|the|our|my|work|works|apply|applies|valid|be|used|use)\s+)*$/;
const TIER_LIST_JOIN = /^\s*(?:(?:and|plus|as well as|&)\s+)?(?:the\s+)?$/;
/**
 * #4599 retest 18 (P1a): any exclusion near ticket words ("all but VIP",
 * "every ticket but VIP", "other than", "not for", "apart from",
 * "besides", "not only") is an exclusion the positive targets cannot say.
 */
const EXCLUSION_CUE =
  /\b(?:except|excluding|exclude|other than|not for|apart from|besides|but not|not only|(?:all|every|everything|everyone|any|each)(?: [\p{L}\p{N}]+){0,4} but)\b/u;
const TICKET_WORD = /\b(?:tickets?|tiers?|ticket class(?:es)?|ticket types?)\b/;

interface TierMention {
  tier: DiscountEventTier;
  start: number;
  end: number;
  mode: "include" | "exclude" | "none";
}

/** Every place a tier's name (or its plural / possessive) is in the words. */
function tierMentions(
  tokens: readonly string[],
  tiers: readonly DiscountEventTier[],
): TierMention[] {
  const mentions: TierMention[] = [];
  for (const tier of tiers) {
    const name = scopeWords(tier.name ?? "").split(" ").filter(Boolean);
    if (name.length === 0) continue;
    for (let i = 0; i + name.length <= tokens.length; i += 1) {
      const hit = name.every((word, k) => {
        const token = tokens[i + k];
        return token === word ||
          (k === name.length - 1 && singular(token) === singular(word));
      });
      if (hit) {
        mentions.push({ tier, start: i, end: i + name.length, mode: "none" });
      }
    }
  }
  // A shorter tier inside a longer tier's mention ("Regular" inside
  // "Regular Early Bird") is not a mention of its own.
  return mentions.filter((mention) =>
    !mentions.some((other) =>
      other !== mention && other.start <= mention.start &&
      other.end >= mention.end &&
      other.end - other.start > mention.end - mention.start
    )
  );
}

/**
 * The event's ticket types the host's words name, and how: "regular
 * tickets", "regulars only", "VIP and regular tickets", "only for the
 * regular" include; "except VIP", "not VIP" exclude. `unresolved` is true
 * when a ticket-type word is in the words but names no one type.
 */
export function hostNamedTicketTiers(
  text: string,
  tiers: readonly DiscountEventTier[],
): {
  include: DiscountEventTier[];
  exclude: DiscountEventTier[];
  unresolved: boolean;
} {
  const tokens = scopeWords(text).split(" ").filter(Boolean);
  const mentions = tierMentions(tokens, tiers);
  const before = (m: TierMention) =>
    ` ${tokens.slice(Math.max(0, m.start - 8), m.start).join(" ")} `;
  const after = (m: TierMention) => ` ${tokens.slice(m.end).join(" ")}`;
  for (const mention of mentions) {
    if (TIER_EXCLUDED_BEFORE.test(before(mention))) mention.mode = "exclude";
    else if (
      TIER_TICKET_AFTER.test(after(mention)) ||
      TIER_ONLY_BEFORE.test(before(mention))
    ) mention.mode = "include";
  }
  // P2: "VIP and regular tickets", "only VIP and Regular": a tier joined
  // by "and" to an included tier is included too.
  let changed = true;
  while (changed) {
    changed = false;
    for (const mention of mentions) {
      if (mention.mode !== "none") continue;
      const joined = mentions.some((other) =>
        other.mode === "include" && (
          (other.start >= mention.end &&
            TIER_LIST_JOIN.test(
              ` ${tokens.slice(mention.end, other.start).join(" ")} `,
            )) ||
          (other.end <= mention.start &&
            TIER_LIST_JOIN.test(
              ` ${tokens.slice(other.end, mention.start).join(" ")} `,
            ))
        )
      );
      if (joined) {
        mention.mode = "include";
        changed = true;
      }
    }
  }
  const exclude = [
    ...new Set(
      mentions.filter((m) => m.mode === "exclude").map((m) => m.tier),
    ),
  ];
  const include = [
    ...new Set(
      mentions.filter((m) => m.mode === "include").map((m) => m.tier),
    ),
  ].filter((tier) => !exclude.includes(tier));
  // P1b: a ticket-type word the host used that no mention resolves
  // ("regular customers", "early bird" when only "Regular Early Bird"
  // exists, "VIP or regular") means Ari asks.
  const covered = new Set<number>();
  for (const mention of mentions) {
    if (mention.mode === "none") continue;
    for (let i = mention.start; i < mention.end; i += 1) covered.add(i);
  }
  const tierWords = new Set(
    tiers.flatMap((tier) =>
      scopeWords(tier.name ?? "").split(" ").filter((word) =>
        word.length >= 3 && !CLASS_NOISE.has(word) && !/^\d+$/.test(word)
      ).map(singular)
    ),
  );
  const unresolved = tokens.some((token, index) =>
    !covered.has(index) && tierWords.has(singular(token))
  );
  return { include, exclude, unresolved };
}

const CLASS_NOISE = new Set([
  "a",
  "an",
  "all",
  "any",
  "each",
  "every",
  "the",
  "this",
  "that",
  "these",
  "those",
  "it",
  "them",
  "my",
  "our",
  "your",
  "its",
  "their",
  "for",
  "of",
  "on",
  "to",
  "at",
  "in",
  "by",
  "with",
  "from",
  "until",
  "till",
  "after",
  "before",
  "and",
  "or",
  "only",
  "just",
  "exclusively",
  "limited",
  "off",
  "free",
  "per",
  "total",
  "max",
  "maximum",
  "first",
  "last",
  "up",
  "more",
  "extra",
  "other",
  "remaining",
  "available",
  "paid",
  "discount",
  "discounts",
  "discounted",
  "event",
  "events",
  "ticket",
  "tickets",
  "tier",
  "tiers",
  "class",
  "type",
  "types",
  "percent",
  "people",
  "person",
  "guest",
  "guests",
  "buyer",
  "buyers",
  "use",
  "uses",
  "used",
  "time",
  "times",
  "once",
  "twice",
  "checkout",
  "checkouts",
  "order",
  "orders",
  "code",
  "codes",
  "work",
  "works",
  "valid",
  "be",
  "is",
  "are",
  "can",
  "will",
  "make",
  "create",
  "set",
  "give",
  "now",
  "today",
  "tonight",
  "tomorrow",
  "day",
  "days",
  "week",
  "weekend",
  "month",
  "hour",
  "hours",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "twenty",
  "fifty",
  "hundred",
  "except",
  "excluding",
  "not",
]);

/**
 * A ticket class the host restricts to ("only student tickets", "students
 * only") that none of the event's ticket types is called. Event title words,
 * counts and common words are never a class. Null when there is none.
 */
export function unknownTicketClass(
  text: string,
  tiers: readonly DiscountEventTier[],
  eventTitles: readonly string[] = [],
): string | null {
  // #4599 retest 18 (P1b): any "<word> tickets" counts, with or without
  // "only": a ticket word the event's types don't explain asks.
  const words = scopeWords(text);
  const known = new Set([
    ...tiers.flatMap((tier) =>
      scopeWords(tier.name ?? "").split(" ").map(singular)
    ),
    ...eventTitles.flatMap((title) => scopeWords(title).split(" ")),
  ]);
  const classWord = (word: string) =>
    !CLASS_NOISE.has(word) && !/^\d+$/.test(word) &&
    !isGenericTicketLead(word) &&
    !known.has(word) && !known.has(singular(word));
  const phrase =
    /\b([\p{L}\p{N}]+(?: [\p{L}\p{N}]+)?) (?:tickets?|tiers?|ticket class(?:es)?|ticket types?)\b/gu;
  for (const match of words.matchAll(phrase)) {
    // #4599 hotfix: "when purchasing tickets" is tickets in general.
    if (isGenericTicketLead(match[1].split(" ").at(-1))) continue;
    const left = match[1].split(" ").filter(classWord);
    if (left.length > 0) return left.join(" ");
  }
  // "students only", "only for students": the words next to the cue, in
  // its own clause (after it, or before it when it ends the clause).
  for (const clause of String(text ?? "").split(/[.,;:!?\n]+/)) {
    const tokens = scopeWords(clause).split(" ").filter(Boolean);
    for (let i = 0; i < tokens.length; i += 1) {
      if (!["only", "just", "exclusively"].includes(tokens[i])) continue;
      const afterWords: string[] = [];
      for (const word of tokens.slice(i + 1, i + 4)) {
        if (/^(?:tickets?|tiers?)$/.test(word)) break;
        afterWords.push(word);
      }
      const near = i === tokens.length - 1
        ? tokens.slice(Math.max(0, i - 2), i)
        : afterWords;
      const unknownWords = near.filter(classWord);
      if (unknownWords.length > 0) return unknownWords.join(" ");
    }
  }
  return null;
}

/**
 * I-ARI-DISCOUNT-NAMED-TIER-ONLY (#4599, declared in its test): a create_discount proposal whose owner words name a ticket type of the targeted event targets only that ticket type (a whole-event target is narrowed to it, never widened); an excluded, unknown, unresolved or mismatched ticket type asks before any card.
 */
export function discountTicketScope(input: {
  args: Record<string, unknown>;
  hostText: string;
  /** Every live ticket type of the events the proposal targets. */
  tiers: readonly DiscountEventTier[];
  /** Titles of the events the proposal targets (never class words). */
  eventTitles?: readonly string[];
}): DiscountTicketScopeVerdict {
  const targets = Array.isArray(input.args.targets)
    ? input.args.targets.filter((raw): raw is Record<string, unknown> =>
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
    )
    : [];
  if (targets.length === 0) return { kind: "unchanged" };
  const code = typeof input.args.code === "string" && input.args.code.trim()
    ? normaliseAriDiscountCode(input.args.code)
    : null;
  const subject = code ?? "this discount";
  const tierNames = [
    ...new Set(input.tiers.map((tier) => tier.name.trim()).filter(Boolean)),
  ];
  const pick = tierNames.length > 0
    ? ` You can pick ${listInWords(tierNames)}.`
    : "";
  const words = scopeWords(input.hostText);
  const named = hostNamedTicketTiers(input.hostText, input.tiers);
  if (
    named.exclude.length > 0 ||
    (EXCLUSION_CUE.test(words) &&
      (TICKET_WORD.test(words) || named.include.length > 0 ||
        named.unresolved))
  ) {
    return {
      kind: "ask",
      reason: "excluded_tier",
      message: `Which ticket types should ${subject} cover?${pick}`,
    };
  }
  if (named.unresolved) {
    return {
      kind: "ask",
      reason: "unknown_tier",
      message: `Which ticket types should ${subject} cover?${pick}`,
    };
  }
  const unknown = unknownTicketClass(input.hostText, input.tiers, [
    ...(input.eventTitles ?? []),
  ]);
  if (unknown) {
    return {
      kind: "ask",
      reason: "unknown_tier",
      message:
        `This event has no "${unknown}" ticket type. Which ticket types should ${subject} cover?${pick}`,
    };
  }
  if (named.include.length === 0) return { kind: "unchanged" };
  const wanted = new Set(named.include.map((tier) => tier.id));
  const wantedNames = listInWords([
    ...new Set(named.include.map((tier) => tier.name.trim())),
  ]);
  const next: Record<string, unknown>[] = [];
  let changed = false;
  for (const target of targets) {
    if (
      target.target_kind === "event" && typeof target.target_id === "string"
    ) {
      const inEvent = named.include.filter((tier) =>
        tier.event_id === target.target_id
      );
      if (inEvent.length === 0) {
        return {
          kind: "ask",
          reason: "tier_not_in_event",
          message:
            `That event has no ${wantedNames} ticket type. Which ticket types should ${subject} cover?${pick}`,
        };
      }
      for (const tier of inEvent) {
        next.push({ target_kind: "ticket_type", target_id: tier.id });
      }
      changed = true;
    } else if (target.target_kind === "ticket_type") {
      if (
        typeof target.target_id !== "string" || !wanted.has(target.target_id)
      ) {
        return {
          kind: "ask",
          reason: "other_tier",
          message:
            `You asked for ${wantedNames} tickets only. Should ${subject} cover just ${wantedNames} tickets?`,
        };
      }
      next.push({ target_kind: "ticket_type", target_id: target.target_id });
    } else {
      return {
        kind: "ask",
        reason: "not_event_target",
        message:
          `Which event's ${wantedNames} tickets should ${subject} cover?`,
      };
    }
  }
  // P2: every named type is covered; a named type the targets leave out asks.
  const targetedIds = new Set(next.map((target) => String(target.target_id)));
  const targetedEvents = new Set(
    named.include.filter((tier) => targetedIds.has(tier.id)).map((tier) =>
      tier.event_id
    ),
  );
  const missing = named.include.filter((tier) =>
    targetedEvents.has(tier.event_id) && !targetedIds.has(tier.id)
  );
  if (missing.length > 0) {
    return {
      kind: "ask",
      reason: "other_tier",
      message:
        `You asked for ${wantedNames} tickets. Should ${subject} cover ${wantedNames} tickets?`,
    };
  }
  if (!changed && input.args.scope_kind === "items") {
    return { kind: "unchanged" };
  }
  const seen = new Set<string>();
  const deduped = next.filter((target) => {
    const id = String(target.target_id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return {
    kind: "retarget",
    args: { ...input.args, scope_kind: "items", targets: deduped },
    tiers: named.include.filter((tier) => seen.has(tier.id)),
  };
}

/**
 * #4599 hotfix: a brand-wide create_discount (no event or ticket-type
 * targets) whose owner words name a ticket type of the brand, exclude one,
 * use a ticket-type word that names no single type, or restrict to a class
 * the brand doesn't sell, asks which event's tickets before any card. It
 * never narrows a brand-wide code by itself (a ticket type belongs to one
 * event). Plain codes with no ticket-type words stay unchanged.
 */
export function brandWideTicketScope(input: {
  args: Record<string, unknown>;
  hostText: string;
  /** Every live ticket type of the brand's events. */
  tiers: readonly DiscountEventTier[];
  /** Titles of the brand's events (never class words). */
  eventTitles?: readonly string[];
}): { kind: "unchanged" } | { kind: "ask"; reason: string; message: string } {
  const code = typeof input.args.code === "string" && input.args.code.trim()
    ? normaliseAriDiscountCode(input.args.code)
    : null;
  const subject = code ?? "this discount";
  const words = scopeWords(input.hostText);
  const named = hostNamedTicketTiers(input.hostText, input.tiers);
  const ask = (reason: string, tiers: readonly DiscountEventTier[]) => {
    const names = [
      ...new Set(tiers.map((tier) => tier.name.trim()).filter(Boolean)),
    ];
    return {
      kind: "ask" as const,
      reason,
      message: names.length > 0
        ? `Which event's ${listInWords(names)} tickets should ${subject} cover?`
        : `Which event and ticket types should ${subject} cover?`,
    };
  };
  if (
    named.exclude.length > 0 ||
    (EXCLUSION_CUE.test(words) &&
      (TICKET_WORD.test(words) || named.include.length > 0 ||
        named.unresolved))
  ) return ask("excluded_tier", []);
  if (named.include.length > 0) return ask("named_tier", named.include);
  if (named.unresolved) return ask("unknown_tier", []);
  if (
    unknownTicketClass(input.hostText, input.tiers, [
      ...(input.eventTitles ?? []),
    ])
  ) return ask("unknown_tier", []);
  return { kind: "unchanged" };
}

/** The owner sentence a ticket-scope ask is said with (before any card). */
export function refuseDiscountTicketScope(message: string): never {
  return refuse(message);
}
