// #4847 — WhatsApp through Twilio (Seth, 14 Dec 2026: the Mingla WhatsApp number runs on Twilio).
//
// #4847 M48: each WhatsApp line (whatsapp_lines) names its own provider and number, and whatsapp_send_check returns
// them for the chat's line; ops_settings 'whatsapp' below is the fallback when a check names none.
// ops_settings 'whatsapp'.provider picks the route: "twilio" sends and receives through Twilio's
// Messages API with the account's existing TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN (no new secret);
// anything else keeps Meta's Cloud API (OUTREACH_CHANNEL_KEYS). The number Twilio sends from is
// ops_settings 'whatsapp'.from_e164 (config, not a credential).
//
// Invariant I-WEBHOOK-SIGNED-OR-REFUSED (#4847): a Twilio webhook is checked with X-Twilio-Signature
// (base64 HMAC-SHA1 of the public URL plus the sorted form fields, keyed by the auth token) before
// anything is stored. Values are never logged.

import { fetchWithTimeout, safeEqual } from "./outreachHttp.ts";

export type WhatsAppProvider = "twilio" | "meta";

export interface WhatsAppConfig {
  provider: WhatsAppProvider;
  from_e164: string | null;
  phone_number_id: string | null;
}

export interface TwilioCreds {
  sid: string;
  token: string;
}

type Obj = Record<string, unknown>;

/** The WhatsApp settings row as the functions use it; unknown values fall back to Meta. */
export function whatsappConfig(value: unknown): WhatsAppConfig {
  const v = (value && typeof value === "object" ? value : {}) as Obj;
  const from = typeof v.from_e164 === "string" && /^\+[0-9]{6,16}$/.test(v.from_e164) ? v.from_e164 : null;
  const pid = typeof v.phone_number_id === "string" && v.phone_number_id ? v.phone_number_id : null;
  return { provider: v.provider === "twilio" ? "twilio" : "meta", from_e164: from, phone_number_id: pid };
}

/** Twilio's account credentials from the environment, or null when either is missing. */
export function twilioCreds(env?: (name: string) => string | undefined): TwilioCreds | null {
  // Literal reads, so the function-secret contract audit can attribute them.
  const sid = (env ? env("TWILIO_ACCOUNT_SID") : Deno.env.get("TWILIO_ACCOUNT_SID")) ?? "";
  const token = (env ? env("TWILIO_AUTH_TOKEN") : Deno.env.get("TWILIO_AUTH_TOKEN")) ?? "";
  return sid && token ? { sid, token } : null;
}

const toBase64 = (bytes: ArrayBuffer): string => {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
};

/** X-Twilio-Signature for a POST: base64(HMAC-SHA1(token, url + each sorted key + value)). */
export async function twilioSignature(token: string, url: string, params: Record<string, string>): Promise<string> {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  return toBase64(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}

export async function verifyTwilioSignature(
  token: string,
  url: string,
  params: Record<string, string>,
  header: string | null,
): Promise<boolean> {
  if (!header) return false;
  return safeEqual(await twilioSignature(token, url, params), header.trim());
}

/** Form fields of an application/x-www-form-urlencoded body, last value wins. */
export function formFields(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
  return out;
}

const e164 = (raw: unknown): string | null => {
  const d = String(raw ?? "").replace(/^whatsapp:/i, "").replace(/[^0-9]/g, "");
  return d.length >= 6 && d.length <= 16 ? "+" + d : null;
};

const mediaKind = (type: string): string => {
  const t = type.toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("audio/")) return "audio";
  if (t.startsWith("video/")) return "video";
  return "document";
};

/** An incoming Twilio WhatsApp message → the same ingest shape the Meta webhook builds. */
export function mapTwilioInbound(f: Record<string, string>, now: Date = new Date()): Obj | null {
  const from = e164(f.From);
  const sid = f.MessageSid || f.SmsMessageSid;
  if (!from || !sid || !/^(SM|MM)[0-9a-f]{32}$/i.test(sid)) return null;
  const media = Number(f.NumMedia ?? "0") > 0 ? (f.MediaUrl0 || null) : null;
  const kind = media ? mediaKind(f.MediaContentType0 ?? "") : (f.Body ? "text" : "system");
  return {
    wamid: sid,
    from,
    // #4847 M48: the number it was sent to picks the line (Mingla US today).
    to_e164: e164(f.To),
    name: f.ProfileName ? f.ProfileName.slice(0, 120) : null,
    kind,
    body: f.Body ? f.Body : (media ? null : "(empty message)"),
    media_ref: media,
    occurred_at: now.toISOString(),
  };
}

/** Twilio's delivery states → the thread's message states. */
export function mapTwilioStatus(f: Record<string, string>): { sid: string; status: string; error: string | null } | null {
  const sid = f.MessageSid;
  const raw = String(f.MessageStatus ?? "").toLowerCase();
  if (!sid || !raw) return null;
  const status = raw === "read" ? "read"
    : raw === "delivered" ? "delivered"
    : raw === "failed" || raw === "undelivered" ? "failed"
    : "sent";
  const error = status === "failed" ? `Not delivered${f.ErrorCode ? ` (Twilio ${f.ErrorCode})` : ""}` : null;
  return { sid, status, error };
}

export interface TwilioSendInput {
  creds: TwilioCreds;
  from: string;
  to: string;
  body?: string;
  /** #4847 M48: a public link to a photo or file (Twilio fetches it). */
  mediaUrl?: string;
  contentSid?: string;
  variables?: string[];
  statusCallback?: string | null;
  fetcher?: typeof fetch;
}

export interface TwilioSendResult {
  ok: boolean;
  sid: string | null;
  status: number;
  code: number | null;
  reason: string | null;
}

/** One WhatsApp message through Twilio: free text inside the 24-hour window, or a Content template. */
export async function twilioSend(input: TwilioSendInput): Promise<TwilioSendResult> {
  const form = new URLSearchParams();
  form.set("From", `whatsapp:${input.from}`);
  form.set("To", `whatsapp:${input.to}`);
  if (input.contentSid) {
    form.set("ContentSid", input.contentSid);
    if (input.variables?.length) {
      form.set("ContentVariables", JSON.stringify(Object.fromEntries(input.variables.map((v, i) => [String(i + 1), String(v).slice(0, 1000)]))));
    }
  } else {
    form.set("Body", input.body ?? "");
    if (input.mediaUrl) form.set("MediaUrl", input.mediaUrl);
  }
  if (input.statusCallback) form.set("StatusCallback", input.statusCallback);
  const res = await fetchWithTimeout(input.fetcher ?? fetch, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(input.creds.sid)}/Messages.json`, {
    method: "POST",
    headers: {
      authorization: "Basic " + btoa(`${input.creds.sid}:${input.creds.token}`),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  const out = await res.json().catch(() => ({})) as { sid?: string; code?: number; message?: string; error_code?: number | null; error_message?: string | null };
  const ok = res.ok && typeof out.sid === "string";
  const code = ok ? (out.error_code ?? null) : (out.code ?? null);
  return {
    ok,
    sid: ok ? out.sid! : null,
    status: res.status,
    code,
    reason: ok ? null : (out.message ?? `Twilio ${res.status}`),
  };
}

/** A Twilio Content template is named by its Content SID (HX + 32 hex). */
export const isContentSid = (s: unknown): s is string => typeof s === "string" && /^HX[0-9a-f]{32}$/i.test(s);

/** Empty TwiML: Twilio expects XML back from a messaging webhook. */
export const twimlOk = (): Response =>
  new Response("<Response></Response>", { status: 200, headers: { "content-type": "text/xml" } });
