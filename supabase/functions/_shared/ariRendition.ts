// #3355 — server-owned Ari structured-response adapter.
//
// The installed client advertises the bounded vocabulary it can render. The
// server emits only that vocabulary and always keeps ordinary message text as
// the compatibility fallback. Tool/model output is untrusted: this module
// selects short presentation-safe facts and never turns result data into an
// executable action.

import {
  ARI_ENUM_WORDS,
  ARI_ROLE_KEYS,
  ARI_ROLE_WORDS,
  asksAboutBrands,
  isMinorUnitKey,
  isOwnerSafe,
  isOwnerSafeValue,
  ownerValueViolations,
} from "./ariOwnerCopy.ts";
import { emitOwnerText } from "./ariOwnerEmit.ts";
import { eventSettingsEvidence } from "./ariAnswerShape.ts";
import {
  eventListCard,
  eventSalesCard,
  formatCurrencyMinor,
  INTERNAL_REASONING_TOOLS,
} from "./ariEventCards.ts";
import {
  buildProposalDiffBlocks,
  buildProposalPresentation,
  buildProposalPreviewBlock,
  formatInstant,
  receiptTitle,
  zoneCityLabel,
} from "./ariPresentation/registry.ts";

export const ARI_RENDITION_SCHEMA_VERSION = 2 as const;
export const ARI_RENDITION_BLOCK_VERSION = 1 as const;
export const ARI_RENDITION_ACTION_VERSION = 1 as const;

export const ARI_RENDITION_BLOCK_TYPES = [
  "paragraph",
  "list",
  "key_value",
  "metrics",
  "table",
  "timeline",
  "progress",
  "choices",
  "input",
  "code",
  "sources",
  "callout",
] as const;

export type AriRenditionBlockType = typeof ARI_RENDITION_BLOCK_TYPES[number];
export type AriExtraRenditionBlockType =
  | "diff"
  | "checklist"
  | "preview"
  | "event_list";

export interface AriUiCapabilitiesV2 {
  protocol_version: 2;
  max_schema_version: 2;
  block_version: 1;
  action_version: 1;
  block_types: AriRenditionBlockType[];
  graphic_types: string[];
  platform: "ios" | "android" | "web" | "unknown";
  app_version: string;
  runtime_version: string | null;
  /** #4637 — optional additive client features; unknown/invalid keys drop. */
  features?: {
    batch?: 1;
    activity_detail?: 1;
    work_trail?: 1;
    stream?: 1;
    extra_blocks?: AriExtraRenditionBlockType[];
    metric_series?: 1;
  };
}

export interface AriRenditionV2 {
  schema_version: 2;
  rendition_id: string;
  kind: string;
  eyebrow?: string;
  title: string;
  body: string;
  tone?: "default" | "warning" | "danger" | "success";
  state?:
    | "loading"
    | "transitioning"
    | "ready"
    | "submitted"
    | "error"
    | "disabled";
  transition_label?: string;
  /** #4599 R4: how much of the whole a list card shows ("50 of 76"). */
  count_label?: string;
  graphic?: "event" | "media" | "site" | "research" | "social";
  blocks: Record<string, unknown>[];
  actions?: Record<string, unknown>[];
}

/**
 * #2830 — the field of an `input` block. `kind` selects the Host control that
 * matches the real form: `phone` is the Brand details country chip plus a
 * local-number box (`countryIso` pre-selects the chip; `countryPlaceholder`
 * shows "Choose country" while nobody has chosen one). The Host sends the
 * chip's country back as "Country: XX" in the submission. Older clients
 * ignore `kind` and render a plain text box.
 */
export const ARI_RENDITION_INPUT_KINDS = [
  "text",
  "email",
  "url",
  "phone",
] as const;

export interface AriRenditionInputFieldV1 {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  editable?: boolean;
  confirmationPhrase?: string;
  kind?: typeof ARI_RENDITION_INPUT_KINDS[number];
  countryIso?: string;
  countryPlaceholder?: string;
}

export function isAriRenditionInputField(
  value: unknown,
): value is AriRenditionInputFieldV1 {
  const field = value !== null && typeof value === "object" &&
      !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
  if (
    !field || typeof field.id !== "string" || !field.id ||
    typeof field.label !== "string" || !field.label ||
    field.label.length > 100 || typeof field.value !== "string" ||
    field.value.length > 1000
  ) return false;
  if (
    field.kind !== undefined &&
    !(ARI_RENDITION_INPUT_KINDS as readonly unknown[]).includes(field.kind)
  ) return false;
  if (field.countryIso !== undefined) {
    if (
      field.kind !== "phone" || typeof field.countryIso !== "string" ||
      !/^[A-Z]{2}$/.test(field.countryIso)
    ) return false;
  }
  if (
    field.countryPlaceholder !== undefined &&
    (field.kind !== "phone" || typeof field.countryPlaceholder !== "string" ||
      field.countryPlaceholder.length > 40)
  ) return false;
  return true;
}

const PLATFORM_SET = new Set(["ios", "android", "web", "unknown"]);
const MAX_BLOCKS = 18;
const MAX_ROWS = 12;
const MAX_TEXT = 500;
const MAX_BODY = 1_500;
const PUBLIC_RESEARCH_TOOLS = new Set([
  "search_public_web",
  "read_public_url",
  "inspect_public_social_profile",
  "fetch_public_listing_page",
]);
const READ_TITLES: Readonly<Record<string, { title: string; body: string }>> = {
  list_events: {
    title: "Your events",
    body: "Here are the events Ari found in your workspace.",
  },
  list_brands: {
    title: "Your brands",
    body: "Here are the brands available to you in Mingla.",
  },
  search_public_web: {
    title: "Public research",
    body: "Here is what Ari found in public sources.",
  },
  read_public_url: {
    title: "Page research",
    body: "Here is a summary of the public page Ari read.",
  },
  inspect_public_social_profile: {
    title: "Public profile research",
    body: "Here is what Ari could verify from the public profile.",
  },
  fetch_public_listing_page: {
    title: "Listing research",
    body: "Here is what Ari found on the public listing page.",
  },
};
const SENSITIVE_KEY =
  /(token|secret|password|credential|authorization|cookie|private[_-]?key|ssn|bank|account[_-]?number)/i;
const IDENTIFIER_KEY = /(^|_)(id|uuid)$/i;
const INTERNAL_METADATA_KEY =
  /^(checked_at|fetched_at|retrieved_at|generated_at|fresh_at|cache_hit|cache_key|trace_id|request_id)$/i;
// #3355 P1 (D-5): concurrency and audit plumbing is never an owner row.
const PLUMBING_KEY =
  /revision|version|hash|digest|fingerprint|checksum|etag|nonce|idempotency|operation_(id|key)|confirm_phrase|^why$|^cites$|^expected_|^__/i;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function boundedText(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function boundedStringArray(value: unknown, maxItems: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const values = value.map((item) => boundedText(item, 80));
  return values.every((item): item is string => item !== null) ? values : null;
}

/** Strictly parse the client advertisement; malformed input becomes text-only. */
export function parseAriUiCapabilities(
  value: unknown,
): AriUiCapabilitiesV2 | null {
  const raw = record(value);
  if (
    !raw || raw.protocol_version !== 2 || raw.max_schema_version !== 2 ||
    raw.block_version !== 1 || raw.action_version !== 1 ||
    !PLATFORM_SET.has(raw.platform as string)
  ) return null;
  const blockTypes = boundedStringArray(
    raw.block_types,
    ARI_RENDITION_BLOCK_TYPES.length,
  );
  const graphicTypes = boundedStringArray(raw.graphic_types, 12);
  const appVersion = boundedText(raw.app_version, 32);
  const runtimeVersion = raw.runtime_version === null
    ? null
    : boundedText(raw.runtime_version, 64);
  if (
    !blockTypes || !graphicTypes || !appVersion ||
    runtimeVersion === null && raw.runtime_version !== null
  ) {
    return null;
  }
  if (!ARI_RENDITION_BLOCK_TYPES.every((type) => blockTypes.includes(type))) {
    return null;
  }
  const rawFeatures = record(raw.features);
  const extraBlocks = boundedStringArray(rawFeatures?.extra_blocks, 8)?.filter(
    (type): type is AriExtraRenditionBlockType =>
      type === "diff" || type === "checklist" || type === "preview" ||
      type === "event_list",
  );
  const features: NonNullable<AriUiCapabilitiesV2["features"]> = {
    ...(rawFeatures?.batch === 1 ? { batch: 1 } : {}),
    ...(rawFeatures?.activity_detail === 1 ? { activity_detail: 1 } : {}),
    ...(rawFeatures?.work_trail === 1 ? { work_trail: 1 } : {}),
    ...(rawFeatures?.stream === 1 ? { stream: 1 } : {}),
    ...(extraBlocks && extraBlocks.length > 0
      ? { extra_blocks: [...new Set(extraBlocks)] }
      : {}),
    ...(rawFeatures?.metric_series === 1 ? { metric_series: 1 } : {}),
  };
  return {
    protocol_version: 2,
    max_schema_version: 2,
    block_version: 1,
    action_version: 1,
    block_types: blockTypes as AriRenditionBlockType[],
    graphic_types: graphicTypes,
    platform: raw.platform as AriUiCapabilitiesV2["platform"],
    app_version: appVersion,
    runtime_version: runtimeVersion,
    ...(Object.keys(features).length > 0 ? { features } : {}),
  };
}

export function ariRenditionsEnabled(
  envValue = Deno.env.get("ARI_RENDITION_V2_ENABLED"),
): boolean {
  return envValue !== "false" && envValue !== "0";
}

export function canRenderAriV2(
  capabilities: AriUiCapabilitiesV2 | null,
  envValue?: string,
): capabilities is AriUiCapabilitiesV2 {
  return capabilities !== null && ariRenditionsEnabled(envValue);
}

function humanize(value: string): string {
  return value.replace(/_/g, " ").replace(
    /\b\w/g,
    (letter) => letter.toUpperCase(),
  );
}

/** #4599 W4: what a generic card knows when it formats a value. */
interface CardValueContext {
  /** The brand's currency, for a row with none of its own. */
  currency: string | null;
  /** The row the value sits on (its currency, its time zone). */
  row?: Record<string, unknown> | null;
}

function rowCurrency(ctx: CardValueContext | undefined): string | null {
  for (const key of ["currency", "currency_code", "default_currency"]) {
    const value = ctx?.row?.[key];
    if (typeof value === "string" && /^[A-Za-z]{3}$/.test(value)) {
      return value.toUpperCase();
    }
  }
  return ctx?.currency && /^[A-Za-z]{3}$/.test(ctx.currency)
    ? ctx.currency.toUpperCase()
    : null;
}

function rowTimezone(ctx: CardValueContext | undefined): string | null {
  for (const key of ["timezone", "default_timezone", "time_zone"]) {
    const value = ctx?.row?.[key];
    if (typeof value === "string" && value.includes("/")) return value;
  }
  return null;
}

/** "Price Cents" → "Price"; "Amount Minor" → "Amount". */
function cardLabel(key: string): string {
  return humanize(
    key.replace(/_(?:cents|minor)$/i, "").replace(/^amount_minor$/i, "amount"),
  );
}

const ISO_VALUE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * #4599 W4 (spec §2, I-ARI-NO-RAW-VALUES): a generic card shows a value only
 * after it is put into words; anything still raw is dropped.
 * - slugs, handles and system keys or codes are dropped;
 * - minor-unit amounts show as money in the row's or brand's currency;
 * - IANA zones show as "Lagos time"; ISO dates in the row's zone;
 * - role keys and engine enums show as words, or are dropped.
 */
function safePrimitive(
  key: string,
  value: unknown,
  ctx?: CardValueContext,
): string | null {
  if (
    SENSITIVE_KEY.test(key) || IDENTIFIER_KEY.test(key) ||
    INTERNAL_METADATA_KEY.test(key) || PLUMBING_KEY.test(key) ||
    /(url|link|source)$/i.test(key) ||
    /(?:^|_)slug$|^capability_key$|_key$|_code$/i.test(key) ||
    // A handle shows only as the @handle a person uses.
    (/^handle$/i.test(key) &&
      !(typeof value === "string" && value.startsWith("@")))
  ) return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && Number.isFinite(value)) {
    if (isMinorUnitKey(key)) {
      const currency = rowCurrency(ctx);
      return currency
        ? formatCurrencyMinor(value, currency, "en", "narrowSymbol")
        : null;
    }
    return String(value);
  }
  const text = boundedText(value, 220);
  if (text === null) return null;
  if (isMinorUnitKey(key)) {
    const currency = rowCurrency(ctx);
    const minor = Number(text.replace(/,/g, ""));
    return currency && Number.isFinite(minor)
      ? formatCurrencyMinor(minor, currency, "en", "narrowSymbol")
      : null;
  }
  if (/^[A-Z][A-Za-z]+\/[A-Za-z_+\/-]+$/.test(text)) {
    return ownerValueViolations(text).includes("iana_zone")
      ? zoneCityLabel(text)
      : text;
  }
  if (ISO_VALUE.test(text)) return formatInstant(text, rowTimezone(ctx));
  if (/^role$|_role$/i.test(key) || ARI_ROLE_KEYS.has(text)) {
    return ARI_ROLE_WORDS[text] ?? null;
  }
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(text)) {
    return ARI_ENUM_WORDS[text] ?? null;
  }
  if (
    /^(?:visibility|status|state|kind|type|mode|event_type|when_mode)$/i
      .test(key) && /^[a-z]+$/.test(text)
  ) return ARI_ENUM_WORDS[text] ?? null;
  return isOwnerSafeValue(text, key) ? text : null;
}

function safeRows(
  value: unknown,
  currency: string | null = null,
): { label: string; value: string }[] {
  const source = record(value);
  if (!source) return [];
  const rows: { label: string; value: string }[] = [];
  const visit = (
    prefix: string,
    entry: unknown,
    depth: number,
    row: Record<string, unknown>,
  ): void => {
    if (rows.length >= MAX_ROWS) return;
    const primitive = safePrimitive(prefix, entry, { currency, row });
    if (primitive !== null) {
      const label = cardLabel(prefix);
      if (isOwnerSafe(label, "label")) rows.push({ label, value: primitive });
      return;
    }
    if (depth >= 1 || SENSITIVE_KEY.test(prefix)) return;
    const nested = record(entry);
    if (!nested) return;
    for (const [key, child] of Object.entries(nested)) {
      if (rows.length >= MAX_ROWS) break;
      visit(key, child, depth + 1, nested);
    }
  };
  for (const [key, entry] of Object.entries(source)) {
    visit(key, entry, 0, source);
  }
  return rows;
}

function safeList(value: unknown, currency: string | null = null): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_ROWS).map((item) => {
    if (typeof item === "string") {
      const text = boundedText(item, 220);
      return text !== null && isOwnerSafeValue(text) ? text : null;
    }
    // The first three FORMATTED fields: a dropped value never lets another
    // raw field into the line.
    const rows = safeRows(item, currency);
    return rows.length > 0
      ? rows.slice(0, 3).map((row) => `${row.label}: ${row.value}`).join(" · ")
      : null;
  }).filter((item): item is string => item !== null);
}

export type AriAnswerShape =
  | "prose"
  | "metrics"
  | "table"
  | "list"
  | "checklist"
  | "preview"
  | "diff";

type ReadShape = "metrics" | "table" | "list" | "checklist";

/** #4637 Wave 3 — the server, never the model, chooses a read's data shape. */
export const READ_TOOL_SHAPE: Readonly<Record<string, ReadShape>> = Object
  .freeze({
    get_brand_analytics: "metrics",
    get_listing_conversion: "metrics",
    get_reservation_metrics: "metrics",
    get_growth_tool_report: "metrics",
    get_brand_readiness: "checklist",
    list_events: "list",
    list_discounts: "list",
    list_ticket_types: "table",
  });

interface MetricDescriptor {
  path: readonly string[];
  label: string;
  format?: "integer" | "decimal" | "percent" | "currency_map";
  good?: "up" | "down";
}

const METRIC_FIELDS: Readonly<Record<string, readonly MetricDescriptor[]>> = {
  get_brand_analytics: [
    {
      path: ["conversion", "customers_driven_30d"],
      label: "Customers · 30 days",
      format: "integer",
    },
    {
      path: ["conversion", "customers_driven_lifetime"],
      label: "Customers · all time",
      format: "integer",
    },
    {
      path: ["conversion", "value_cents_30d"],
      label: "Value · 30 days",
      format: "currency_map",
    },
    {
      path: ["conversion", "value_cents_lifetime"],
      label: "Value · all time",
      format: "currency_map",
    },
    { path: ["venue", "order_count"], label: "Orders", format: "integer" },
    {
      path: ["venue", "rev7d_by_currency"],
      label: "Revenue · 7 days",
      format: "currency_map",
    },
  ],
  get_listing_conversion: [
    {
      path: ["conversion", "mingla_drove_count"],
      label: "Customers from Mingla",
      format: "integer",
    },
    {
      path: ["conversion", "value_cents"],
      label: "Value from Mingla",
      format: "currency_map",
    },
  ],
  get_reservation_metrics: [
    {
      path: ["metrics", "covers_30d"],
      label: "Covers · 30 days",
      format: "integer",
    },
    {
      path: ["metrics", "covers_lifetime"],
      label: "Covers · all time",
      format: "integer",
    },
    {
      path: ["metrics", "avg_party_size"],
      label: "Average party",
      format: "decimal",
    },
    {
      path: ["metrics", "no_show_rate"],
      label: "No-show rate",
      format: "percent",
      good: "down",
    },
    {
      path: ["metrics", "value_cents_30d"],
      label: "Value · 30 days",
      format: "currency_map",
    },
  ],
};

function atPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    current = record(current)?.[key];
  }
  return current;
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const nested = record(value)?.value;
  return typeof nested === "number" && Number.isFinite(nested) ? nested : null;
}

function formattedMetric(
  raw: unknown,
  descriptor: MetricDescriptor,
  locale: string,
  fallbackCurrency: string | null,
): { value: string; numeric: number } | null {
  if (descriptor.format === "currency_map") {
    const currencies = record(raw);
    const pair = currencies
      ? Object.entries(currencies).find((entry) =>
        typeof entry[1] === "number" && Number.isFinite(entry[1])
      )
      : null;
    const numeric = pair ? Number(pair[1]) : numericValue(raw);
    const currency = pair?.[0] ?? fallbackCurrency;
    const value = numeric !== null && currency
      ? formatCurrencyMinor(numeric, currency, locale)
      : null;
    return value && numeric !== null ? { value, numeric } : null;
  }
  const numeric = numericValue(raw);
  if (numeric === null) return null;
  if (descriptor.format === "percent") {
    const percent = Math.abs(numeric) <= 1 ? numeric * 100 : numeric;
    return {
      numeric,
      value: `${
        new Intl.NumberFormat(locale || "en", {
          maximumFractionDigits: 1,
        }).format(percent)
      }%`,
    };
  }
  return {
    numeric,
    value: new Intl.NumberFormat(locale || "en", {
      maximumFractionDigits: descriptor.format === "integer" ? 0 : 2,
    }).format(numeric),
  };
}

function metricChange(
  raw: unknown,
  current: number,
  good: "up" | "down" | undefined,
): {
  detail?: string;
  delta?: Record<string, unknown>;
  series?: Record<string, unknown>;
} {
  const source = record(raw);
  const previous = typeof source?.previous === "number" &&
      Number.isFinite(source.previous)
    ? source.previous
    : null;
  const periodLabel = boundedText(source?.period_label, 80) ??
    "previous period";
  const points = Array.isArray(source?.series)
    ? source.series.filter((point): point is number =>
      typeof point === "number" && Number.isFinite(point)
    ).slice(0, 30)
    : [];
  const percent = previous !== null && previous !== 0
    ? Math.round(((current - previous) / Math.abs(previous)) * 1_000) / 10
    : null;
  const direction = percent === null || percent === 0
    ? "flat"
    : percent > 0
    ? "up"
    : "down";
  return {
    ...(percent !== null
      ? {
        detail: direction === "flat"
          ? `Flat on ${periodLabel}`
          : `${direction === "up" ? "Up" : "Down"} ${
            Math.abs(percent)
          }% on ${periodLabel}`,
        delta: {
          direction,
          percent: Math.abs(percent),
          period_label: periodLabel,
          ...(good ? { good } : {}),
        },
      }
      : {}),
    ...(points.length >= 2
      ? { series: { points, period_label: periodLabel } }
      : {}),
  };
}

function metricsBlock(args: {
  toolName: string;
  result: unknown;
  locale: string;
  currency: string | null;
  includeSeries: boolean;
}): Record<string, unknown> | null {
  const descriptors = METRIC_FIELDS[args.toolName] ?? [];
  const items = descriptors.flatMap((descriptor, index) => {
    const raw = atPath(args.result, descriptor.path);
    const formatted = formattedMetric(
      raw,
      descriptor,
      args.locale,
      args.currency,
    );
    if (!formatted) return [];
    const change = metricChange(raw, formatted.numeric, descriptor.good);
    return [{
      id: `metric-${index + 1}`,
      label: descriptor.label,
      value: formatted.value,
      ...(change.detail ? { detail: change.detail } : {}),
      ...(change.delta ? { delta: change.delta } : {}),
      ...(args.includeSeries && change.series ? { series: change.series } : {}),
    }];
  }).slice(0, 8);
  return items.length >= 2
    ? { type: "metrics", version: 1, id: "read-metrics", items }
    : null;
}

function parallelRows(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  const top = record(result);
  if (!top) return [];
  for (
    const key of [
      "events",
      "items",
      "rows",
      "tiers",
      "tickets",
      "discounts",
      "results",
    ]
  ) {
    if (Array.isArray(top[key])) return top[key] as unknown[];
  }
  return [];
}

function tableBlock(
  result: unknown,
  currency: string | null = null,
): Record<string, unknown> | null {
  const rows = parallelRows(result).slice(0, 20);
  if (rows.length < 2) return null;
  const objects = rows.map(record);
  if (objects.some((row) => row === null)) return null;
  const candidateKeys = [
    ...new Set(
      objects.flatMap((row) => Object.keys(row ?? {})),
    ),
  ].filter((key) =>
    !SENSITIVE_KEY.test(key) && !IDENTIFIER_KEY.test(key) &&
    !INTERNAL_METADATA_KEY.test(key) && !PLUMBING_KEY.test(key)
  ).filter((key) =>
    objects.some((row) =>
      safePrimitive(key, row?.[key], { currency, row }) !== null
    )
  ).slice(0, 6);
  if (candidateKeys.length < 2) return null;
  const columns = candidateKeys.map((key) => ({
    id: key,
    label: cardLabel(key),
  }));
  const tableRows = objects.flatMap((row, index) => {
    if (!row) return [];
    const cells: Record<string, string> = {};
    for (const key of candidateKeys) {
      const value = safePrimitive(key, row[key], { currency, row });
      if (value === null) return [];
      cells[key] = value;
    }
    return [{ id: `row-${index + 1}`, cells }];
  });
  return tableRows.length >= 2
    ? { type: "table", version: 1, id: "read-table", columns, rows: tableRows }
    : null;
}

function listBlock(
  result: unknown,
  currency: string | null = null,
): Record<string, unknown> | null {
  const rows = parallelRows(result);
  if (rows.length < 3) return null;
  const visible = safeList(rows.slice(0, 12), currency);
  if (visible.length < 3) return null;
  if (rows.length > 12) visible.push(`and ${rows.length - 12} more`);
  return {
    type: "list",
    version: 1,
    id: "read-list",
    style: "bullet",
    items: visible,
  };
}

function checklistBlocks(
  result: unknown,
  capabilities: AriUiCapabilitiesV2,
): Record<string, unknown>[] | null {
  const rawItems = record(result)?.items;
  if (!Array.isArray(rawItems)) return null;
  const items = rawItems.slice(0, 12).flatMap((entry, index) => {
    const item = record(entry);
    const label = boundedText(item?.label, 120);
    if (!item || !label) return [];
    const done = item.severity === "done" ||
      ["verified", "complete", "done"].includes(String(item.state));
    const blocked = !done &&
      (item.blocks_action === true || item.severity === "blocking");
    const detail = boundedText(item.value_preview, 240) ??
      boundedText(record(item.fix)?.route_label, 240) ?? undefined;
    return [{
      id: `check-${index + 1}`,
      label,
      state: done ? "done" : blocked ? "blocked" : "todo",
      ...(detail ? { detail } : {}),
    }];
  });
  if (items.length === 0) return null;
  if (capabilities.features?.extra_blocks?.includes("checklist")) {
    return [{ type: "checklist", version: 1, id: "read-checklist", items }];
  }
  return [{
    type: "timeline",
    version: 1,
    id: "read-checklist-fallback",
    items: items.map((item) => ({
      id: item.id,
      label: item.label,
      detail: item.detail ?? (item.state === "done" ? "Ready" : "Still needed"),
      state: item.state === "done"
        ? "done"
        : item.state === "blocked"
        ? "active"
        : "queued",
    })),
  }];
}

function shapedReadBlocks(args: {
  toolName: string;
  result: unknown;
  capabilities: AriUiCapabilitiesV2;
  preferComparison: boolean;
  locale: string;
  currency: string | null;
}): { shape: AriAnswerShape; blocks: Record<string, unknown>[] } | null {
  let shape = READ_TOOL_SHAPE[args.toolName];
  if (args.toolName === "list_events" && args.preferComparison) shape = "table";
  try {
    if (shape === "metrics") {
      const block = metricsBlock({
        ...args,
        includeSeries: args.capabilities.features?.metric_series === 1,
      });
      return block ? { shape, blocks: [block] } : null;
    }
    if (shape === "table") {
      const block = tableBlock(args.result, args.currency);
      return block ? { shape, blocks: [block] } : null;
    }
    if (shape === "list") {
      const block = listBlock(args.result, args.currency);
      return block ? { shape, blocks: [block] } : null;
    }
    if (shape === "checklist") {
      const blocks = checklistBlocks(args.result, args.capabilities);
      return blocks ? { shape, blocks } : null;
    }
  } catch {
    // A card is optional. Prose remains the answer when shaping fails.
  }
  return null;
}

function findHttpsSources(
  value: unknown,
): { id: string; label: string; url: string }[] {
  const found: { id: string; label: string; url: string }[] = [];
  const seen = new Set<string>();
  const visit = (entry: unknown, depth: number): void => {
    if (depth > 3 || found.length >= 8) return;
    if (Array.isArray(entry)) {
      entry.slice(0, 16).forEach((item) => visit(item, depth + 1));
      return;
    }
    const object = record(entry);
    if (!object) return;
    for (const [key, child] of Object.entries(object)) {
      if (found.length >= 8) break;
      if (typeof child === "string" && /(url|source|link)$/i.test(key)) {
        try {
          const parsed = new URL(child);
          if (parsed.protocol !== "https:" || seen.has(parsed.toString())) {
            continue;
          }
          seen.add(parsed.toString());
          found.push({
            id: `source-${found.length + 1}`,
            label: boundedText(
              object.title ?? object.label ?? object.name,
              120,
            ) ?? parsed.hostname.replace(/^www\./, ""),
            url: parsed.toString(),
          });
        } catch {
          // Invalid URLs never reach the presentation contract.
        }
      } else if (child !== null && typeof child === "object") {
        visit(child, depth + 1);
      }
    }
  };
  visit(value, 0);
  return found;
}

function resultBlocks(
  result: unknown,
  isResearch: boolean,
  currency: string | null = null,
): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  const rows = safeRows(result, currency);
  if (rows.length > 0) {
    blocks.push({ type: "key_value", version: 1, id: "facts", rows });
  }
  const top = record(result);
  if (top) {
    for (const [key, value] of Object.entries(top)) {
      if (blocks.length >= MAX_BLOCKS - 2) break;
      const items = safeList(value, currency);
      if (items.length > 0) {
        blocks.push({
          type: "list",
          version: 1,
          id: `list-${blocks.length + 1}`,
          title: humanize(key),
          style: "bullet",
          items,
        });
      }
    }
  } else {
    const primitive = safePrimitive("result", result);
    if (primitive) {
      blocks.push({
        type: "paragraph",
        version: 1,
        id: "result",
        text: primitive,
      });
    }
  }
  if (isResearch) {
    const sources = findHttpsSources(result);
    if (sources.length > 0) {
      blocks.push({
        type: "sources",
        version: 1,
        id: "sources",
        items: sources,
      });
    }
    blocks.push({
      type: "callout",
      version: 1,
      id: "freshness",
      tone: "default",
      title: "Checked just now",
      body:
        "Public information can change. Open a source to verify current details.",
    });
  }
  return blocks.slice(0, MAX_BLOCKS);
}

function graphicFor(toolName: string): AriRenditionV2["graphic"] | undefined {
  if (/(social|instagram|tiktok|youtube|creator)/.test(toolName)) {
    return "social";
  }
  if (/(research|search|competitor|market|report)/.test(toolName)) {
    return "research";
  }
  if (/(site|website)/.test(toolName)) return "site";
  if (/(media|cover|video|photo|image)/.test(toolName)) return "media";
  if (/(event|trip|experience|rsvp)/.test(toolName)) return "event";
  return undefined;
}

const UUID_VALUE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function receiptScalar(value: unknown, humanizeValue = false): string | null {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const text = boundedText(value, 220);
  if (!text || UUID_VALUE.test(text) || /^https?:\/\//i.test(text)) return null;
  const ownerRaw = emitOwnerText("card_value", text);
  if (!ownerRaw) return null;
  const ownerValue = emitOwnerText(
    "card_value",
    humanizeValue ? humanize(ownerRaw) : ownerRaw,
  );
  return ownerValue || null;
}

function ownerReceiptBlocks(
  blocks: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  return blocks.flatMap((block) => {
    if (block.type === "key_value" && Array.isArray(block.rows)) {
      const rows = block.rows.flatMap((raw) => {
        const row = record(raw);
        const label = emitOwnerText("card_label", String(row?.label ?? ""));
        const value = emitOwnerText("card_value", String(row?.value ?? ""));
        return label && value ? [{ ...row, label, value }] : [];
      });
      return rows.length > 0 ? [{ ...block, rows }] : [];
    }
    if (block.type === "callout") {
      const title = emitOwnerText(
        "card_label",
        String(block.title ?? ""),
        { fallback: "Next" },
      );
      const body = emitOwnerText("reply", String(block.body ?? ""), {
        fallback: "Review the saved details before continuing.",
        surface: "receipt_callout",
      });
      return [{ ...block, title, body }];
    }
    if (block.type === "paragraph") {
      return [{
        ...block,
        text: emitOwnerText("reply", String(block.text ?? ""), {
          surface: "receipt_paragraph",
        }),
      }];
    }
    return [block];
  });
}

function genericReceiptRows(
  result: unknown,
): { label: string; value: string }[] {
  const top = record(result);
  if (!top) return [];
  const candidates: Record<string, unknown>[] = [top];
  for (
    const key of ["event", "brand", "experience", "tier", "campaign", "page"]
  ) {
    const nested = record(top[key]);
    if (nested) candidates.push(nested);
  }
  const rows: { label: string; value: string }[] = [];
  const seen = new Set<string>();
  for (const source of candidates) {
    for (
      const key of [
        "title",
        "name",
        "status",
        "visibility",
        "state",
        "currency",
        "amount",
        "total",
        "quantity",
        "count",
      ]
    ) {
      if (seen.has(key)) continue;
      const value = receiptScalar(
        source[key],
        ["status", "visibility", "state"].includes(key),
      );
      if (!value) continue;
      seen.add(key);
      rows.push({ label: humanize(key), value });
      if (rows.length >= 6) return rows;
    }
  }
  return rows;
}

function ticketTierReceiptRows(
  result: unknown,
): { label: string; value: string }[] {
  const top = record(result);
  if (!top) return [];
  const tier = record(top.tier) ??
    (Array.isArray(top.tiers) ? record(top.tiers[0]) : null) ?? top;
  const rows: { label: string; value: string }[] = [];
  const name = receiptScalar(tier.name);
  if (name) rows.push({ label: "Name", value: name });

  const isFree = tier.isFree === true || tier.is_free === true;
  const currency = receiptScalar(top.effective_currency ?? top.currency);
  const priceCents = typeof tier.price_cents === "number" &&
      Number.isFinite(tier.price_cents)
    ? tier.price_cents
    : typeof tier.priceGbp === "number" && Number.isFinite(tier.priceGbp)
    ? Math.round(tier.priceGbp * 100)
    : null;
  if (isFree) {
    rows.push({ label: "Price", value: "Free" });
  } else if (priceCents !== null) {
    const amount = new Intl.NumberFormat("en", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(priceCents / 100);
    rows.push({
      label: "Price",
      value: currency ? `${currency} ${amount}` : amount,
    });
  }

  if (tier.isUnlimited === true || tier.is_unlimited === true) {
    rows.push({ label: "Capacity", value: "Unlimited" });
  } else if (
    typeof tier.capacity === "number" &&
    Number.isInteger(tier.capacity) && tier.capacity > 0
  ) {
    rows.push({ label: "Capacity", value: String(tier.capacity) });
  } else if (
    typeof tier.quantity_total === "number" &&
    Number.isInteger(tier.quantity_total) && tier.quantity_total > 0
  ) {
    rows.push({ label: "Capacity", value: String(tier.quantity_total) });
  }

  const visibility = tier.is_disabled === true
    ? "Disabled"
    : tier.is_hidden === true
    ? "Hidden"
    : receiptScalar(tier.visibility, true) ?? "Public";
  rows.push({ label: "Visibility", value: visibility });
  return rows.slice(0, 6);
}

function formatEventSchedule(
  startAt: unknown,
  endAt: unknown,
  timezone: unknown,
): string | null {
  const start = boundedText(startAt, 80);
  const zone = boundedText(timezone, 100);
  if (!start || !zone) return null;
  const instant = new Date(start);
  if (Number.isNaN(instant.getTime())) return null;
  try {
    const formatDateTime = (value: Date) =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        ...(zone === "Africa/Lagos" ? {} : { timeZoneName: "short" as const }),
      }).format(value);
    const startText = `${formatDateTime(instant)}${
      zone === "Africa/Lagos" ? " WAT" : ""
    }`;
    const end = boundedText(endAt, 80);
    if (!end) return startText;
    const endInstant = new Date(end);
    if (Number.isNaN(endInstant.getTime())) return startText;
    const dayKey = (value: Date) =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(value);
    const endText = dayKey(instant) === dayKey(endInstant)
      ? new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hour: "numeric",
        minute: "2-digit",
        ...(zone === "Africa/Lagos" ? {} : { timeZoneName: "short" as const }),
      }).format(endInstant)
      : formatDateTime(endInstant);
    return `${startText} – ${endText}${zone === "Africa/Lagos" ? " WAT" : ""}`;
  } catch {
    return null;
  }
}

function eventReceiptPresentation(args: {
  result: unknown;
  toolArgs?: Record<string, unknown>;
  brandName?: string | null;
}): {
  title: string;
  body: string;
  blocks: Record<string, unknown>[];
} | null {
  const event = record(record(args.result)?.event);
  if (!event) return null;
  const title = receiptScalar(event.title ?? args.toolArgs?.title);
  if (!title) return null;
  const businessDraft = record(record(event.theme)?.business_draft);
  const when = record(businessDraft?.when);
  // #4599 W4: the zone is an input to the schedule's words, never shown, so
  // it is read raw here (the value gate refuses a raw zone on a card).
  const rawZone = when?.timezone ?? event.timezone ?? args.toolArgs?.timezone;
  const timezone = typeof rawZone === "string" &&
      /^[A-Za-z_]+\/[A-Za-z_+\/-]+$|^UTC$/.test(rawZone.trim())
    ? rawZone.trim()
    : null;
  const schedule = formatEventSchedule(
    args.toolArgs?.start_at,
    args.toolArgs?.end_at,
    timezone,
  );
  const location = receiptScalar(args.toolArgs?.location_text);
  const description = receiptScalar(args.toolArgs?.description);
  const requestedVisibility = receiptScalar(
    businessDraft?.requestedVisibility ?? args.toolArgs?.visibility,
    true,
  );
  const resultTicketRows = Array.isArray(businessDraft?.tickets)
    ? businessDraft.tickets
    : [];
  const confirmedTicketRows = Array.isArray(args.toolArgs?.tickets)
    ? args.toolArgs.tickets
    : [];
  // Some create paths return the event row before the compatibility draft is
  // read back. An empty result array must not erase admission that the host
  // explicitly reviewed and confirmed in the protected proposal.
  const ticketRows = resultTicketRows.length > 0
    ? resultTicketRows
    : confirmedTicketRows;
  const limitedCapacity = ticketRows.reduce((total, raw) => {
    const ticket = record(raw);
    const capacity = ticket?.capacity;
    return typeof capacity === "number" && Number.isInteger(capacity) &&
        capacity > 0
      ? total + capacity
      : total;
  }, 0);
  const allFree = ticketRows.length > 0 &&
    ticketRows.every((raw) => record(raw)?.isFree === true);
  const rows: { label: string; value: string }[] = [
    { label: "Event", value: title },
    { label: "Status", value: "Draft — not published" },
    ...(schedule ? [{ label: "Date and time", value: schedule }] : []),
    ...(location ? [{ label: "Location", value: location }] : []),
    ...(description ? [{ label: "Event copy", value: description }] : []),
    ...(args.brandName
      ? [{ label: "Brand", value: args.brandName.slice(0, 120) }]
      : []),
    ...(requestedVisibility
      ? [{
        label: "Visibility",
        value: `${requestedVisibility} when published`,
      }]
      : []),
    ...(limitedCapacity > 0
      ? [{
        label: "Admission",
        value: `${limitedCapacity} guests${allFree ? " · Free" : ""}`,
      }]
      : []),
  ];
  return {
    title: `“${title}” is saved as a draft`,
    body:
      "This is the event now recorded in Mingla. It is still private to the host workspace until you choose to publish it.",
    blocks: [
      { type: "key_value", version: 1, id: "event-receipt", rows },
      {
        type: "callout",
        version: 1,
        id: "next-step",
        tone: "default",
        title: "Next",
        body: ticketRows.length > 0 && args.toolArgs?.end_at && location &&
            description
          ? "Review the saved details and add a cover before publishing."
          : ticketRows.length > 0
          ? "Add the remaining event details and cover before publishing."
          : "Add the remaining event details, tickets and cover before publishing.",
      },
    ],
  };
}

function stableRenditionId(prefix: string, toolName: string): string {
  const safe = toolName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(
    0,
    60,
  );
  return `${prefix}:${safe || "tool"}`;
}

/*
 * #2830 — get_brand_site answers a brand with no website with machine states
 * (website_state "not_set_up", setup_role "brand_admin_or_owner"). The generic
 * card printed those verbatim, so a host saw internal codes. These two states
 * get a plain-words card; any other result keeps the generic presentation.
 */
function websiteStatePresentation(
  toolName: string,
  result: unknown,
): { title: string; body: string; blocks: Record<string, unknown>[] } | null {
  if (toolName !== "get_brand_site") return null;
  const state = record(result)?.website_state;
  if (state === "not_set_up") {
    return {
      title: "Your website isn't set up yet",
      body:
        "Ari can build it with you, one question at a time. Nothing goes public until you publish it.",
      blocks: [{
        type: "key_value",
        version: 1,
        id: "website-state",
        rows: [
          { label: "Website", value: "Not set up yet" },
          { label: "Who can set it up", value: "Brand owners and admins" },
          { label: "Where", value: "Brand profile → Website" },
        ],
      }],
    };
  }
  if (state === "not_available") {
    return {
      title: "Websites aren't available for this brand yet",
      body:
        "Ari noted your interest, so you can hear when websites open for this brand.",
      blocks: [{
        type: "key_value",
        version: 1,
        id: "website-state",
        rows: [{ label: "Website", value: "Not available yet" }],
      }],
    };
  }
  return null;
}

/**
 * #4599: a read whose collections are all empty and that carries no other
 * owner fact (only zero counts, nulls or identifiers).
 */
export function isEmptyListResult(result: unknown): boolean {
  if (Array.isArray(result)) return result.length === 0;
  const data = record(result);
  if (!data) return false;
  let sawCollection = false;
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      if (value.length > 0) return false;
      sawCollection = true;
      continue;
    }
    if (value === null || value === undefined || value === false) continue;
    if (typeof value === "number" && value === 0) continue;
    if (
      typeof value === "string" &&
      (IDENTIFIER_KEY.test(key) || INTERNAL_METADATA_KEY.test(key) ||
        PLUMBING_KEY.test(key))
    ) continue;
    return false;
  }
  return sawCollection;
}

function currencySymbol(code: unknown): string | null {
  if (typeof code !== "string" || !/^[A-Za-z]{3}$/.test(code)) return null;
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: code.toUpperCase(),
      currencyDisplay: "narrowSymbol",
    }).formatToParts(0).find((part) => part.type === "currency")?.value ??
      null;
  } catch {
    return null;
  }
}

/**
 * #4599 W4: "Harmattan Club · Admin · ₦" per brand; no slug, no raw role.
 * #4599 follow-up (spec §4.4.1): every brand the read returned, in list
 * blocks of at most MAX_ROWS ("read-brands", "read-brands-2", …), and an
 * "and N more" line when the host has more brands than the read returned.
 */
function listBrandsCard(result: unknown): AriRenditionV2 | null {
  const top = record(result);
  const brands = top?.brands;
  if (!Array.isArray(brands)) return null;
  const items = brands.flatMap((entry) => {
    const brand = record(entry);
    const nested = record(brand?.brand);
    const name = boundedText(brand?.name ?? nested?.name, 120);
    if (!name || !isOwnerSafeValue(name, "name")) return [];
    const role = typeof brand?.role === "string"
      ? ARI_ROLE_WORDS[brand.role] ?? null
      : null;
    const symbol = currencySymbol(
      brand?.default_currency ?? nested?.default_currency,
    );
    return [[name, role, symbol].filter(Boolean).join(" · ")];
  });
  if (items.length === 0) return null;
  const maxBlocks = MAX_BLOCKS - 1;
  const shown = items.slice(0, maxBlocks * MAX_ROWS);
  const blocks: Array<Record<string, unknown> & { items: string[] }> = [];
  for (let start = 0; start < shown.length; start += MAX_ROWS) {
    const index = blocks.length;
    blocks.push({
      type: "list",
      version: 1,
      id: index === 0 ? "read-brands" : `read-brands-${index + 1}`,
      style: "bullet",
      items: shown.slice(start, start + MAX_ROWS),
    });
  }
  const total = typeof top?.total === "number" && Number.isFinite(top.total)
    ? top.total
    : null;
  const offset = typeof top?.offset === "number" && top.offset > 0
    ? Math.floor(top.offset)
    : 0;
  const hidden = total !== null
    ? Math.max(0, total - offset - shown.length)
    : top?.has_more === true || shown.length < items.length
    ? null
    : 0;
  // #4599 R4: with a known total the card says how much of the whole it
  // shows and offers the rest as a button; without one, the old line stays.
  if (hidden === null) blocks[blocks.length - 1].items.push("and more");
  const countLabel = total !== null && (hidden ?? 0) + offset > 0
    ? offset > 0
      ? `${offset + 1}–${offset + shown.length} of ${total}`
      : `${shown.length} of ${total}`
    : null;
  return {
    schema_version: 2,
    rendition_id: stableRenditionId(
      "read",
      offset > 0 ? `list_brands-${offset}` : "list_brands",
    ),
    kind: "result",
    eyebrow: "Mingla workspace",
    title: READ_TITLES.list_brands.title,
    body: READ_TITLES.list_brands.body,
    state: "ready",
    ...(countLabel ? { count_label: countLabel } : {}),
    blocks,
    ...(hidden !== null && hidden > 0
      ? {
        actions: [{
          id: "show-more",
          label: `Show the other ${hidden}`,
          style: "secondary",
          behavior: {
            type: "reply",
            message: `Show my other ${hidden} brands, after the first ${
              offset + shown.length
            }`,
          },
        }],
      }
      : {}),
  };
}

// I-ARI-CARD-LIST-NOT-REPEATED is declared in issue_4599_card_prose_dedupe.implementor.test.ts.

const PROSE_LIST_LINE = /^\s*(?:\d{1,3}[.)]|[-*•])\s+(.*)$/;
const MORE_ITEM = /^and\s+(?:\d[\d,]*\s+)?more$/i;

function cardKey(raw: string): string {
  return raw.normalize("NFKC").toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface CardEntry {
  /** The row's name: a list item before " · " / " — ", a title, a cell. */
  name: string;
  /** Every word the card shows for that row. */
  words: ReadonlySet<string>;
}

function cardWordsOf(values: readonly unknown[]): Set<string> {
  return new Set(
    values.flatMap((value) =>
      typeof value === "string" ? cardKey(value).split(" ") : []
    ).filter(Boolean),
  );
}

/** The rows a card shows: list items, event rows and table rows. */
function cardEntries(rendition: unknown): CardEntry[] {
  const entries: CardEntry[] = [];
  const add = (name: unknown, values: readonly unknown[]) => {
    if (typeof name !== "string" || MORE_ITEM.test(name.trim())) return;
    const key = cardKey(name.split(/ · | — /)[0] ?? "");
    if (key) entries.push({ name: key, words: cardWordsOf([name, ...values]) });
  };
  const blocks = record(rendition)?.blocks;
  if (!Array.isArray(blocks)) return entries;
  for (const raw of blocks) {
    const block = record(raw);
    if (!block) continue;
    if (block.type === "list" && Array.isArray(block.items)) {
      for (const item of block.items) add(item, []);
    } else if (block.type === "event_list" && Array.isArray(block.groups)) {
      for (const group of block.groups) {
        const rows = record(group)?.rows;
        if (!Array.isArray(rows)) continue;
        for (const value of rows) {
          const row = record(value);
          add(row?.title, [
            row?.when,
            row?.when_extra,
            row?.status_label,
            row?.sold,
            row?.place,
          ]);
        }
      }
    } else if (block.type === "table" && Array.isArray(block.rows)) {
      const columns = Array.isArray(block.columns) ? block.columns : [];
      const firstKey = record(columns[0])?.key;
      for (const row of block.rows) {
        const cells = record(record(row)?.cells);
        if (!cells) continue;
        add(
          typeof firstKey === "string"
            ? cells[firstKey]
            : Object.values(cells)[0],
          Object.values(cells),
        );
      }
    }
  }
  return entries;
}

function proseItemKey(item: string): string {
  const cut = item.search(/\s\(|\s-\s|\s—\s|:/);
  return cardKey(cut >= 0 ? item.slice(0, cut) : item);
}

function sameItem(prose: string, card: string): boolean {
  if (!prose || !card) return false;
  if (prose === card) return true;
  const [short, long] = prose.length <= card.length
    ? [prose, card]
    : [card, prose];
  return short.length >= 4 && long.startsWith(short) &&
    long.charAt(short.length) === " ";
}

/**
 * #4599 rework (tester X6): a list line repeats the card only when every
 * word it says is on the card for that row (a currency code in brackets
 * included). "Brand 1 is your busiest, with 4 live events" says more.
 */
function repeatsCardRow(item: string, entries: readonly CardEntry[]): boolean {
  const key = proseItemKey(item);
  const words = cardKey(
    item.replace(/\((?:[A-Z]{3}|no (?:default )?currency(?: set)?)\)/gi, " ")
      .replace(/\b[A-Z]{3}\b/g, " "),
  ).split(" ").filter(Boolean);
  return entries.some((entry) =>
    sameItem(key, entry.name) && words.every((word) => entry.words.has(word))
  );
}

/**
 * #4599 (spec §4.4.2): the reply text without the list lines its card
 * already shows. A run of two or more list lines is trimmed only when at
 * least 60% of its lines are on the card; lines the card does not show, or
 * that say more than the card does, stay.
 */
export function dropProseListShownOnCard(
  text: string,
  rendition: unknown,
): { text: string; removed: number } {
  const unchanged = { text, removed: 0 };
  const entries = cardEntries(rendition);
  if (entries.length === 0 || typeof text !== "string") return unchanged;
  const lines = text.split("\n");
  const drop = new Set<number>();
  let index = 0;
  while (index < lines.length) {
    if (!PROSE_LIST_LINE.test(lines[index])) {
      index += 1;
      continue;
    }
    const start = index;
    while (index < lines.length && PROSE_LIST_LINE.test(lines[index])) {
      index += 1;
    }
    if (index - start < 2) continue;
    const matched: number[] = [];
    for (let line = start; line < index; line += 1) {
      const item = PROSE_LIST_LINE.exec(lines[line])?.[1] ?? "";
      if (repeatsCardRow(item, entries)) matched.push(line);
    }
    if (matched.length / (index - start) < 0.6) continue;
    for (const line of matched) drop.add(line);
    if (matched.length === index - start) {
      for (let before = start - 1; before >= 0; before -= 1) {
        if (!lines[before].trim()) continue;
        // #4599 card spec: a bold label over a list the card now holds
        // ("**Brand admin:**") goes with the list; a lead sentence ending in
        // a colon ends in a full stop instead.
        if (/^\s*(\*\*|__)[^*_\n]{1,60}:?\s*\1:?\s*$/.test(lines[before])) {
          drop.add(before);
        } else if (/:\s*$/.test(lines[before])) {
          lines[before] = lines[before].replace(/:\s*$/, ".");
        }
        break;
      }
    }
  }
  if (drop.size === 0) return unchanged;
  const kept = lines.filter((_, line) => !drop.has(line)).join("\n")
    .replace(/\n{3,}/g, "\n\n").trim();
  if (!kept) return unchanged;
  return { text: kept, removed: drop.size };
}

export function buildToolReadRendition(args: {
  toolName: string;
  result: unknown;
  capabilities: AriUiCapabilitiesV2 | null;
  /** #4599: readiness is a card only when the host asked for that checklist. */
  showBrandReadiness?: boolean;
  checkedAt?: string;
  envValue?: string;
  /** #4637 Wave 3 rollout. Off preserves the pre-shape rendition exactly. */
  shapesEnabled?: boolean;
  preferComparison?: boolean;
  locale?: string;
  currency?: string | null;
  /** #4599: the clock for event-list groups and dates (tests inject it). */
  now?: Date;
  /** #4599: event titles by id; a sales card is titled only from these. */
  eventTitles?: ReadonlyMap<string, string>;
  /** #4599 W4: the conversation's active brand and the host's message. */
  activeBrandId?: string | null;
  hostMessage?: string;
}): AriRenditionV2 | null {
  if (!canRenderAriV2(args.capabilities, args.envValue)) return null;
  // Toolset negotiation and capability search are private reasoning steps. A
  // user should see Ari's answer, never its internal discovery payload.
  if (INTERNAL_REASONING_TOOLS.has(args.toolName)) return null;
  if (args.toolName === "get_brand_readiness" && !args.showBrandReadiness) {
    return null;
  }
  if (args.toolName === "get_event_settings") {
    const evidence = eventSettingsEvidence(args.result);
    if (!evidence) return null;
    return {
      schema_version: 2,
      rendition_id: stableRenditionId("read", args.toolName),
      kind: "result",
      eyebrow: "Mingla workspace",
      title: `${evidence.title} settings`,
      body: "Confirmed settings and explicit gaps from the same event read.",
      state: "ready",
      blocks: [{
        type: "key_value",
        version: 1,
        id: "event-settings-evidence",
        rows: evidence.rows,
      }],
    };
  }
  const websiteState = websiteStatePresentation(args.toolName, args.result);
  if (websiteState) {
    return {
      schema_version: 2,
      rendition_id: stableRenditionId("read", args.toolName),
      kind: "result",
      eyebrow: "Mingla workspace",
      title: websiteState.title,
      body: websiteState.body,
      state: "ready",
      blocks: websiteState.blocks,
    };
  }
  // #4599 W4 (spec §2): the brands card. With a brand selected it shows
  // only when the host asked about brands; each row is the name, the role in
  // words and the currency symbol, never a slug.
  if (args.toolName === "list_brands") {
    if (args.activeBrandId && !asksAboutBrands(args.hostMessage)) return null;
    return listBrandsCard(args.result);
  }
  // #4599: a list read that returned nothing is said in prose; a card titled
  // "Here are the events Ari found" over zero rows claims a find that did
  // not happen.
  if (isEmptyListResult(args.result)) return null;
  // #4599 (I-ARI-ONE-CARD-FROM-ANSWERING-READ): the two event reads get their
  // own cards with shapes on or off. A sales read whose event id does not
  // resolve to a title gets no card. A list whose rows are all unusable falls
  // through to the generic card below.
  if (args.toolName === "get_event_order_reconciliation") {
    return eventSalesCard(args.result, args.eventTitles);
  }
  if (args.toolName === "list_events") {
    const card = eventListCard(
      args.result,
      args.capabilities,
      args.now ?? new Date(),
    );
    if (card) return card;
  }
  const research = PUBLIC_RESEARCH_TOOLS.has(args.toolName);
  const presentation = READ_TITLES[args.toolName];
  const shaped = args.shapesEnabled
    ? shapedReadBlocks({
      toolName: args.toolName,
      result: args.result,
      capabilities: args.capabilities,
      preferComparison: args.preferComparison === true,
      locale: args.locale ?? "en",
      currency: args.currency ?? null,
    })
    : null;
  return {
    schema_version: 2,
    rendition_id: stableRenditionId("read", args.toolName),
    kind: "result",
    eyebrow: research ? "Public research" : "Mingla workspace",
    // #3355 P1 (D-5): never a tool name as a title.
    title: presentation?.title ??
      (research ? "Here's what I found" : "From your Mingla workspace"),
    body: presentation?.body ??
      (research
        ? "Here is the information Ari found."
        : "Here are the matching records from your Mingla workspace."),
    state: "ready",
    // #4599: a read never carries a decorative graphic.
    blocks: args.shapesEnabled
      ? shaped?.blocks ?? []
      : resultBlocks(args.result, research, args.currency ?? null),
  };
}

/** Analytics/eval label for a persisted rendition; never changes rendering. */
export function ariAnswerShapeForRendition(
  rendition: AriRenditionV2 | null,
): AriAnswerShape {
  const block = rendition?.blocks[0];
  if (!block || typeof block.type !== "string") return "prose";
  if (
    block.type === "metrics" || block.type === "table" ||
    block.type === "list" || block.type === "preview" || block.type === "diff"
  ) return block.type;
  if (block.type === "event_list") return "list";
  if (
    block.type === "checklist" ||
    block.id === "read-checklist-fallback"
  ) return "checklist";
  return "prose";
}

export function buildToolReceiptRendition(args: {
  toolName: string;
  result: unknown;
  toolArgs?: Record<string, unknown>;
  brandName?: string | null;
  pendingActionId: string;
  capabilities: AriUiCapabilitiesV2 | null;
  completedAt?: string;
  envValue?: string;
}): AriRenditionV2 | null {
  if (!canRenderAriV2(args.capabilities, args.envValue)) return null;
  const eventPresentation = args.toolName === "create_event"
    ? eventReceiptPresentation(args)
    : null;
  const genericRows = args.toolName === "upsert_ticket_tier"
    ? ticketTierReceiptRows(args.result)
    : genericReceiptRows(args.result);
  const fallbackTitle = receiptTitle(args.toolName);
  const title = emitOwnerText(
    "reply",
    eventPresentation?.title ?? fallbackTitle,
    { fallback: fallbackTitle, surface: "receipt_title" },
  );
  const body = emitOwnerText(
    "reply",
    eventPresentation?.body ?? "Saved and checked in Mingla.",
    { fallback: "Saved and checked in Mingla.", surface: "receipt_body" },
  );
  const blocks = ownerReceiptBlocks(
    eventPresentation?.blocks ??
      (genericRows.length > 0
        ? [{ type: "key_value", version: 1, id: "receipt", rows: genericRows }]
        : []),
  );
  return {
    schema_version: 2,
    // The receipt identity links the premium card to the canonical tool row so
    // clients can render exactly one completion representation.
    rendition_id: `receipt:${args.pendingActionId}`,
    kind: "receipt",
    eyebrow: eventPresentation ? "Event draft" : "Saved in Mingla",
    title,
    // #2830 P4 — one clear line. (It used to say the result was "below",
    // then, in a callout under it, that it was "shown above".)
    body,
    tone: "success",
    state: "submitted",
    ...(graphicFor(args.toolName)
      ? { graphic: graphicFor(args.toolName) }
      : {}),
    blocks,
  };
}

/** Used by source-contract tests to prove every registered tool has a fallback. */
export function buildGenericProposalRendition(args: {
  toolName: string;
  toolArgs: Record<string, unknown>;
  pendingActionId: string;
  capabilities: AriUiCapabilitiesV2 | null;
  envValue?: string;
  shapesEnabled?: boolean;
  before?: Record<string, unknown> | null;
}): AriRenditionV2 | null {
  if (!canRenderAriV2(args.capabilities, args.envValue)) return null;
  // #3355 P1 (D-5): the same server presentation the Host card shows — owner
  // words for the tool, readable rows, no plumbing.
  const presentation = buildProposalPresentation(args.toolName, args.toolArgs);
  const rows = presentation.fields.slice(0, MAX_ROWS);
  const extraBlocks = args.capabilities.features?.extra_blocks ?? [];
  const previewSubject = args.toolName === "create_event"
    ? "event"
    : args.toolName === "upsert_ticket_tier"
    ? "ticket"
    : args.toolName === "create_discount"
    ? "discount"
    : /(?:create|propose).*(?:site|page)|(?:site|page).*create/.test(
        args.toolName,
      )
    ? "page"
    : null;
  const preview = args.shapesEnabled && previewSubject
    ? buildProposalPreviewBlock(previewSubject, args.toolArgs)
    : null;
  const diff = args.shapesEnabled && args.before
    ? buildProposalDiffBlocks(args.toolName, args.before, args.toolArgs)
    : null;
  const blocks = diff
    ? [extraBlocks.includes("diff") ? diff.diff : diff.fallback]
    : preview
    ? [
      extraBlocks.includes("preview")
        ? preview
        : { type: "key_value", version: 1, id: "preview-fallback", rows },
    ]
    : rows.length > 0
    ? [{ type: "key_value", version: 1, id: "scope", rows }]
    : [{
      type: "callout",
      version: 1,
      id: "scope-unavailable",
      tone: "warning",
      title: "Review required",
      body:
        "Ari couldn't list the details of this change. Ask Ari what it will change before you confirm.",
    }];
  return {
    schema_version: 2,
    rendition_id: stableRenditionId("proposal", args.toolName),
    kind: "proposal",
    eyebrow: presentation.verb,
    title: presentation.title,
    body: args.shapesEnabled
      ? "Review the details below. Nothing changes until you confirm."
      : "Ari prepared this action but cannot execute it without your confirmation.",
    state: "ready",
    blocks,
    actions: [
      {
        id: "confirm",
        label: "Confirm",
        style: "primary",
        behavior: { type: "confirm", pending_action_id: args.pendingActionId },
      },
      {
        id: "cancel",
        label: "Cancel",
        style: "secondary",
        behavior: { type: "cancel", pending_action_id: args.pendingActionId },
      },
    ],
  };
}

export const ARI_RENDITION_LIMITS = Object.freeze({
  max_blocks: MAX_BLOCKS,
  max_rows_per_block: MAX_ROWS,
  max_text_length: MAX_TEXT,
  max_body_length: MAX_BODY,
  max_actions: 3,
  // agent-chat currently permits one tool call per turn. Future browser/research
  // executors must negotiate a separate plan rather than silently raising it.
  max_tool_hops_per_turn: 1,
});
