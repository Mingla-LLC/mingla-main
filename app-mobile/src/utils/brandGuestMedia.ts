/**
 * #4931 D7 / G2 — Explorer's brand Guest chat media and brand reactions (pure).
 *
 * Guests send photos, videos and GIFs in a brand Guest chat (reversing #4459
 * D3); view once never applies there, and a removed guest sends nothing. The
 * server (issue_4459_send_brand_guest_message) re-checks every file. The brand
 * reacts as itself: its reactions name no person and show under
 * BRAND_REACTION_USER_ID.
 */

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

/** Files stay off in a brand Guest chat (the send would refuse them). */
export function brandGuestFilesAllowed(allowFiles: boolean, brandGuest: object | null | undefined): boolean {
  return allowFiles && !brandGuest;
}

/** A photo, video or GIF already stored at `<conversationId>/<uuid>.<ext>` in message-attachments. */
export interface BrandGuestMediaArgs {
  type: 'image' | 'video';
  path: string;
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
  thumbPath?: string | null;
  fileSize?: string | number | null;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  mediaDurationMs?: number | null;
  viewOnce?: boolean | null;
}): BrandGuestMediaArgs | null {
  if (message.type !== 'image' && message.type !== 'video') return null;
  if (message.viewOnce === true || !message.fileUrl || /^https?:\/\//i.test(message.fileUrl)) return null;
  const size = typeof message.fileSize === 'string' ? Number(message.fileSize) : message.fileSize;
  return {
    type: message.type,
    path: message.fileUrl,
    thumbPath: message.thumbPath ?? null,
    mime: null,
    fileSize: typeof size === 'number' && Number.isFinite(size) ? size : null,
    width: message.mediaWidth ?? null,
    height: message.mediaHeight ?? null,
    durationMs: message.mediaDurationMs ?? null,
  };
}

const whole = (value: number | null | undefined, max: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? Math.round(value) : null;

/** The send RPC's media arguments (none for text), clamped as mediaFactsForInsert clamps. */
export function brandGuestMediaRpcArgs(media: BrandGuestMediaArgs | null): Record<string, string | number | null> {
  if (!media) return {};
  const width = whole(media.width, 20_000);
  const height = whole(media.height, 20_000);
  const sized = Boolean(width && height);
  return {
    p_message_type: media.type,
    p_file_path: media.path,
    p_thumb_path: media.thumbPath ?? null,
    p_mime: media.mime ?? null,
    p_file_size: whole(media.fileSize, Number.MAX_SAFE_INTEGER),
    p_width: sized ? width : null,
    p_height: sized ? height : null,
    p_duration_ms: media.type === 'video' ? whole(media.durationMs, 3_600_000) : null,
  };
}
