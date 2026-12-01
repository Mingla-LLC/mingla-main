/**
 * #4656 — shared rules for getting a picked photo ready for a Blast (email
 * photo or SMS picture message). An inbox shows a photo at most 544 px wide and
 * a phone shows an MMS photo at screen width, so a 1600 px long edge stays sharp
 * on a 3x screen and keeps the file far under the 5 MB upload limit.
 */
export const MARKETING_IMAGE_LONG_EDGE = 1600;
export const MARKETING_IMAGE_JPEG_QUALITY = 0.82;

export type MarketingImageAsset = {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
};

/** A GIF keeps its animation and a PNG its transparency; everything else becomes a JPEG. */
export function keepsOriginalMarketingImage(asset: MarketingImageAsset): boolean {
  const mime = (asset.mimeType ?? "").toLowerCase();
  if (mime === "image/gif" || mime === "image/png") return true;
  if (mime.length > 0) return false;
  const name = (asset.fileName ?? asset.uri).toLowerCase();
  return /\.(gif|png)$/.test(name);
}

/** Scale (width, height) so the long edge is at most `edge`; never upscales. */
export const fitLongEdge = (
  width: number,
  height: number,
  edge: number,
): { width: number; height: number } => {
  const long = Math.max(width, height);
  if (long <= edge || long <= 0) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  const scale = edge / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};
