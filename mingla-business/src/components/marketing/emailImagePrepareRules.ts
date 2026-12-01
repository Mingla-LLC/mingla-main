/**
 * #4656 — shared rules for getting a picked photo ready for an email Blast.
 * An inbox shows the photo at most 544 px wide, so a 1600 px long edge stays
 * sharp on a 3x screen and keeps the file far under the 5 MB upload limit.
 */
export const EMAIL_IMAGE_LONG_EDGE = 1600;
export const EMAIL_IMAGE_JPEG_QUALITY = 0.82;

export type EmailImageAsset = {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
};

/** A GIF keeps its animation and a PNG its transparency; everything else becomes a JPEG. */
export function keepsOriginalEmailImage(asset: EmailImageAsset): boolean {
  const mime = (asset.mimeType ?? "").toLowerCase();
  if (mime === "image/gif" || mime === "image/png") return true;
  if (mime.length > 0) return false;
  const name = (asset.fileName ?? asset.uri).toLowerCase();
  return /\.(gif|png)$/.test(name);
}
