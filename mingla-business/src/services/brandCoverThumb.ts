/**
 * #4943 — web: make a Host photo's 384 × 384 JPEG thumbnail in the browser (canvas).
 * Any failure throws (for example a format this browser cannot decode): the photo is not
 * used without its thumbnail.
 */
import {
  BRAND_COVER_THUMB_JPEG_QUALITY,
  BRAND_COVER_THUMB_SIZE,
  BrandCoverThumbError,
} from "./brandCoverThumbRules";

export async function makeBrandCoverThumbBytes(uri: string): Promise<Uint8Array> {
  try {
    const source = await (await fetch(uri)).blob();
    const bitmap = await createImageBitmap(source);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = BRAND_COVER_THUMB_SIZE;
      canvas.height = BRAND_COVER_THUMB_SIZE;
      const g = canvas.getContext("2d");
      if (g === null) throw new BrandCoverThumbError();
      g.drawImage(bitmap, 0, 0, BRAND_COVER_THUMB_SIZE, BRAND_COVER_THUMB_SIZE);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", BRAND_COVER_THUMB_JPEG_QUALITY),
      );
      if (blob === null || blob.size <= 0) throw new BrandCoverThumbError();
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
    }
  } catch (error) {
    if (error instanceof BrandCoverThumbError) throw error;
    throw new BrandCoverThumbError();
  }
}
