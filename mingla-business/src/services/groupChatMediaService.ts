/**
 * #4931 D7 — photos, videos and GIFs in a brand Guest chat, sent by the team.
 *
 * Mirrors Explorer's chatMediaUploadService for the parts the Host needs: a
 * quota pre-check (issue_4114_chat_media_quota), an upload to the private
 * `message-attachments` bucket at `<conversationId>/<uuid>.<ext>` (the only
 * shape the send RPC accepts; never `once/`), then the send through
 * issue_4459_send_brand_guest_message with the media arguments. The server
 * re-checks the object (owner, type, size, unused) and, for a team post,
 * clears the object's owner so no guest learns who uploaded it
 * (I-4931-BRAND-MEDIA-OWNERLESS). Photos are shrunk before they reach here
 * (brandGroupImageShrink); no Supabase Image Transformations (spend cap #1643).
 *
 * #4969: documents too (CHAT_DOCUMENT_MIME_TYPES, D7 team and guests): sent
 * as 'file' with their name, then checked by chat-file-verify before anyone
 * else sees them (I-4969-CHAT-FILE-CHECKED). GIFs are no longer downloaded and
 * re-uploaded: sendGuestChatGif sends the GIPHY reference only
 * (I-4969-GIF-BY-REFERENCE; no storage, no daily allowance).
 */
import { CHAT_DOCUMENT_EXTENSIONS, chatDocumentMime } from "@mingla/offering-rendering/chatFiles";
import type { GifRef } from "@mingla/offering-rendering/gif/gifRef";
import { PDF_PREVIEW_MAX_BYTES, renderPdfFirstPage } from "@mingla/offering-rendering/chatFiles/pdfPreview";
import { Platform } from "react-native";

import { newUuid } from "../lib/secureId";
import { supabase } from "./supabase";
import type { BrandGroupPickedFile } from "./brandGroupFilesService";

export const GUEST_CHAT_MEDIA_BUCKET = "message-attachments";
/** The bucket's own limit (#4114): 25 MB. */
export const GUEST_CHAT_MEDIA_MAX_BYTES = 26_214_400;

const MIME_EXTENSION: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
};

export type GuestChatMediaKind = "image" | "video" | "file";

export type GuestChatMediaErrorCode =
  | "unsupported_type"
  | "too_large"
  | "daily_limit"
  | "upload_failed"
  | "send_failed";

export class GuestChatMediaError extends Error {
  constructor(readonly code: GuestChatMediaErrorCode, message: string) {
    super(message);
    this.name = "GuestChatMediaError";
  }
}

/** Plain words for a refused or failed guest-chat media send. */
export function guestChatMediaErrorCopy(code: GuestChatMediaErrorCode): string {
  switch (code) {
    case "unsupported_type":
      return "Guest chat takes photos, videos, GIFs and PDF, Word, Excel, PowerPoint, text or CSV files.";
    case "too_large":
      return "That file is over 25 MB. Pick a smaller one.";
    case "daily_limit":
      return "You've reached today's limit for photos and videos.";
    case "upload_failed":
      return "Couldn't upload that. Check your connection and try again.";
    case "send_failed":
      return "Couldn't send that. Try again.";
    default: {
      const never: never = code;
      return never;
    }
  }
}

/** A picked file's kind in Guest chat, or null when Guest chat does not take it. */
export function guestChatMediaKind(mimeType: string | null | undefined, fileName?: string | null): GuestChatMediaKind | null {
  const mime = (mimeType ?? "").toLowerCase();
  if (MIME_EXTENSION[mime] !== undefined) return mime.startsWith("video/") ? "video" : "image";
  return chatDocumentMime(mimeType, fileName) !== null ? "file" : null;
}

/** The upload type of a picked file: its own for photos and videos, the document list's for files. */
export function guestChatUploadMime(mimeType: string | null | undefined, fileName?: string | null): string | null {
  const mime = (mimeType ?? "").toLowerCase();
  if (MIME_EXTENSION[mime] !== undefined) return mime;
  return chatDocumentMime(mimeType, fileName);
}

/** `<conversationId>/<uuid>.<ext>`: the one path shape the send RPC accepts. */
export function guestChatMediaPath(conversationId: string, objectId: string, mimeType: string): string {
  const ext = MIME_EXTENSION[mimeType.toLowerCase()] ?? CHAT_DOCUMENT_EXTENSIONS[mimeType.toLowerCase()];
  if (ext === undefined) throw new GuestChatMediaError("unsupported_type", guestChatMediaErrorCopy("unsupported_type"));
  return `${conversationId}/${objectId.toLowerCase()}.${ext}`;
}

/** The caller's photo and video allowance for today (issue_4114_chat_media_quota). */
export async function readGuestChatMediaQuota(): Promise<{ usedBytes: number; limitBytes: number }> {
  const { data, error } = await supabase.rpc("issue_4114_chat_media_quota");
  if (error) throw new GuestChatMediaError("upload_failed", guestChatMediaErrorCopy("upload_failed"));
  const row = (Array.isArray(data) ? data[0] : data) as { used_bytes?: number; limit_bytes?: number } | null;
  return { usedBytes: Number(row?.used_bytes ?? 0), limitBytes: Number(row?.limit_bytes ?? GUEST_CHAT_MEDIA_MAX_BYTES * 8) };
}

async function readBody(file: BrandGroupPickedFile): Promise<Blob | ArrayBuffer> {
  if (file.webFile) return file.webFile;
  const response = await fetch(file.uri);
  if (!response.ok) throw new GuestChatMediaError("upload_failed", guestChatMediaErrorCopy("upload_failed"));
  return response.arrayBuffer();
}

export interface SendGuestChatMediaArgs {
  conversationId: string;
  file: BrandGroupPickedFile;
  caption?: string;
  replyToId?: string | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
}

/** Uploads one photo, video or document and sends it to the Guest chat. Returns the new message id. */
export async function sendGuestChatMedia(args: SendGuestChatMediaArgs): Promise<string> {
  const mime = guestChatUploadMime(args.file.mimeType, args.file.name);
  const kind = guestChatMediaKind(args.file.mimeType, args.file.name);
  if (kind === null || mime === null) throw new GuestChatMediaError("unsupported_type", guestChatMediaErrorCopy("unsupported_type"));
  if (args.file.size !== null && args.file.size > GUEST_CHAT_MEDIA_MAX_BYTES) {
    throw new GuestChatMediaError("too_large", guestChatMediaErrorCopy("too_large"));
  }
  const quota = await readGuestChatMediaQuota();
  if (quota.usedBytes + (args.file.size ?? 0) > quota.limitBytes) {
    throw new GuestChatMediaError("daily_limit", guestChatMediaErrorCopy("daily_limit"));
  }
  const objectId = newUuid();
  const path = guestChatMediaPath(args.conversationId, objectId, mime);
  const body = await readBody(args.file);
  const { error: uploadError } = await supabase.storage
    .from(GUEST_CHAT_MEDIA_BUCKET)
    .upload(path, body, { contentType: mime, upsert: false });
  if (uploadError) {
    const daily = /chat_media_daily_limit/.test(uploadError.message ?? "");
    throw new GuestChatMediaError(daily ? "daily_limit" : "upload_failed", guestChatMediaErrorCopy(daily ? "daily_limit" : "upload_failed"));
  }
  // #4969 (D10): a PDF's first page as its preview (the thumbnail sibling path).
  const thumbPath = mime === "application/pdf"
    ? await uploadPdfPreview(args.conversationId, objectId, args.file, body)
    : null;
  const { data, error } = await supabase.rpc("issue_4459_send_brand_guest_message", {
    p_conversation_id: args.conversationId,
    p_content: (args.caption ?? "").trim(),
    p_reply_to_id: args.replyToId ?? null,
    p_message_type: kind,
    p_file_path: path,
    p_thumb_path: thumbPath,
    p_mime: mime,
    p_file_size: args.file.size,
    p_width: kind === "file" ? null : args.width ?? null,
    p_height: kind === "file" ? null : args.height ?? null,
    p_duration_ms: kind === "video" ? args.durationMs ?? null : null,
    ...(kind === "file" ? { p_file_name: args.file.name } : {}),
  });
  if (error) {
    const daily = /chat_media_daily_limit/.test(error.message ?? "");
    throw new GuestChatMediaError(daily ? "daily_limit" : "send_failed", guestChatMediaErrorCopy(daily ? "daily_limit" : "send_failed"));
  }
  const messageId = (data as { id?: string } | null)?.id ?? null;
  if (messageId === null) throw new GuestChatMediaError("send_failed", guestChatMediaErrorCopy("send_failed"));
  // #4969: a document is checked before anyone else sees it. A failed call
  // stays pending; the server's 2-minute retry checks it anyway.
  if (kind === "file") await requestGuestChatFileCheck(messageId);
  return messageId;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * #4969 (D10): renders page 1 of a PDF (the chat's PdfPreviewHost) and uploads
 * it as `<conversation>/<id>_thumb.jpg`. Null when there is no preview (over
 * 8 MB, no host, a failed or slow render, a refused upload): the card shows
 * its type icon instead, never a fake.
 */
async function uploadPdfPreview(
  conversationId: string,
  objectId: string,
  file: BrandGroupPickedFile,
  body: Blob | ArrayBuffer,
): Promise<string | null> {
  try {
    if (file.size !== null && file.size > PDF_PREVIEW_MAX_BYTES) return null;
    let pdfBase64: string;
    if (Platform.OS === "web" || body instanceof ArrayBuffer) {
      const buffer = body instanceof ArrayBuffer ? body : await body.arrayBuffer();
      pdfBase64 = bytesToBase64(new Uint8Array(buffer));
    } else {
      const FileSystem = await import("expo-file-system/legacy");
      pdfBase64 = await FileSystem.readAsStringAsync(file.uri, { encoding: FileSystem.EncodingType.Base64 });
    }
    const preview = await renderPdfFirstPage(pdfBase64);
    if (preview === null) return null;
    const thumbPath = `${conversationId}/${objectId.toLowerCase()}_thumb.jpg`;
    const { error } = await supabase.storage
      .from(GUEST_CHAT_MEDIA_BUCKET)
      .upload(thumbPath, base64ToBytes(preview.jpegBase64).buffer as ArrayBuffer, { contentType: "image/jpeg", upsert: false });
    if (error) {
      console.warn("[groupChatMediaService] PDF preview upload refused; sending without one", error);
      return null;
    }
    return thumbPath;
  } catch (error) {
    console.warn("[groupChatMediaService] PDF preview failed; sending without one", error);
    return null;
  }
}

export type GuestChatFileCheckStatus = "pending" | "ok" | "refused";

/** #4969: ask chat-file-verify to check a just-sent document. */
export async function requestGuestChatFileCheck(messageId: string): Promise<GuestChatFileCheckStatus> {
  const { data, error } = await supabase.functions.invoke<{ status?: string }>("chat-file-verify", {
    body: { messageId },
  });
  if (error) {
    console.warn("[groupChatMediaService] chat-file-verify failed; the server retry will check it", error);
    return "pending";
  }
  return data?.status === "ok" || data?.status === "refused" ? data.status : "pending";
}

/**
 * #4969: a GIF from the shared GIPHY picker, sent by reference
 * (I-4969-GIF-BY-REFERENCE): nothing is downloaded or uploaded.
 */
export async function sendGuestChatGif(args: { conversationId: string; gif: GifRef; replyToId?: string | null }): Promise<string> {
  const { data, error } = await supabase.rpc("issue_4459_send_brand_guest_message", {
    p_conversation_id: args.conversationId,
    p_content: "GIF",
    p_reply_to_id: args.replyToId ?? null,
    p_message_type: "gif",
    p_gif: args.gif,
  });
  if (error) throw new GuestChatMediaError("send_failed", guestChatMediaErrorCopy("send_failed"));
  const messageId = (data as { id?: string } | null)?.id ?? null;
  if (messageId === null) throw new GuestChatMediaError("send_failed", guestChatMediaErrorCopy("send_failed"));
  return messageId;
}
