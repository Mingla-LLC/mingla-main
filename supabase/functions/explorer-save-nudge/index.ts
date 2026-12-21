// #4912 bundle C explorer-save-nudge — messages new explorers who have saved nothing,
// about 24 and 72 hours after sign-up: a push, or an email when push is off.
//
// CRON ONLY: pg_cron job `issue_4912_explorer_save_nudge` posts every 10 minutes with the vault
// service_role_key (the unfinished-checkout-remind pattern). verify_jwt = true at the gateway and
// the bearer is compared to SUPABASE_SERVICE_ROLE_KEY in code; any other caller is 401.
// It sends nothing while feature_flags.explorer_save_nudge is off, except to the test accounts
// listed in Admin. The logic lives in ./nudge.ts, the requests it makes in ./wiring.ts.
//
// Env: RESEND_API_KEY, UNSUBSCRIBE_TOKEN_SECRET, ONESIGNAL_APP_ID, ONESIGNAL_REST_API_KEY (all
// existing); optional LOCAL_RESEND_API_URL (a local stack's mail catcher only) and
// MINGLA_SEND_ALLOWLIST (#4847 test send lock). No new secret.
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { signUnsubscribeToken } from "../_shared/marketingTokens.ts";
import { resendEmailsUrl } from "../_shared/adapters/emailAdapter.ts";
import { sendPush } from "../_shared/push-utils.ts";
import { runNudge } from "./nudge.ts";
import { buildDeps } from "./wiring.ts";

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function handler(req: Request): Promise<Response> {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const localResend = Deno.env.get("LOCAL_RESEND_API_URL");
  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const env: Record<string, string | undefined> = { LOCAL_RESEND_API_URL: localResend, SUPABASE_URL: url };
  return await runNudge(
    req,
    buildDeps({
      supabaseUrl: url,
      serviceKey,
      resendKey: Deno.env.get("RESEND_API_KEY") ?? "",
      oneSignalAppId: Deno.env.get("ONESIGNAL_APP_ID") ?? "",
      oneSignalKey: Deno.env.get("ONESIGNAL_REST_API_KEY") ?? "",
      resendUrl: resendEmailsUrl((name) => env[name]),
      rpc: async (name, args) => await supabase.rpc(name, args),
      flagPushSent: async (notificationId, at) =>
        await supabase.from("notifications").update({ push_sent: true, push_sent_at: at }).eq("id", notificationId),
      fetchImpl: fetch,
      sendPushImpl: (payload) => sendPush(payload),
      // Mingla's own unsubscribe: no brand (see nudge.ts unsubscribeCampaignId).
      signUnsubscribe: (email, campaignId, exp) =>
        signUnsubscribeToken({ recipient_email: email, campaign_id: campaignId, brand_id: null, exp }),
      sha256Hex,
    }),
  );
}

if (import.meta.main) {
  serve(handler);
}
