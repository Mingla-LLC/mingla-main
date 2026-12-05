/**
 * #4607 — the two venue reads the publish projection adds for a bar's website,
 * kept out of index.ts so they are tested on their own.
 *
 *   - `readVenueSpaces`: the Rooms block's spaces (brand_site_venue_spaces_projection,
 *     the site's one verified venue). A failed read NEVER fails the publish:
 *     the rooms are left out (the builder drops the Rooms block) and the
 *     reason travels back as `venue_spaces_unavailable`, which Studio
 *     records as a skipped section, like every other section with no content.
 *   - `readTableOrdering`: whether that venue's table ordering (the table QR)
 *     is on. A failed read is "not on": a menu then never claims guests can
 *     order from their table.
 */
type Result = { data: unknown; error: unknown };
export type ExtrasClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<Result>;
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => {
        eq: (column: string, value: unknown) => { maybeSingle: () => PromiseLike<Result> };
      };
    };
  };
};

export async function readVenueSpaces(service: ExtrasClient, siteId: string): Promise<{ venue_spaces: unknown; venue_spaces_unavailable?: true }> {
  try {
    const result = await service.rpc("brand_site_venue_spaces_projection", { p_site_id: siteId });
    if (result.error) return { venue_spaces: null, venue_spaces_unavailable: true };
    return { venue_spaces: result.data ?? null };
  } catch {
    return { venue_spaces: null, venue_spaces_unavailable: true };
  }
}

export async function readTableOrdering(service: ExtrasClient, venueId: string | null): Promise<boolean> {
  if (!venueId) return false;
  try {
    const result = await service.from("venue_features").select("enabled").eq("venue_id", venueId).eq("feature_key", "table_ordering").maybeSingle();
    return !result.error && (result.data as { enabled?: unknown } | null)?.enabled === true;
  } catch {
    return false;
  }
}
