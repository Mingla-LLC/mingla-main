/**
 * #4969 (D3) — the Discover filters for "more like this ended experience":
 * Experiences, filtered to the experience's intents, which are Discover's
 * "Good for" ids. No matching intent → the unfiltered Experiences list.
 * Import-free (type only) so the Deno lane runs it.
 */
import type { DiscoverFiltersV2 } from "../../types/discoverFeed";

type GoodFor = "adventurous" | "first-date" | "romantic" | "group-fun";
const GOOD_FOR: ReadonlySet<string> = new Set<GoodFor>(["adventurous", "first-date", "romantic", "group-fun"]);

export function similarExperienceFilters(intents: ReadonlyArray<string> | null | undefined): DiscoverFiltersV2 {
  const goodFor = [...new Set((intents ?? []).filter((id): id is GoodFor => GOOD_FOR.has(id)))].sort();
  return { kind: "experiences", f: goodFor.length > 0 ? { goodFor } : {} };
}
