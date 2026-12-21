// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4969 (items 1 + 10a) — a GIF never gets a JPEG thumbnail. Explorer
// shows `thumbPath` before `fileUrl`, so a JPEG of a GIF's first frame froze
// every library GIF for everyone once the server row landed.
//
// FAILS-ON-REVERT: remove the image/gif branch from shouldMakeThumbnail and
// the first assertion fails.
// Enforces I-4969-GIF-BY-REFERENCE (declared in supabase/migrations/__tests__/issue_4969_gif_and_chat_files.implementor.pg17.test.sql): a GIF in a chat always moves: a picked GIF is never given a JPEG thumbnail, and a GIPHY GIF is a reference, never a stored file

import { CHAT_ATTACHMENT_MIME_TYPES, isAllowedAttachmentMime, shouldMakeThumbnail } from "../chatMedia.ts";

function eq(actual: unknown, expected: unknown, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test("a GIF is never thumbnailed; a JPEG or a video still is", () => {
  eq(shouldMakeThumbnail("image", false, "image/gif"), false, "gif");
  eq(shouldMakeThumbnail("image", false, "IMAGE/GIF"), false, "gif, any case");
  eq(shouldMakeThumbnail("image", false, "image/jpeg"), true, "jpeg");
  eq(shouldMakeThumbnail("video", false, "video/mp4"), true, "video");
  eq(shouldMakeThumbnail("image", true, "image/jpeg"), false, "view once");
  // D10: a PDF gets its first-page preview; other documents and view once get none.
  eq(shouldMakeThumbnail("file", false, "application/pdf"), true, "pdf preview");
  eq(shouldMakeThumbnail("file", false, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), false, "docx");
  eq(shouldMakeThumbnail("file", true, "application/pdf"), false, "pdf, view once");
});

Deno.test("zip and audio are no longer chat attachments; documents are", () => {
  eq(isAllowedAttachmentMime("application/zip"), false, "zip");
  eq(isAllowedAttachmentMime("audio/mpeg"), false, "audio");
  eq(isAllowedAttachmentMime("application/pdf"), true, "pdf");
  eq(CHAT_ATTACHMENT_MIME_TYPES.includes("text/csv"), true, "csv");
});
