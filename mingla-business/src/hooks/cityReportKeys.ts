/** #5023 — the one query-key factory for City report. Keyless module, brand first. */
import type { CityReportRequest } from "../types/cityReport";

const place = (value: CityReportRequest["place"]): string =>
  value === null
    ? "saved"
    : [value.city.toLowerCase(), value.country_code ?? "", value.lat.toFixed(3), value.lng.toFixed(3), value.timezone ?? ""].join("|");

export const cityReportKeys = {
  all: ["city-report"] as const,
  brand: (brandId: string) => ["city-report", brandId] as const,
  read: (request: CityReportRequest) =>
    [
      "city-report",
      request.brandId,
      request.offeringId ?? request.venueId ?? "draft",
      place(request.place),
      request.dates === null ? "upcoming" : request.dates.join(","),
    ] as const,
  /** Switched off because something is missing; never fetched. */
  idle: () => ["city-report", "idle"] as const,
};
