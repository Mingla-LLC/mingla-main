/**
 * #5023 — City report reads and the per-brand hide. Two RPCs, no writes to the scan: the server
 * opens a new city or queues a date check itself. Errors throw; nothing is ever filled in.
 */
import type {
  CityReport,
  CityReportCategory,
  CityReportConfidence,
  CityReportCoverage,
  CityReportDate,
  CityReportItem,
  CityReportLink,
  CityReportOfferingType,
  CityReportRequest,
  CityReportSelf,
  CityReportState,
} from "../types/cityReport";
import { supabase } from "./supabase";

const STATES: readonly CityReportState[] = [
  "ready", "first_scan", "scan_failed", "no_location", "online", "over", "off", "paused_budget",
];
const COVERAGES: readonly CityReportCoverage[] = [
  "weekly", "checked", "checking", "check_failed", "budget_limit", "daily_limit",
];
const CONFIDENCES: readonly CityReportConfidence[] = ["confirmed", "one_source", "needs_check", "mingla"];
const CATEGORIES: readonly CityReportCategory[] = [
  "nightlife", "concert", "comedy", "theatre", "festival", "food", "sports", "arts", "business",
  "community", "family", "wellness", "other",
];
const OFFERING_TYPES: readonly CityReportOfferingType[] = ["event", "rsvp", "experience"];

/** 42501: the signed-in person is not on this brand's team. Retrying cannot help. */
export class CityReportNotAllowedError extends Error {
  constructor() {
    super("City report is not available for this account.");
    this.name = "CityReportNotAllowedError";
  }
}

type Json = Record<string, unknown>;

const record = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};
const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T | null =>
  allowed.find((entry) => entry === value) ?? null;
const time = (value: unknown): string | null => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(text(value) ?? "");
  return match === null ? null : `${match[1]}:${match[2]}`;
};
export const isIsoDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
};
const instant = (value: unknown): string | null => {
  const raw = text(value);
  return raw !== null && !Number.isNaN(Date.parse(raw)) ? raw : null;
};
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

const isHttps = (value: string): boolean => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

const decodeLinks = (row: Json): CityReportLink[] =>
  list(row.links).flatMap((entry): CityReportLink[] => {
    const link = record(entry);
    const url = text(link?.url);
    if (link === null || url === null || !isHttps(url)) return [];
    return [{ name: text(link.name) ?? new URL(url).hostname, url }];
  });

const decodeMinglaPath = (value: unknown): CityReportItem["minglaPath"] => {
  const path = record(value);
  const brandSlug = text(path?.brand_slug);
  const slug = text(path?.slug);
  const type = oneOf(OFFERING_TYPES, path?.type);
  return brandSlug === null || slug === null || type === null ? null : { type, brandSlug, slug };
};

const decodeItem = (value: unknown): CityReportItem | null => {
  const row = record(value);
  const key = text(row?.key);
  const title = text(row?.title);
  if (row === null || key === null || title === null) return null;
  const mingla = row.source === "mingla";
  return {
    key,
    source: mingla ? "mingla" : "web",
    title,
    venue: text(row.venue),
    addressHidden: row.address_hidden === true,
    category: oneOf(CATEGORIES, row.category),
    startTime: time(row.start_time),
    daytime: row.daytime === true,
    price: text(row.price),
    // An answer we do not recognise never drives the advice.
    confidence: oneOf(CONFIDENCES, row.confidence) ?? (mingla ? "mingla" : "needs_check"),
    big: row.big === true,
    yours: row.yours === true,
    firstSeenAt: instant(row.first_seen_at),
    newThisWeek: row.new_this_week === true,
    links: decodeLinks(row),
    minglaPath: decodeMinglaPath(row.mingla_path),
  };
};

const decodeDate = (value: unknown): CityReportDate | null => {
  const row = record(value);
  if (row === null || !isIsoDate(row.date)) return null;
  const seen = new Set<string>();
  return {
    date: row.date,
    startTime: time(row.start_time),
    coverage: oneOf(COVERAGES, row.coverage) ?? "check_failed",
    events: list(row.events).flatMap((entry) => {
      const item = decodeItem(entry);
      if (item === null || seen.has(item.key)) return [];
      seen.add(item.key);
      return [item];
    }),
  };
};

const decodeSelf = (value: unknown): CityReportSelf | null => {
  const row = record(value);
  if (row === null) return null;
  return {
    id: text(row.id),
    type: oneOf(OFFERING_TYPES, row.type),
    title: text(row.title) ?? "",
    startTime: time(row.start_time),
    category: oneOf(CATEGORIES, row.category),
  };
};

/** Decode one answer. A shape we cannot trust throws, so the host sees "try again", not an empty city. */
export const decodeCityReport = (value: unknown): CityReport => {
  const row = record(value);
  const state = oneOf(STATES, row?.state);
  if (row === null || state === null) throw new Error("City report answered in a shape this app does not know.");
  return {
    state,
    city: text(row.city),
    reportId: text(row.report_id),
    timezone: text(row.timezone),
    checkedAt: instant(row.checked_at),
    stale: row.stale === true,
    thin: row.thin === true,
    budgetResetsOn: isIsoDate(row.budget_resets_on) ? row.budget_resets_on : null,
    self: decodeSelf(row.self),
    dates: list(row.dates)
      .flatMap((entry) => {
        const date = decodeDate(entry);
        return date === null ? [] : [date];
      })
      .sort((a, b) => a.date.localeCompare(b.date)),
    sources: list(row.sources).flatMap((entry) => {
      const source = record(entry);
      const name = text(source?.name);
      return name === null ? [] : [{ name, count: count(source?.count) }];
    }),
    hidden: list(row.hidden).flatMap((entry) => {
      const item = record(entry);
      const key = text(item?.key);
      return key === null ? [] : [{ key, title: text(item?.title) ?? "" }];
    }),
  };
};

const fail = (what: string, error: { message: string; code?: string }): never => {
  if (error.code === "42501") throw new CityReportNotAllowedError();
  throw new Error(`City report ${what} failed: ${error.message}`);
};

export const readCityReport = async (request: CityReportRequest): Promise<CityReport> => {
  const { data, error } = await supabase.rpc("city_report_read", {
    p_brand_id: request.brandId,
    p_offering_id: request.offeringId,
    p_venue_id: request.venueId,
    p_place: request.place,
    p_dates: request.dates,
  });
  if (error !== null) fail("read", error);
  return decodeCityReport(data);
};

export const setCityReportItemHidden = async (input: {
  brandId: string;
  reportId: string;
  itemKey: string;
  hidden: boolean;
}): Promise<void> => {
  const { error } = await supabase.rpc("city_report_hide_item", {
    p_brand_id: input.brandId,
    p_report_id: input.reportId,
    p_item_key: input.itemKey,
    p_hidden: input.hidden,
  });
  if (error !== null) fail("change", error);
};
