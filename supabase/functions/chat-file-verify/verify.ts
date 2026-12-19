// Issue #4969 — chat-file-verify: is a chat file really what it says it is?
//
// A file message is born `pending` (issue_4969_file_check_status_guard). Until
// it is `ok`, nobody but its sender reads the row or the stored file
// (I-4969-CHAT-FILE-CHECKED). This module reads the stored object's first
// bytes and decides:
//   * PDF          `%PDF-` at byte 0 (nothing before it: a polyglot that
//                  hides the marker after other bytes is refused);
//   * Word/Excel/PowerPoint (legacy)  the compound-file signature D0 CF 11 E0 A1 B1 1A E1;
//   * Word/Excel/PowerPoint (OOXML)   a zip whose directory lists
//                  `[Content_Types].xml` and the matching part folder
//                  (word/, xl/, ppt/);
//   * text / CSV   valid UTF-8 with no NUL byte in the first 8 KB;
//   * size         1 byte .. the bucket's 25 MB.
// `ok` or `refused` is written by the server only; a refused object (and its
// preview) is deleted. A read error or timeout leaves the file `pending` so
// the 2-minute cron retry picks it up, but only a bounded number of times:
// the retry CLAIMS its batch (issue_4969_claim_pending_file_checks: never-tried
// files first, newest first, at most two per sender, each attempt counted), and
// a file that still cannot be read on its MAX_CHECK_ATTEMPTS-th try, or once
// it is MAX_PENDING_AGE_MS old, is refused for good. So rows whose object is
// missing cannot hold the queue and starve newer files.
// When a file turns `ok` (on the sender's call or the retry), its recipients
// are told exactly once, by the one writer that flipped it: announceChecked
// hands it to notify-message, which sends the same chat broadcast and push a
// just-sent message gets. The response carries only the status.
//
// Pure: storage and database calls come in through ChatFileVerifyDeps so the
// tests drive the real handler with fakes.
import { corsHeaders } from "../_shared/cors.ts";

export const CHAT_FILE_MAX_BYTES = 26_214_400;
export const SNIFF_TEXT_BYTES = 8 * 1024;
export const SWEEP_BATCH_LIMIT = 25;
export const SWEEP_MIN_AGE_SECONDS = 60;
/** A claimed file is not claimed again for this long (one 2-minute cron tick, minus slack). */
export const SWEEP_RETRY_AFTER_SECONDS = 100;
/** The retry's last try: a file still unreadable now is refused for good. */
export const MAX_CHECK_ATTEMPTS = 5;
/** A file pending this long is refused on its next unreadable try, whatever its count. */
export const MAX_PENDING_AGE_MS = 60 * 60 * 1000;
export const DOWNLOAD_TIMEOUT_MS = 20_000;

/** Keep in step with CHAT_DOCUMENT_MIME_TYPES (packages/offering-rendering/chatFiles.ts). */
export const CHAT_DOCUMENT_MIME_TYPES: readonly string[] = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
];

const OOXML_PART: Readonly<Record<string, string>> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "word/",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xl/",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "ppt/",
};
const LEGACY_OFFICE = new Set([
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
]);
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
/** `%PDF-` */
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOWER_UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** `<conversation>/<uuid>.<ext>` (never once/): the only file paths chats store. */
export const CANONICAL_FILE_PATH = new RegExp(`^${LOWER_UUID}/${LOWER_UUID}\\.[a-z0-9]{1,8}$`);
/** Its preview sibling `<conversation>/<uuid>_thumb.jpg`. */
export const CANONICAL_THUMB_PATH = new RegExp(`^${LOWER_UUID}/${LOWER_UUID}_thumb\\.jpg$`);

export type FileCheckStatus = "pending" | "ok" | "refused";

function startsWith(bytes: Uint8Array, signature: readonly number[], at = 0): boolean {
  if (bytes.length < at + signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[at + i] !== signature[i]) return false;
  }
  return true;
}

function u16(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8);
}
function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
}

/**
 * The entry names in a zip's central directory, or null when the bytes are not
 * a whole, readable zip (no end record, a directory outside the file, ZIP64).
 */
export function zipEntryNames(bytes: Uint8Array): string[] | null {
  const EOCD = 0x06054b50;
  const CEN = 0x02014b50;
  if (bytes.length < 22) return null;
  let eocd = -1;
  const floor = Math.max(0, bytes.length - 22 - 0xffff);
  for (let at = bytes.length - 22; at >= floor; at -= 1) {
    if (u32(bytes, at) === EOCD) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) return null;
  const total = u16(bytes, eocd + 10);
  const size = u32(bytes, eocd + 12);
  const offset = u32(bytes, eocd + 16);
  if (total === 0xffff || size === 0xffffffff || offset === 0xffffffff) return null; // ZIP64
  if (offset + size > eocd || total > 20_000) return null;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const names: string[] = [];
  let at = offset;
  for (let i = 0; i < total; i += 1) {
    if (at + 46 > eocd || u32(bytes, at) !== CEN) return null;
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const nameEnd = at + 46 + nameLength;
    if (nameEnd > eocd) return null;
    names.push(decoder.decode(bytes.subarray(at + 46, nameEnd)));
    at = nameEnd + extraLength + commentLength;
  }
  return names;
}

function isCleanUtf8Text(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, SNIFF_TEXT_BYTES);
  if (head.includes(0)) return false;
  try {
    // stream: a character cut in two at the 8 KB edge is not a fault.
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: head.length < bytes.length });
    return true;
  } catch {
    return false;
  }
}

/** `ok` when the bytes are the declared document type, `refused` otherwise. Never `pending`. */
export function sniffChatDocument(bytes: Uint8Array, declaredMime: string | null | undefined): "ok" | "refused" {
  const mime = (declaredMime ?? "").split(";")[0].trim().toLowerCase();
  if (!CHAT_DOCUMENT_MIME_TYPES.includes(mime)) return "refused";
  if (bytes.length < 1 || bytes.length > CHAT_FILE_MAX_BYTES) return "refused";
  if (mime === "application/pdf") {
    // The signature at byte 0, like every other family here (OLE, zip).
    return startsWith(bytes, PDF_SIGNATURE) ? "ok" : "refused";
  }
  if (LEGACY_OFFICE.has(mime)) {
    return startsWith(bytes, OLE_SIGNATURE) ? "ok" : "refused";
  }
  const part = OOXML_PART[mime];
  if (part !== undefined) {
    if (!startsWith(bytes, ZIP_SIGNATURE)) return "refused";
    const names = zipEntryNames(bytes);
    if (names === null) return "refused";
    const hasTypes = names.includes("[Content_Types].xml");
    const hasPart = names.some((name) => name.startsWith(part) && name.length > part.length);
    return hasTypes && hasPart ? "ok" : "refused";
  }
  // text/plain, text/csv
  return isCleanUtf8Text(bytes) ? "ok" : "refused";
}

// ── Handler ─────────────────────────────────────────────────────────────────

export interface ChatFileMessage {
  id: string;
  conversation_id: string;
  sender_id: string | null;
  message_type: string;
  file_url: string | null;
  thumb_path: string | null;
  file_check_status: FileCheckStatus | null;
  deleted_at: string | null;
  /** Set on rows the retry claimed: when the file was sent, and tries so far (this one included). */
  created_at?: string | null;
  file_check_attempts?: number | null;
}

export interface Result<T> {
  data: T | null;
  error: string | null;
}

export interface StoredObject {
  bytes: Uint8Array;
  /** The object's stored content type. */
  mimeType: string | null;
}

export interface ChatFileVerifyDeps {
  /** The signed-in caller's id from a user JWT; null for none, a bad one, or the service key. */
  userIdFor(authorization: string | null): Promise<string | null>;
  isCronCaller(authorization: string | null): Promise<boolean>;
  loadMessage(messageId: string): Promise<Result<ChatFileMessage>>;
  /** A brand Guest chat post's team author (brand_guest_post_authors). */
  isBrandPostAuthor(messageId: string, userId: string): Promise<Result<boolean>>;
  /**
   * The retry's batch (issue_4969_claim_pending_file_checks): pending, not
   * deleted, older than SWEEP_MIN_AGE_SECONDS, not claimed in the last
   * SWEEP_RETRY_AFTER_SECONDS; never-tried first, then newest first; at most
   * two per sender; each returned row's attempt count already includes this try.
   */
  claimPending(limit: number): Promise<Result<ChatFileMessage[]>>;
  download(path: string): Promise<Result<StoredObject>>;
  /** Writes ok/refused only while the row is still pending; false when it no longer was. */
  setStatus(messageId: string, status: "ok" | "refused"): Promise<Result<boolean>>;
  removeObjects(paths: string[]): Promise<Result<true>>;
  /**
   * Tell a just-checked file's recipients (notify-message `file_checked`: the
   * chat broadcast and the push a new message gets). Called once, by the
   * writer whose setStatus flipped the row to ok.
   */
  announceChecked(messageId: string): Promise<Result<true>>;
  now(): number;
  timeoutMs?: number;
}

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: number | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The retry's last chance for this row: its claimed try count reached
 * MAX_CHECK_ATTEMPTS, or it has been pending for MAX_PENDING_AGE_MS. Only a
 * claimed row (the retry) can be final; the sender's own call never is.
 */
export function isFinalAttempt(message: ChatFileMessage, nowMs: number): boolean {
  const attempts = message.file_check_attempts ?? 0;
  if (attempts >= MAX_CHECK_ATTEMPTS) return true;
  const created = message.created_at ? Date.parse(message.created_at) : NaN;
  return Number.isFinite(created) && nowMs - created >= MAX_PENDING_AGE_MS;
}

/**
 * Checks one pending file and records the verdict. Errors and timeouts stay
 * pending, unless `final` (the retry's last try), when an unreadable file is
 * refused for good.
 */
export async function verifyOne(
  deps: ChatFileVerifyDeps,
  message: ChatFileMessage,
  options: { final?: boolean } = {},
): Promise<FileCheckStatus> {
  if (message.message_type !== "file") return "ok";
  if (message.file_check_status !== "pending") return message.file_check_status ?? "ok";
  const path = message.file_url ?? "";
  let verdict: "ok" | "refused";
  if (!CANONICAL_FILE_PATH.test(path) || !path.startsWith(`${message.conversation_id.toLowerCase()}/`)) {
    verdict = "refused";
  } else {
    let stored: Result<StoredObject> | "timeout";
    try {
      stored = await withTimeout(deps.download(path), deps.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
    } catch (error) {
      console.error("[chat-file-verify] download threw", message.id, error);
      stored = { data: null, error: "download_threw" };
    }
    if (stored === "timeout" || stored.error || !stored.data) {
      const why = stored === "timeout" ? "timeout" : stored.error ?? "no_data";
      if (options.final !== true) {
        console.warn("[chat-file-verify] could not read the file; left pending", message.id, why);
        return "pending";
      }
      // The retry's last try: a file nobody could read is never shown to anyone.
      console.warn("[chat-file-verify] still unreadable on the last try; refused", message.id, why);
      verdict = "refused";
    } else {
      verdict = sniffChatDocument(stored.data.bytes, stored.data.mimeType);
    }
  }
  const written = await deps.setStatus(message.id, verdict);
  if (written.error) {
    console.error("[chat-file-verify] status write failed; left pending", message.id, written.error);
    return "pending";
  }
  if (verdict === "ok" && written.data === true) {
    // Only the writer that flipped the row announces it, so recipients hear once.
    const announced = await deps.announceChecked(message.id);
    if (announced.error) console.error("[chat-file-verify] checked file not announced", message.id, announced.error);
  }
  if (verdict === "refused" && written.data === true) {
    const paths = [path, message.thumb_path].filter(
      (p): p is string => typeof p === "string" && (CANONICAL_FILE_PATH.test(p) || CANONICAL_THUMB_PATH.test(p)),
    );
    if (paths.length > 0) {
      const removed = await deps.removeObjects(paths);
      if (removed.error) console.error("[chat-file-verify] refused object not deleted", message.id, removed.error);
    }
  }
  return verdict;
}

export async function sweep(deps: ChatFileVerifyDeps): Promise<Response> {
  const pending = await deps.claimPending(SWEEP_BATCH_LIMIT);
  if (pending.error || !pending.data) return json({ error: "list_failed" }, 500);
  const counts: Record<FileCheckStatus, number> = { pending: 0, ok: 0, refused: 0 };
  for (const message of pending.data) {
    counts[await verifyOne(deps, message, { final: isFinalAttempt(message, deps.now()) })] += 1;
  }
  return json({ checked: pending.data.length, ...counts });
}

export function createChatFileVerifyHandler(deps: ChatFileVerifyDeps) {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const authorization = req.headers.get("Authorization");
    const body = await readBody(req);
    if (!body) return json({ error: "invalid_body" }, 400);

    if (body.action === "sweep") {
      if (!(await deps.isCronCaller(authorization))) return json({ error: "forbidden" }, 403);
      return await sweep(deps);
    }

    const userId = await deps.userIdFor(authorization);
    if (!userId) return json({ error: "unauthorized" }, 401);
    const messageId = body.messageId;
    if (typeof messageId !== "string" || !UUID.test(messageId)) return json({ error: "invalid_message_id" }, 400);

    const loaded = await deps.loadMessage(messageId);
    if (loaded.error) return json({ error: "load_failed" }, 500);
    const message = loaded.data;
    // Same answer for "no such message" and "not yours": nothing is revealed.
    if (!message || message.message_type !== "file" || message.deleted_at !== null) {
      return json({ error: "not_found" }, 404);
    }
    if (message.sender_id !== userId) {
      if (message.sender_id !== null) return json({ error: "not_found" }, 404);
      const author = await deps.isBrandPostAuthor(message.id, userId);
      if (author.error) return json({ error: "load_failed" }, 500);
      if (author.data !== true) return json({ error: "not_found" }, 404);
    }
    const status = await verifyOne(deps, message);
    return json({ status });
  };
}
