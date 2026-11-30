/**
 * #4656 — which of a brand's events the SMS card's "+ Event" can link to, and
 * the public link for each. Pure; the picker sheet reads it.
 *
 * Only events a guest can actually open: scheduled, and public or link-only
 * (hidden). Trips and experiences use their own public paths.
 */
import {
  eventPublicUrl,
  experiencePublicUrl,
  tripPublicUrl,
} from "../../constants/publicUrls";

export interface LinkableEvent {
  id: string;
  title: string;
  dateLabel: string | null;
  url: string;
}

export interface LinkableEventRow {
  id: string;
  title: string | null;
  slug: string | null;
  event_type: string | null;
  status: string | null;
  visibility: string | null;
  master_start_at: string | null;
}

export const LINKABLE_VISIBILITY = new Set(["public", "hidden"]);

/** The public page a guest opens for this event, or null when there is none. Pure. */
export function linkableEventUrl(row: LinkableEventRow, brandSlug: string | null): string | null {
  if (row.status !== "scheduled") return null;
  if (row.visibility === null || !LINKABLE_VISIBILITY.has(row.visibility)) return null;
  const brand = brandSlug?.trim() ?? "";
  const slug = row.slug?.trim() ?? "";
  if (brand.length === 0 || slug.length === 0) return null;
  if (row.event_type === "trip") return tripPublicUrl({ brandSlug: brand, tripSlug: slug });
  if (row.event_type === "experience") return experiencePublicUrl({ brandSlug: brand, experienceSlug: slug });
  return eventPublicUrl({ brandSlug: brand, eventSlug: slug });
}

/** Rows to picker options, linkable ones only. Pure; exported for tests. */
export function toLinkableEvents(rows: readonly LinkableEventRow[], brandSlug: string | null): LinkableEvent[] {
  const out: LinkableEvent[] = [];
  for (const row of rows) {
    const url = linkableEventUrl(row, brandSlug);
    if (url === null) continue;
    out.push({
      id: row.id,
      title: row.title?.trim() || "Untitled event",
      dateLabel:
        row.master_start_at !== null
          ? new Date(row.master_start_at).toLocaleDateString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
            })
          : null,
      url,
    });
  }
  return out;
}
