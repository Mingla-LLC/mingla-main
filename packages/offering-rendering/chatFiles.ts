/**
 * #4969 — the one chat document list and the facts a file card shows.
 *
 * CHAT_DOCUMENT_MIME_TYPES is the only list of documents a chat takes (PDF,
 * Word, Excel, PowerPoint, plain text, CSV; no zip, nothing that runs). Both
 * apps' pickers, the message-attachments bucket and the Guest chat send RPC
 * use it; issue_4969_is_chat_document_mime in
 * supabase/migrations/20290310054969_issue_4969_chat_files.sql is its server
 * copy and a regression test keeps them equal.
 *
 * Pure (no React Native) so Deno tests and both apps import it. The card-only
 * facts (family tile, size and meta lines) live in chatFiles/cardFacts.ts, which
 * only the lazily loaded file card imports, so Host web's startup stays small.
 */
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

/** File extensions the document picker may hand back, by type. */
export const CHAT_DOCUMENT_EXTENSIONS: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/plain": "txt",
  "text/csv": "csv",
};

const EXTENSION_TO_MIME: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CHAT_DOCUMENT_EXTENSIONS).map(([mime, ext]) => [ext, mime]),
);

function extensionOf(name: string | null | undefined): string | null {
  if (!name) return null;
  const clean = name.split("?")[0].split("#")[0];
  const last = clean.split("/").pop() ?? "";
  const dot = last.lastIndexOf(".");
  return dot < 0 || dot === last.length - 1 ? null : last.slice(dot + 1).toLowerCase();
}

/**
 * The document type of a picked or stored file: its reported type when that
 * is on the list, else its name's extension; null when it is not a document
 * a chat takes.
 */
export function chatDocumentMime(mimeType: string | null | undefined, fileName?: string | null): string | null {
  const reported = (mimeType ?? "").split(";")[0].trim().toLowerCase();
  if (CHAT_DOCUMENT_MIME_TYPES.includes(reported)) return reported;
  // Some pickers report octet-stream or nothing for Office files.
  if (reported && reported !== "application/octet-stream" && reported !== "binary/octet-stream") return null;
  const ext = extensionOf(fileName);
  return ext ? EXTENSION_TO_MIME[ext] ?? null : null;
}

export function isChatDocumentMime(mimeType: string | null | undefined): boolean {
  return CHAT_DOCUMENT_MIME_TYPES.includes((mimeType ?? "").split(";")[0].trim().toLowerCase());
}

/** What a file card shows (design D states). */
export type ChatFileCardState =
  | { kind: "uploading"; progress: number }
  | { kind: "checking" }
  | { kind: "ready" }
  | { kind: "refused" }
  | { kind: "failed" }
  | { kind: "offline" };

/**
 * The card's state from the message: a send still uploading, the server's
 * check (pending / refused; NULL and ok are ready), a failed send, offline.
 */
export function chatFileCardState(input: {
  uploading?: boolean;
  progress?: number | null;
  failed?: boolean;
  checkStatus?: string | null;
  online?: boolean;
}): ChatFileCardState {
  if (input.failed) return { kind: "failed" };
  if (input.uploading) {
    const p = typeof input.progress === "number" && Number.isFinite(input.progress) ? input.progress : 0;
    return { kind: "uploading", progress: Math.min(1, Math.max(0, p)) };
  }
  if (input.checkStatus === "refused") return { kind: "refused" };
  if (input.checkStatus === "pending") return { kind: "checking" };
  if (input.online === false) return { kind: "offline" };
  return { kind: "ready" };
}
