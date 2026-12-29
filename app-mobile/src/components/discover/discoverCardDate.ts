import type { DiscoverMinglaCard } from "../../types/discoverFeed";

type DatedCard = Pick<DiscoverMinglaCard, "kind" | "startsAtUtc" | "timezone">;

/**
 * The day on a Discover card: the host's day, never the phone's. A trip is saved
 * as a calendar date at UTC midnight, so it is read in UTC like its own page
 * (formatTripDateRange); anything with a start time is read where it happens.
 */
export function discoverCardDate(card: DatedCard, locale?: string): string {
  if (!card.startsAtUtc) return "";
  const date = new Date(card.startsAtUtc);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: card.kind === "trip" ? "UTC" : card.timezone,
  }).replace(",", " ·");
}
