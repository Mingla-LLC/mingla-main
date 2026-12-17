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
 */
import { Platform } from "react-native";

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

export type GuestChatMediaKind = "image" | "video";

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
      return "Only photos, videos and GIFs can go in Guest chat.";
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
export function guestChatMediaKind(mimeType: string | null | undefined): GuestChatMediaKind | null {
  const mime = (mimeType ?? "").toLowerCase();
  if (MIME_EXTENSION[mime] === undefined) return null;
  return mime.startsWith("video/") ? "video" : "image";
}

/** `<conversationId>/<uuid>.<ext>`: the one path shape the send RPC accepts. */
export function guestChatMediaPath(conversationId: string, objectId: string, mimeType: string): string {
  const ext = MIME_EXTENSION[mimeType.toLowerCase()];
  if (ext === undefined) throw new GuestChatMediaError("unsupported_type", guestChatMediaErrorCopy("unsupported_type"));
  return `${conversationId}/${objectId.toLowerCase()}.${ext}`;
}

const newObjectId = (): string => {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  // RFC 4122 v4 from Math.random when the runtime has no crypto.randomUUID.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
};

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

/** Uploads one photo, video or GIF and sends it to the Guest chat. Returns the new message id. */
export async function sendGuestChatMedia(args: SendGuestChatMediaArgs): Promise<string> {
  const mime = (args.file.mimeType ?? "").toLowerCase();
  const kind = guestChatMediaKind(mime);
  if (kind === null) throw new GuestChatMediaError("unsupported_type", guestChatMediaErrorCopy("unsupported_type"));
  if (args.file.size !== null && args.file.size > GUEST_CHAT_MEDIA_MAX_BYTES) {
    throw new GuestChatMediaError("too_large", guestChatMediaErrorCopy("too_large"));
  }
  const quota = await readGuestChatMediaQuota();
  if (quota.usedBytes + (args.file.size ?? 0) > quota.limitBytes) {
    throw new GuestChatMediaError("daily_limit", guestChatMediaErrorCopy("daily_limit"));
  }
  const path = guestChatMediaPath(args.conversationId, newObjectId(), mime);
  const body = await readBody(args.file);
  const { error: uploadError } = await supabase.storage
    .from(GUEST_CHAT_MEDIA_BUCKET)
    .upload(path, body, { contentType: mime, upsert: false });
  if (uploadError) {
    const daily = /chat_media_daily_limit/.test(uploadError.message ?? "");
    throw new GuestChatMediaError(daily ? "daily_limit" : "upload_failed", guestChatMediaErrorCopy(daily ? "daily_limit" : "upload_failed"));
  }
  const { data, error } = await supabase.rpc("issue_4459_send_brand_guest_message", {
    p_conversation_id: args.conversationId,
    p_content: (args.caption ?? "").trim(),
    p_reply_to_id: args.replyToId ?? null,
    p_message_type: kind,
    p_file_path: path,
    p_mime: mime,
    p_file_size: args.file.size,
    p_width: args.width ?? null,
    p_height: args.height ?? null,
    p_duration_ms: kind === "video" ? args.durationMs ?? null : null,
  });
  if (error) {
    const daily = /chat_media_daily_limit/.test(error.message ?? "");
    throw new GuestChatMediaError(daily ? "daily_limit" : "send_failed", guestChatMediaErrorCopy(daily ? "daily_limit" : "send_failed"));
  }
  const messageId = (data as { id?: string } | null)?.id ?? null;
  if (messageId === null) throw new GuestChatMediaError("send_failed", guestChatMediaErrorCopy("send_failed"));
  return messageId;
}

/** A GIF from GIPHY (the Host's existing event-cover search) as a picked file. */
export async function giphyGifAsPickedFile(mediaUrl: string, id: string): Promise<BrandGroupPickedFile> {
  const name = `giphy-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.gif`;
  if (Platform.OS !== "web") {
    // React Native cannot build a Blob from an ArrayBuffer (#4931 Android
    // device test), so the GIF is downloaded once to the app cache and sent
    // like a picked photo: a local file URI that readBody reads.
    const FileSystem = await import("expo-file-system/legacy");
    const downloaded = await FileSystem.downloadAsync(mediaUrl, `${FileSystem.cacheDirectory ?? ""}${name}`);
    if (downloaded.status < 200 || downloaded.status >= 300) {
      throw new GuestChatMediaError("upload_failed", guestChatMediaErrorCopy("upload_failed"));
    }
    const info = await FileSystem.getInfoAsync(downloaded.uri);
    return { uri: downloaded.uri, name, mimeType: "image/gif", size: info.exists ? info.size : null };
  }
  const response = await fetch(mediaUrl);
  if (!response.ok) throw new GuestChatMediaError("upload_failed", guestChatMediaErrorCopy("upload_failed"));
  const buffer = await response.arrayBuffer();
  return {
    uri: mediaUrl,
    name,
    mimeType: "image/gif",
    size: buffer.byteLength,
    webFile: new File([buffer], name, { type: "image/gif" }),
  };
}
