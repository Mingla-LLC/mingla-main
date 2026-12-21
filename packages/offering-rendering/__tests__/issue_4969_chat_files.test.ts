// Enforces I-4969-CHAT-FILE-CHECKED (declared in supabase/migrations/__tests__/issue_4969_gif_and_chat_files.implementor.pg17.test.sql): one chat document list (PDF, Word, Excel, PowerPoint, text, CSV; no zip) in packages/offering-rendering/chatFiles.ts equals the server's issue_4969_is_chat_document_mime, the message-attachments bucket's documents and chat-file-verify's list
/**
 * Issue #4969 (item 10b) — the chat document list and the file card's words.
 *
 *   deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4969_chat_files.test.ts
 *
 * FAILS-ON-REVERT: add application/zip to CHAT_DOCUMENT_MIME_TYPES (or drop a
 * type from the migration) -> the parity tests go red.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { CHAT_DOCUMENT_MIME_TYPES, chatDocumentMime, chatFileCardState } from "../chatFiles.ts";
import { chatFileFamily, chatFileMetaLine, formatChatFileSize } from "../chatFiles/cardFacts.ts";
import { CHAT_DOCUMENT_MIME_TYPES as VERIFY_LIST } from "../../../supabase/functions/chat-file-verify/verify.ts";

const sorted = (list: readonly string[]) => [...list].sort();
const M2 = new URL("../../../supabase/migrations/20290310054969_issue_4969_chat_files.sql", import.meta.url);

Deno.test("the app list equals the server's document function", async () => {
  const sql = await Deno.readTextFile(M2);
  const fn = sql.slice(sql.indexOf("FUNCTION public.issue_4969_is_chat_document_mime"), sql.indexOf("]::text[]);"));
  const fromSql = [...fn.matchAll(/'([a-z0-9.+-]+\/[a-z0-9.+-]+)'/g)].map((m) => m[1]);
  assertEquals(sorted(fromSql), sorted(CHAT_DOCUMENT_MIME_TYPES));
  assert(!CHAT_DOCUMENT_MIME_TYPES.includes("application/zip"));
});

Deno.test("the bucket takes photos, videos and exactly the document list", async () => {
  const sql = await Deno.readTextFile(M2);
  const start = sql.indexOf("SET allowed_mime_types =");
  const block = sql.slice(start, sql.indexOf("]::text[]", start));
  assert(start > 0 && block.length > 0, "the bucket update is in M2");
  const fromSql = [...block.matchAll(/'([a-z0-9.+-]+\/[a-z0-9.+-]+)'/g)].map((m) => m[1]);
  const docs = fromSql.filter((m) => !m.startsWith("image/") && !m.startsWith("video/"));
  assertEquals(sorted(docs), sorted(CHAT_DOCUMENT_MIME_TYPES));
  assert(!fromSql.some((m) => m.startsWith("audio/") || m === "application/zip"));
});

Deno.test("the edge function checks the same list", () => {
  assertEquals(sorted(VERIFY_LIST), sorted(CHAT_DOCUMENT_MIME_TYPES));
});

Deno.test("a picked file's type: reported first, else the name; anything else is refused", () => {
  assertEquals(chatDocumentMime("application/pdf", "x.bin"), "application/pdf");
  assertEquals(chatDocumentMime("application/octet-stream", "Budget.XLSX"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assertEquals(chatDocumentMime(null, "notes.txt"), "text/plain");
  assertEquals(chatDocumentMime("application/zip", "a.zip"), null);
  assertEquals(chatDocumentMime("application/x-msdownload", "setup.pdf"), null);
  assertEquals(chatDocumentMime(null, "setup.exe"), null);
});

Deno.test("families, sizes and the card's words per state", () => {
  assertEquals(chatFileFamily("application/msword"), "word");
  assertEquals(chatFileFamily(null, "deck.pptx"), "powerpoint");
  assertEquals(chatFileFamily("text/csv"), "text");
  assertEquals(formatChatFileSize(2_516_582), "2.4 MB");
  assertEquals(formatChatFileSize(839_680), "820 KB");
  assertEquals(chatFileMetaLine(chatFileCardState({ checkStatus: "pending" }), 10), "Checking file…");
  assertEquals(chatFileMetaLine(chatFileCardState({ checkStatus: "refused" }), 10), "This file couldn't be sent");
  assertEquals(chatFileMetaLine(chatFileCardState({ uploading: true, progress: 0.62 }), 2_516_582), "Uploading 62% · 1.5 MB of 2.4 MB");
  assertEquals(chatFileMetaLine(chatFileCardState({ failed: true, checkStatus: "ok" }), 1), "Not sent");
  assertEquals(chatFileCardState({ checkStatus: "ok", online: false }).kind, "offline");
  assertEquals(chatFileCardState({ checkStatus: null }).kind, "ready");
});
