// #4912 bundle C explorer-save-nudge — the sender's dependencies, built from the things index.ts
// hands in (the keys, a database client, fetch, sendPush). Kept apart from index.ts so the real
// requests (the headers an email carries, the key a push carries, what counts as a failure) are
// tested without a network.
import type { EmailInput, InboxInput, NudgeDeps, NudgeRow, PushInput, PushResult } from "./nudge.ts";

/** How long the inbox call and the email call may each take before they are given up on. */
export const CALL_TIMEOUT_MS = 4_000;
/** sendPush's own limit (_shared/push-utils.ts aborts its request after 5 seconds). */
export const PUSH_TIMEOUT_MS = 5_000;

export interface WiringInput {
  supabaseUrl: string;
  serviceKey: string;
  resendKey: string;
  oneSignalAppId: string;
  oneSignalKey: string;
  resendUrl: string;
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: unknown }>;
  flagPushSent(notificationId: string, at: string): Promise<{ error: unknown }>;
  fetchImpl: typeof fetch;
  /** _shared/push-utils.ts sendPush. */
  sendPushImpl(payload: {
    targetUserId: string;
    rowId: string;
    title: string;
    body: string;
    data: Record<string, unknown>;
    app: "consumer";
    iosBadgeType: string;
    iosBadgeCount: number;
    oneSignalIdempotencyKey: string;
    onRejected: (safeCode: string) => void;
  }): Promise<boolean>;
  signUnsubscribe(email: string, campaignId: string, exp: number): Promise<string>;
  sha256Hex(input: string): Promise<string>;
  now?: () => Date;
  log?: (message: string) => void;
  /** The limit on the inbox and email calls; CALL_TIMEOUT_MS unless a test shortens it. */
  callTimeoutMs?: number;
}

export function buildDeps(w: WiringInput): NudgeDeps {
  const now = w.now ?? (() => new Date());
  const callTimeoutMs = w.callTimeoutMs ?? CALL_TIMEOUT_MS;
  return {
    isServiceBearer(request) {
      const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      return w.serviceKey.length > 0 && bearer === w.serviceKey;
    },
    hasProviderKeys: () => w.resendKey.length > 0 && w.oneSignalAppId.length > 0 && w.oneSignalKey.length > 0,
    async claimDue(limit) {
      const { data, error } = await w.rpc("explorer_save_nudge_claim_due", { p_limit: limit });
      if (error) throw new Error("claim_failed");
      return (Array.isArray(data) ? data : []) as NudgeRow[];
    },
    async stillDue(userId, step) {
      const { data, error } = await w.rpc("explorer_save_nudge_still_due", { p_user: userId, p_step: step });
      if (error) throw new Error("still_due_failed");
      return data === true;
    },
    async pushStillAllowed(userId) {
      const { data, error } = await w.rpc("explorer_save_nudge_push_allowed", { p_user: userId });
      if (error) throw new Error("push_allowed_failed");
      return data === true;
    },
    async emailOnly(userId, step, email) {
      const { data, error } = await w.rpc("explorer_save_nudge_email_only", { p_user: userId, p_step: step, p_email: email });
      if (error) throw new Error("email_only_failed");
      return data === true;
    },
    async mark(userId, step, state, channel, reason) {
      const { error } = await w.rpc("explorer_save_nudge_mark", {
        p_user: userId,
        p_step: step,
        p_state: state,
        p_channel: channel,
        p_reason: reason,
      });
      if (error) throw new Error("mark_failed");
    },
    async writeInbox(input: InboxInput) {
      try {
        const res = await w.fetchImpl(`${w.supabaseUrl}/functions/v1/notify-dispatch`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.serviceKey}` },
          body: JSON.stringify({ ...input, skipPush: true }),
          signal: AbortSignal.timeout(callTimeoutMs),
        });
        if (!res.ok) return { ok: false, notificationId: null };
        const body = await res.json().catch(() => null) as {
          success?: boolean;
          notificationId?: unknown;
          reason?: unknown;
          listOnly?: unknown;
          loud?: unknown;
        } | null;
        if (body?.success !== true) return { ok: false, notificationId: null };
        return {
          ok: true,
          notificationId: typeof body.notificationId === "string" ? body.notificationId : null,
          ...(body.reason === "alert_off"
            ? { noPush: "alert_off" as const }
            : body.listOnly === true
            ? { noPush: "list_only" as const }
            : {}),
          ...(typeof body.loud === "boolean" ? { loud: body.loud } : {}),
        };
      } catch {
        return { ok: false, notificationId: null };
      }
    },
    async sendPush(input: PushInput): Promise<PushResult> {
      // No answer, or an answer with no reason, is "unknown": it must never read as "no subscription".
      let code = "provider_outcome_unknown";
      try {
        const accepted = await w.sendPushImpl({
          targetUserId: input.userId,
          rowId: input.rowId,
          title: input.title,
          body: input.body,
          data: input.data,
          ...(input.loud === undefined ? {} : { loud: input.loud }),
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
      const { error } = await w.flagPushSent(notificationId, now().toISOString());
      if (error) throw new Error("push_sent_flag_failed");
    },
    signUnsubscribe: w.signUnsubscribe,
    async sendEmail(input: EmailInput) {
      try {
        const res = await w.fetchImpl(w.resendUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${w.resendKey}`,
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
            // RFC 8058 one-click: the mail client posts to this address.
            headers: {
              "List-Unsubscribe": `<${input.oneClickUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
          }),
          signal: AbortSignal.timeout(callTimeoutMs),
        });
        if (!res.ok) return { ok: false, error: `provider_${res.status}`, status: res.status };
        return { ok: true };
      } catch {
        return { ok: false, error: "provider_unavailable" };
      }
    },
    sha256Hex: w.sha256Hex,
    now,
    log: w.log ?? ((message) => console.warn(message)),
  };
}
