// #4847 card email through Gmail: the From a person may use, their Gmail signature, the MIME message and
// the send, as the chosen mailbox (the Workspace service account with domain-wide delegation, sub = that
// mailbox). Two scopes, each asked only where it is needed:
//   gmail.send      users.messages.send (the email itself)
//   gmail.readonly  users.settings.sendAs.get (the signature; the scope gmail-sync already has)
// Nothing here falls back to another provider: if Gmail can't send, the person is told why and nothing goes.
import { delegatedToken } from "../gmail-sync/handler.ts";
import { fetchWithTimeout } from "../_shared/outreachHttp.ts";
import {
  BLOCKED_BY_TEST_ALLOWLIST,
  checkRecipients,
  recipientsFromMime,
} from "../_shared/sendGuard.ts";

export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const GMAIL_READ_SCOPE =
  "https://www.googleapis.com/auth/gmail.readonly";
export const COMPANY_DOMAIN = "usemingla.com";
const GMAIL_USERS = "https://gmail.googleapis.com/gmail/v1/users";
const ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

/** A company address (on the Workspace domain), lower case. */
export function isCompanyAddress(address: string): boolean {
  const a = address.trim().toLowerCase();
  return ADDRESS.test(a) && a.endsWith(`@${COMPANY_DOMAIN}`);
}

/** What the caller may send from, as the database answers it (outreach_email_senders, as the caller). */
export interface SenderChoices {
  own: { address: string; name: string | null; allowed: boolean } | null;
  shared: Array<{ address: string; label: string | null; enabled: boolean }>;
}
export interface FromChoice {
  address: string;
  name: string;
  kind: "own" | "shared";
}

/** The From addresses this person may use: their own (company domain only), then the shared ones switched on. */
export function allowedFrom(choices: SenderChoices | null): FromChoice[] {
  const out: FromChoice[] = [];
  const own = choices?.own;
  if (own?.allowed && isCompanyAddress(own.address)) {
    out.push({
      address: own.address.trim().toLowerCase(),
      name: (own.name ?? "").trim() || own.address.split("@")[0],
      kind: "own",
    });
  }
  for (const s of choices?.shared ?? []) {
    const address = String(s.address ?? "").trim().toLowerCase();
    if (!s.enabled || !isCompanyAddress(address)) continue;
    if (out.some((o) => o.address === address)) continue;
    out.push({
      address,
      name: (s.label ?? "").trim() || "Mingla",
      kind: "shared",
    });
  }
  return out;
}

/**
 * The From for this send: the one asked for if this person may use it, else a refusal in plain words.
 * No choice: their own address when allowed, else the first shared one.
 */
export function pickFrom(
  choices: SenderChoices | null,
  asked: unknown,
): { from: FromChoice } | { error: string; message: string } {
  const allowed = allowedFrom(choices);
  if (allowed.length === 0) {
    return {
      error: "no_sender",
      message:
        "There is no address you can send from. Ask an admin to add a shared address in Work › Settings › Email senders.",
    };
  }
  const want = typeof asked === "string" ? asked.trim().toLowerCase() : "";
  if (!want) return { from: allowed[0] };
  const hit = allowed.find((a) => a.address === want);
  if (hit) return { from: hit };
  if (!isCompanyAddress(want)) {
    return {
      error: "from_not_allowed",
      message:
        `Email can only go from a ${COMPANY_DOMAIN} address. Pick your own address or a shared one.`,
    };
  }
  return {
    error: "from_not_allowed",
    message:
      "You can send from your own address or a shared one, never from someone else's. Pick another From.",
  };
}

// ---------------------------------------------------------------------------
// MIME
// ---------------------------------------------------------------------------
const enc = new TextEncoder();

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}
export function b64url(text: string): string {
  return b64(enc.encode(text)).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
}
function wrap76(s: string): string {
  return s.replace(/.{1,76}/g, "$&\r\n").trimEnd();
}
/** A header value: one line (no CR/LF, so nothing can add a header), RFC 2047 when it isn't plain ASCII. */
export function headerWord(value: string): string {
  const one = value.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(one)
    ? one
    : `=?UTF-8?B?${b64(enc.encode(one))}?=`;
}
/** "Name" <address>, the name encoded when it needs to be. */
export function mailbox(name: string, address: string): string {
  const n = name.replace(/[\r\n"<>\\]/g, "").trim();
  const a = address.replace(/[\r\n<>\s]/g, "");
  if (!n) return a;
  return /^[\x20-\x7e]*$/.test(n) ? `"${n}" <${a}>` : `${headerWord(n)} <${a}>`;
}

/** multipart/alternative (plain text, then HTML), UTF-8, base64 bodies. */
export function buildMime(m: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  boundary: string;
  date?: Date;
}): string {
  const b = m.boundary.replace(/[^A-Za-z0-9_.=-]/g, "");
  return [
    `From: ${m.from.replace(/[\r\n]+/g, " ")}`,
    `To: ${m.to.replace(/[\r\n<>\s]/g, "")}`,
    `Subject: ${headerWord(m.subject)}`,
    `Date: ${(m.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${b}"`,
    "",
    `--${b}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(enc.encode(m.text))),
    `--${b}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(enc.encode(m.html))),
    `--${b}--`,
    "",
  ].join("\r\n");
}

/** A Gmail signature, cleaned: no scripts, styles, frames, forms or event handlers; https/mailto links only. */
export function cleanSignature(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<(script|style|iframe|object|embed|form|textarea|select|button)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      "",
    )
    .replace(
      /<\/?(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base)\b[^>]*>/gi,
      "",
    )
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /\s(href|src)\s*=\s*("|')\s*(?!https:|mailto:|cid:|data:image\/)[^"']*\2/gi,
      "",
    )
    .slice(0, 20_000)
    .trim();
}

// ---------------------------------------------------------------------------
// Gmail calls
// ---------------------------------------------------------------------------
export type GmailCode =
  | "gmail_not_connected"
  | "gmail_not_allowed"
  | "gmail_no_mailbox"
  | "gmail_refused"
  | "gmail_unsure"
  | typeof BLOCKED_BY_TEST_ALLOWLIST;

export class GmailRefusal extends Error {
  constructor(
    readonly code: GmailCode,
    readonly words: string,
    readonly status: number,
  ) {
    super(code);
  }
}

/** Google's answer, in the person's words. Never says it was sent when it wasn't. */
export function refusalFor(
  address: string,
  e: unknown,
  stage: "token" | "send",
): GmailRefusal {
  const err = e as {
    status?: number;
    google?: string;
    googleDescription?: string;
    name?: string;
    reason?: string;
  };
  if (e instanceof GmailRefusal) return e;
  if (err?.name === "AbortError" || err?.name === "TimeoutError") {
    return stage === "send"
      ? new GmailRefusal(
        "gmail_unsure",
        "Gmail didn't answer in time, so the email may have gone. Check the card's History or the Sent folder before sending again.",
        504,
      )
      : new GmailRefusal(
        "gmail_refused",
        "Google didn't answer in time. Nothing was sent; try again.",
        502,
      );
  }
  const google = `${err?.google ?? ""} ${err?.googleDescription ?? ""} ${
    err?.reason ?? ""
  }`.toLowerCase();
  if (
    google.includes("unauthorized_client") ||
    google.includes("access_denied") ||
    google.includes("insufficient") ||
    (stage === "send" && err?.status === 403 &&
      !google.includes("mail service not enabled"))
  ) {
    return new GmailRefusal(
      "gmail_not_allowed",
      `Google refused: Mingla isn't allowed to send email as ${address} yet. An admin must add the Gmail send permission for the Mingla service account in Google Workspace. Nothing was sent.`,
      503,
    );
  }
  if (
    google.includes("invalid_grant") ||
    google.includes("mail service not enabled") ||
    google.includes("invalid email") || err?.status === 404
  ) {
    return new GmailRefusal(
      "gmail_no_mailbox",
      `${address} isn't a Gmail mailbox (it may be a group or an alias), so Mingla can't send from it. Pick another From. Nothing was sent.`,
      409,
    );
  }
  return new GmailRefusal(
    "gmail_refused",
    `Gmail didn't take the email${
      err?.status ? ` (status ${err.status})` : ""
    }. Nothing was sent; try again.`,
    502,
  );
}

export interface GmailApi {
  /** Is a Workspace service account readable here at all? */
  connected(): boolean;
  /** The address's Gmail signature and display name, or null when it can't be read (never throws). */
  signature(
    address: string,
  ): Promise<{ html: string; displayName: string | null } | null>;
  /** Sends the raw MIME message as that mailbox. Throws GmailRefusal. */
  send(
    address: string,
    mime: string,
  ): Promise<{ id: string; threadId: string | null }>;
}

export interface GmailDepsIn {
  /** The service account (GOOGLE_CALENDAR_KEYS drive_storage), or null when it isn't readable. */
  credentials(): {
    client_email: string;
    private_key: string;
    token_uri?: string;
  } | null;
  fetcher?: typeof fetch;
  /** Tests replace the token exchange; production signs a JWT (delegatedToken). */
  token?(address: string, scope: string): Promise<string>;
  /** The env the test send lock reads (MINGLA_SEND_ALLOWLIST); defaults to Deno.env. */
  env?: (name: string) => string | undefined;
}

const NOT_CONNECTED = new GmailRefusal(
  "gmail_not_connected",
  "Sending through Gmail isn't connected here: the Workspace service account isn't set up. Nothing was sent.",
  503,
);

export function makeGmailApi(d: GmailDepsIn): GmailApi {
  const fetcher = d.fetcher ?? fetch;
  const cache = new Map<string, { at: number; token: string }>();
  const token = async (address: string, scope: string): Promise<string> => {
    if (d.token) return await d.token(address, scope);
    const sa = d.credentials();
    if (!sa) throw NOT_CONNECTED;
    const key = `${address}|${scope}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 50 * 60_000) return hit.token;
    const t = await delegatedToken(JSON.stringify(sa), address, fetcher, scope);
    cache.set(key, { at: Date.now(), token: t });
    return t;
  };
  return {
    connected: () => Boolean(d.token) || d.credentials() !== null,
    async signature(address) {
      try {
        if (!d.token && !d.credentials()) return null;
        const t = await token(address, GMAIL_READ_SCOPE);
        const res = await fetchWithTimeout(
          fetcher,
          `${GMAIL_USERS}/${encodeURIComponent(address)}/settings/sendAs/${
            encodeURIComponent(address)
          }`,
          { headers: { authorization: `Bearer ${t}` } },
          8_000,
        );
        if (!res.ok) return null;
        const j = await res.json() as {
          signature?: unknown;
          displayName?: unknown;
        };
        return {
          html: typeof j.signature === "string"
            ? cleanSignature(j.signature)
            : "",
          displayName: typeof j.displayName === "string" && j.displayName.trim()
            ? j.displayName.trim()
            : null,
        };
      } catch {
        return null;
      }
    },
    async send(address, mime) {
      // #4847 test send lock: refused before any token or Gmail call when a recipient isn't allowed.
      const guard = checkRecipients(recipientsFromMime(mime), {
        env: d.env,
        channel: "gmail",
      });
      if (!guard.ok) {
        throw new GmailRefusal(guard.code, guard.message, 403);
      }
      let t: string;
      try {
        t = await token(address, GMAIL_SEND_SCOPE);
      } catch (e) {
        throw refusalFor(address, e, "token");
      }
      let res: Response;
      try {
        res = await fetchWithTimeout(
          fetcher,
          `${GMAIL_USERS}/${encodeURIComponent(address)}/messages/send`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${t}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ raw: b64url(mime) }),
          },
          20_000,
        );
      } catch (e) {
        throw refusalFor(address, e, "send");
      }
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as {
          error?: { message?: string; errors?: Array<{ reason?: string }> };
        };
        throw refusalFor(address, {
          status: res.status,
          google: j.error?.message ?? "",
          reason: (j.error?.errors ?? []).map((x) => x.reason ?? "").join(" "),
        }, "send");
      }
      const j = await res.json().catch(() => ({})) as {
        id?: unknown;
        threadId?: unknown;
      };
      if (typeof j.id !== "string" || !j.id) {
        throw new GmailRefusal(
          "gmail_unsure",
          "Gmail answered without an id, so the email may have gone. Check the Sent folder before sending again.",
          502,
        );
      }
      return {
        id: j.id,
        threadId: typeof j.threadId === "string" ? j.threadId : null,
      };
    },
  };
}
