/**
 * menuItemPhotoService — #4685 dish photos for the Host menu editor.
 *
 * Reuses the venue gallery road end to end: the same platform-split picker
 * (`pickGalleryPhotos`), the same `brand_covers` bucket and brand-scoped write
 * policy (`uploadGalleryPhoto(..., "menu")` → `{brandId}/menu/{token}.{ext}`),
 * and the same best-effort orphan cleanup (`removeGalleryStorageObjects`).
 *
 * WEB ONLY, the photo is centre-cropped to a square and shrunk to at most
 * 800×800 JPEG in the browser before upload (a 1200px stock photo drops from
 * ~300 KB to ~80 KB), so a 26-dish menu stays light on a phone connection.
 * Nothing here ever calls Supabase Image Transformations (`/render/image/`,
 * spend-cap hold #1643). If the browser cannot decode the file (HEIC in most
 * browsers), the original is uploaded unchanged under the gallery's 8 MB rule.
 */

import {
  pickGalleryPhotos,
  removeGalleryStorageObjects,
  uploadGalleryPhoto,
  type GalleryPickAsset,
} from "./venueGalleryService";

/** Longest side of a web-shrunk dish photo. */
export const MENU_PHOTO_MAX_SIDE = 800;
const MENU_PHOTO_JPEG_QUALITY = 0.82;

/** Open the device library for ONE photo; null when cancelled. */
export async function pickMenuItemPhoto(): Promise<GalleryPickAsset | null> {
  const picked = await pickGalleryPhotos(1);
  return picked[0] ?? null;
}

/** Square side + crop origin for a centre crop capped at `maxSide`. */
export function menuPhotoSquareCrop(
  width: number,
  height: number,
  maxSide: number = MENU_PHOTO_MAX_SIDE,
): { sx: number; sy: number; side: number; out: number } {
  const side = Math.max(1, Math.min(width, height));
  return {
    sx: Math.floor((width - side) / 2),
    sy: Math.floor((height - side) / 2),
    side,
    out: Math.min(maxSide, side),
  };
}

/**
 * Browser-side square crop + shrink. Returns the original asset when the
 * runtime has no canvas (native) or the image cannot be decoded.
 */
export async function shrinkMenuPhotoForUpload(
  asset: GalleryPickAsset,
): Promise<GalleryPickAsset> {
  if (
    typeof document === "undefined" ||
    typeof createImageBitmap !== "function" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return asset;
  }
  try {
    const source = await (await fetch(asset.uri)).blob();
    const bitmap = await createImageBitmap(source);
    const crop = menuPhotoSquareCrop(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = crop.out;
    canvas.height = crop.out;
    const context = canvas.getContext("2d");
    if (context === null) return asset;
    context.drawImage(bitmap, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.out, crop.out);
    bitmap.close?.();
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", MENU_PHOTO_JPEG_QUALITY),
    );
    if (jpeg === null || jpeg.size <= 0) return asset;
    return {
      uri: URL.createObjectURL(jpeg),
      mimeType: "image/jpeg",
      fileName: "dish.jpg",
      fileSize: jpeg.size,
    };
  } catch {
    return asset;
  }
}

/** Shrink (web) then upload one dish photo; returns its public URL. */
export async function uploadMenuItemPhoto(
  brandId: string,
  asset: GalleryPickAsset,
): Promise<string> {
  const ready = await shrinkMenuPhotoForUpload(asset);
  try {
    return await uploadGalleryPhoto(brandId, ready, "menu");
  } finally {
    if (ready !== asset) {
      try {
        URL.revokeObjectURL(ready.uri);
      } catch {
        // nothing to release
      }
    }
  }
}

/** Best-effort removal of dish photos that were uploaded but never saved. */
export async function removeUnsavedMenuItemPhotos(
  urls: readonly string[],
): Promise<void> {
  await removeGalleryStorageObjects(urls);
}
