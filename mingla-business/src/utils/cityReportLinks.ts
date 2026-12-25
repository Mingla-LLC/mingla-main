/** #5023 — the pages behind one event: where we saw it, or its own Mingla page. */
import { eventPublicUrl, experiencePublicUrl } from "../constants/publicUrls";
import type { CityReportItem, CityReportLink } from "../types/cityReport";
import type { CityReportKind, CityReportView } from "./cityReportRoute";

export const itemLinks = ({ links, minglaPath }: CityReportItem): CityReportLink[] => {
  if (links.length > 0 || minglaPath === null) return links;
  const { type, brandSlug, slug } = minglaPath;
  return [
    {
      name: "Mingla event page",
      url:
        type === "experience"
          ? experiencePublicUrl({ brandSlug, experienceSlug: slug })
          : eventPublicUrl({ brandSlug, eventSlug: slug }),
    },
  ];
};

/** The report's own address. Kept here, not beside the route's helpers, so it stays in the on-demand chunk. */
export const cityReportHref = (input: {
  kind: CityReportKind;
  id: string;
  brandId: string;
  view?: CityReportView;
}): string =>
  `/city-report/${input.kind}/${encodeURIComponent(input.id)}?brand=${encodeURIComponent(input.brandId)}${
    input.view === "dates" ? "&view=dates" : ""
  }`;
