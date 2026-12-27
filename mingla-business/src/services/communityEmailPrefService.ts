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
