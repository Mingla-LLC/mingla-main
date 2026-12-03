/**
 * #4420 (round-3 item 12) — a zone is never shown as its IANA slug. The city
 * is the last segment of the id with underscores as spaces:
 * "America/New_York" → "New York", "America/Argentina/Buenos_Aires" →
 * "Buenos Aires". `UTC` / `Etc/UTC` stay "UTC". The id stays the stored value.
 *
 * issue #3281 — its own module (re-exported from ./timezones) so the offering
 * date lines can name a zone without loading the whole IANA zone list.
 */
export const timezoneCityName = (tz: string): string => {
  const trimmed = tz.trim();
  if (trimmed === "UTC" || trimmed === "Etc/UTC") return "UTC";
  const last = trimmed.split("/").pop() ?? trimmed;
  return last.replace(/_/g, " ");
};
