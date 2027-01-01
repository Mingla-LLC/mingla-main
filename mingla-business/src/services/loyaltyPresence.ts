/**
 * #5022: whether any of these brands has a loyalty card. On its own, so that one
 * settings row doesn't put the loyalty screens' service in everybody's first download.
 */
import { supabase } from "./supabase";

/** Under loyaltyHostKeys.all, so whatever refreshes loyalty refreshes this. */
export const loyaltyPresenceKey = (brandIds: readonly string[]) => ["loyalty-host", "any", ...brandIds] as const;

export async function anyBrandHasLoyalty(brandIds: readonly string[]): Promise<boolean> {
  const answers = await Promise.all(brandIds.map((id) => supabase.rpc("loyalty_host_card", { p_brand_id: id })));
  if (answers.some(({ data }) => (data as { ok?: boolean } | null)?.ok === true)) return true;
  // A brand nobody could answer for is not a no.
  const failed = answers.find(({ error }) => error !== null);
  if (failed) throw new Error(failed.error?.message);
  return false;
}
