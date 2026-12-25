/**
 * #5023 — City report: what else is on near a host's own listing. Contract v1.
 * Everything under `events` that is not from Mingla is untrusted web text: plain text only.
 */

export type CityReportState =
  | "ready"
  | "first_scan"
  | "scan_failed"
  | "no_location"
  | "online"
  | "over"
  | "off"
  | "paused_budget";

export type CityReportCoverage =
  | "weekly"
  | "checked"
  | "checking"
  | "check_failed"
  | "budget_limit"
  | "daily_limit";

export type CityReportConfidence = "confirmed" | "one_source" | "needs_check" | "mingla";

export type CityReportCategory =
  | "nightlife"
  | "concert"
  | "comedy"
  | "theatre"
  | "festival"
  | "food"
  | "sports"
  | "arts"
  | "business"
  | "community"
  | "family"
  | "wellness"
  | "other";

export type CityReportOfferingType = "event" | "rsvp" | "experience";

export interface CityReportLink {
  name: string;
  url: string;
}

export interface CityReportItem {
  key: string;
  source: "mingla" | "web";
  title: string;
  venue: string | null;
  addressHidden: boolean;
  category: CityReportCategory | null;
  /** "HH:MM", local to the report's city. */
  startTime: string | null;
  daytime: boolean;
  price: string | null;
  confidence: CityReportConfidence;
  big: boolean;
  yours: boolean;
  firstSeenAt: string | null;
  newThisWeek: boolean;
  /** https links only. */
  links: CityReportLink[];
  /** A Mingla listing's public page. */
  minglaPath: { type: CityReportOfferingType; brandSlug: string; slug: string } | null;
}

export interface CityReportDate {
  /** "YYYY-MM-DD" */
  date: string;
  startTime: string | null;
  coverage: CityReportCoverage;
  events: CityReportItem[];
}

export interface CityReportSelf {
  id: string | null;
  type: CityReportOfferingType | null;
  title: string;
  startTime: string | null;
  category: CityReportCategory | null;
}

export interface CityReport {
  state: CityReportState;
  city: string | null;
  reportId: string | null;
  timezone: string | null;
  checkedAt: string | null;
  stale: boolean;
  thin: boolean;
  budgetResetsOn: string | null;
  self: CityReportSelf | null;
  dates: CityReportDate[];
  sources: { name: string; count: number }[];
  hidden: { key: string; title: string }[];
}

export interface CityReportPlace {
  city: string;
  country_code: string | null;
  lat: number;
  lng: number;
  timezone: string | null;
}

export interface CityReportRequest {
  brandId: string;
  offeringId: string | null;
  venueId: string | null;
  place: CityReportPlace | null;
  /** null = the server picks the dates. */
  dates: string[] | null;
}
