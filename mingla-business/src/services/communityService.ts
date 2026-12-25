/**
 * #3720 Slice G, #4420, #4931 — what is left of Community in the Host app: the
 * "News from Mingla" email choice and support availability. Announcements are
 * rows in the notifications list. The server's Community functions stay for
 * Host phones still on an older build.
 */

import { supabase } from "./supabase";

/**
 * Email choice for updates from Mingla. No saved row means on. Setting it covers
 * the old announcements and the new updates; the new kind is the one to read.
 */
export async function getCommunityEmailPrefEnabled(): Promise<boolean> {
  const { data, error } = await supabase
    .from("notification_channel_prefs")
    .select("enabled")
    .eq("category_key", "business.mingla_update")
    .eq("channel", "email")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data == null) return true;
  return Boolean((data as { enabled: boolean }).enabled);
}

export async function setCommunityEmailPref(enabled: boolean): Promise<void> {
  const { error } = await supabase.rpc("community_set_email_pref", {
    p_enabled: enabled,
  });
  if (error) throw new Error(error.message);
}

/** True when any enabled support staffer has available=true. */
export async function fetchSupportIsOnline(): Promise<boolean> {
  const { data, error } = await supabase.rpc("support_is_online");
  if (error) throw new Error(error.message);
  return Boolean(data);
}
