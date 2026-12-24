/** #5023 — the pages behind one event: where we saw it, or its own Mingla page. */
import { eventPublicUrl, experiencePublicUrl } from "../constants/publicUrls";
import type { CityReportItem, CityReportLink } from "../types/cityReport";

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
