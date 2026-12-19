// #4928 S2 unfinished-checkout-remind — sends the two unfinished-checkout reminder emails.
//
// CRON ONLY: pg_cron job `unfinished-checkouts-remind` posts every 5 minutes with the vault
// service_role_key (the forms-automation-sender pattern). verify_jwt = true at the gateway and the
// bearer is compared to SUPABASE_SERVICE_ROLE_KEY in code; any other caller is 401.
// It sends nothing while feature_flags.checkout_recovery is off (rule 1, and again under the lock
// in unfinished_checkout_begin_send). The logic lives in ./remind.ts.
//
// Env: RESEND_API_KEY, UNSUBSCRIBE_TOKEN_SECRET (both existing); optional BUSINESS_WEB_ORIGIN
// (existing; the Finish booking link's origin), LOCAL_RESEND_API_URL (a local stack's mail
// catcher only) and MINGLA_SEND_ALLOWLIST (#4847 test send lock). No new secret.
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { signUnsubscribeToken } from "../_shared/marketingTokens.ts";
import { resendEmailsUrl } from "../_shared/adapters/emailAdapter.ts";
import { PRODUCTION_BUSINESS_WEB_ORIGIN } from "../_shared/businessWebOrigin.ts";
import { type ReminderContext, runRemind } from "./remind.ts";
import {
  type DeliverabilityConfig,
  enqueueDeliverabilityAlert,
  guardBlocked,
  hourKey,
  loadDeliverabilityConfig,
} from "../marketing-send/deliverability.ts";

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function handler(req: Request): Promise<Response> {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const localResend = Deno.env.get("LOCAL_RESEND_API_URL");
  const webOrigin = (Deno.env.get("BUSINESS_WEB_ORIGIN") ?? "").trim() || PRODUCTION_BUSINESS_WEB_ORIGIN;
  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const env: Record<string, string | undefined> = { LOCAL_RESEND_API_URL: localResend, SUPABASE_URL: url };
  // #4962 — the deliverability modes, read once per run (unreadable reads all-off: today).
  let dlv: DeliverabilityConfig | undefined;
  const config = async (): Promise<DeliverabilityConfig> => {
    if (dlv === undefined) {
      const read = await loadDeliverabilityConfig(supabase);
      if (read.error !== null) console.error("[unfinished-checkout-remind] deliverability_config_unreadable");
      dlv = read.config;
    }
    return dlv;
  };
  const brandDomains = new Map<string, string>();
  return await runRemind(req, {
    isServiceBearer(request) {
      const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      return serviceKey.length > 0 && bearer === serviceKey;
    },
    async claimDue(limit) {
      const { data, error } = await supabase.rpc("unfinished_checkout_claim_due", { p_limit: limit });
      if (error) throw new Error("claim_failed");
      return (data ?? []) as ReminderContext[];
    },
    async mark(messageId, state, reason, dueAt) {
      const { error } = await supabase.rpc("unfinished_checkout_mark_message", {
        p_message_id: messageId,
        p_state: state,
        p_reason: reason,
        p_due_at: dueAt ?? null,
      });
      if (error) throw new Error("mark_failed");
    },
    async beginSend(messageId, tokenHash, expiresAt, discountId) {
      const { data, error } = await supabase.rpc("unfinished_checkout_begin_send", {
        p_message_id: messageId,
        p_token_hash: tokenHash,
        p_resume_expires_at: expiresAt,
        p_discount_id: discountId,
      });
      if (error) throw new Error("begin_send_failed");
      return data === true;
    },
    signUnsubscribe: (email, brandId, messageId) =>
      signUnsubscribeToken({
        recipient_email: email,
        campaign_id: `unfinished-checkout:${messageId}`,
        brand_id: brandId,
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
        if (!res.ok) return { ok: false, error: `provider_${res.status}` };
        return { ok: true };
      } catch {
        return { ok: false, error: "provider_unavailable" };
      }
    },
    hasProviderKey: () => resendKey.length > 0,
    deliverability: {
      async blocked(brandId, email) {
        const c = await config();
        if (c.suppression_mode === "off" || email.length === 0) return null;
        // Shadow never changes a reminder: a read failure there sends as main (named log). On: it
        // throws, so the reminder waits 5 minutes (remind.ts) and ops are alerted once an hour.
        const guard = await guardBlocked(supabase, c.suppression_mode, brandId, [email.toLowerCase().trim()], "checkout_reminder");
        if (guard.failed) {
          await enqueueDeliverabilityAlert(
            supabase,
            "suppression_check_failed",
            `suppression_check_failed:checkout_reminder:${hourKey(Date.now())}`,
            brandId,
            null,
          );
          throw new Error("suppression_check_failed");
        }
        const reason = guard.blocked.get(email.toLowerCase().trim()) ?? null;
        if (c.suppression_mode === "shadow") {
          if (reason !== null) console.warn(JSON.stringify({ event: "deliverability_guard_shadow", source: "checkout_reminder" }));
          return null;
        }
        return reason;
      },
      async domain(brandId) {
        const c = await config();
        if (c.sending_tiers_mode !== "on") return "campaigns.usemingla.com";
        const cached = brandDomains.get(brandId);
        if (cached !== undefined) return cached;
        const { data, error } = await supabase.rpc("mkt_brand_sending_identity_v1", { p_brand_id: brandId });
        // An identity read failure sends from campaigns. (today); never a reason to drop mail.
        const domain = !error && (data as { domain?: unknown } | null)?.domain === "updates.usemingla.com"
          ? "updates.usemingla.com"
          : "campaigns.usemingla.com";
        if (error) console.error("[unfinished-checkout-remind] sending_identity_unreadable");
        brandDomains.set(brandId, domain);
        return domain;
      },
      async record(brandId, email, domain) {
        const c = await config();
        if (c.pacing_mode === "off") return;
        const { error } = await supabase.rpc("mkt_pacing_record_v1", {
          p_source: "checkout_reminder",
          p_brand_id: brandId,
          p_emails: [email],
          p_sending_domain: domain,
        });
        if (error) throw new Error("pacing_record_failed");
      },
    },
    webOrigin,
    now: () => new Date(),
    randomToken: () => base64Url(crypto.getRandomValues(new Uint8Array(32))),
    sha256Hex,
    log: (message) => console.warn(message),
  });
}

if (import.meta.main) {
  serve(handler);
}
