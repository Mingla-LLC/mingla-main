// #4847 E5 gmail-sync — every email to or from a card, from the team's Gmail (S28.6, S31.18; Q32, Q33).
//
// ?mode=push    Gmail's Pub/Sub push. The bearer is a Google-signed OIDC token: RS256 against
//               Google's keys, issuer accounts.google.com, audience = ops_settings.gmail.push_audience,
//               email = ops_settings.gmail.push_service_account (verified). Anything else: 401.
//               Then history.list from the mailbox's history id; each new message is read
//               (metadata, the plain body and, #4847 M39, the cleaned HTML) and handed to gmail_ingest_message, which keeps only
//               mail to or from an address on a card, and stops or pauses the card's sequences on a
//               reply. Attachments are not kept (Q-5 open), only their names.
// ?mode=renew   (scheduled) users.watch per enabled mailbox: a watch lasts 7 days.
// ?mode=backfill (scheduled) 12 months per mailbox, 100 a page, 2 mailboxes a run, resumable. #4847 M47: a
//               mailbox whose back-fill is done gets a `recent` pass in the same run, so the one */5 job keeps
//               new mail coming while Gmail push (Pub/Sub) is not set up.
// ?mode=recent  (scheduled) each enabled mailbox: messages newer_than:2d (100 a page, at most 2 pages), ingested
//               (the mailbox + Gmail id dedupe makes repeats safe); last_ok_at or last_error per mailbox.
// Auth to Gmail: a service-account JWT with sub = the mailbox (domain-wide delegation, scope
// gmail.readonly). #4847 P7: the GOOGLE_CALENDAR_KEYS drive_storage account (Seth, via the conductor);
// its delegation already grants gmail.readonly. Missing or unreadable: 503.
/** 503 while the Workspace service account (GOOGLE_CALENDAR_KEYS drive_storage) is not readable; never a crash. */
export function workspaceKeyMissing(): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      code: "keys_missing",
      message:
        "Gmail sync is not connected yet: the Workspace service account (GOOGLE_CALENDAR_KEYS drive_storage) is not readable.",
    }),
    { status: 503, headers: { "content-type": "application/json" } },
  );
}
import { fetchWithTimeout, json } from "../_shared/outreachHttp.ts";
import { keepableHtml, messageParts } from "../_shared/email/emailHtml.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users";
export const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const enc = new TextEncoder();

export function b64urlToBytes(s: string): Uint8Array {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b.padEnd(Math.ceil(b.length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export function bytesToB64url(bytes: Uint8Array): string {
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export interface OidcExpect {
  audience: string;
  email: string;
}
export type JwksFetch = () => Promise<
  { keys: (JsonWebKey & { kid?: string })[] }
>;

/** Verifies a Google-signed OIDC token. Returns the claims, or null for anything that fails. */
export async function verifyGoogleOidc(
  token: string,
  expect: OidcExpect,
  jwks: JwksFetch,
  nowS = Math.floor(Date.now() / 1000),
): Promise<Record<string, unknown> | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header: Record<string, unknown>, claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch {
    return null;
  }
  if (header.alg !== "RS256") return null;
  const key = (await jwks()).keys.find((k) => k.kid === header.kid);
  if (!key) return null;
  const pub = await crypto.subtle.importKey(
    "jwk",
    { ...key, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    pub,
    b64urlToBytes(parts[2]).slice().buffer as ArrayBuffer,
    enc.encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) return null;
  if (
    claims.iss !== "https://accounts.google.com" &&
    claims.iss !== "accounts.google.com"
  ) return null;
  if (claims.aud !== expect.audience) return null;
  if (claims.email !== expect.email || claims.email_verified !== true) {
    return null;
  }
  const exp = Number(claims.exp), iat = Number(claims.iat ?? 0);
  if (!Number.isFinite(exp) || exp < nowS - 60 || iat > nowS + 300) return null;
  return claims;
}

type Part = {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: Part[];
  headers?: { name: string; value: string }[];
};
export interface GmailMessage {
  id: string;
  threadId?: string;
  internalDate?: string;
  payload?: Part;
}

const addr = (v: string | undefined): string[] =>
  (v ?? "").split(",").map((x) =>
    (x.match(/<([^>]+)>/)?.[1] ?? x).trim().toLowerCase()
  ).filter((x) => x.includes("@"));

/** #4847 M39: the From header's display name ("Tola Testcard" from "Tola Testcard <tola@…>"), or null. */
export function displayName(v: string | undefined): string | null {
  const m = (v ?? "").match(/^\s*"?([^"<]*?)"?\s*<[^>]+>/);
  const name = (m?.[1] ?? "").replace(/[\r\n<>"]/g, "").trim();
  return name ? name.slice(0, 200) : null;
}

/**
 * Gmail's message → the ingest shape: the plain body (or, with no plain part, the HTML's words), attachment names,
 * and (#4847 M39) the HTML as cleaned (scripts, handlers and tracking pixels removed), its state (kept, text_only,
 * too_large over 512 KB) and the attachments with their sizes.
 */
export function parseGmail(m: GmailMessage): Record<string, unknown> {
  const headers = new Map(
    (m.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]),
  );
  const parts = messageParts(m.payload);
  const kept = keepableHtml(parts.html);
  return {
    gmail_id: m.id,
    thread_id: m.threadId ?? null,
    message_id: headers.get("message-id") ?? null,
    from: addr(headers.get("from"))[0] ?? "",
    to: addr(headers.get("to")),
    cc: addr(headers.get("cc")),
    subject: (headers.get("subject") ?? "").slice(0, 500),
    sent_at: m.internalDate
      ? new Date(Number(m.internalDate)).toISOString()
      : null,
    body: parts.text,
    attachment_names: parts.attachments.map((a) => a.name),
    html: kept.html,
    html_state: kept.state,
    attachments: parts.attachments,
    from_name: displayName(headers.get("from")),
    auto: autoReplyHeaders(headers),
  };
}

/**
 * #4847 M55: the headers that mark an automatic reply (out of office, ticket, meeting recap). The ingest marks the
 * email auto_reply from them (and from the touch rules' sender list), so it never counts as a host's reply.
 */
export function autoReplyHeaders(headers: Map<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, key] of [
    ["auto-submitted", "auto_submitted"],
    ["x-autoreply", "x_autoreply"],
    ["x-autorespond", "x_autorespond"],
    ["precedence", "precedence"],
  ] as const) {
    const v = headers.get(name);
    if (v && v.trim()) out[key] = v.trim().slice(0, 100);
  }
  return out;
}

export interface GmailDeps {
  isCron: (authorization: string | null) => Promise<boolean>;
  settings: () => Promise<
    {
      push_audience?: string | null;
      push_service_account?: string | null;
      topic?: string | null;
    }
  >;
  jwks: JwksFetch;
  rpc: Rpc;
  token: (mailbox: string) => Promise<string | null>; // null: no key
  /**
   * #4847 B2: stores bytes in the host library (a reply attachment on a card with an open setup request). Optional:
   * without it attachments stay names only, as before.
   */
  putObject?: (bucket: string, path: string, bytes: Uint8Array, mime: string) => Promise<boolean>;
  fetcher?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}

async function gget(
  deps: GmailDeps,
  token: string,
  url: string,
): Promise<Record<string, unknown>> {
  const res = await fetchWithTimeout(deps.fetcher ?? fetch, url, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`gmail ${res.status}`);
  return await res.json();
}

/** Attachment parts of a message (name, type, size and Gmail's attachment id). */
export function attachmentsOf(m: GmailMessage): Array<{ name: string; mime: string; size: number; id: string }> {
  const out: Array<{ name: string; mime: string; size: number; id: string }> = [];
  const walk = (p: Part | undefined) => {
    if (!p) return;
    if (p.filename && p.body?.attachmentId) {
      out.push({ name: p.filename.slice(0, 200), mime: (p.mimeType ?? "").toLowerCase(), size: Number(p.body.size ?? 0), id: p.body.attachmentId });
    }
    for (const c of p.parts ?? []) walk(c);
  };
  walk(m.payload);
  return out;
}

/**
 * #4847 B2 (decision 19): a reply's attachments are kept ONLY when the card has an open setup request (the setup
 * email's thread first, then the sender against the card's emails). They land in that host's library under To sort.
 * Every other email keeps attachment names only. Our own outgoing mail is never kept.
 */
export async function keepSetupAttachments(
  deps: GmailDeps,
  token: string,
  mailbox: string,
  m: GmailMessage,
): Promise<number> {
  if (!deps.putObject) return 0;
  const files = attachmentsOf(m).slice(0, 10);
  if (!files.length) return 0;
  const parsed = parseGmail(m);
  const from = String(parsed.from ?? "");
  if (!from || from.endsWith("@usemingla.com")) return 0;
  const match = await deps.rpc("setup_reply_email_match", { p_thread: m.threadId ?? null, p_from: from });
  const record = typeof match.data === "string" ? match.data : null;
  if (match.error || !record) return 0;
  let kept = 0;
  for (const [n, f] of files.entries()) {
    if (f.size < 1 || f.size > 26_214_400) continue;
    const prep = await deps.rpc("setup_reply_file_prepare", {
      p_record: record, p_source: "email_reply", p_name: f.name, p_mime: f.mime, p_size: f.size,
      p_key: `gm_${m.id}_${n}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 70),
    });
    const row = prep.data as { file_id?: string; bucket?: string; path?: string } | null;
    if (prep.error || !row?.file_id) continue;
    const body = await gget(deps, token, `${GMAIL}/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(f.id)}`);
    const bytes = b64urlToBytes(String(body.data ?? ""));
    if (!bytes.length || !(await deps.putObject(String(row.bucket), String(row.path), bytes, f.mime))) continue;
    const done = await deps.rpc("setup_reply_file_done", { p_file: row.file_id });
    if (!done.error && done.data === true) kept++;
  }
  return kept;
}

async function ingestIds(
  deps: GmailDeps,
  token: string,
  mailbox: string,
  ids: string[],
): Promise<number> {
  let logged = 0;
  for (const id of ids) {
    const m = await gget(
      deps,
      token,
      `${GMAIL}/${encodeURIComponent(mailbox)}/messages/${
        encodeURIComponent(id)
      }?format=full`,
    ) as unknown as GmailMessage;
    const r = await deps.rpc("gmail_ingest_message", {
      p_mailbox: mailbox,
      p_msg: parseGmail(m),
    });
    if (r.error) throw new Error(r.error.message ?? "ingest");
    logged += Number((r.data as { logged?: number })?.logged ?? 0);
    try {
      await keepSetupAttachments(deps, token, mailbox, m);
    } catch (e) {
      (deps.log ?? console.log)(`[gmail-sync] setup attachment skipped: ${String((e as Error).message).slice(0, 60)}`);
    }
  }
  return logged;
}

/** The most recent pages of one mailbox (newer_than:2d). */
export const RECENT_QUERY = "newer_than:2d";
export const RECENT_MAX_PAGES = 2;

/** #4847 M47: read the last two days of each mailbox; each mailbox's own result is kept on its sync state. */
export async function syncRecent(
  deps: GmailDeps,
  mailboxes: string[],
): Promise<{ mailboxes: number; logged: number; failed: number; keys_missing: boolean }> {
  let logged = 0, failed = 0, done = 0;
  for (const mailbox of mailboxes) {
    const token = await deps.token(mailbox);
    if (!token) return { mailboxes: done, logged, failed, keys_missing: true };
    try {
      let page: string | null = null;
      let pages = 0;
      do {
        const q = new URLSearchParams({ q: RECENT_QUERY, maxResults: "100" });
        if (page) q.set("pageToken", page);
        const list = await gget(deps, token, `${GMAIL}/${encodeURIComponent(mailbox)}/messages?${q}`) as {
          messages?: { id: string }[];
          nextPageToken?: string;
        };
        logged += await ingestIds(deps, token, mailbox, [...new Set((list.messages ?? []).map((m) => m.id))]);
        page = list.nextPageToken ?? null;
        pages++;
      } while (page && pages < RECENT_MAX_PAGES);
      await deps.rpc("gmail_sync_state_set", { p_mailbox: mailbox, p_patch: {} }); // last_ok_at = now, last_error cleared
      done++;
    } catch (e) {
      failed++;
      await deps.rpc("gmail_sync_state_set", {
        p_mailbox: mailbox,
        p_patch: { error: `recent: ${String((e as Error).message ?? e).slice(0, 190)}` },
      });
    }
  }
  return { mailboxes: done, logged, failed, keys_missing: false };
}

export async function handleGmail(
  req: Request,
  deps: GmailDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  if (req.method !== "POST") {
    return json(405, { ok: false, code: "method", message: "POST only." });
  }
  const mode = new URL(req.url).searchParams.get("mode") ?? "push";
  const auth = req.headers.get("authorization") ?? "";

  if (mode === "push") {
    const s = await deps.settings();
    if (!s.push_audience || !s.push_service_account) {
      return json(503, {
        ok: false,
        code: "not_set_up",
        message: "Gmail push is not set up.",
      });
    }
    const claims = auth.startsWith("Bearer ")
      ? await verifyGoogleOidc(
        auth.slice(7),
        { audience: s.push_audience, email: s.push_service_account },
        deps.jwks,
        Math.floor((deps.now?.() ?? Date.now()) / 1000),
      )
      : null;
    if (!claims) {
      log("[gmail-sync] push refused: token");
      return json(401, {
        ok: false,
        code: "bad_token",
        message: "Not a Google push for this endpoint.",
      });
    }
    let note: { emailAddress?: string; historyId?: string | number };
    try {
      const body = await req.json() as { message?: { data?: string } };
      note = JSON.parse(
        new TextDecoder().decode(b64urlToBytes(body.message?.data ?? "")),
      );
    } catch {
      return json(400, {
        ok: false,
        code: "bad_body",
        message: "Not a Gmail notification.",
      });
    }
    const mailbox = String(note.emailAddress ?? "").toLowerCase();
    const boxes = (await deps.rpc("gmail_sync_mailboxes", {})).data as {
      mailbox: string;
      history_id: string | null;
    }[] ?? [];
    const box = boxes.find((b) => b.mailbox === mailbox);
    if (!box) return json(200, { ok: true, ignored: "mailbox_off" }); // ack so Pub/Sub stops retrying
    const token = await deps.token(mailbox);
    if (!token) return workspaceKeyMissing();
    try {
      let logged = 0;
      if (box.history_id) {
        let page: string | null = null;
        do {
          const q = new URLSearchParams({
            startHistoryId: box.history_id,
            historyTypes: "messageAdded",
          });
          if (page) q.set("pageToken", page);
          const h = await gget(
            deps,
            token,
            `${GMAIL}/${encodeURIComponent(mailbox)}/history?${q}`,
          ) as {
            history?: { messagesAdded?: { message: { id: string } }[] }[];
            nextPageToken?: string;
          };
          const ids = (h.history ?? []).flatMap((x) =>
            (x.messagesAdded ?? []).map((a) => a.message.id)
          );
          logged += await ingestIds(deps, token, mailbox, [...new Set(ids)]);
          page = h.nextPageToken ?? null;
        } while (page);
      }
      await deps.rpc("gmail_sync_state_set", {
        p_mailbox: mailbox,
        p_patch: { history_id: String(note.historyId ?? box.history_id ?? "") },
      });
      return json(200, { ok: true, logged });
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 200);
      await deps.rpc("gmail_sync_state_set", {
        p_mailbox: mailbox,
        p_patch: { error: msg },
      });
      log(`[gmail-sync] push failed for a mailbox: ${msg}`);
      return json(500, {
        ok: false,
        code: "sync_failed",
        message: "Sync failed; Pub/Sub will retry.",
      });
    }
  }

  if (!(await deps.isCron(auth))) {
    return json(401, {
      ok: false,
      code: "unauthorized",
      message: "Scheduled caller only.",
    });
  }
  const boxes = (await deps.rpc("gmail_sync_mailboxes", {})).data as {
    mailbox: string;
    backfill_from: string | null;
    backfill_cursor: string | null;
    backfill_done_at: string | null;
  }[] ?? [];
  if (mode === "renew") {
    const s = await deps.settings();
    if (!s.topic) {
      return json(503, {
        ok: false,
        code: "not_set_up",
        message: "Set the Pub/Sub topic in settings first.",
      });
    }
    let renewed = 0;
    for (const b of boxes) {
      const token = await deps.token(b.mailbox);
      if (!token) return workspaceKeyMissing();
      const res = await fetchWithTimeout(
        deps.fetcher ?? fetch,
        `${GMAIL}/${encodeURIComponent(b.mailbox)}/watch`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            topicName: s.topic,
            labelFilterBehavior: "exclude",
            labelIds: ["SPAM", "TRASH"],
          }),
        },
      );
      if (!res.ok) {
        await deps.rpc("gmail_sync_state_set", {
          p_mailbox: b.mailbox,
          p_patch: { error: `watch ${res.status}` },
        });
        continue;
      }
      const w = await res.json() as { historyId?: string; expiration?: string };
      await deps.rpc("gmail_sync_state_set", {
        p_mailbox: b.mailbox,
        p_patch: {
          ...(w.historyId ? { history_id: String(w.historyId) } : {}),
          watch_expires_at: w.expiration
            ? new Date(Number(w.expiration)).toISOString()
            : null,
        },
      });
      renewed++;
    }
    return json(200, { ok: true, renewed });
  }
  if (mode === "recent") {
    const r = await syncRecent(deps, boxes.map((b) => b.mailbox));
    if (r.keys_missing) return workspaceKeyMissing();
    return json(200, { ok: true, ...r });
  }
  if (mode === "backfill") {
    let pages = 0, logged = 0;
    // #4847 M47: mailboxes already back-filled get the recent pass in the same run (push is not set up).
    const recent = await syncRecent(deps, boxes.filter((x) => !!x.backfill_done_at).map((b) => b.mailbox));
    if (recent.keys_missing) return workspaceKeyMissing();
    for (const b of boxes.filter((x) => !x.backfill_done_at).slice(0, 2)) {
      const token = await deps.token(b.mailbox);
      if (!token) return workspaceKeyMissing();
      const after = (b.backfill_from ??
        new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10))
        .replace(/-/g, "/");
      const q = new URLSearchParams({ q: `after:${after}`, maxResults: "100" });
      if (b.backfill_cursor) q.set("pageToken", b.backfill_cursor);
      try {
        const list = await gget(
          deps,
          token,
          `${GMAIL}/${encodeURIComponent(b.mailbox)}/messages?${q}`,
        ) as { messages?: { id: string }[]; nextPageToken?: string };
        const ids = (list.messages ?? []).map((m) => m.id);
        logged += await ingestIds(deps, token, b.mailbox, ids);
        pages++;
        await deps.rpc("gmail_sync_state_set", {
          p_mailbox: b.mailbox,
          p_patch: {
            backfill_cursor: list.nextPageToken ?? null,
            seen_add: ids.length,
            ...(list.nextPageToken ? {} : {
              backfill_done_at: new Date(deps.now?.() ?? Date.now())
                .toISOString(),
            }),
          },
        });
      } catch (e) {
        await deps.rpc("gmail_sync_state_set", {
          p_mailbox: b.mailbox,
          p_patch: { error: String((e as Error).message ?? e).slice(0, 200) },
        });
      }
    }
    return json(200, { ok: true, pages, logged, recent });
  }
  return json(400, {
    ok: false,
    code: "mode",
    message: "mode is push, renew, backfill or recent.",
  });
}

/** A Gmail access token for one mailbox through domain-wide delegation (sub = mailbox). */
export async function delegatedToken(
  saJson: string,
  mailbox: string,
  fetcher: typeof fetch = fetch,
  // #4847 card email: admin-send-email asks gmail.send (send) or gmail.readonly (the signature) with the same key.
  scope = "https://www.googleapis.com/auth/gmail.readonly",
): Promise<string> {
  const sa = JSON.parse(saJson) as {
    client_email: string;
    private_key: string;
    token_uri?: string;
  };
  const now = Math.floor(Date.now() / 1000);
  const head = bytesToB64url(
    enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })),
  );
  const body = bytesToB64url(enc.encode(JSON.stringify({
    iss: sa.client_email,
    sub: mailbox,
    scope,
    aud: sa.token_uri ?? "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(
    /\s+/g,
    "",
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)).buffer as ArrayBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      enc.encode(`${head}.${body}`),
    ),
  );
  const res = await fetchWithTimeout(
    fetcher,
    sa.token_uri ?? "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${head}.${body}.${bytesToB64url(sig)}`,
      }),
    },
  );
  if (!res.ok) {
    // #4847: Google's own error code (unauthorized_client: the scope is not granted; invalid_grant: no such mailbox).
    const detail = await res.json().catch(() => ({})) as { error?: unknown; error_description?: unknown };
    throw Object.assign(new Error(`token ${res.status}`), {
      status: res.status,
      google: typeof detail.error === "string" ? detail.error : "",
      googleDescription: typeof detail.error_description === "string" ? detail.error_description.slice(0, 200) : "",
    });
  }
  return (await res.json() as { access_token: string }).access_token;
}
