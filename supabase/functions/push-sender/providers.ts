// #4931: talks to Apple and Google, and reads what their answers mean.
// Keys arrive from Vault at use time and stay in memory. Nothing here logs a key, a push address
// or the text of a push.
import { p256 } from "npm:@noble/curves@1.9.7/p256";
import { appleRequest, googleMessage, type OutgoingPush } from "./payload.ts";

export type Outcome = "accepted" | "retry" | "gone" | "refused" | "key_refused";
export interface SendResult {
  outcome: Outcome;
  status: number | null;
  reason: string | null;
  provider_id: string | null;
  retry_after: number | null;
}
export interface PushKeys {
  apns_key_id: string | null;
  apns_key: string | null;
  fcm_account: string | null;
}
export interface Provider {
  send(push: OutgoingPush): Promise<SendResult>;
}
export interface ProviderDeps {
  fetchImpl: typeof fetch;
  now: () => number;
  timeoutMs?: number;
}

const APPLE_TEAM = "782KVMY869"; // Public: it is in our apple-app-site-association file.
const APPLE_HOST = "https://api.push.apple.com";
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

const result = (outcome: Outcome, status: number | null, reason: string | null, extra: Partial<SendResult> = {}): SendResult => ({
  outcome,
  status,
  reason,
  provider_id: null,
  retry_after: null,
  ...extra,
});

function base64Url(input: string | Uint8Array): string {
  const raw = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let s = "";
  for (const b of raw) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemBytes(pem: string): ArrayBuffer {
  const bin = atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

const jwtHead = (header: Record<string, unknown>, claims: Record<string, unknown>): string =>
  `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;

async function signGoogleJwt(claims: Record<string, unknown>, pem: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8", pemBytes(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const head = jwtHead({ alg: "RS256", typ: "JWT" }, claims);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head));
  return `${head}.${base64Url(new Uint8Array(signature))}`;
}

/** The same key and time always give the same token, byte for byte. WebCrypto does not promise that. */
async function signAppleJwt(keyId: string, pem: string, iat: number): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(pem), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const { d } = await crypto.subtle.exportKey("jwk", key);
  const secret = Uint8Array.from(atob(d!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const head = jwtHead({ alg: "ES256", kid: keyId }, { iss: APPLE_TEAM, iat });
  const signature = p256.sign(new TextEncoder().encode(head), secret, { prehash: true });
  return `${head}.${base64Url(signature.toCompactRawBytes())}`;
}

function retryAfter(res: Response, now: number): number | null {
  const raw = res.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.min(3600, Math.max(1, Math.ceil(seconds)));
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.min(3600, Math.max(1, Math.ceil((at - now) / 1000))) : null;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const v = await res.json();
    return v && typeof v === "object" ? v as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

// ── Apple ──────────────────────────────────────────────────────────────────
const APPLE_GONE = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered", "ExpiredToken"]);
const APPLE_KEY = new Set([
  "InvalidProviderToken", "MissingProviderToken", "BadCertificate", "BadCertificateEnvironment",
  "TopicDisallowed", "Forbidden", "BadEnvironmentKeyIdInToken", "UnrelatedKeyIdInToken",
]);

export function readAppleAnswer(status: number, reason: string | null): Outcome {
  if (status === 200) return "accepted";
  if (reason && APPLE_GONE.has(reason)) return "gone";
  if (status === 410) return "gone";
  if (reason === "ExpiredProviderToken") return "retry";
  if (status === 403 || (reason && APPLE_KEY.has(reason))) return "key_refused";
  if (status === 429 || status >= 500 || status === 408) return "retry";
  return "refused";
}

/** Apple wants one token reused for 20 to 60 minutes, and refuses pushes when it sees new ones sooner. */
export const APPLE_TOKEN_STEP_MS = 30 * 60_000;

interface AppleToken {
  keyId: string;
  pem: string;
  iat: number;
  /** Signed with the exact time, after Apple called the shared one expired. */
  exact: boolean;
  token: Promise<string>;
}
/** Kept between requests, so a warm function does not sign again. */
let appleToken: AppleToken | null = null;

/** Tests only: what a cold start looks like. */
export function forgetAppleToken(): void {
  appleToken = null;
}

/**
 * The time in the token is rounded down to the half hour, so every copy of this function, each with
 * its own memory, sends Apple the same token.
 */
function appleTokenFor(keyId: string, pem: string, now: number): AppleToken {
  const step = Math.floor(now / APPLE_TOKEN_STEP_MS) * APPLE_TOKEN_STEP_MS / 1000;
  const mine = appleToken?.keyId === keyId && appleToken.pem === pem ? appleToken : null;
  if (mine && (mine.exact ? now - mine.iat * 1000 < APPLE_TOKEN_STEP_MS : mine.iat === step)) return mine;
  return appleToken = { keyId, pem, iat: step, exact: false, token: signAppleJwt(keyId, pem, step) };
}

/** Rounding again would give back the token Apple just refused, so this one carries the exact time. */
function replaceExpiredAppleToken(refused: AppleToken, now: number): void {
  // Someone else already replaced it, or the exact one was refused too: a third would not help.
  if (appleToken !== refused || refused.exact) return;
  const { keyId, pem } = refused;
  const iat = Math.floor(now / 1000);
  appleToken = { keyId, pem, iat, exact: true, token: signAppleJwt(keyId, pem, iat) };
}

export function appleProvider(keys: PushKeys, deps: ProviderDeps): Provider {
  return {
    async send(push) {
      if (!keys.apns_key || !keys.apns_key_id) return result("key_refused", null, "apple_key_missing");
      const request = appleRequest(push);
      if (!request) return result("refused", null, "too_large");
      const signed = appleTokenFor(keys.apns_key_id, keys.apns_key, deps.now());
      let bearer: string;
      try {
        bearer = await signed.token;
      } catch {
        if (appleToken === signed) appleToken = null;
        return result("key_refused", null, "apple_key_unreadable");
      }
      try {
        const res = await deps.fetchImpl(`${APPLE_HOST}/3/device/${push.token}`, {
          method: "POST",
          headers: { ...request.headers, authorization: `bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify(request.body),
          signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
        });
        if (res.status === 200) {
          await res.body?.cancel();
          return result("accepted", 200, null, { provider_id: res.headers.get("apns-id") });
        }
        const body = await readJson(res);
        const reason = typeof body.reason === "string" ? body.reason : null;
        if (reason === "ExpiredProviderToken") replaceExpiredAppleToken(signed, deps.now());
        return result(readAppleAnswer(res.status, reason), res.status, reason, { retry_after: retryAfter(res, deps.now()) });
      } catch {
        // No answer. The same collapse id means a resend cannot show twice.
        return result("retry", null, "no_answer");
      }
    },
  };
}

// ── Google ─────────────────────────────────────────────────────────────────
export function readGoogleAnswer(status: number, body: Record<string, unknown>): { outcome: Outcome; reason: string | null } {
  if (status === 200) return { outcome: "accepted", reason: null };
  const error = (body.error ?? {}) as { status?: string; details?: Array<Record<string, unknown>> };
  const details = Array.isArray(error.details) ? error.details : [];
  const code = details.map((d) => d.errorCode).find((c): c is string => typeof c === "string") ?? error.status ?? null;
  if (code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH") return { outcome: "gone", reason: code };
  if (status === 400) {
    const fields = details.flatMap((d) => Array.isArray(d.fieldViolations) ? d.fieldViolations as Array<{ field?: string }> : []);
    return fields.some((f) => f.field === "message.token")
      ? { outcome: "gone", reason: "BAD_TOKEN" }
      : { outcome: "refused", reason: code };
  }
  if (status === 401 || status === 403) return { outcome: "key_refused", reason: code };
  // A 404 without UNREGISTERED is a wrong project, not a lost phone.
  if (status === 404) return { outcome: "key_refused", reason: code };
  if (status === 429 || status >= 500 || status === 408) return { outcome: "retry", reason: code };
  return { outcome: "refused", reason: code };
}

export function googleProvider(keys: PushKeys, deps: ProviderDeps): Provider {
  let account: { client_email: string; private_key: string; project_id: string } | null = null;
  try {
    const raw = JSON.parse(keys.fcm_account ?? "null");
    if (raw?.client_email && raw?.private_key && raw?.project_id) account = raw;
  } catch { /* reported as google_key_missing below */ }

  type Access = { token: string } | { failed: SendResult };
  let access: { until: number; value: Promise<Access> } | null = null;
  const signIn = async (): Promise<Access> => {
    let assertion: string;
    const iat = Math.floor(deps.now() / 1000);
    try {
      assertion = await signGoogleJwt({
        iss: account!.client_email, scope: GOOGLE_SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600,
      }, account!.private_key);
    } catch {
      return { failed: result("key_refused", null, "google_key_unreadable") };
    }
    try {
      const res = await deps.fetchImpl(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
        signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
      });
      const body = await readJson(res);
      if (res.ok && typeof body.access_token === "string") return { token: body.access_token };
      const down = res.status === 429 || res.status >= 500;
      return { failed: result(down ? "retry" : "key_refused", res.status, "google_sign_in") };
    } catch {
      return { failed: result("retry", null, "google_sign_in") };
    }
  };
  const token = async (): Promise<Access> => {
    if (!access || access.until < deps.now()) access = { until: deps.now() + 50 * 60_000, value: signIn() };
    const mine = access;
    const value = await mine.value;
    if ("failed" in value && access === mine) access = null;
    return value;
  };

  return {
    async send(push) {
      if (!account) return result("key_refused", null, "google_key_missing");
      const message = googleMessage(push, deps.now());
      if (!message) return result("refused", null, "too_large");
      const auth = await token();
      if ("failed" in auth) return auth.failed;
      try {
        const res = await deps.fetchImpl(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
          method: "POST",
          headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" },
          body: JSON.stringify(message),
          signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
        });
        const body = await readJson(res);
        const read = readGoogleAnswer(res.status, body);
        if (read.outcome === "key_refused") access = null;
        return result(read.outcome, res.status, read.reason, {
          provider_id: typeof body.name === "string" ? body.name.split("/").pop() ?? null : null,
          retry_after: retryAfter(res, deps.now()),
        });
      } catch {
        return result("retry", null, "no_answer");
      }
    },
  };
}
