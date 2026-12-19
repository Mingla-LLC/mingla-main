/**
 * #4962 — the brand Blasts list: every buyer of the brand's live events, one
 * row per person, from the server roster (biz_marketing_brand_roster_v1) with
 * the send's own consent decision per method. Kept out of the audience service
 * so it loads on intent, not on the boot path.
 */

import { supabase } from "../supabase";
import { maskEmail, maskPhone, toConsentReason, type ResolveBuyersResult } from "./marketingAudienceService";
import type { BuyerRowData } from "../../types/marketing";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const rosterCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** #4962 — one brand roster row (biz_marketing_brand_roster_v1) as a BuyerRow. */
export function brandRosterRowToBuyer(row: Record<string, unknown>): BuyerRowData {
  const email = typeof row.email === "string" ? row.email : null;
  const phone = typeof row.phone === "string" ? row.phone : null;
  const emailReason = toConsentReason(row.emailReason);
  const smsReason = toConsentReason(row.smsReason);
  return {
    contact_key: String(row.key),
    display_name: typeof row.name === "string" ? row.name : "Anonymous buyer",
    masked_email: maskEmail(email),
    raw_email: email,
    masked_phone: maskPhone(phone),
    raw_phone: phone,
    order_count: rosterCount(row.orderCount),
    total_spend_minor: rosterCount(row.totalSpendMinor),
    total_spend_currency: typeof row.currency === "string" ? row.currency : "USD",
    last_event_id: typeof row.lastEventId === "string" ? row.lastEventId : null,
    last_event_name: typeof row.lastEventName === "string" ? row.lastEventName : null,
    last_purchase_at: typeof row.lastAt === "string" ? row.lastAt : null,
    consent: {
      email_marketing_ok: row.emailOk === true,
      sms_marketing_ok: row.smsOk === true,
      unsubscribed_brand_scope: emailReason === "unsubscribed" || smsReason === "unsubscribed",
      unsubscribed_global_scope: false,
      ...(emailReason !== undefined ? { email_reason: emailReason } : {}),
      ...(smsReason !== undefined ? { sms_reason: smsReason } : {}),
    },
  };
}

/**
 * Resolve "all buyers of a brand" audience.
 *
 * #4962 — one row per person from the server (biz_marketing_brand_roster_v1),
 * with the send's own consent decision per method. The client no longer
 * computes consent from orders and unsubscribes: the header's reachable count
 * and each row's line come from the same verdict the send uses.
 */
export async function resolveBrandBuyers(
  brandId: string,
): Promise<ResolveBuyersResult> {
  if (!brandId) {
    throw new Error("resolveBrandBuyers: brandId is required");
  }
  if (!UUID_RE.test(brandId)) {
    throw new Error(`resolveBrandBuyers.brandId: expected UUID, got ${JSON.stringify(brandId)}`);
  }
  const { data, error } = await supabase.rpc("biz_marketing_brand_roster_v1", {
    p_brand_id: brandId,
  });
  if (error) throw error;
  const body = data as { rows?: unknown } | null;
  if (body === null || !Array.isArray(body.rows)) throw new Error("BRAND_ROSTER_INVALID_RESPONSE");
  const rows = (body.rows as Record<string, unknown>[]).map(brandRosterRowToBuyer);
  return {
    rows,
    reach: {
      total: rows.length,
      reachable_email: rows.filter((row) => row.consent.email_marketing_ok).length,
      reachable_sms: rows.filter((row) => row.consent.sms_marketing_ok).length,
    },
  };
}

