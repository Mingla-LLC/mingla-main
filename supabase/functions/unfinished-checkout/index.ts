// #4928 unfinished-checkout — public (verify_jwt = false): anonymous buyers save as they type; a
// signed-in user's JWT is read when present. Service-role DB access only, through
// unfinished_checkout_save / unfinished_checkout_rate_ok / unfinished_checkout_resume and the
// checkout quote RPC, plus (S5) unfinished_checkout_ad_start_claim / _record through
// fireAdUnfinishedCheckoutStart. The logic lives in ./handler.ts.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (platform). No new secret.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { type AccountContact, handleUnfinishedCheckout } from "./handler.ts";
import { fireAdUnfinishedCheckoutStart } from "../_shared/adConversionFire.ts";

const E164 = /^\+[1-9][0-9]{6,14}$/;

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

serve(async (req: Request): Promise<Response> => {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return await handleUnfinishedCheckout(req, {
    async userIdFromRequest(request: Request): Promise<string | null> {
      const header = request.headers.get("authorization");
      if (!header) return null;
      const token = header.replace(/^Bearer\s+/i, "").trim();
      if (!token || token === serviceKey) return null;
      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data.user) return null;
      return data.user.id;
    },
    hashIp: (ip: string) => sha256Hex(`unfinished_save:ip:${ip}`),
    async rateOk(ipHash: string, bucket: "ip" | "unknown"): Promise<boolean> {
      const { data, error } = await supabase.rpc("unfinished_checkout_rate_ok", {
        p_scope_hash: ipHash,
        p_bucket: bucket,
      });
      if (error) throw new Error("limiter_failed");
      return data !== false;
    },
    async priceCart({ eventId, lines, eventDateIds, userId }) {
      const { data, error } = await supabase.rpc("issue_3872_ticket_quote", {
        p_event_id: eventId,
        p_lines: lines.map((line) => ({
          ticketTypeId: line.ticketTypeId,
          quantity: line.quantity,
          paymentPlanChoice: "full",
        })),
        p_event_date_ids: eventDateIds.length > 0 ? eventDateIds : null,
        p_booked_start_at: null,
        p_booked_end_at: null,
        p_booked_party_size: null,
        p_payment_plan_choice: "full",
        p_discount_code: null,
        p_buyer_email: null,
        p_buyer_phone_e164: null,
        p_buyer_user_id: userId,
        p_link_token_hash: null,
        p_queued: false,
      });
      if (error !== null || data === null || typeof data !== "object") {
        throw new Error("quote_failed");
      }
      const quote = data as Record<string, unknown>;
      const total = Number(quote.netSubtotalCents ?? 0);
      const currency = typeof quote.currency === "string" ? quote.currency : "";
      if (!Number.isFinite(total)) throw new Error("quote_failed");
      return { totalMinor: Math.trunc(total), currency };
    },
    async accountContact(userId: string): Promise<AccountContact> {
      // Same authority as Explorer's checkout contact: name from the profile's display name,
      // email from auth, phone from the profile only when it is strict E.164.
      const [{ data: auth }, { data: profile }] = await Promise.all([
        supabase.auth.admin.getUserById(userId),
        supabase.from("profiles").select("display_name, phone").eq("id", userId)
          .maybeSingle(),
      ]);
      const name = typeof profile?.display_name === "string" &&
          profile.display_name.trim().length >= 2
        ? profile.display_name.trim().slice(0, 80)
        : null;
      const email = typeof auth?.user?.email === "string" ? auth.user.email : null;
      const phone = typeof profile?.phone === "string" && E164.test(profile.phone.trim())
        ? profile.phone.trim()
        : null;
      return { name, email, phone };
    },
    async save(payload) {
      const { data, error } = await supabase.rpc("unfinished_checkout_save", {
        p: payload,
      });
      if (error) {
        throw new Error(String(error.code ?? "") + " " + String(error.message ?? "save_failed"));
      }
      return (data ?? {}) as Record<string, unknown>;
    },
    async resume(token: string) {
      const { data, error } = await supabase.rpc("unfinished_checkout_resume", {
        p_token: token,
      });
      if (error) throw new Error("resume_failed");
      return (data ?? { expired: true, eventId: null }) as Record<string, unknown>;
    },
    async enabled(): Promise<boolean> {
      const { data, error } = await supabase.from("feature_flags").select("is_enabled")
        .eq("flag_key", "checkout_recovery").maybeSingle();
      if (error) throw new Error("flag_read_failed");
      return data?.is_enabled === true;
    },
    // #4928 S5: the server early checkout start. The claim inside decides whether anything is
    // sent; tokens come from the existing CAPI connections (no new secret).
    async adStart(input) {
      await fireAdUnfinishedCheckoutStart(supabase as never, input);
    },
    log: (message: string) => console.warn(message),
  });
});
