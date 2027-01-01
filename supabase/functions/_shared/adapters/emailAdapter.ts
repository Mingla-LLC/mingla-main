// META-ORCH-1161 Sub-A — email adapter.
//
// Thin wrapper over the existing Resend transactional render (_shared/email
// renderTransactionalEmail, generic_notification variant) → Resend HTTP. The
// dispatcher never touches Resend HTTP directly. The marketing render path stays
// in marketing-send (Sub-B); this adapter is the TRANSACTIONAL leg only.

import {
  assertNotResendSandbox,
  formatSenderHeader,
  renderTransactionalEmail,
  type SenderIdentity,
} from "../email/index.ts";
import type { AdapterResult } from "./smsAdapter.ts";
import { notificationHttpSafeCode } from "../notificationSafeError.ts";

export interface EmailSendInput {
  to: string;
  title: string;
  body: string; // plain paragraphs separated by \n\n
  cta?: { label: string; url: string };
  /** #4490 Explorer W1: a second link under the button. */
  secondaryCta?: { label: string; url: string };
  idempotencyKey?: string;
  beforeProviderIo?: () => Promise<void>;
  attachments?: Array<{ filename: string; content: string }>;
  /**
   * Issue #3827 — a message already rendered through `renderShell` by its own
   * module. When given it is sent as is and `title` / `body` / `cta` are not
   * rendered. Absent, the generic body is rendered exactly as before.
   */
  rendered?: {
    subject: string;
    html: string;
    text: string;
    from: SenderIdentity;
  };
  /** Issue #3827 — Reply-To header. Absent, none is set (as before). */
  replyTo?: string;
  /** #5022: the mail headers a promotion needs (one-click unsubscribe). */
  headers?: Record<string, string>;
}

const RESEND_EMAILS_URL = "https://api.resend.com/emails";

/**
 * #4490 — where an email is posted. Always Resend, except on a LOCAL stack
 * (the function's own SUPABASE_URL is a loopback or docker host) when
 * LOCAL_RESEND_API_URL names a loopback stand-in that hands the message to the
 * stack's mail catcher. Anywhere else the override is ignored.
 */
export function resendEmailsUrl(
  env: (name: string) => string | undefined,
): string {
  const override = (env("LOCAL_RESEND_API_URL") ?? "").trim().replace(
    /\/+$/,
    "",
  );
  if (!override) return RESEND_EMAILS_URL;
  let supabaseHost = "";
  let overrideHost = "";
  try {
    supabaseHost = new URL(env("SUPABASE_URL") ?? "").hostname;
    overrideHost = new URL(override).hostname;
  } catch {
    return RESEND_EMAILS_URL;
  }
  const local = (host: string): boolean =>
    ["kong", "localhost", "127.0.0.1", "host.docker.internal"].includes(host);
  return local(supabaseHost) && local(overrideHost)
    ? `${override}/emails`
    : RESEND_EMAILS_URL;
}

// The two names resendEmailsUrl reads. resendEnv is this module's one
// dynamic getter; supabase/functions/_shared/adapters/emailAdapter.ts.function-policy.json
// declares it and allows only these literal names (function secret contract).
const resendEnv = (name: string): string | undefined => Deno.env.get(name);

function localResendEnv(): (name: string) => string | undefined {
  const values: Record<string, string | undefined> = {
    LOCAL_RESEND_API_URL: resendEnv("LOCAL_RESEND_API_URL"),
    SUPABASE_URL: resendEnv("SUPABASE_URL"),
  };
  return (name) => values[name];
}

export const emailAdapter = {
  async send(input: EmailSendInput): Promise<AdapterResult> {
    const to = input.to?.trim() ?? "";
    if (!to) {
      return {
        ok: false,
        status: "skipped",
        providerMessageId: null,
        error: "no_contact",
      };
    }
    const key = Deno.env.get("RESEND_API_KEY");
    if (!key) {
      return {
        ok: false,
        status: "failed",
        providerMessageId: null,
        error: "provider_config_missing",
      };
    }

    let rendered;
    try {
      if (input.rendered) assertNotResendSandbox(input.rendered.from);
      rendered = input.rendered ?? renderTransactionalEmail({
        variant: "generic_notification",
        recipient: { name: null, email: to },
        body: {
          variant: "generic_notification",
          title: input.title,
          paragraphs: input.body.split("\n\n"),
          cta: input.cta ?? null,
          secondaryCta: input.secondaryCta ?? null,
        },
      });
    } catch {
      return {
        ok: false,
        status: "failed",
        providerMessageId: null,
        error: "provider_protocol_error",
      };
    }

    try {
      await input.beforeProviderIo?.();
      const res = await fetch(resendEmailsUrl(localResendEnv()), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          ...(input.idempotencyKey
            ? { "Idempotency-Key": input.idempotencyKey }
            : {}),
        },
        body: JSON.stringify({
          from: formatSenderHeader(rendered.from),
          to: [to],
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          ...(input.replyTo && input.replyTo.trim().length > 0
            ? { reply_to: input.replyTo.trim() }
            : {}),
          ...(input.headers ? { headers: input.headers } : {}),
          ...(input.attachments && input.attachments.length > 0
            ? { attachments: input.attachments }
            : {}),
        }),
      });
      if (!res.ok) {
        return {
          ok: false,
          status: "failed",
          providerMessageId: null,
          error: notificationHttpSafeCode({ status: res.status }),
          // Never taken as it stands: the address, or what we sent. The provider has one code for both.
          // 409: it holds this email already. 401 and 403 are about our account, so they can pass.
          ...([400, 409, 413, 422].includes(res.status) ? { refused: res.status === 409 ? "held" as const : "never" as const } : {}),
        };
      }
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      if (typeof data.id !== "string" || data.id.length === 0) {
        return {
          ok: false,
          status: "failed",
          providerMessageId: null,
          error: "provider_protocol_error",
        };
      }
      return {
        ok: true,
        status: "sent",
        providerMessageId: data.id,
      };
    } catch {
      return {
        ok: false,
        status: "failed",
        providerMessageId: null,
        error: "provider_unavailable",
      };
    }
  },
};
