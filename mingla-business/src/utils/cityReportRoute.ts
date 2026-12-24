/** #5023 — the City report's address, and the existing screens its buttons open. */
export type CityReportKind = "event" | "rsvp" | "experience" | "venue";
export type CityReportView = "night" | "dates";

const KINDS: readonly CityReportKind[] = ["event", "rsvp", "experience", "venue"];
export const parseCityReportKind = (value: string | null): CityReportKind | null =>
  KINDS.find((kind) => kind === value) ?? null;

export const cityReportHref = (input: {
  kind: CityReportKind;
  id: string;
  brandId: string;
  view?: CityReportView;
}): string =>
  `/city-report/${input.kind}/${encodeURIComponent(input.id)}?brand=${encodeURIComponent(input.brandId)}${
    input.view === "dates" ? "&view=dates" : ""
  }`;

/** The page the report was opened from. */
export const cityReportHomeHref = (kind: CityReportKind, id: string): string => `/${kind}/${encodeURIComponent(id)}`;

/** Edit time: the live editor for that kind. A venue edits its hours in Settings. */
export const cityReportEditTimeHref = (kind: CityReportKind, id: string): string => {
  const safe = encodeURIComponent(id);
  if (kind === "event") return `/event/${safe}/edit?mode=edit-published&section=when`;
  if (kind === "rsvp") return `/rsvp/${safe}/edit?mode=edit-published`;
  if (kind === "experience") return `/experience/${safe}/edit`;
  return `/venue/${safe}?module=settings`;
};

/** Add location: only the event editor opens straight at Where; the others open at the top. */
export const cityReportAddLocationHref = (kind: CityReportKind, id: string): string =>
  kind === "event"
    ? `/event/${encodeURIComponent(id)}/edit?mode=edit-published&section=where`
    : cityReportEditTimeHref(kind, id);
