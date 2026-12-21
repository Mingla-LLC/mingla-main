// #4912 bundle C explorer-save-nudge — messages new explorers who have saved nothing,
// about 24 and 72 hours after sign-up: a push, or an email when push is off.
//
// CRON ONLY: pg_cron job `issue_4912_explorer_save_nudge` posts hourly with the vault
// service_role_key (the unfinished-checkout-remind pattern). verify_jwt = true at the gateway and
// the bearer is compared to SUPABASE_SERVICE_ROLE_KEY in code; any other caller is 401.
// It sends nothing while feature_flags.explorer_save_nudge is off, except to the test accounts
// listed in Admin. The logic lives in ./nudge.ts.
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
import { type NudgeRow, NUDGE_UNSUBSCRIBE_BRAND_ID, runNudge } from "./nudge.ts";

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function handler(req: Request): Promise<Response> {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const oneSignalAppId = Deno.env.get("ONESIGNAL_APP_ID") ?? "";
  const oneSignalKey = Deno.env.get("ONESIGNAL_REST_API_KEY") ?? "";
  const localResend = Deno.env.get("LOCAL_RESEND_API_URL");
  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const env: Record<string, string | undefined> = { LOCAL_RESEND_API_URL: localResend, SUPABASE_URL: url };
  return await runNudge(req, {
    isServiceBearer(request) {
      const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      return serviceKey.length > 0 && bearer === serviceKey;
    },
    hasProviderKeys: () => resendKey.length > 0 && oneSignalAppId.length > 0 && oneSignalKey.length > 0,
    async claimDue(limit) {
      const { data, error } = await supabase.rpc("explorer_save_nudge_claim_due", { p_limit: limit });
      if (error) throw new Error("claim_failed");
      return (data ?? []) as NudgeRow[];
    },
    async stillDue(userId, step) {
      const { data, error } = await supabase.rpc("explorer_save_nudge_still_due", { p_user: userId, p_step: step });
      if (error) throw new Error("still_due_failed");
      return data === true;
    },
    async mark(userId, step, state, channel, reason) {
      const { error } = await supabase.rpc("explorer_save_nudge_mark", {
        p_user: userId,
        p_step: step,
        p_state: state,
        p_channel: channel,
        p_reason: reason,
      });
      if (error) throw new Error("mark_failed");
    },
    async writeInbox(input) {
      try {
        const res = await fetch(`${url}/functions/v1/notify-dispatch`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ ...input, skipPush: true }),
        });
        if (!res.ok) return { ok: false, notificationId: null };
        const body = await res.json().catch(() => null) as { success?: boolean; notificationId?: unknown } | null;
        if (body?.success !== true) return { ok: false, notificationId: null };
        return { ok: true, notificationId: typeof body.notificationId === "string" ? body.notificationId : null };
      } catch {
        return { ok: false, notificationId: null };
      }
    },
    async sendPush(input) {
      let code = "provider_outcome_unknown";
      try {
        const accepted = await sendPush({
          targetUserId: input.userId,
          title: input.title,
          body: input.body,
          data: input.data,
          app: "consumer",
          iosBadgeType: "Increase",
          iosBadgeCount: 1,
          oneSignalIdempotencyKey: input.idempotencyKey,
          onRejected: (safeCode) => {
            code = safeCode;
          },
        });
        return accepted ? { accepted: true } : { accepted: false, code };
      } catch {
        return { accepted: false, code: "provider_outcome_unknown" };
      }
    },
    async markPushSent(notificationId) {
      const { error } = await supabase.from("notifications")
        .update({ push_sent: true, push_sent_at: new Date().toISOString() })
        .eq("id", notificationId);
      if (error) throw new Error("push_sent_flag_failed");
    },
    signUnsubscribe: (email, campaignId, exp) =>
      signUnsubscribeToken({
        recipient_email: email,
        campaign_id: campaignId,
        brand_id: NUDGE_UNSUBSCRIBE_BRAND_ID,
        exp,
      }),
    async sendEmail(input) {
      try {
        const res = await fetch(resendEmailsUrl((name) => env[name]), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": input.idempotencyKey,
          },
          body: JSON.stringify({
            from: input.from,
            to: [input.to],
            subject: input.subject,
            html: input.html,
            text: input.text,
            reply_to: input.replyTo,
            // RFC 8058 one-click, global scope (the URL carries ?scope=global).
            headers: {
              "List-Unsubscribe": `<${input.unsubscribeUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
          }),
        });
        if (!res.ok) return { ok: false, error: `provider_${res.status}`, status: res.status };
        return { ok: true };
      } catch {
        return { ok: false, error: "provider_unavailable" };
      }
    },
    sha256Hex,
    now: () => new Date(),
    log: (message) => console.warn(message),
  });
}

if (import.meta.main) {
  serve(handler);
}
