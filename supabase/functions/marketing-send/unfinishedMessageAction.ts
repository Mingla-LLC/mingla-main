// #4928 S4 — the send_unfinished_v1 action: the real dependencies for ./unfinishedMessage.ts.
// The caller is a signed-in host (JWT); the rank and the switch are checked in SQL
// (unfinished_checkout_message_prepare). Email goes through Resend (LOCAL_RESEND_API_URL on a local
// stack), SMS through the shared smsAdapter on each country's marketing route (switches fail
// closed), push through notifyV2 like every campaign push. No new secret, no new env var.
import { jsonResponse, serviceClient, userClient } from "../_shared/ticketCheckout.ts";
import { brandCampaignSender } from "../_shared/email/brandCampaignSender.ts";
import {
  type DeliverabilityConfig,
  enqueueDeliverabilityAlert,
  guardBlocked,
  hourKey,
  loadDeliverabilityConfig,
  pacingEnforcing,
  pacingGateActive,
  resolveSendingDomain,
} from "./deliverability.ts";
import type { UnfinishedEmailGate } from "./unfinishedMessage.ts";
import { signUnsubscribeToken } from "../_shared/marketingTokens.ts";
import { smsAdapter } from "../_shared/adapters/smsAdapter.ts";
import { smsMarketingCountry } from "../_shared/e164Country.ts";
import { isWithinSmsWindow, smsLocalZones } from "../_shared/smsCountries.ts";
import {
  loadSmsCountrySwitches,
  smsMarketingRouteFromSwitches,
} from "../_shared/smsCountrySwitches.ts";
import { PRODUCTION_BUSINESS_WEB_ORIGIN } from "../_shared/businessWebOrigin.ts";
import { BRAND_CAMPAIGN_PUSH_CATEGORY } from "../_shared/brandReachMessages.ts";
import { campaignPushLink, campaignPushPayload } from "./pushCampaign.ts";
import {
  type GroupTotals,
  type PreparedGroup,
  parseUnfinishedSendBody,
  randomResumeToken,
  runUnfinishedSend,
  type UnfinishedClaim,
  type UnfinishedDeps,
  UNFINISHED_GATE_RETRY_MS,
  type UnfinishedRecipient,
  type UnfinishedSendBody,
} from "./unfinishedMessage.ts";

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Each caller reads its env name literally (the #2241 secret-contract audit classifies literal reads).
function origin(v: string | undefined, fallback: string): string {
  return (v !== undefined && v.trim().length > 0 ? v.trim() : fallback).replace(/\/+$/, "");
}

/** The answer for a prepare that the database refused (or that failed), by SQLSTATE. */
export function unfinishedPrepareError(code: string | undefined): { status: number; error: string } {
  switch (code) {
    case "42501":
      return { status: 403, error: "UNFINISHED_MESSAGE_FORBIDDEN" };
    case "55000":
      return { status: 409, error: "UNFINISHED_MESSAGE_OFF" };
    case "22023":
    case "P0002":
      return { status: 400, error: "UNFINISHED_MESSAGE_INVALID" };
    default:
      return { status: 500, error: "UNFINISHED_MESSAGE_FAILED" };
  }
}

export async function handleUnfinishedSendAction(
  req: Request,
  raw: unknown,
  options: { live: boolean; resendApiKey: string },
): Promise<Response> {
  const body = parseUnfinishedSendBody(raw);
  if (body === null) return jsonResponse({ error: "UNFINISHED_MESSAGE_INVALID" }, 400);
  const { data: actor } = await userClient(req).auth.getUser();
  if (actor.user === null) return jsonResponse({ error: "UNFINISHED_MESSAGE_FORBIDDEN" }, 403);
  const deps = unfinishedDeps(serviceClient(), options);
  try {
    const result = await runUnfinishedSend(actor.user.id, body, deps);
    return jsonResponse(result);
  } catch (error) {
    const answer = unfinishedPrepareError((error as { code?: string }).code);
    if (answer.status === 500) console.error("[marketing-send:unfinished] send_failed", String(error));
    return jsonResponse({ error: answer.error }, answer.status);
  }
}

/** The real dependencies of one Message run (the host's request, or the server's resume). */
// deno-lint-ignore no-explicit-any
export function unfinishedDeps(supabase: any, options: { live: boolean; resendApiKey: string }): UnfinishedDeps {
  const env: Record<string, string | undefined> = {
    LOCAL_RESEND_API_URL: Deno.env.get("LOCAL_RESEND_API_URL"),
    SUPABASE_URL: Deno.env.get("SUPABASE_URL"),
  };
  let switches: Awaited<ReturnType<typeof loadSmsCountrySwitches>> | undefined;
  // #4962 — the deliverability modes, read once per request (unreadable reads all-off: today).
  let dlv: DeliverabilityConfig | undefined;
  const config = async (): Promise<DeliverabilityConfig> => {
    if (dlv === undefined) {
      const read = await loadDeliverabilityConfig(supabase);
      if (read.error !== null) console.error("[marketing-send:unfinished] deliverability_config_unreadable");
      dlv = read.config;
    }
    return dlv;
  };
  const domains = new Map<string, string>();
  // deno-lint-ignore no-explicit-any
  let dispatchV2: ((c: any, i: any) => Promise<any>) | undefined;
  const deps: UnfinishedDeps = {
    async prepare(actorId, b) {
      const { data, error } = await supabase.rpc("unfinished_checkout_message_prepare", {
        p_actor_id: actorId,
        p_event_id: b.event_id,
        p_unfinished_ids: b.unfinished_ids,
        p_client_request_id: b.client_request_id,
        p_methods: b.methods,
      });
      if (error) {
        const e = new Error(`prepare:${error.code ?? ""}`) as Error & { code?: string };
        e.code = error.code;
        throw e;
      }
      return data as PreparedGroup;
    },
    async recipients(campaignId, after, limit) {
      const { data, error } = await supabase.rpc("biz_marketing_unfinished_send_audience_v1", {
        p_campaign_id: campaignId,
        p_after: after,
        p_limit: limit,
      });
      if (error) throw new Error("recipients_failed");
      return (data ?? []) as UnfinishedRecipient[];
    },
    async begin(campaignId, unfinishedId, tokenHash) {
      const { data, error } = await supabase.rpc("unfinished_checkout_message_begin", {
        p_campaign_id: campaignId,
        p_unfinished_id: unfinishedId,
        p_token_hash: tokenHash,
      });
      if (error) throw new Error("begin_failed");
      return (data ?? { skipped: "claim_failed" }) as UnfinishedClaim;
    },
    async finish(ledgerId, ok, reason, providerMessageId) {
      const args: Record<string, unknown> = { p_ledger_id: ledgerId, p_ok: ok, p_reason: reason };
      // #4962 — Resend's id links the row to its bounces, complaints and unsubscribes.
      if (typeof providerMessageId === "string" && providerMessageId.length > 0) {
        args.p_provider_message_id = providerMessageId;
      }
      let { error } = await supabase.rpc("unfinished_checkout_message_finish", args);
      // A database without the 4-argument form yet (edge deployed before the migration): record the
      // send without the id rather than leave the row queued.
      if (error && error.code === "PGRST202" && "p_provider_message_id" in args) {
        delete args.p_provider_message_id;
        ({ error } = await supabase.rpc("unfinished_checkout_message_finish", args));
      }
      if (error) console.error("[marketing-send:unfinished] finish_failed", error.message);
    },
    async finalize(campaignId) {
      const { data, error } = await supabase.rpc("unfinished_checkout_message_finalize", {
        p_campaign_id: campaignId,
      });
      if (error) console.error("[marketing-send:unfinished] finalize_failed", error.message);
      return String(data ?? "failed");
    },
    async groupTotals(groupId) {
      const { data, error } = await supabase.rpc("unfinished_checkout_message_group_totals", {
        p_group_id: groupId,
      });
      if (error) throw new Error("totals_failed");
      return data as GroupTotals;
    },
    async shortLink(campaignId, messageId, destination) {
      const trackingId = crypto.randomUUID();
      const { error } = await supabase.from("marketing_clicks").insert({
        campaign_id: campaignId,
        message_id: messageId,
        destination_url: destination,
        tracking_id: trackingId,
        link_kind: "finish",
      });
      if (error) throw new Error("short_link_failed");
      return `${origin(Deno.env.get("MINGLA_TRACKING_LINK_ORIGIN"), "https://usemingla.com/m")}/${trackingId}`;
    },
    signUnsubscribe: (email, brandId, ledgerId) =>
      signUnsubscribeToken({
        recipient_email: email,
        campaign_id: `unfinished-message:${ledgerId}`,
        brand_id: brandId,
      }),
    async sendEmail(input) {
      try {
        // Loaded here, not at the top: emailAdapter pulls in senders.ts, which reads env at
        // import time, and marketing-send must load without env access (#1995 suites).
        const { resendEmailsUrl } = await import("../_shared/adapters/emailAdapter.ts");
        const res = await fetch(resendEmailsUrl((name) => env[name]), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.resendApiKey}`,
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
            headers: {
              "List-Unsubscribe": `<${input.unsubscribeUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
          }),
        });
        if (!res.ok) return { ok: false, error: `provider_${res.status}` };
        // #4962 — keep Resend's email id (a body that cannot be read still counts as sent).
        const body = await res.json().catch(() => null) as { id?: unknown } | null;
        return { ok: true, providerId: typeof body?.id === "string" && body.id.length > 0 ? body.id : null };
      } catch {
        return { ok: false, error: "provider_unavailable" };
      }
    },
    async sendSms(input) {
      if (switches === undefined) switches = await loadSmsCountrySwitches(supabase);
      const countryCode = smsMarketingCountry(input.to);
      const route = switches === null ? null : smsMarketingRouteFromSwitches(countryCode, switches);
      if (route === null) return { ok: false, error: "sms_country_off" };
      const result = await smsAdapter.send({
        to: input.to,
        brandName: input.brandName,
        message: input.message,
        countryCode,
        messagingServiceSid: route === "marketing" ? switches?.marketingServiceSid ?? null : null,
        marketingRoute: route,
        messageType: "marketing",
        stopFooterOwnLine: true,
      });
      return result.status === "sent" ? { ok: true } : { ok: false, error: `sms_${result.status}` };
    },
    async sendPush(input) {
      if (dispatchV2 === undefined) dispatchV2 = (await import("../_shared/notifyV2.ts")).dispatchV2;
      const list = { brandName: input.brandName, brandSlug: input.brandSlug, eventSlug: input.eventSlug, title: input.title };
      const result = await dispatchV2(supabase, {
        user_id: input.userId,
        category_key: BRAND_CAMPAIGN_PUSH_CATEGORY,
        payload: campaignPushPayload(list, input.body, "book", input.campaignId),
        deep_link: campaignPushLink(input.brandSlug, input.eventSlug),
        idempotency_key: `unfinished-push:${input.campaignId}:${input.userId}`,
        requested_channel: "push",
      });
      // deno-lint-ignore no-explicit-any
      const push = (result?.deliveries ?? []).find((row: any) => row.channel === "push");
      return result?.success && push && ["sent", "delivered"].includes(push.status)
        ? { ok: true }
        : { ok: false, error: push?.status === "suppressed" ? "can_send_denied" : "no_device" };
    },
    // Blast's own rule (#4892): a number whose local time Mingla cannot place has no window.
    smsWindowOpen(phone, now) {
      const countryCode = smsMarketingCountry(phone);
      const zones = smsLocalZones(phone, countryCode);
      if (zones === null || zones.length === 0) return true;
      return isWithinSmsWindow(phone, countryCode, now);
    },
    sender: (brand, domain) => brandCampaignSender(brand, domain),
    // #4962 (D12) — Message all follows the brand's tier (campaigns. while sending tiers are off).
    async senderDomain(brandId, campaignId) {
      const cached = domains.get(campaignId);
      if (cached !== undefined) return cached;
      const c = await config();
      const resolved = await resolveSendingDomain(supabase, campaignId, brandId, c.sending_tiers_mode);
      domains.set(campaignId, resolved.domain);
      return resolved.domain;
    },
    // #4962 (D3) — Message all is guarded, paced and holdable like a Blast. Shadow never changes a
    // send: a guard or grant read failure there sends as main (named log). Enforcing (on, or a
    // staff hold): a read failure throws, so the runner waits 5 minutes and the cron retries it.
    async emailGate(campaignId, brandId, emails): Promise<UnfinishedEmailGate> {
      const c = await config();
      const gate: UnfinishedEmailGate = { blocked: new Map(), allowed: null, stop: null, nextAt: null };
      if (c.suppression_mode !== "off") {
        const guard = await guardBlocked(supabase, c.suppression_mode, brandId, emails, campaignId);
        if (guard.failed) {
          await enqueueDeliverabilityAlert(
            supabase,
            "suppression_check_failed",
            `suppression_check_failed:${campaignId}:${hourKey(Date.now())}`,
            brandId,
            campaignId,
          );
          throw new Error("suppression_check_failed");
        }
        if (c.suppression_mode === "on") gate.blocked = guard.blocked;
        else if (guard.blocked.size > 0) {
          console.warn(JSON.stringify({ event: "deliverability_guard_shadow", campaign_id: campaignId, would_skip: guard.blocked.size }));
        }
      }
      if (pacingGateActive(c, brandId)) {
        const domain = domains.get(campaignId) ??
          (await resolveSendingDomain(supabase, campaignId, brandId, c.sending_tiers_mode)).domain;
        domains.set(campaignId, domain);
        const kept = emails.filter((e) => !gate.blocked.has(e));
        let data: unknown = null;
        let failed = false;
        try {
          const answer = await supabase.rpc("mkt_pacing_grant_for_emails_v1", {
            p_campaign_id: campaignId,
            p_brand_id: brandId,
            p_source: "host_unfinished_message",
            p_emails: kept,
            p_sending_domain: domain,
          });
          if (answer.error) failed = true;
          data = answer.data;
        } catch {
          failed = true;
        }
        if (failed) {
          if (!pacingEnforcing(c, brandId)) {
            console.error(JSON.stringify({ event: "pacing_grant_failed_shadow", campaign_id: campaignId }));
            return gate;
          }
          console.error(JSON.stringify({ event: "pacing_grant_failed", campaign_id: campaignId }));
          await enqueueDeliverabilityAlert(
            supabase,
            "pacing_grant_failed",
            `pacing_grant_failed:${campaignId}:${hourKey(Date.now())}`,
            brandId,
            campaignId,
          );
          throw new Error("pacing_grant_failed");
        }
        const answer = (data ?? {}) as {
          mode?: unknown;
          held?: unknown;
          past_event?: unknown;
          allowed?: unknown;
          next_at?: unknown;
        };
        gate.nextAt = typeof answer.next_at === "string" ? answer.next_at : null;
        if (answer.held === true) return { ...gate, stop: "held" };
        if (answer.past_event === true) return { ...gate, stop: "past_event" };
        if (answer.mode === "on") {
          gate.allowed = new Set(Array.isArray(answer.allowed) ? answer.allowed.filter((e): e is string => typeof e === "string") : []);
        }
      }
      return gate;
    },
    async emailWait(campaignId, reason, nextAt, eventStarted) {
      try {
        const { error } = await supabase.rpc("mkt_unfinished_email_wait_v1", {
          p_campaign_id: campaignId,
          p_reason: reason,
          p_next_at: nextAt,
          p_event_started: eventStarted,
        });
        if (error) console.error("[marketing-send:unfinished] email_wait_failed", error.message);
      } catch (error) {
        console.error("[marketing-send:unfinished] email_wait_failed", String(error));
      }
    },
    live: options.live,
    webOrigin: origin(Deno.env.get("BUSINESS_WEB_ORIGIN"), PRODUCTION_BUSINESS_WEB_ORIGIN),
    unsubscribeOrigin: origin(Deno.env.get("MINGLA_UNSUBSCRIBE_LINK_ORIGIN"), "https://usemingla.com/unsubscribe"),
    randomToken: randomResumeToken,
    sha256Hex,
    now: () => Date.now(),
    log: (message) => console.warn(message),
  };
  return deps;
}

/** One waiting Message the minute cron claimed (mkt_unfinished_resume_claim_v1). */
export interface UnfinishedResumeRow {
  campaign_id: string;
  group_id: string;
  account_id: string;
  event_id: string | null;
  unfinished_ids: string[] | null;
  subject: string | null;
  body: string | null;
}

/** The server's share of one cron minute for waiting Messages (Blasts keep their own budget). */
export const UNFINISHED_RESUME_BUDGET_MS = 20_000;

/**
 * #4962 (D3) — the server path that resumes host "Message all" email held back by pacing or a hold:
 * the marketing-send minute cron claims due Messages and runs each again as its own host with the
 * same request id (the ledger means nobody gets it twice). Out of time with people left: the next
 * minute continues it. The host lost the right to send, or checkout recovery is off: it closes.
 */
export async function resumeWaitingUnfinishedMessages(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  deps: UnfinishedDeps,
  options: { limit?: number; budgetMs?: number } = {},
): Promise<{ claimed: number; resumed: number; closed: number }> {
  const { data, error } = await supabase.rpc("mkt_unfinished_resume_claim_v1", { p_limit: options.limit ?? 2 });
  if (error) throw new Error("unfinished_resume_claim_failed");
  const rows = (Array.isArray(data) ? data : []) as UnfinishedResumeRow[];
  let resumed = 0;
  let closed = 0;
  const started = deps.now();
  const budget = options.budgetMs ?? UNFINISHED_RESUME_BUDGET_MS;
  for (const row of rows) {
    const left = budget - (deps.now() - started);
    if (row.event_id === null || row.subject === null || row.body === null || left <= 0) {
      // Not runnable now: try again next minute (never dropped).
      await deps.emailWait?.(row.campaign_id, "retry", new Date(deps.now() + 60_000).toISOString(), 0);
      continue;
    }
    const body: UnfinishedSendBody = {
      event_id: row.event_id,
      client_request_id: row.group_id,
      unfinished_ids: row.unfinished_ids,
      methods: { email: { subject: row.subject, body: row.body } },
    };
    try {
      const result = await runUnfinishedSend(row.account_id, body, deps, { budgetMs: left });
      resumed += 1;
      if (!result.done && result.emailWaiting === undefined) {
        await deps.emailWait?.(row.campaign_id, "retry", new Date(deps.now() + 60_000).toISOString(), 0);
      }
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "42501" || code === "55000" || code === "22023" || code === "P0002") {
        // The host can no longer send this, or recovery is off: close it with what went out.
        console.error(`[marketing-send:unfinished] resume_closed ${row.campaign_id} ${code}`);
        await deps.emailWait?.(row.campaign_id, "done", null, 0);
        await deps.finalize(row.campaign_id);
        closed += 1;
      } else {
        console.error(`[marketing-send:unfinished] resume_failed ${row.campaign_id} ${String(error)}`);
        await deps.emailWait?.(
          row.campaign_id,
          "retry",
          new Date(deps.now() + UNFINISHED_GATE_RETRY_MS).toISOString(),
          0,
        );
      }
    }
  }
  return { claimed: rows.length, resumed, closed };
}
