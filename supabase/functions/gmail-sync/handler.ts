// #4847 E5 gmail-sync — every email to or from a card, from the team's Gmail (S28.6, S31.18; Q32, Q33).
//
// ?mode=push    Gmail's Pub/Sub push. The bearer is a Google-signed OIDC token: RS256 against
//               Google's keys, issuer accounts.google.com, audience = ops_settings.gmail.push_audience,
//               email = ops_settings.gmail.push_service_account (verified). Anything else: 401.
//               #4943: then gmail_push_claim (one database call). Only the request that takes the mailbox's
//               lease syncs; a notification during a sync, or during the back-off after a failure, only marks
//               the mailbox pending and is acknowledged. The lease holder runs one more pass when pending was set
//               meanwhile. Failures are kept on the mailbox (push_error, back-off) and retried by the scheduled
//               run, never by Pub/Sub redelivery. The pass reads history.list from the mailbox's history id. #4847: each new
//               message's headers are read first; only one that may belong on a card (wanted.ts) is read in full
//               (the plain body and, #4847 M39, the cleaned HTML) and handed to gmail_ingest_message, which keeps only
//               mail to or from an address on a card, and stops or pauses the card's sequences on a
//               reply. Attachments are not kept (Q-5 open), only their names.
// ?mode=renew   (scheduled) users.watch per enabled mailbox: a watch lasts 7 days.
// ?mode=backfill (scheduled) push work owed first, then the `recent` pass for each mailbox whose back-fill is done
//               (#4847 M47: it also picks up mail that came before its card had the address), then 12 months per
//               mailbox, 2 mailboxes a run, PAGE_SIZE messages at a time. The place is saved after every page, so a
//               run that is stopped part-way (CPU limit) still moves on.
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
import type { MessageHead } from "./wanted.ts";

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
  /** ops_settings.gmail. Throws when it cannot be read (never answers {} for an error). */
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
  /** #4847: the ids to read in full, from the headers alone (wanted.ts). Throws when it cannot tell. */
  wanted: (mailbox: string, heads: MessageHead[]) => Promise<Set<string>>;
  /**
   * #4847 B2: stores bytes in the host library (a reply attachment on a card with an open setup request). Optional:
   * without it attachments stay names only, as before.
   */
  putObject?: (bucket: string, path: string, bytes: Uint8Array, mime: string) => Promise<boolean>;
  /**
   * #4943: keeps a push pass running after the response (EdgeRuntime.waitUntil). Without it the pass runs before
   * the response, and the status says how it went.
   */
  background?: (p: Promise<unknown>) => void;
  fetcher?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * One Gmail read. `call` names the kind of call (never an id or an address), so a failure recorded on the mailbox
 * (push_error) says which call failed, e.g. "gmail 404 (message)" or "gmail 500 (history page 2)".
 */
async function gget(
  deps: GmailDeps,
  token: string,
  url: string,
  call: string,
): Promise<Record<string, unknown>> {
  const res = await fetchWithTimeout(deps.fetcher ?? fetch, url, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw Object.assign(new Error(`gmail ${res.status} (${call})`), { status: res.status });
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
  const from = headOf(m).from;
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
    const body = await gget(deps, token, `${GMAIL}/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(f.id)}`, "attachment");
    const bytes = b64urlToBytes(String(body.data ?? ""));
    if (!bytes.length || !(await deps.putObject(String(row.bucket), String(row.path), bytes, f.mime))) continue;
    const done = await deps.rpc("setup_reply_file_done", { p_file: row.file_id });
    if (!done.error && done.data === true) kept++;
  }
  return kept;
}

/** The addresses and thread of a message, from its headers alone. */
function headOf(m: GmailMessage): MessageHead & { from: string } {
  const headers = new Map((m.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]));
  const from = addr(headers.get("from"))[0] ?? "";
  return {
    id: m.id,
    thread: m.threadId ?? null,
    from,
    addresses: [...new Set([from, ...addr(headers.get("to")), ...addr(headers.get("cc"))].filter(Boolean))],
  };
}

/** #4847: messages listed (and saved as done) at a time, for the back-fill and a catch-up. */
export const PAGE_SIZE = 25;
/** #4847: header reads in flight at once. */
export const HEAD_READS = 5;
/** #4847: back-fill pages a mailbox gets in one run, and the run's time after which no new page starts. */
export const BACKFILL_PAGES = 4;
export const BACKFILL_BUDGET_MS = 90_000;
const HEAD_QUERY = "format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc";

/** One message, or null when it is gone. */
async function readMessage(
  deps: GmailDeps,
  token: string,
  mailbox: string,
  id: string,
  query: string,
): Promise<GmailMessage | null> {
  try {
    return await gget(
      deps,
      token,
      `${GMAIL}/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(id)}?${query}`,
      "message",
    ) as unknown as GmailMessage;
  } catch (e) {
    // #4847: Gmail answers 404 for a message deleted after history or a list named it. It no longer exists, so
    // there is nothing to log: skip it, or every retry stops on the same message and the mailbox never moves on.
    // Every other error still fails the pass.
    if ((e as { status?: number }).status !== 404) throw e;
    (deps.log ?? console.log)(`[gmail-sync] message ${id.slice(0, 6)} is gone (404); skipped`);
    return null;
  }
}

async function ingestIds(
  deps: GmailDeps,
  token: string,
  mailbox: string,
  ids: string[],
): Promise<number> {
  const heads: MessageHead[] = [];
  for (let i = 0; i < ids.length; i += HEAD_READS) {
    const read = await Promise.all(
      ids.slice(i, i + HEAD_READS).map((id) => readMessage(deps, token, mailbox, id, HEAD_QUERY)),
    );
    for (const m of read) if (m) heads.push(headOf(m));
  }
  const wanted = await deps.wanted(mailbox, heads);
  let logged = 0;
  for (const { id } of heads) {
    if (!wanted.has(id)) continue;
    const m = await readMessage(deps, token, mailbox, id, "format=full");
    if (!m) continue;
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
/** The recent window of one mailbox (newer_than:2d, at most RECENT_MAX_PAGES pages). Throws on any Gmail error. */
async function recentPass(deps: GmailDeps, token: string, mailbox: string): Promise<number> {
  let logged = 0;
  let page: string | null = null;
  let pages = 0;
  do {
    const q = new URLSearchParams({ q: RECENT_QUERY, maxResults: "100" });
    if (page) q.set("pageToken", page);
    const list = await gget(deps, token, `${GMAIL}/${encodeURIComponent(mailbox)}/messages?${q}`, "recent page") as {
      messages?: { id: string }[];
      nextPageToken?: string;
    };
    logged += await ingestIds(deps, token, mailbox, [...new Set((list.messages ?? []).map((m) => m.id))]);
    page = list.nextPageToken ?? null;
    pages++;
  } while (page && pages < RECENT_MAX_PAGES);
  return logged;
}

export async function syncRecent(
  deps: GmailDeps,
  mailboxes: string[],
): Promise<{ mailboxes: number; logged: number; failed: number; keys_missing: boolean }> {
  let logged = 0, failed = 0, done = 0;
  for (const mailbox of mailboxes) {
    const token = await deps.token(mailbox);
    if (!token) return { mailboxes: done, logged, failed, keys_missing: true };
    try {
      logged += await recentPass(deps, token, mailbox);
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

const errText = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 200);

/** #4943: gmail_push_claim's answer. */
export type PushClaim = {
  state?: "off" | "queued" | "backoff" | "run";
  token?: string;
  history_id?: string | null;
  retry_at?: string | null;
  push_ok_at?: string | null;
  backfill_done_at?: string | null;
  backfill_from?: string | null;
  catchup_since?: string | null;
  catchup_cursor?: string | null;
  catchup_history?: string | null;
  gap_seconds?: number | null;
};

/** #4943: one push pass stops starting new history pages after this long; the rest is left pending. */
export const PUSH_PASS_BUDGET_MS = 60_000;
/** #4943: history records per page (each new message is one Gmail read and one ingest call). */
export const HISTORY_PAGE_SIZE = 50;

const bigger = (a: string | null, b: string): string =>
  a === null || BigInt(b) > BigInt(a) ? b : a;

/**
 * #4943: a catch-up in progress after Gmail expired a mailbox's history id. Every message after `since` is read
 * (messages.list q=after:<epoch>, paged; ingest is idempotent) and only when the last page is read does the
 * mailbox's history id move to `history` (Gmail's current id when the catch-up started).
 */
export type Catchup = { since: string; cursor: string | null; history: string; gap_s: number; done?: boolean };
/** #4943: with no last successful push sync, the catch-up starts at the mailbox's connect time, at most this far back. */
export const CATCHUP_UNKNOWN_MAX_DAYS = 30;
/** #4943: the catch-up starts this long before the last success, so a message at the boundary is not missed. */
export const CATCHUP_MARGIN_MS = 3_600_000;

export type PassResult = {
  history: string | null;
  more: boolean;
  logged: number;
  // Absent: the stored catch-up is unchanged. done false: progress to store. done true: finished (gap recorded).
  catchup?: Catchup;
};

/** Where a catch-up starts: the last successful push sync, else the connect time (bounded, logged). */
export function catchupSince(
  claim: PushClaim,
  nowMs: number,
  log: (l: string) => void,
): string {
  if (claim.push_ok_at) return new Date(Date.parse(claim.push_ok_at) - CATCHUP_MARGIN_MS).toISOString();
  const floor = nowMs - CATCHUP_UNKNOWN_MAX_DAYS * 86_400_000;
  const connected = claim.backfill_done_at ?? claim.backfill_from ?? null;
  const at = connected ? Date.parse(connected) - CATCHUP_MARGIN_MS : NaN;
  if (!Number.isFinite(at) || at < floor) {
    log(`[gmail-sync] push: no last success; catch-up limited to ${CATCHUP_UNKNOWN_MAX_DAYS} days`);
    return new Date(floor).toISOString();
  }
  return new Date(at).toISOString();
}

/** Reads catch-up pages until done or the deadline. The history id is handed over only when every page is read. */
async function catchupPass(
  deps: GmailDeps,
  token: string,
  mailbox: string,
  c: Catchup,
  deadline: number,
): Promise<PassResult> {
  const base = `${GMAIL}/${encodeURIComponent(mailbox)}`;
  let cursor = c.cursor;
  let logged = 0;
  for (;;) {
    const q = new URLSearchParams({ q: `after:${Math.floor(Date.parse(c.since) / 1000)}`, maxResults: String(PAGE_SIZE) });
    if (cursor) q.set("pageToken", cursor);
    const list = await gget(deps, token, `${base}/messages?${q}`, "catch-up page") as { messages?: { id: string }[]; nextPageToken?: string };
    logged += await ingestIds(deps, token, mailbox, [...new Set((list.messages ?? []).map((m) => m.id))]);
    cursor = list.nextPageToken ?? null;
    if (!cursor) return { history: c.history, more: false, logged, catchup: { ...c, cursor: null, done: true } };
    if ((deps.now?.() ?? Date.now()) >= deadline) {
      return { history: null, more: true, logged, catchup: { ...c, cursor, done: false } };
    }
  }
}

/**
 * #4943: one pass over a mailbox's Gmail history from `start`. Returns the history id it covered and whether it
 * stopped at the time budget with pages left. A catch-up in progress is continued first. With no start (a mailbox
 * never watched) it takes Gmail's current history id and reads the recent window. When Gmail has expired the start
 * (404), it starts a catch-up of every message since the last successful sync (see Catchup). Any other Gmail error
 * is thrown.
 */
export async function historyPass(
  deps: GmailDeps,
  token: string,
  mailbox: string,
  claim: PushClaim,
  start: string | null,
  catchup: Catchup | null,
  deadline: number,
): Promise<PassResult> {
  const base = `${GMAIL}/${encodeURIComponent(mailbox)}`;
  const log = deps.log ?? console.log;
  const nowMs = deps.now?.() ?? Date.now();
  if (catchup) return await catchupPass(deps, token, mailbox, catchup, deadline);
  const current = async () => {
    const profile = await gget(deps, token, `${base}/profile`, "profile") as { historyId?: string | number };
    const id = String(profile.historyId ?? "");
    if (!/^[0-9]{1,30}$/.test(id)) throw new Error("gmail profile: no history id");
    return id;
  };
  if (!start || !/^[0-9]{1,30}$/.test(start)) {
    const id = await current();
    const logged = await recentPass(deps, token, mailbox);
    return { history: id, more: false, logged };
  }
  let covered: string | null = null;
  let logged = 0;
  let page: string | null = null;
  let pageNo = 0;
  do {
    pageNo++;
    const q = new URLSearchParams({
      startHistoryId: start,
      historyTypes: "messageAdded",
      maxResults: String(HISTORY_PAGE_SIZE),
    });
    if (page) q.set("pageToken", page);
    let h: {
      history?: { id?: string; messagesAdded?: { message: { id: string } }[] }[];
      historyId?: string;
      nextPageToken?: string;
    };
    try {
      h = await gget(deps, token, `${base}/history?${q}`, `history page ${pageNo}`) as typeof h;
    } catch (e) {
      // Gmail answers 404 when startHistoryId is older than the history it keeps.
      if ((e as { status?: number }).status === 404 && page === null) {
        const since = catchupSince(claim, nowMs, log);
        const c: Catchup = {
          since,
          cursor: null,
          history: await current(),
          gap_s: Math.max(0, Math.round((nowMs - Date.parse(since)) / 1000)),
        };
        log(`[gmail-sync] push: history id expired; catching up every message since ${since} (${c.gap_s} s)`);
        return await catchupPass(deps, token, mailbox, c, deadline);
      }
      if ((e as { status?: number }).status === 404) {
        // #4847: a 404 on a later page (Gmail dropped the history between two pages of one pass). Keep what the
        // earlier pages covered and leave the rest pending: the next pass starts from there on a first page, where
        // a 404 starts a catch-up. Nothing is skipped and the mailbox does not stick.
        log(`[gmail-sync] push: history page ${pageNo} is gone (404); the next pass continues from what was covered`);
        return { history: covered, more: true, logged };
      }
      throw e;
    }
    const records = h.history ?? [];
    const ids = records.flatMap((x) => (x.messagesAdded ?? []).map((a) => a.message.id));
    logged += await ingestIds(deps, token, mailbox, [...new Set(ids)]);
    for (const r of records) {
      if (r.id && /^[0-9]{1,30}$/.test(String(r.id))) covered = bigger(covered, String(r.id));
    }
    page = h.nextPageToken ?? null;
    if (!page && covered === null && h.historyId && /^[0-9]{1,30}$/.test(String(h.historyId))) {
      // Nothing new since start: everything up to Gmail's current id is covered.
      covered = String(h.historyId);
    }
    if (page && (deps.now?.() ?? Date.now()) >= deadline) return { history: covered, more: true, logged };
  } while (page);
  return { history: covered, more: false, logged };
}

/**
 * #4943: the lease holder's loop. Runs one pass, reports it with gmail_push_finish, and runs exactly one more pass
 * when a notification arrived meanwhile ('again'). A Gmail failure is recorded (push_error, backoff, still pending)
 * and returned; it is never thrown to Pub/Sub.
 */
export async function runPush(
  deps: GmailDeps,
  mailbox: string,
  leaseToken: string,
  claim: PushClaim,
): Promise<{ passes: number; logged: number; error?: string; retry_at?: string | null; finish_failed?: boolean }> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const now = () => deps.now?.() ?? Date.now();
  const deadline = now() + PUSH_PASS_BUDGET_MS;
  let start = claim.history_id ?? null, passes = 0, logged = 0;
  let catchup: Catchup | null = claim.catchup_history && claim.catchup_since
    ? { since: claim.catchup_since, cursor: claim.catchup_cursor ?? null, history: claim.catchup_history, gap_s: claim.gap_seconds ?? 0 }
    : null;
  let gtoken: string | null = null, tokenError: string | null = null;
  try {
    gtoken = await deps.token(mailbox);
    if (!gtoken) tokenError = "keys_missing";
  } catch (e) {
    tokenError = `token: ${errText(e)}`;
  }
  for (;;) {
    passes++;
    let res: PassResult | null = null;
    let error = tokenError;
    if (!error && gtoken) {
      try {
        res = await historyPass(deps, gtoken, mailbox, claim, start, catchup, deadline);
        logged += res.logged;
      } catch (e) {
        error = errText(e);
      }
    }
    const fin = await deps.rpc("gmail_push_finish", {
      p_mailbox: mailbox,
      p_token: leaseToken,
      p_history_id: res?.history ?? null,
      p_error: error,
      p_more: !error && (res?.more === true || now() >= deadline),
      p_catchup: res?.catchup ?? null,
    });
    if (fin.error) {
      log(`[gmail-sync] push: finish failed: ${String(fin.error.message ?? "").slice(0, 120)}`);
      return { passes, logged, finish_failed: true };
    }
    const f = (fin.data ?? {}) as { state?: string; history_id?: string | null; retry_at?: string | null; failures?: number };
    if (error) {
      log(`[gmail-sync] push failed for a mailbox (${f.failures ?? "?"} in a row, retry at ${f.retry_at ?? "?"}): ${error}`);
      return { passes, logged, error: error === "keys_missing" ? "keys_missing" : error, retry_at: f.retry_at ?? null };
    }
    if (res?.catchup) catchup = res.catchup.done ? null : res.catchup;
    if (f.state === "again") {
      start = f.history_id ?? res?.history ?? start;
      continue;
    }
    if (f.state === "lost") log("[gmail-sync] push: lease lost before the pass finished; its result was not saved");
    return { passes, logged };
  }
}

/** #4943: the scheduled run takes over every mailbox with push work owed (pending, or a pass that died). */
export async function sweepPush(
  deps: GmailDeps,
  boxes: { mailbox: string; push_pending?: boolean | null; push_lease_token?: string | null }[],
): Promise<{ claimed: number; failed: number }> {
  let claimed = 0, failed = 0;
  for (const b of boxes.filter((x) => x.push_pending === true || !!x.push_lease_token)) {
    const claim = await deps.rpc("gmail_push_claim", { p_mailbox: b.mailbox });
    if (claim.error) {
      failed++;
      (deps.log ?? console.log)(`[gmail-sync] sweep: claim failed: ${String(claim.error.message ?? "").slice(0, 120)}`);
      continue;
    }
    const c = (claim.data ?? {}) as PushClaim;
    if (c.state !== "run" || !c.token) continue;
    claimed++;
    const r = await runPush(deps, b.mailbox, c.token, c);
    if (r.error || r.finish_failed) failed++;
  }
  return { claimed, failed };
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
    // #4943: settings are read once per invocation (index.ts caches them per isolate). A failed read is a real
    // failure (503, logged), never mistaken for "not set up".
    let s: Awaited<ReturnType<GmailDeps["settings"]>>;
    try {
      s = await deps.settings();
    } catch (e) {
      log(`[gmail-sync] push: settings unreadable: ${errText(e)}`);
      return json(503, { ok: false, code: "settings_unavailable", message: "Gmail settings could not be read." });
    }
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
    // #4943: one database call records the notification. Either this request takes the mailbox's sync lease, or
    // the mailbox is marked pending for the pass already running (or for the scheduled retry after a failure).
    // Both are durable, so the notification is acknowledged (2xx) and Pub/Sub never delivers it again.
    const claim = await deps.rpc("gmail_push_claim", { p_mailbox: mailbox });
    if (claim.error) {
      log(`[gmail-sync] push: claim failed: ${String(claim.error.message ?? "").slice(0, 120)}`);
      return json(503, { ok: false, code: "claim_failed", message: "Could not record the notification; Pub/Sub will retry." });
    }
    const c = (claim.data ?? {}) as PushClaim;
    if (c.state === "off") return json(200, { ok: true, ignored: "mailbox_off" });
    if (c.state === "queued") return json(200, { ok: true, queued: true });
    if (c.state === "backoff") return json(200, { ok: true, queued: true, retry_at: c.retry_at ?? null });
    if (c.state !== "run" || !c.token) {
      log(`[gmail-sync] push: unexpected claim answer: ${JSON.stringify(c).slice(0, 120)}`);
      return json(503, { ok: false, code: "claim_failed", message: "Could not record the notification; Pub/Sub will retry." });
    }
    if (deps.background) {
      // Answer Pub/Sub inside its acknowledgement deadline; the pass's outcome is kept on the mailbox either way
      // (a lease that is never finished expires and the scheduled run takes the mailbox over).
      deps.background(runPush(deps, mailbox, c.token, c).catch((e) => {
        log(`[gmail-sync] push: background pass threw: ${errText(e)}`);
      }));
      return json(200, { ok: true, running: true });
    }
    const r = await runPush(deps, mailbox, c.token, c);
    if (r.finish_failed) {
      // The lease stays until it expires; the scheduled run then takes the mailbox over. Pub/Sub may retry too.
      return json(503, { ok: false, code: "finish_failed", message: "Could not save the sync result." });
    }
    if (r.error) {
      // Recorded on the mailbox (push_error, retry time); the scheduled run retries it. Acknowledged on purpose.
      return json(202, { ok: false, code: r.error === "keys_missing" ? "keys_missing" : "sync_failed", retry_at: r.retry_at ?? null });
    }
    return json(200, { ok: true, logged: r.logged, passes: r.passes });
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
    history_id?: string | null;
    push_pending?: boolean | null;
    push_lease_token?: string | null;
  }[] ?? [];
  if (mode === "renew") {
    let s: Awaited<ReturnType<GmailDeps["settings"]>>;
    try {
      s = await deps.settings();
    } catch (e) {
      log(`[gmail-sync] renew: settings unreadable: ${errText(e)}`);
      return json(503, { ok: false, code: "settings_unavailable", message: "Gmail settings could not be read." });
    }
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
          // #4943: only a mailbox with no history id takes the watch's. Moving an existing one forward here would
          // skip history the push pass has not read yet.
          ...(w.historyId && !b.history_id ? { history_id: String(w.historyId) } : {}),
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
    const push = await sweepPush(deps, boxes);
    return json(200, { ok: true, ...r, push });
  }
  if (mode === "backfill") {
    let pages = 0, logged = 0;
    const deadline = (deps.now?.() ?? Date.now()) + BACKFILL_BUDGET_MS;
    // #4847: push work owed goes first, so a long back-fill can never keep a failed push from being retried.
    const push = await sweepPush(deps, boxes);
    // #4847 M47: mailboxes already back-filled get the recent pass in the same run.
    const recent = await syncRecent(deps, boxes.filter((x) => !!x.backfill_done_at).map((b) => b.mailbox));
    if (recent.keys_missing) return workspaceKeyMissing();
    for (const b of boxes.filter((x) => !x.backfill_done_at).slice(0, 2)) {
      const token = await deps.token(b.mailbox);
      if (!token) return workspaceKeyMissing();
      const after = (b.backfill_from ??
        new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10))
        .replace(/-/g, "/");
      let cursor = b.backfill_cursor;
      try {
        for (let page = 0; page < BACKFILL_PAGES; page++) {
          const q = new URLSearchParams({ q: `after:${after}`, maxResults: String(PAGE_SIZE) });
          if (cursor) q.set("pageToken", cursor);
          const list = await gget(
            deps,
            token,
            `${GMAIL}/${encodeURIComponent(b.mailbox)}/messages?${q}`,
            "backfill page",
          ) as { messages?: { id: string }[]; nextPageToken?: string };
          const ids = (list.messages ?? []).map((m) => m.id);
          logged += await ingestIds(deps, token, b.mailbox, ids);
          pages++;
          cursor = list.nextPageToken ?? null;
          // Saved after every page: a run stopped later keeps this one.
          const saved = await deps.rpc("gmail_sync_state_set", {
            p_mailbox: b.mailbox,
            p_patch: {
              backfill_cursor: cursor,
              seen_add: ids.length,
              ...(cursor ? {} : { backfill_done_at: new Date(deps.now?.() ?? Date.now()).toISOString() }),
            },
          });
          if (saved.error) throw new Error(`save: ${saved.error.message ?? ""}`);
          if (!cursor || (deps.now?.() ?? Date.now()) >= deadline) break;
        }
      } catch (e) {
        await deps.rpc("gmail_sync_state_set", {
          p_mailbox: b.mailbox,
          p_patch: { error: String((e as Error).message ?? e).slice(0, 200) },
        });
      }
    }
    return json(200, { ok: true, pages, logged, recent, push });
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
