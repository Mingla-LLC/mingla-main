/**
 * #3720 Slice G, #4420, #4931 — what is left of Community in the Host app:
 * support availability (the "News from Mingla" email choice is in
 * communityEmailPrefService). Announcements are rows in the notifications list.
 * The server's Community functions stay for Host phones still on an older build.
 */

import { supabase } from "./supabase";

/** True when any enabled support staffer has available=true. */
export async function fetchSupportIsOnline(): Promise<boolean> {
  const { data, error } = await supabase.rpc("support_is_online");
  if (error) throw new Error(error.message);
  return Boolean(data);
}
