/**
 * #4962 — the People page's Followers numbers, from one server owner
 * (biz_brand_followers_reach_v1 → private.issue_4962_followers_reach):
 *   followers  everyone who follows the brand (the follower summary's total)
 *   reachable  the people a Blast to Followers reaches (the send set)
 *   inBook     how many of those are already in the Book (the list shows the rest)
 * reachable and inBook are null while the follower snapshot is refreshing.
 */

import { supabase } from "../supabase";

export interface BrandFollowersReach {
  followers: number;
  reachable: number | null;
  inBook: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function asCount(value: unknown): number | null {
  if (value === null) return null;
  const parsed = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error("followers_reach_malformed");
  return parsed;
}

export function parseBrandFollowersReach(value: unknown): BrandFollowersReach {
  if (!isRecord(value)) throw new Error("followers_reach_malformed");
  const followers = asCount(value.followers);
  const reachable = asCount(value.reachable ?? null);
  const inBook = asCount(value.in_book ?? null);
  if (followers === null || (reachable === null) !== (inBook === null)) throw new Error("followers_reach_malformed");
  if (reachable !== null && inBook !== null && inBook > reachable) throw new Error("followers_reach_malformed");
  return { followers, reachable, inBook };
}

export async function getBrandFollowersReach(brandId: string): Promise<BrandFollowersReach> {
  const { data, error } = await supabase.rpc("biz_brand_followers_reach_v1", { p_brand_id: brandId });
  if (error) throw error;
  return parseBrandFollowersReach(data);
}
