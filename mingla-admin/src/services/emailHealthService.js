// Issue #4962 — Email health data layer. One thin function per RPC; the database does the work and
// checks the caller is staff and that every write carries a reason. Throws on error with the code kept,
// so the page can tell "this function is not in production yet" from a failed load.
import { supabase } from "../lib/supabase";

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const err = new Error(error.message || "Could not reach Email health.");
    err.code = error.code;
    throw err;
  }
  return data;
}

export const getEmailHealthOverview = () => rpc("admin_email_health_overview_v1");
export const getBrandEmailHealth = (brandId) => rpc("admin_brand_email_health_v1", { p_brand_id: brandId });
export const listEmailDeliverabilitySettings = () => rpc("admin_list_email_deliverability_settings_v1");
export const setEmailDeliverabilitySetting = (key, value, reason) =>
  rpc("admin_set_email_deliverability_setting_v1", { p_key: key, p_value: value, p_reason: reason });
export const promoteShadowSuppressions = (reason) => rpc("admin_promote_shadow_suppressions_v1", { p_reason: reason });
export const liftBrandEmailHold = (brandId, reason, probation = true) =>
  rpc("admin_lift_brand_email_hold_v1", { p_brand_id: brandId, p_reason: reason, p_probation: probation });
export const placeBrandEmailHold = (brandId, reason) =>
  rpc("admin_place_brand_email_hold_v1", { p_brand_id: brandId, p_reason: reason });
export const exemptCampaignFromHold = (campaignId, reason) =>
  rpc("admin_exempt_campaign_from_hold_v1", { p_campaign_id: campaignId, p_reason: reason });
export const setBrandSendingTier = (brandId, tier, reason) =>
  rpc("admin_set_brand_sending_tier_v1", { p_brand_id: brandId, p_tier: tier, p_reason: reason });
export const listBrandSendingTiers = () => rpc("admin_list_brand_sending_tiers_v1");
export const lookupEmailSuppression = (email) => rpc("admin_email_suppression_lookup_v1", { p_email: email });
export const liftEmailSuppression = (suppressionId, reason) =>
  rpc("admin_lift_email_suppression_v1", { p_suppression_id: suppressionId, p_reason: reason });
