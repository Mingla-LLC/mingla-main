/**
 * #4931 D7 / G2 — Explorer's brand Guest chat media and brand reactions (pure).
 *
 * Guests send photos, videos and GIFs in a brand Guest chat (reversing #4459
 * D3); view once never applies there, and a removed guest sends nothing. The
 * server (issue_4459_send_brand_guest_message) re-checks every file. #4969 D7:
 * documents too (checked by chat-file-verify before others see them), and a
 * GIF goes as a GIPHY reference (no stored file). The brand
 * reacts as itself: its reactions name no person and show under
 * BRAND_REACTION_USER_ID.
 */

import type { GifRef } from '../../../packages/offering-rendering/gif/gifRef.ts';

/** A brand's reaction carries no person; it shows under this id (never a user's). */
export const BRAND_REACTION_USER_ID = 'brand';

/** Composer media in a brand Guest chat: on, except for a removed guest. */
export function brandGuestAttachmentsAllowed(
  allowAttachments: boolean,
  brandGuest: { removed?: boolean } | null | undefined,
): boolean {
  return allowAttachments && !(brandGuest?.removed === true);
}

/** View once stays off in a brand Guest chat. */
export function brandGuestViewOnceAllowed(allowViewOnce: boolean, brandGuest: object | null | undefined): boolean {
  return allowViewOnce && !brandGuest;
}

/**
 * #4969 D7: files are back in brand Guest chats (the send takes the document
 * list since 20290310014969). Program chats still pass allowFiles=false (D5).
 */
export function brandGuestFilesAllowed(allowFiles: boolean, _brandGuest: object | null | undefined): boolean {
  return allowFiles;
}

/**
 * A photo, video or document already stored at `<conversationId>/<uuid>.<ext>`
 * in message-attachments, or (#4969) a GIF by GIPHY reference (no path).
 */
export interface BrandGuestMediaArgs {
  type: 'image' | 'video' | 'file' | 'gif';
  path: string | null;
  /** #4969: a document's own name. */
  fileName?: string | null;
  /** #4969: a GIF's GIPHY reference. */
  gif?: GifRef | null;
  thumbPath?: string | null;
  mime?: string | null;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
}

/**
 * The media arguments for a composed Guest chat message, or null when it
 * carries none a Guest chat takes (text, a file, a view-once photo, a legacy
 * public URL, or a photo not yet uploaded).
 */
export function brandGuestMediaFor(message: {
  type?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  thumbPath?: string | null;
  fileSize?: string | number | null;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  mediaDurationMs?: number | null;
  viewOnce?: boolean | null;
  gif?: GifRef | null;
}): BrandGuestMediaArgs | null {
  if (message.type === 'gif') {
    return message.gif ? { type: 'gif', path: null, gif: message.gif } : null;
  }
  if (message.type !== 'image' && message.type !== 'video' && message.type !== 'file') return null;
  if (message.viewOnce === true || !message.fileUrl || /^https?:\/\//i.test(message.fileUrl)) return null;
  const size = typeof message.fileSize === 'string' ? Number(message.fileSize) : message.fileSize;
  const isFile = message.type === 'file';
  return {
    type: message.type,
    path: message.fileUrl,
    thumbPath: message.thumbPath ?? null,
    mime: null,
    fileSize: typeof size === 'number' && Number.isFinite(size) ? size : null,
    width: isFile ? null : message.mediaWidth ?? null,
    height: isFile ? null : message.mediaHeight ?? null,
    durationMs: isFile ? null : message.mediaDurationMs ?? null,
    ...(isFile ? { fileName: message.fileName ?? null } : {}),
  };
}

const whole = (value: number | null | undefined, max: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? Math.round(value) : null;

/** The send RPC's media arguments (none for text), clamped as mediaFactsForInsert clamps. */
export function brandGuestMediaRpcArgs(media: BrandGuestMediaArgs | null): Record<string, unknown> {
  if (!media) return {};
  // #4969: a GIF names no file, only its reference (I-4969-GIF-BY-REFERENCE).
  if (media.type === 'gif') return { p_message_type: 'gif', p_gif: media.gif ?? null };
  const width = whole(media.width, 20_000);
  const height = whole(media.height, 20_000);
  const sized = media.type !== 'file' && Boolean(width && height);
  return {
    p_message_type: media.type,
    p_file_path: media.path,
    p_thumb_path: media.thumbPath ?? null,
    p_mime: media.mime ?? null,
    p_file_size: whole(media.fileSize, Number.MAX_SAFE_INTEGER),
    p_width: sized ? width : null,
    p_height: sized ? height : null,
    p_duration_ms: media.type === 'video' ? whole(media.durationMs, 3_600_000) : null,
    ...(media.type === 'file' ? { p_file_name: media.fileName ?? null } : {}),
  };
}
