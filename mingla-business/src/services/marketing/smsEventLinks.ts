/**
 * #4656 — which of a brand's events the SMS card's "+ Event" can link to, and
 * the public link for each. The rules are pure; `listLinkableEvents` reads
 * them for the picker sheet.
 *
 * Only events a guest can actually open: scheduled, and public or link-only
 * (hidden). Trips and experiences use their own public paths.
 */
import {
  eventPublicUrl,
  experiencePublicUrl,
  tripPublicUrl,
} from "../../constants/publicUrls";
import { supabase } from "../supabase";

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
  // Routing, not filtering: every kind keeps its row; each just gets its own
  // public path (ORCH-0963 C4 bans positive trip FILTERS in client lists).
  switch (row.event_type) {
    case "trip":
      return tripPublicUrl({ brandSlug: brand, tripSlug: slug });
    case "experience":
      return experiencePublicUrl({ brandSlug: brand, experienceSlug: slug });
    default:
      return eventPublicUrl({ brandSlug: brand, eventSlug: slug });
  }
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

type ViewRow = Omit<LinkableEventRow, "event_type">;

/**
 * `events_with_master_date_view` is `SELECT e.*` frozen before `event_type`
 * existed, so asking it for `event_type` fails the whole query (seen on an
 * iPhone 13 simulator: "Your events didn't load"). The dates come from the
 * view; each row's kind comes from `events` by id. Exported for tests.
 */
export async function listLinkableEvents(brandId: string, brandSlug: string | null): Promise<LinkableEvent[]> {
  const { data, error } = await supabase
    .from("events_with_master_date_view")
    .select("id, title, slug, status, visibility, master_start_at")
    .eq("brand_id", brandId)
    .is("deleted_at", null)
    .eq("status", "scheduled")
    .in("visibility", [...LINKABLE_VISIBILITY])
    .order("master_start_at", { ascending: false, nullsFirst: false })
    .limit(50);
  if (error) throw error;
  const rows = (data ?? []) as ViewRow[];
  if (rows.length === 0) return [];
  // orch-strict-grep-allow events-type-filter — reads the kind of every offering (event, experience, trip) so each gets its own public path.
  const kinds = await supabase
    .from("events")
    .select("id, event_type")
    .in("id", rows.map((row) => row.id));
  if (kinds.error) throw kinds.error;
  const kindById = new Map<string, string | null>(
    ((kinds.data ?? []) as Array<{ id: string; event_type: string | null }>).map((row) => [row.id, row.event_type]),
  );
  return toLinkableEvents(
    rows.map((row) => ({ ...row, event_type: kindById.get(row.id) ?? null })),
    brandSlug,
  );
}
