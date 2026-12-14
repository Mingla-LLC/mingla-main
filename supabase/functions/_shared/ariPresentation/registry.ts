/**
 * Issue #3355 P1 (D-5) — server-built proposal presentation.
 *
 * Every proposal the server stores carries a presentation the owner can read:
 * `{ verb, title, fields: [{ label, value }] }`. It is built here from the
 * confirmed args, table-driven (toolLabels.ts for the tool's words, ARG_LABELS
 * for argument names), and passed through the owner copy gate. Plumbing keys
 * (ids, revisions, hashes, versions, operation keys, confirm phrases,
 * server-owned context) never become a row.
 *
 * The presentation travels inside `tool_args.__proposal_context.presentation`
 * — server-owned presentation data that agent-confirm-action strips before
 * authorization and execution — so the Host card and the generic proposal
 * rendition show the same words without a protocol change.
 */

import {
  ARI_ENUM_WORDS,
  ARI_ROLE_WORDS,
  isOwnerSafeValue,
  logOwnerValueBlocked,
  ownerValueViolations,
} from "../ariOwnerCopy.ts";
import { hasRegistryPresentation, toolOwnerCopy } from "./toolLabels.ts";
import { emitOwnerText } from "../ariOwnerEmit.ts";
import { readinessItemLabel } from "../readinessCatalog.ts";
import { formatMinor } from "../money/formatMinor.ts";

export interface PresentationField {
  label: string;
  value: string;
}

export interface ProposalPresentation {
  version: 1;
  verb: string;
  title: string;
  fields: PresentationField[];
}

export interface AriNextStepSuggestion {
  id: string;
  label: string;
  message: string;
}

const MAX_FIELDS = 12;
const MAX_VALUE = 220;

const NEXT_STEP_BY_TOPIC: ReadonlyArray<{
  matches: RegExp;
  suggestions: readonly AriNextStepSuggestion[];
}> = [
  {
    matches: /\b(?:sale|revenue|order|ticket|check-?in|attendance)\b/i,
    suggestions: [
      {
        id: "promote_event",
        label: "Promote event",
        message: "Help me promote this event.",
      },
      {
        id: "compare_period",
        label: "Compare period",
        message: "Compare this with the previous period.",
      },
      {
        id: "review_orders",
        label: "Review orders",
        message: "Review the recent orders for this event.",
      },
    ],
  },
  {
    matches: /\b(?:website|page|site)\b/i,
    suggestions: [
      {
        id: "review_website",
        label: "Review website",
        message: "Review my website and tell me what needs attention.",
      },
      {
        id: "check_pages",
        label: "Check pages",
        message: "Check which website pages are ready.",
      },
    ],
  },
  {
    matches: /\b(?:event|trip|experience|offering)\b/i,
    suggestions: [
      {
        id: "review_details",
        label: "Review details",
        message: "Review the offering details for gaps.",
      },
      {
        id: "check_readiness",
        label: "Check readiness",
        message: "Check what is still needed before this can go live.",
      },
    ],
  },
];

/** #4637 Wave 3 — bounded, server-owned prompts after a non-question answer. */
export function ariNextStepSuggestions(
  topic: string,
): AriNextStepSuggestion[] {
  return (NEXT_STEP_BY_TOPIC.find((entry) => entry.matches.test(topic))
    ?.suggestions ?? []).slice(0, 3).map((entry) => ({ ...entry }));
}

/** Buyer-facing proposal preview. Values are already owner-copy-gated. */
export function buildProposalPreviewBlock(
  subject: "event" | "ticket" | "page" | "discount",
  args: Record<string, unknown>,
): Record<string, unknown> | null {
  const fields = presentationFields(args).slice(0, 12).map((field, index) => ({
    id: `field-${index + 1}`,
    label: field.label,
    value: field.value,
  }));
  return fields.length > 0
    ? {
      type: "preview",
      version: 1,
      id: "proposal-preview",
      subject,
      fields,
    }
    : null;
}

/**
 * Before/after proposal rows. `before` comes from a caller-scoped same-turn
 * read; absent fields are shown as "--", never guessed from the model.
 */
const DIFF_FIELDS_BY_TOOL: Readonly<Record<string, ReadonlySet<string>>> =
  Object.freeze({
    update_brand: new Set([
      "name",
      "description",
      "contact_email",
      "cover_media_url",
      "cover_media_type",
      "cover_media_poster_url",
    ]),
    update_event: new Set([
      "title",
      "start_at",
      "end_at",
      "description",
      "location_text",
      "is_online",
      "online_url",
      "party_types",
      "visibility",
      "timezone",
    ]),
  });

export function buildProposalDiffBlocks(
  toolName: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { diff: Record<string, unknown>; fallback: Record<string, unknown> } | null {
  const allowed = DIFF_FIELDS_BY_TOOL[toolName];
  const persistedBefore = allowed
    ? Object.fromEntries(
      Object.entries(before).filter(([key]) => allowed.has(key)),
    )
    : before;
  const persistedAfter = allowed
    ? Object.fromEntries(
      Object.entries(after).filter(([key]) => allowed.has(key)),
    )
    : after;
  const beforeByLabel = new Map(
    presentationFields(persistedBefore).map((field) => [
      field.label,
      field.value,
    ]),
  );
  const rows = presentationFields(persistedAfter).slice(0, 12).map(
    (field, index) => ({
      id: `change-${index + 1}`,
      label: field.label,
      before: beforeByLabel.get(field.label) ?? "--",
      after: field.value,
    }),
  );
  if (rows.length === 0) return null;
  return {
    diff: { type: "diff", version: 1, id: "proposal-diff", rows },
    fallback: {
      type: "key_value",
      version: 1,
      id: "proposal-diff-fallback",
      rows: rows.map((row) => ({
        label: row.label,
        value: `${row.before} → ${row.after}`,
      })),
    },
  };
}

/** Plumbing: never a row, in any tool. */
const HIDDEN_KEY =
  /(^__)|((^|_)(id|ids|uuid|uuids)$)|revision|version|hash|digest|fingerprint|checksum|etag|nonce|idempotency|operation|confirm_phrase|^why$|^cites$|^evidence|token|secret|password|credential|signature|^expected_|_ref$|^ref$/i;

/** Values the owner typed that must be shown exactly as written. */
const VERBATIM_KEY =
  /(email|url|link|handle|instagram|tiktok|facebook|youtube|linkedin|threads|website|slug|code|phone|address|title|name|subject|description|body|message|text|copy|note|reason)/i;

export const ARG_LABELS: Readonly<Record<string, string>> = Object.freeze({
  title: "Title",
  name: "Name",
  subject: "Subject",
  description: "Description",
  narrative: "Description",
  summary: "Summary",
  body: "Message",
  message: "Message",
  reason: "Reason",
  note: "Note",
  start_at: "Starts",
  end_at: "Ends",
  starts_at: "Starts",
  ends_at: "Ends",
  date: "Date",
  start_date: "Start date",
  end_date: "End date",
  timezone: "Time zone",
  location_text: "Where",
  address: "Address",
  city: "City",
  country_code: "Country",
  visibility: "Visibility",
  capacity: "Capacity",
  price_cents: "Price",
  amount_cents: "Amount",
  budget_cents: "Budget",
  daily_budget_cents: "Daily budget",
  currency: "Currency",
  currency_code: "Currency",
  default_currency: "Currency",
  email: "Email",
  contact_email: "Contact email",
  contact_phone: "Contact phone",
  phone_e164: "Phone",
  role: "Role",
  scope: "Scope",
  action: "Change",
  decision: "Decision",
  status: "Status",
  platform: "Platform",
  platforms: "Platforms",
  audience: "Audience",
  scheduled_at: "Send at",
  send_at: "Send at",
  page_role: "Page",
  change_summary: "Exact change",
  design_key: "Design",
  is_free: "Free",
  is_hidden: "Hidden",
  tickets: "Tickets",
  members: "People",
  tiers: "Price options",
  days: "Days",
  stops: "Stops",
  hours: "Opening hours",
  policy: "Policy",
  refund_policy: "Refund policy",
  // #3355 P2 — a checklist item shows its owner label, never its key.
  item_key: "Checklist item",
  enabled: "On",
  public: "Public",
});

function sentenceCase(key: string): string {
  const spaced = key.replace(/_/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function labelFor(key: string): string {
  return Object.prototype.hasOwnProperty.call(ARG_LABELS, key)
    ? ARG_LABELS[key]
    : sentenceCase(key.replace(/_(cents|minor|bps|e164)$/, ""));
}

// #3355 P6 (D-28): one money formatter for Ari. The shared helper uses the
// currency's own decimals and Stripe's documented two-decimal wire form for
// ISK/UGX, so 2500 stored ISK reads "ISK 25", not "ISK 2,500".
export function formatMinorAmount(
  minor: number,
  currency: string | null,
): string {
  if (minor < 0) return `-${formatMinorAmount(-minor, currency)}`;
  return formatMinor(minor, currency, "en") ?? (minor / 100).toFixed(2);
}

/** "Lagos time" for Africa/Lagos; "UTC" when no zone is known. */
export function zoneCityLabel(timezone: string | null): string {
  if (!timezone) return "UTC";
  const city = timezone.split("/").pop()?.replace(/_/g, " ").trim();
  return city ? `${city} time` : timezone;
}

/**
 * #3355 rework 3 (R3-5): a card's date and time in the brand's own time zone,
 * the way the host says it: "Sat 19 Dec 2026, 11:59 pm Lagos time".
 */
export function formatInstant(
  value: string,
  timezone: string | null,
): string | null {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  try {
    const zone = timezone ?? "UTC";
    const day = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(instant).replace(/,/g, "");
    const time = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(instant).toLowerCase();
    return `${day}, ${time} ${zoneCityLabel(timezone)}`;
  } catch {
    return null;
  }
}

function currencyOf(args: Record<string, unknown>): string | null {
  for (const key of ["currency", "currency_code", "default_currency"]) {
    const value = args[key];
    if (typeof value === "string" && /^[A-Za-z]{3}$/.test(value)) return value;
  }
  return null;
}

/**
 * A stored code: lowercase parts joined by _ . : / or - ("door_only",
 * "cash_share", "scope.kind"). A single plain word ("brunch") is a word.
 */
const CODE_SHAPED = /^[a-z0-9]+(?:[_.:\/-][a-z0-9]+)+$/;

/**
 * #4599 P5: the host's words for stored codes, by field. ARI_ENUM_WORDS (who
 * can see it, status, format) covers every field; these cover the codes the
 * cards used to print raw (ticket tiers, referrals, people, payments,
 * discovery, pricing switches, ads).
 */
const FIELD_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> =
  Object.freeze({
    available_at: {
      online: "Online",
      door: "At the door",
      both: "Online and at the door",
    },
    lifecycle: { draft: "Draft", live: "Live" },
    action: {
      create: "New",
      update: "Change",
      add: "Add a person",
      import: "Import contacts",
      list: "List people",
      get: "Look up a person",
      set_provisional_currency: "Set the currency",
      resolve_reconciliation: "Settle the currency change",
    },
    audience: {
      buyers: "People who bought tickets",
      invited: "Promoters you invite",
      both: "Buyers and invited promoters",
    },
    reward_kind: {
      cash: "A share of each sale",
      cash_share: "A share of each sale",
      voucher: "A voucher",
      perk: "A perk",
    },
    scope_kind: {
      brand: "Everything you sell",
      listings: "Chosen listings",
      listing_kinds: "Every listing of a kind",
      items: "Chosen items",
    },
    scope: { brand: "Every event", event: "One event" },
    decision: {
      convert: "Convert the prices",
      reenter: "Enter the prices again",
      accept_no_ranges: "Keep it without price ranges",
    },
    payment_method: {
      card: "Card",
      cash: "Cash",
      bank_transfer: "Bank transfer",
      transfer: "Bank transfer",
      ussd: "USSD",
      apple_pay: "Apple Pay",
      google_pay: "Google Pay",
      free: "Free",
      comp: "Free ticket",
    },
    tax: {
      inherit: "Your brand's setting",
      pass_to_buyer: "Buyer pays it",
      included_in_price: "Included in the price",
      absorb_by_brand: "You pay it",
    },
    mingla_fee: {
      inherit: "Your brand's setting",
      pass_to_buyer: "Buyer pays it",
      absorb_by_brand: "You pay it",
    },
    service_fee: {
      inherit: "Your brand's setting",
      pass_to_buyer: "Buyer pays it",
      absorb_by_brand: "You pay it",
    },
    when_mode: {
      single: "One date",
      multi_date: "Several dates",
      recurring: "Repeats",
    },
    value_type: {
      percent: "Percent off",
      amount: "Amount off",
      set_price: "Set price",
    },
    kind: { code: "Code", automatic: "Automatic", sale_price: "Sale price" },
    combines_with: {
      none: "Not with other discounts",
      automatic_only: "Only with automatic discounts",
      any: "With any discount",
    },
    approval_mode: { auto: "Automatic", manual: "You approve each guest" },
    platform: {
      meta: "Facebook & Instagram",
      google: "Google",
      tiktok: "TikTok",
      snapchat: "Snapchat",
      reddit: "Reddit",
    },
    platforms: {
      meta: "Facebook & Instagram",
      google: "Google",
      tiktok: "TikTok",
      snapchat: "Snapchat",
      reddit: "Reddit",
    },
    call_to_action: {
      tickets: "Get tickets",
      book: "Book now",
      signup: "Sign up",
      learn: "Learn more",
    },
    budget_mode: { total: "Total budget", daily: "Daily budget" },
    gender: { all: "Everyone", men: "Men", women: "Women" },
    page_role: {
      home: "Home page",
      about: "About page",
      events: "Events page",
      contact: "Contact page",
    },
  });

/** The host's words for a stored code in this field, or null. */
export function fieldWord(key: string, value: string): string | null {
  const table = Object.prototype.hasOwnProperty.call(FIELD_WORDS, key)
    ? FIELD_WORDS[key]
    : null;
  if (table && Object.prototype.hasOwnProperty.call(table, value)) {
    return table[value];
  }
  return ARI_ENUM_WORDS[value] ?? null;
}

function displayValue(
  key: string,
  value: unknown,
  args: Record<string, unknown>,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    if (/_(cents|minor)$/.test(key)) {
      return formatMinorAmount(value, currencyOf(args));
    }
    if (/_bps$/.test(key)) return `${value / 100}%`;
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (key === "item_key") return readinessItemLabel(trimmed);
    if (/(_at|^date)$/.test(key) && /^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
      // #3355 rework 3 (R3-5): the brand's zone (server proposal context)
      // when the write has no zone of its own.
      const tz = typeof args.timezone === "string"
        ? args.timezone
        : typeof args.__brand_timezone === "string"
        ? args.__brand_timezone
        : null;
      return formatInstant(trimmed, tz) ?? trimmed;
    }
    if (VERBATIM_KEY.test(key)) return trimmed.slice(0, MAX_VALUE);
    // #4599 W4 (spec §2/§4): a zone reads as "Lagos time", a role and an
    // engine enum as words ("Admin", "Link only").
    if (
      /(?:^|_)time_?zone$/.test(key) ||
      /^[A-Z][a-z]+\/[A-Za-z_]+$/.test(trimmed)
    ) {
      return zoneCityLabel(trimmed);
    }
    if (/^role$|_role$/.test(key) && ARI_ROLE_WORDS[trimmed]) {
      return ARI_ROLE_WORDS[trimmed];
    }
    // #4599 P5 (I-ARI-CARD-VALUES-FROM-FORMATTERS): a stored code is shown
    // only through a word table; one with no words is dropped, never shown
    // as itself or as "Door only"-style spaced code.
    const worded = fieldWord(key, trimmed);
    if (worded) return worded;
    if (CODE_SHAPED.test(trimmed)) return null;
    // Words a person wrote or a name ("Lagos", "Past buyers").
    return trimmed.slice(0, MAX_VALUE);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (value.every((item) => typeof item === "string")) {
      const items = (value as string[]).map((item) =>
        fieldWord(key, item.trim()) ??
          (CODE_SHAPED.test(item.trim()) ? null : item.trim())
      );
      if (items.some((item) => item === null || item === "")) {
        return `${value.length} ${value.length === 1 ? "item" : "items"}`;
      }
      const joined = (items as string[]).join(", ");
      return joined.length <= MAX_VALUE
        ? joined
        : `${value.length} ${value.length === 1 ? "item" : "items"}`;
    }
    return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  }
  return null;
}

/** Rows for the confirmed args: one level of nesting (e.g. `patch`), plumbing hidden. */
export function presentationFields(
  args: Record<string, unknown>,
  brandTimezone: string | null = null,
): PresentationField[] {
  const zoned = brandTimezone
    ? { ...args, __brand_timezone: brandTimezone }
    : args;
  const out: PresentationField[] = [];
  const visit = (key: string, value: unknown, depth: number): void => {
    if (out.length >= MAX_FIELDS || HIDDEN_KEY.test(key)) return;
    if (
      value !== null && typeof value === "object" && !Array.isArray(value)
    ) {
      if (depth >= 1) return;
      for (const [childKey, child] of Object.entries(value)) {
        visit(childKey, child, depth + 1);
      }
      return;
    }
    const text = displayValue(key, value, zoned);
    if (text === null) return;
    // #4599 W4 (I-ARI-NO-RAW-VALUES): a raw code never reaches the card.
    if (!isOwnerSafeValue(text, key)) {
      logOwnerValueBlocked(
        "proposal_field_value",
        ownerValueViolations(text, key),
      );
      return;
    }
    const label = emitOwnerText("card_label", labelFor(key), {
      surface: "proposal_field_label",
    });
    const ownerValue = emitOwnerText("card_value", text, {
      surface: "proposal_field_value",
    });
    if (!label || !ownerValue) return;
    out.push({ label, value: ownerValue });
  };
  for (const [key, value] of Object.entries(args)) visit(key, value, 0);
  return out;
}

function identityOf(args: Record<string, unknown>): string | null {
  for (const key of ["title", "name", "subject"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim().slice(0, 120);
    }
  }
  return null;
}

/**
 * #2830 P4 — plain-words rows the flow engine adds to a proposal it built
 * (e.g. "Design: Atelier (Mingla's default)"). Server-built only (the
 * proposal context is whitelisted), and copy-gated like every other row.
 */
function flowRows(context: unknown): PresentationField[] {
  if (
    context === null || typeof context !== "object" || Array.isArray(context)
  ) {
    return [];
  }
  const rows = (context as Record<string, unknown>).flow_rows;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 6).flatMap((row) => {
    if (row === null || typeof row !== "object") return [];
    const { label, value } = row as Record<string, unknown>;
    if (typeof label !== "string" || typeof value !== "string") return [];
    const ownerLabel = emitOwnerText("card_label", label, {
      surface: "proposal_flow_label",
    });
    const ownerValue = emitOwnerText("card_value", value.slice(0, MAX_VALUE), {
      surface: "proposal_flow_value",
    });
    return ownerLabel && ownerValue
      ? [{ label: ownerLabel, value: ownerValue }]
      : [];
  });
}

/** #3355 — the engine's own heading for its proposal, copy-gated. */
function flowTitleOf(context: unknown): string | null {
  if (
    context === null || typeof context !== "object" || Array.isArray(context)
  ) {
    return null;
  }
  const title = (context as Record<string, unknown>).flow_title;
  if (typeof title !== "string" || !title.trim()) return null;
  return emitOwnerText("card_label", title.trim().slice(0, 120), {
    surface: "proposal_flow_title",
  }) || null;
}

const isRow = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function gatedRows(
  rows: Array<[string, unknown]>,
): PresentationField[] {
  return rows.flatMap(([label, value]) => {
    if (typeof value !== "string") return [];
    const ownerLabel = emitOwnerText("card_label", label, {
      surface: "proposal_workspace_label",
    });
    const ownerValue = emitOwnerText(
      "card_value",
      value.trim().slice(0, MAX_VALUE),
      { surface: "proposal_workspace_value" },
    );
    return ownerLabel && ownerValue
      ? [{ label: ownerLabel, value: ownerValue }]
      : [];
  });
}

/**
 * #4453 Website workspace — the plan's own words as the card's rows: one row
 * per step (its plain label) and what could not be done; a team request reads
 * as what, where, why and what is missing. Null for every other tool, and for
 * args that do not carry the shape (the generic rows then apply).
 */
function siteWorkspaceRows(
  toolName: string,
  args: Record<string, unknown>,
): PresentationField[] | null {
  if (toolName === "propose_site_change_set" && Array.isArray(args.steps)) {
    const steps = args.steps.filter(isRow);
    if (steps.length === 0) return null;
    const couldnt = Array.isArray(args.couldnt)
      ? args.couldnt.filter(isRow)
      : [];
    return gatedRows([
      ...steps.map((step, index): [string, unknown] => [
        `Step ${index + 1}`,
        step.label,
      ]),
      ...couldnt.map((item): [string, unknown] => ["Not done", item.what]),
    ]);
  }
  if (toolName === "propose_website_team_request" && isRow(args.where)) {
    const where = args.where;
    const page = where.page_path === ""
      ? "Home page"
      : typeof where.page_path === "string"
      ? `/${where.page_path}`
      : null;
    return gatedRows([
      ["What you want", args.what],
      [
        "Where",
        typeof where.section_label === "string" && where.section_label.trim()
          ? `${where.section_label.trim()}${page ? `, ${page}` : ""}`
          : page,
      ],
      ["Why", args.why],
      ["What is missing", args.missing_capability],
    ]);
  }
  return null;
}

// ---------------------------------------------------------------------------
// #4599 P5 (I-ARI-CARD-VALUES-FROM-FORMATTERS): per-tool card rows built only
// through formatters (words for codes, money, local date and time in the
// event's zone, names). These are the cards the Host app used to build from
// raw args; the app renders presentation.fields and nothing else.
// ---------------------------------------------------------------------------

type Row = [string, string | null | undefined];

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, MAX_VALUE)
    : null;
}

function words(key: string, value: unknown): string | null {
  return typeof value === "string" ? fieldWord(key, value.trim()) : null;
}

function money(minor: unknown, currency: unknown): string | null {
  return typeof minor === "number" && Number.isFinite(minor)
    ? formatMinorAmount(
      minor,
      typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency)
        ? currency.toUpperCase()
        : null,
    )
    : null;
}

function zoneOf(
  args: Record<string, unknown>,
  context: Record<string, unknown>,
): string | null {
  return typeof args.timezone === "string" && args.timezone.trim()
    ? args.timezone.trim()
    : typeof context.brand_timezone === "string"
    ? context.brand_timezone
    : null;
}

function timeOfDay(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(instant).toLowerCase();
}

/** "Tue 29 Dec 2026, 7:00 pm – 11:00 pm Lagos time" (the end's day if it differs). */
export function formatInstantRange(
  start: unknown,
  end: unknown,
  timezone: string | null,
): string | null {
  if (typeof start !== "string") return null;
  const from = formatInstant(start, timezone);
  if (!from) return null;
  if (typeof end !== "string") return from;
  const endInstant = new Date(end);
  if (Number.isNaN(endInstant.getTime())) return from;
  try {
    const zone = timezone ?? "UTC";
    const day = (value: Date) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(value);
    const startInstant = new Date(start);
    if (day(startInstant) === day(endInstant)) {
      const suffix = ` ${zoneCityLabel(timezone)}`;
      return `${from.slice(0, -suffix.length)} – ${
        timeOfDay(endInstant, zone)
      }${suffix}`;
    }
    const to = formatInstant(end, timezone);
    return to ? `${from} – ${to}` : from;
  } catch {
    return from;
  }
}

/** An RSVP's local date and times: "Sat 19 Dec 2026, 7:00 pm – 11:00 pm Lagos time". */
function formatLocalDayTimes(
  date: unknown,
  startTime: unknown,
  endTime: unknown,
  timezone: string | null,
): string | null {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return null;
  }
  const [y, m, d] = date.split("-").map(Number);
  const anchor = new Date(Date.UTC(y, m - 1, d, 12));
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(anchor).replace(/,/g, "");
  const clock = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    if (!match) return null;
    const hour = Number(match[1]);
    if (hour > 23 || Number(match[2]) > 59) return null;
    return `${hour % 12 === 0 ? 12 : hour % 12}:${match[2]} ${
      hour < 12 ? "am" : "pm"
    }`;
  };
  const from = clock(startTime);
  const to = clock(endTime);
  const times = from && to ? `${from} – ${to}` : from ?? "";
  return `${day}${times ? `, ${times}` : ""}${
    timezone ? ` ${zoneCityLabel(timezone)}` : ""
  }`;
}

const VISIBILITY_LABEL = "Who can find it";

/**
 * The zone row: "Lagos time, saved for Harmattan Club" when the confirm will
 * save it on the brand (#4599 choice 5); "Lagos time" when the card has no
 * date to carry it; otherwise none (the When row says it).
 */
function zoneRow(
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  whenShown: boolean,
): Row {
  const brand = text(context.timezone_saved_for);
  const zone = typeof args.timezone === "string" && args.timezone.trim()
    ? args.timezone.trim()
    : null;
  if (!zone) return ["Time zone", null];
  if (brand) return ["Time zone", `${zoneCityLabel(zone)}, saved for ${brand}`];
  return ["Time zone", whenShown ? null : zoneCityLabel(zone)];
}

function admissionRow(tickets: unknown): Row {
  if (!Array.isArray(tickets) || tickets.length === 0) return ["Admission", null];
  const rows = tickets.filter(isRow);
  const capacity = rows.reduce(
    (total, row) =>
      typeof row.capacity === "number" && Number.isInteger(row.capacity)
        ? total + row.capacity
        : total,
    0,
  );
  const allFree = rows.length > 0 && rows.every((row) => row.isFree === true);
  if (capacity > 0) {
    return ["Admission", `${capacity} guests${allFree ? " · Free" : ""}`];
  }
  return [
    "Tickets",
    `${rows.length} ticket type${rows.length === 1 ? "" : "s"}${
      allFree ? " · Free" : ""
    }`,
  ];
}

const SITE_EFFECT: Readonly<Record<string, string>> = Object.freeze({
  publish_site: "Changes your live website",
  rollback_site: "Changes your live website",
  create_site_preview: "Private preview, not live",
  propose_site_content_update: "Draft only, does not publish",
  propose_site_settings_update: "Draft only, does not publish",
  attach_approved_site_media: "Draft only, does not publish",
});

const PRESENTERS: Readonly<
  Record<
    string,
    (args: Record<string, unknown>, context: Record<string, unknown>) => Row[]
  >
> = Object.freeze({
  create_event: (args, context) => [
    ["When", formatInstantRange(args.start_at, args.end_at, zoneOf(args, context))],
    ["Where", text(args.location_text)],
    [VISIBILITY_LABEL, words("visibility", args.visibility)],
    zoneRow(args, context, typeof args.start_at === "string"),
    admissionRow(args.tickets),
    ["Description", text(args.description)],
  ],
  update_event: (args, context) => [
    ["Name", text(args.title)],
    ["When", formatInstantRange(args.start_at, args.end_at, zoneOf(args, context))],
    ["Where", text(args.location_text)],
    [VISIBILITY_LABEL, words("visibility", args.visibility)],
    ["Description", text(args.description)],
  ],
  create_rsvp: (args, context) => [
    [
      "When",
      formatLocalDayTimes(
        args.date,
        args.doors_open,
        args.ends_at,
        zoneOf(args, context),
      ),
    ],
    ["Where", text(args.location_text)],
    [
      VISIBILITY_LABEL,
      // The app's RSVP default when the host did not choose (#4764 S5).
      words("visibility", args.requested_visibility ?? "unlisted"),
    ],
    zoneRow(args, context, typeof args.date === "string"),
    [
      "Capacity",
      typeof args.capacity === "number" ? `${args.capacity} guests` : null,
    ],
    ["Description", text(args.description)],
  ],
  upsert_ticket_tier: (args, context) => {
    const currency = context.effective_currency;
    const before = money(context.current_price_cents, currency);
    const after = typeof context.proposed_price_cents === "number"
      ? context.proposed_price_cents === 0
        ? "Free"
        : money(context.proposed_price_cents, currency)
      : null;
    const capacity = (value: unknown) =>
      typeof value === "number" ? `${value}` : null;
    const argsPrice = typeof args.price_cents === "number"
      ? args.price_cents === 0 && args.is_free !== false
        ? "Free"
        : money(args.price_cents, args.currency ?? currency)
      : null;
    return [
      ["Ticket type", text(args.name) ?? text(context.tier_name)],
      ["Change", context.action === "create" ? "New ticket type" : context.action === "update" ? "Edit this ticket type" : null],
      ["Event", words("lifecycle", context.lifecycle)],
      [
        "Price",
        after
          ? before && before !== after ? `${before} → ${after}` : after
          : argsPrice,
      ],
      [
        "Capacity",
        context.proposed_capacity === null
          ? "Unlimited"
          : capacity(context.proposed_capacity)
          ? capacity(context.current_capacity) &&
              context.current_capacity !== context.proposed_capacity
            ? `${context.current_capacity} → ${context.proposed_capacity}`
            : capacity(context.proposed_capacity)
          : null,
      ],
      ["Sold", words("available_at", context.available_at)],
      [
        "Payouts",
        context.payout_ready === true
          ? "Ready"
          : context.payout_ready === false
          ? "Not needed"
          : null,
      ],
    ];
  },
  create_referral_offer: (args) => [
    ["Offer", text(args.name)],
    ["Who earns", words("audience", args.audience)],
    ["Reward", words("reward_kind", args.reward_kind) ?? text(args.perk_text)],
    [
      "Cash share",
      typeof args.share_bps === "number" ? `${args.share_bps / 100}%` : null,
    ],
    ["Applies to", words("scope_kind", args.scope_kind)],
    ["Budget", money(args.budget_minor, args.currency)],
  ],
  invite_brand_member: (args) => [
    ["Name", text(args.name)],
    ["Email", text(args.email)],
    ["Role", typeof args.role === "string" ? ARI_ROLE_WORDS[args.role] ?? null : null],
  ],
  invite_scanner: (args) => [
    ["Name", text(args.name)],
    ["Email", text(args.email)],
    ["Can scan", words("scope", args.scope)],
    ["Door payments", args.can_accept_payments === true ? "Allowed" : null],
  ],
  manage_brand_people: (args) => [
    ["Change", words("action", args.action)],
    ["Name", text(args.display_name)],
    ["Email", text(args.email)],
    ["Phone", text(args.phone_e164)],
  ],
  revoke_brand_member: (args) => [
    ["Name", text(args.name) ?? text(args.display_name)],
    ["Email", text(args.email)],
    ["Change", "Removes their access to this brand"],
  ],
  revoke_brand_invitation: (args) => [
    ["Email", text(args.email)],
    ["Change", "Cancels the invitation"],
  ],
  revoke_scanner_invitation: (args) => [
    ["Email", text(args.email)],
    ["Change", "Cancels the scanner invitation"],
  ],
  refund_order: (args, context) => [
    ["Refund total", money(context.refundable_total_cents, context.currency)],
    [
      "Lines",
      typeof context.line_count === "number" ? `${context.line_count}` : null,
    ],
    ["Reason", text(args.reason)],
  ],
  cancel_order: (args, context) => [
    ["Payment", words("payment_method", context.payment_method)],
    ["Reason", text(args.reason)],
  ],
  cancel_trip_booking: (args, context) => [
    [
      "Refund total",
      money(context.refund_total_cents, context.currency) ??
        "Worked out before anything is refunded",
    ],
    ["Reason", text(args.reason)],
  ],
  charge_installment_now: (args) => [["Reason", text(args.reason)]],
  manage_brand_discovery_currency: (args) => [
    [
      "Currency",
      typeof args.currency_code === "string" &&
        /^[A-Za-z]{3}$/.test(args.currency_code)
        ? args.currency_code.toUpperCase()
        : null,
    ],
    ["Change", words("action", args.action)],
    ["Decision", words("decision", args.decision)],
  ],
  set_pricing_switches: (args, context) =>
    (["tax", "mingla_fee", "service_fee"] as const).map((key): Row => {
      const label = key === "tax"
        ? "Tax"
        : key === "mingla_fee"
        ? "Mingla fee"
        : "Service fee";
      const after = words(key, args[key]);
      const before = words(key, context[`current_${key}`]);
      return [
        label,
        after ? before && before !== after ? `${before} → ${after}` : after : null,
      ];
    }),
  create_brand: (args) => {
    const country = typeof args.payout_country === "string"
      ? args.payout_country.trim().toUpperCase()
      : null;
    let countryName: string | null = null;
    try {
      countryName = country && /^[A-Z]{2}$/.test(country)
        ? new Intl.DisplayNames(["en"], { type: "region" }).of(country) ??
          null
        : null;
    } catch {
      countryName = null;
    }
    return [
      ["Name", text(args.name)],
      ["Bank country", countryName],
      ["Description", text(args.description)],
      ["Contact email", text(args.contact_email)],
    ];
  },
  ...Object.fromEntries(
    Object.entries(SITE_EFFECT).map(([tool, effect]) => [
      tool,
      (args: Record<string, unknown>): Row[] => [
        ["Page", words("page_role", args.page_role)],
        ["Exact change", text(args.change_summary)],
        ["Effect", effect],
      ],
    ]),
  ),
});

/** The tools whose card rows are built by a presenter (the rest: generic rows). */
export const PRESENTED_TOOLS: ReadonlySet<string> = new Set(
  Object.keys(PRESENTERS),
);

function presenterFields(
  toolName: string,
  args: Record<string, unknown>,
  context: Record<string, unknown>,
): PresentationField[] | null {
  const presenter = Object.prototype.hasOwnProperty.call(PRESENTERS, toolName)
    ? PRESENTERS[toolName]
    : null;
  if (!presenter) return null;
  return gatedRows(
    presenter(args, context).filter((row): row is [string, string] =>
      typeof row[1] === "string" && row[1].trim().length > 0
    ),
  );
}

// #3355: every registered write tool has owner words and a copy-gate-clean
// presentation (I-ARI-EVERY-WRITE-HAS-PRESENTATION, declared in
// supabase/functions/_shared/__tests__/issue_3355_turn_hygiene.implementor.test.ts).
export function buildProposalPresentation(
  toolName: string,
  args: Record<string, unknown>,
): ProposalPresentation {
  const copy = toolOwnerCopy(toolName);
  const clean = { ...args };
  const context = clean.__proposal_context;
  delete clean.__proposal_context;
  const brandZone = context !== null && typeof context === "object" &&
      !Array.isArray(context) &&
      typeof (context as Record<string, unknown>).brand_timezone === "string"
    ? (context as Record<string, unknown>).brand_timezone as string
    : null;
  const contextRow = context !== null && typeof context === "object" &&
      !Array.isArray(context)
    ? context as Record<string, unknown>
    : {};
  const workspaceRows = siteWorkspaceRows(toolName, clean) ??
    presenterFields(toolName, clean, contextRow);
  const planSummary = workspaceRows && toolName === "propose_site_change_set" &&
      typeof clean.summary === "string" && clean.summary.trim()
    ? clean.summary.trim().slice(0, 120)
    : null;
  const identity = identityOf(clean) ?? planSummary;
  // #3355: an engine proposal may name its own card ("Import 48 contacts").
  const flowTitle = flowTitleOf(context);
  const rawTitle = flowTitle ??
    (identity && isOwnerSafeValue(identity) ? identity : copy.title);
  const title = emitOwnerText("card_label", rawTitle, {
    fallback: copy.title,
    surface: "proposal_title",
  });
  // #3355 P7: an engine proposal whose rows are all written in plain words
  // shows only those (never raw arguments such as coordinates).
  const rowsOnly = context !== null && typeof context === "object" &&
    !Array.isArray(context) &&
    (context as Record<string, unknown>).flow_rows_only === true &&
    flowRows(context).length > 0;
  return {
    version: 1,
    verb: emitOwnerText("card_label", copy.verb, {
      fallback: "Review this change",
      surface: "proposal_verb",
    }),
    title,
    fields: withChangeRow(
      [
        ...(rowsOnly
          ? []
          : workspaceRows ?? presentationFields(clean, brandZone)),
        ...flowRows(context),
      ].slice(0, MAX_FIELDS),
      toolName,
      copy.verb,
    ),
  };
}

/**
 * #4599 P6: a registered write whose args give no readable row still says
 * what it does ("Change: Publish event"), so the card never falls back to
 * "Ari couldn't list the details". An unregistered tool gets no row: the
 * proposal is refused before any card (hasRegistryPresentation).
 */
function withChangeRow(
  fields: PresentationField[],
  toolName: string,
  verb: string,
): PresentationField[] {
  if (fields.length > 0 || !hasRegistryPresentation(toolName)) return fields;
  const value = emitOwnerText("card_value", verb, {
    surface: "proposal_change_row",
  });
  return value ? [{ label: "Change", value }] : fields;
}

function leadRank(label: string): number {
  return label === "When" ? 0 : isVisibilityLabel(label) ? 1 : 2;
}

function isVisibilityLabel(label: string): boolean {
  return label === "Visibility" || label === VISIBILITY_LABEL;
}

/** One sentence that makes a proposal card understandable on every client. */
export function proposalOwnerLead(
  toolName: string,
  args: Record<string, unknown>,
): string {
  const presentation = buildProposalPresentation(toolName, args);
  // #4599 (12-13 live check): the lead read like a form ("Review X: title X,
  // when mode Single, visibility Guest list only"). It names the item once,
  // skips rows that only restate it or say nothing to a host, and gives the
  // two facts worth reading before the card in plain words.
  const SKIP = new Set(["title", "name", "when mode"]);
  const fields = presentation.fields;
  const highlights = fields
    .filter((field) =>
      !SKIP.has(field.label.toLowerCase()) &&
      field.value !== presentation.title &&
      // A zone row is kept only when no other row already says it.
      !(field.label === "Time zone" &&
        fields.some((other) =>
          other !== field && other.value.includes(field.value)
        ))
    )
    // #4599 design §5: when and who can find it are the two facts worth
    // reading before the card; other rows only fill a free slot.
    .map((field, index) => ({ field, index }))
    .sort((a, b) =>
      leadRank(a.field.label) - leadRank(b.field.label) || a.index - b.index
    )
    .map(({ field }) => field)
    .slice(0, 2)
    // When reads before who can see it.
    .sort((a, b) =>
      Number(isVisibilityLabel(a.label)) - Number(isVisibilityLabel(b.label))
    )
    .map((field) =>
      isVisibilityLabel(field.label)
        ? field.value.charAt(0).toLowerCase() + field.value.slice(1)
        : field.label === "When"
        ? `starts ${field.value}`
        : `${field.label.toLowerCase()} ${field.value}`
    )
    .join(", ");
  return emitOwnerText(
    "reply",
    `Here's ${presentation.title}, ready to save${
      highlights ? `: ${highlights}` : ""
    }. Tap Confirm to save it, or Edit to change it.`,
    {
      fallback: "Review this change. Confirm to save it.",
      surface: "proposal_lead",
    },
  );
}

/** The receipt title after a write saved. */
export function receiptTitle(toolName: string): string {
  return emitOwnerText("card_label", toolOwnerCopy(toolName).done, {
    fallback: "Saved in Mingla",
    surface: "receipt_title",
  });
}

/** Attach the presentation to proposal args (server-owned context). */
export function withProposalPresentation(
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const context = args.__proposal_context !== null &&
      typeof args.__proposal_context === "object" &&
      !Array.isArray(args.__proposal_context)
    ? args.__proposal_context as Record<string, unknown>
    : {};
  return {
    ...args,
    __proposal_context: {
      ...context,
      presentation: buildProposalPresentation(toolName, args),
    },
  };
}
