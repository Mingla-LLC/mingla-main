// #4847 test send lock. When the env MINGLA_SEND_ALLOWLIST is set (a local stack, a test copy of
// production), every outbound email and WhatsApp message is refused unless EVERY recipient is on it.
// When it is unset (production), nothing here has any effect.
//
// MINGLA_SEND_ALLOWLIST is a comma list of:
//   exact emails      seth@usemingla.com
//   domain suffixes   @usemingla.com   (the address must end with it)
//   E.164 numbers     +2348012345678   (WhatsApp; compared on digits only)
//
// Two ways in:
//   checkRecipients(...)  an explicit check a sender makes before it posts, so it can tell the person
//                         "blocked_by_test_allowlist" in plain words (card email, WhatsApp, form emails).
//   installSendGuard()    wraps globalThis.fetch so a POST to a known send endpoint (Resend emails,
//                         Gmail messages/drafts send, WhatsApp Cloud API messages) is refused when any
//                         recipient is not allowed. Import "./sendGuardInstall.ts" in a function's
//                         entry file to switch it on for every send that function makes.
// A refused send never reaches the provider; it is logged as one line without the message body.

export const SEND_ALLOWLIST_ENV = "MINGLA_SEND_ALLOWLIST";
export const BLOCKED_BY_TEST_ALLOWLIST = "blocked_by_test_allowlist";

export interface Allowlist {
  emails: Set<string>;
  domains: string[];
  phones: Set<string>;
}

type EnvFn = (name: string) => string | undefined;

function denoEnv(name: string): string | undefined {
  if (name !== SEND_ALLOWLIST_ENV) return undefined;
  try {
    return Deno.env.get("MINGLA_SEND_ALLOWLIST");
  } catch {
    return undefined;
  }
}

/** The allowlist, or null when the lock is off (env unset or blank). */
export function parseAllowlist(raw: string | null | undefined): Allowlist | null {
  if (raw == null || raw.trim() === "") return null;
  const list: Allowlist = { emails: new Set(), domains: [], phones: new Set() };
  for (const part of raw.split(",")) {
    const p = part.trim().toLowerCase();
    if (!p) continue;
    if (p.startsWith("@")) list.domains.push(p);
    else if (/^\+?[0-9][0-9 ()-]{5,}$/.test(p)) list.phones.add(phoneDigits(p));
    else if (p.includes("@")) list.emails.add(p);
  }
  return list;
}

export function allowlistFromEnv(env: EnvFn = denoEnv): Allowlist | null {
  return parseAllowlist(env(SEND_ALLOWLIST_ENV));
}

export function phoneDigits(p: string): string {
  return p.replace(/[^0-9]/g, "");
}

/** "Name" <a@b.c> or a@b.c, lower case; null when there is no address in it. */
export function bareAddress(value: string): string | null {
  const m = value.match(/<([^<>\s]+@[^<>\s]+)>/) ??
    value.match(/([^\s<>",;]+@[^\s<>",;]+)/);
  return m ? m[1].trim().toLowerCase() : null;
}

export function isRecipientAllowed(list: Allowlist, recipient: string): boolean {
  const r = recipient.trim();
  if (!r) return false;
  if (r.includes("@")) {
    const a = bareAddress(r);
    if (!a) return false;
    if (list.emails.has(a)) return true;
    return list.domains.some((d) => a.endsWith(d));
  }
  const digits = phoneDigits(r);
  return digits.length > 0 && list.phones.has(digits);
}

export type GuardResult =
  | { ok: true; locked: boolean }
  | { ok: false; code: typeof BLOCKED_BY_TEST_ALLOWLIST; blocked: string[]; message: string };

/**
 * Every recipient must be allowed. With the lock off, always ok. With it on, an empty recipient
 * list is refused too (fail closed: we could not tell who it was going to).
 */
export function checkRecipients(
  recipients: Array<string | null | undefined>,
  opts: { env?: EnvFn; channel?: string; log?: (line: string) => void } = {},
): GuardResult {
  const list = allowlistFromEnv(opts.env ?? denoEnv);
  if (!list) return { ok: true, locked: false };
  const all = recipients.map((r) => String(r ?? "").trim()).filter(Boolean);
  const blocked = all.length === 0
    ? ["(no recipient found)"]
    : all.filter((r) => !isRecipientAllowed(list, r));
  if (blocked.length === 0) return { ok: true, locked: true };
  (opts.log ?? ((l: string) => console.warn(l)))(
    `[sendGuard] ${BLOCKED_BY_TEST_ALLOWLIST} channel=${opts.channel ?? "unknown"} blocked=${blocked.length}`,
  );
  return {
    ok: false,
    code: BLOCKED_BY_TEST_ALLOWLIST,
    blocked,
    message:
      `Not sent: this is a test copy and sending is locked to an allowlist. ${blocked.length === 1 ? "This recipient is" : "These recipients are"} not on it: ${blocked.join(", ")}.`,
  };
}

// ---------------------------------------------------------------------------
// Recipients of a provider request
// ---------------------------------------------------------------------------

function listOf(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.flatMap(listOf);
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
  if (typeof v === "object" && typeof (v as { email?: unknown }).email === "string") {
    return [(v as { email: string }).email];
  }
  return [String(v)];
}

/** To, Cc and Bcc of a raw RFC 822 message (header folding handled). */
export function recipientsFromMime(mime: string): string[] {
  const head = mime.split(/\r?\n\r?\n/)[0] ?? "";
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  const out: string[] = [];
  for (const line of unfolded.split(/\r?\n/)) {
    const m = line.match(/^(to|cc|bcc)\s*:\s*(.*)$/i);
    if (!m) continue;
    for (const piece of m[2].split(",")) {
      const a = bareAddress(piece);
      if (a) out.push(a);
      else if (piece.trim()) out.push(piece.trim());
    }
  }
  return out;
}

function b64urlDecode(s: string): string {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export interface SendTarget {
  channel: "resend" | "gmail" | "whatsapp";
  recipients: string[];
}

function bodyText(body: unknown): string | null {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  return null;
}

/**
 * When this request is an outbound send we know, who it goes to; null when it is not a send.
 * A send whose body we cannot read comes back with no recipients (so a locked guard refuses it).
 */
export function sendTarget(url: string, method: string, body: unknown): SendTarget | null {
  if (method.toUpperCase() !== "POST") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const text = bodyText(body);
  const parse = (): unknown => {
    try {
      return text == null ? null : JSON.parse(text);
    } catch {
      return null;
    }
  };
  if (u.hostname === "api.resend.com" && /^\/emails(\/batch)?\/?$/.test(u.pathname)) {
    const j = parse();
    const items = Array.isArray(j) ? j : j ? [j] : [];
    const recipients = items.flatMap((e) => {
      const o = (e ?? {}) as Record<string, unknown>;
      return [...listOf(o.to), ...listOf(o.cc), ...listOf(o.bcc)];
    });
    return { channel: "resend", recipients };
  }
  if (
    u.hostname === "gmail.googleapis.com" &&
    /\/(messages|drafts)\/send\/?$/.test(u.pathname)
  ) {
    if (u.pathname.startsWith("/upload/")) {
      return { channel: "gmail", recipients: text ? recipientsFromMime(text) : [] };
    }
    const j = parse() as { raw?: unknown; message?: { raw?: unknown } } | null;
    const raw = typeof j?.raw === "string"
      ? j.raw
      : typeof j?.message?.raw === "string"
      ? j.message.raw
      : null;
    let mime = "";
    try {
      mime = raw ? b64urlDecode(raw) : "";
    } catch {
      mime = "";
    }
    return { channel: "gmail", recipients: mime ? recipientsFromMime(mime) : [] };
  }
  if (u.hostname === "graph.facebook.com" && /\/messages\/?$/.test(u.pathname)) {
    const j = parse() as Record<string, unknown> | null;
    // A read receipt goes to Meta, not to a person.
    if (j && j.status === "read" && j.to == null) return null;
    return {
      channel: "whatsapp",
      recipients: j && j.to != null ? listOf(j.to) : [],
    };
  }
  return null;
}

/** A fetch that refuses a send to anyone off the allowlist (403, JSON error blocked_by_test_allowlist). */
export function guardFetch(inner: typeof fetch, env: EnvFn = denoEnv): typeof fetch {
  const guarded = async (input: string | URL | Request, init?: RequestInit) => {
    if (allowlistFromEnv(env)) {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      let body: unknown = init?.body;
      if (body === undefined && input instanceof Request && method.toUpperCase() === "POST") {
        body = await input.clone().text().catch(() => null);
      }
      const target = sendTarget(url, method, body);
      if (target) {
        const g = checkRecipients(target.recipients, { env, channel: target.channel });
        if (!g.ok) {
          return new Response(
            JSON.stringify({
              error: { code: g.code, message: g.message },
              code: g.code,
              message: g.message,
            }),
            { status: 403, headers: { "content-type": "application/json" } },
          );
        }
      }
    }
    return await inner(input as Parameters<typeof fetch>[0], init);
  };
  (guarded as { __minglaSendGuard?: boolean }).__minglaSendGuard = true;
  return guarded as typeof fetch;
}

/**
 * Wraps globalThis.fetch once, only when the allowlist is set at start-up. Returns whether it is on.
 * Production (no MINGLA_SEND_ALLOWLIST) keeps the untouched fetch.
 */
export function installSendGuard(env: EnvFn = denoEnv): boolean {
  if (!allowlistFromEnv(env)) return false;
  const g = globalThis as { fetch: typeof fetch & { __minglaSendGuard?: boolean } };
  if (g.fetch.__minglaSendGuard) return true;
  g.fetch = guardFetch(g.fetch.bind(globalThis), env);
  console.warn(`[sendGuard] ${SEND_ALLOWLIST_ENV} is set: sends go only to allowed recipients`);
  return true;
}
