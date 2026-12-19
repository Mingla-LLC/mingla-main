/**
 * #4943 — Host photos that can be served as place photos carry their own thumbnail.
 *
 * Every image a Host uploads to the `brand_covers` bucket for a venue (gallery photo or
 * hero/cover) gets a `<stem>_thumb.jpg` beside it, made on the device in the same upload
 * flow. The server thumbnail job (`backfill-place-photo-thumbs`) finds it present and never
 * has to decode the original, whose size the edge CPU limit cannot be trusted with
 * (a 1–4 MB phone photo killed it with HTTP 546, in a loop).
 *
 * The shape matches the server's `encodeThumb` exactly: 384 × 384 (squashed, not cropped),
 * JPEG quality 0.8, and the same path rule as `buildThumbPathFromObjectPath`.
 */

export const BRAND_COVER_THUMB_SIZE = 384;
export const BRAND_COVER_THUMB_JPEG_QUALITY = 0.8;

/** `a/b/photo.png` → `a/b/photo_thumb.jpg` (same rule as the server). Null when unusable. */
export function brandCoverThumbPath(objectPath: string): string | null {
  const cleaned = objectPath.split("?")[0];
  const lastSlash = cleaned.lastIndexOf("/");
  if (lastSlash < 0) return null;
  const dirPart = cleaned.slice(0, lastSlash + 1);
  const basename = cleaned.slice(lastSlash + 1);
  if (!basename) return null;
  const dotIdx = basename.lastIndexOf(".");
  const stem = dotIdx > 0 ? basename.slice(0, dotIdx) : basename;
  return `${dirPart}${stem}_thumb.jpg`;
}

export class BrandCoverThumbError extends Error {
  constructor(message = "We couldn't prepare that photo. Try a different one.") {
    super(message);
    this.name = "BrandCoverThumbError";
  }
}
