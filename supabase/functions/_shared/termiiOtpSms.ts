/**
 * #4569: Nigerian sign-in codes as Mingla's own code on Termii's DND route.
 *
 * Twilio Verify charges $0.3868 per Nigerian text. For a +234 number asking
 * for a text, send-otp now makes the code itself (ownOtp.ts), records only its
 * hash, and sends it through Termii's `dnd` channel from the approved sender in
 * public.otp_termii_sms_settings. Every failure (no or disabled settings row,
 * missing key, database trouble, Termii refusing — 402 when the wallet is
 * empty — a network error, a timeout or an unreadable reply) voids the code
 * and tells the caller to send through Twilio Verify exactly as before, so a
 * sign-in never depends on Termii.
 *
 * The base URL resolves exactly as the booking/marketing sender
 * (adapters/smsAdapter.ts termiiSend) resolves it. That sender's `generic`
 * routing (#1518) is untouched. Nothing here logs the code or the number.
 */
import {
  generateOtpCode,
  issueOwnOtp,
  type OwnOtpRpcClient,
  voidOwnOtp,
} from "./ownOtp.ts";
import { resolveRuntimeConfigValue } from "./runtimeConfig.ts";

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export const TERMII_OTP_TIMEOUT_MS = 8_000;

/** The one settings row; `null` data means no row. */
export type TermiiOtpSettingsReader = () => PromiseLike<{
  data: { sender_id?: unknown; channel?: unknown; enabled?: unknown } | null;
  error: unknown;
}>;

export type TermiiOtpConfig = { apiKey: string | null; baseUrl: string | null };

/** The Termii key and base URL, read the same way termiiSend reads them. */
export function termiiOtpConfigFromEnv(): TermiiOtpConfig {
  const apiKey = Deno.env.get("TERMII_API_KEY");
  const baseUrl = resolveRuntimeConfigValue(
    "termii_base_url",
    "TERMII_BASE_URL",
  );
  return {
    apiKey: apiKey ? apiKey : null,
    baseUrl: typeof baseUrl === "string" && baseUrl ? baseUrl : null,
  };
}

/** Only Nigerian numbers go to Termii. */
export function isTermiiOtpDestination(phone: string): boolean {
  return phone.startsWith("+234");
}

/**
 * The wording Termii registered for the "OE Alert" DND sender, as delivered on a handset (18 Dec 2026).
 * Telcos may block anything that strays from it: only the six digits change.
 */
export const TERMII_OTP_MESSAGE_TEMPLATE =
  "Your Mingla Authentication code is {code}. It expires in 10 minutes. Do not share it with anyone.";

export function termiiOtpMessage(code: string): string {
  return TERMII_OTP_MESSAGE_TEMPLATE.replace("{code}", code);
}

export type TermiiOtpFailureReason =
  | "settings_read_error"
  | "settings_invalid"
  | "env_missing"
  | "issue_failed"
  | "termii_http"
  | "termii_rejected"
  | "termii_network"
  | "termii_timeout";

export type TermiiOtpSendResult =
  /** Not Nigerian, or no enabled settings row: Twilio Verify, as before. */
  | { kind: "not_configured" }
  /** Five codes for this number in the last hour. */
  | { kind: "rate_limited" }
  | { kind: "sent" }
  /** Nothing usable went out; the code (if any) was voided. Use Twilio. */
  | {
    kind: "failed";
    reason: TermiiOtpFailureReason;
    httpStatus: number | null;
  };

export type TermiiOtpDeps = {
  client: OwnOtpRpcClient;
  readSettings: TermiiOtpSettingsReader;
  config: TermiiOtpConfig;
  fetchImpl?: FetchLike;
  generate?: () => string;
  timeoutMs?: number;
};

/**
 * Sends a Nigerian sign-in code through Termii's DND route. Never throws.
 * The caller decides the channel; this only runs for a text.
 */
export async function sendTermiiOtpSms(
  userId: string,
  phone: string,
  deps: TermiiOtpDeps,
): Promise<TermiiOtpSendResult> {
  if (!isTermiiOtpDestination(phone)) return { kind: "not_configured" };

  let settings: { sender_id?: unknown; channel?: unknown; enabled?: unknown } | null;
  try {
    const { data, error } = await deps.readSettings();
    if (error) {
      return { kind: "failed", reason: "settings_read_error", httpStatus: null };
    }
    settings = data;
  } catch {
    return { kind: "failed", reason: "settings_read_error", httpStatus: null };
  }
  if (!settings || settings.enabled !== true) return { kind: "not_configured" };
  if (
    typeof settings.sender_id !== "string" || !settings.sender_id.trim() ||
    settings.channel !== "dnd"
  ) {
    return { kind: "failed", reason: "settings_invalid", httpStatus: null };
  }
  const { apiKey, baseUrl } = deps.config;
  if (!apiKey || !baseUrl) {
    return { kind: "failed", reason: "env_missing", httpStatus: null };
  }

  const code = (deps.generate ?? generateOtpCode)();
  const issued = await issueOwnOtp(deps.client, userId, phone, "sms", code);
  if (issued.kind === "rate_limited") return { kind: "rate_limited" };
  if (issued.kind === "failed") {
    return { kind: "failed", reason: "issue_failed", httpStatus: null };
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    deps.timeoutMs ?? TERMII_OTP_TIMEOUT_MS,
  );
  let failure: { reason: TermiiOtpFailureReason; httpStatus: number | null };
  try {
    const response = await (deps.fetchImpl ?? fetch)(
      `${baseUrl.replace(/\/$/, "")}/api/sms/send`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          to: phone.replace(/^\+/, ""),
          from: settings.sender_id,
          sms: termiiOtpMessage(code),
          type: "plain",
          channel: "dnd",
        }),
        signal: controller.signal,
      },
    );
    let body: { message_id?: unknown } | null = null;
    try {
      body = JSON.parse(await response.text());
    } catch {
      body = null;
    }
    // The same test termiiSend applies: a 2xx with a message id.
    if (
      response.ok && typeof body?.message_id === "string" &&
      body.message_id.length > 0
    ) {
      return { kind: "sent" };
    }
    failure = {
      reason: response.ok ? "termii_rejected" : "termii_http",
      httpStatus: response.status,
    };
  } catch (err) {
    failure = {
      reason: controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ? "termii_timeout"
        : "termii_network",
      httpStatus: null,
    };
  } finally {
    clearTimeout(timer);
  }

  await voidOwnOtp(deps.client, issued.id);
  return { kind: "failed", ...failure };
}
