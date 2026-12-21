/**
 * #4943 — iOS and Android: make a Host photo's 384 × 384 JPEG thumbnail on the device.
 * expo-image-manipulator decodes HEIC on iOS. The module is imported at use, never at
 * module scope (ORCH-1296 class). Any failure throws: the photo is not used without its
 * thumbnail.
 */
import { readBrandAvatarFileBytes } from "./brandAvatarFileReader";
import {
  BRAND_COVER_THUMB_JPEG_QUALITY,
  BRAND_COVER_THUMB_SIZE,
  BrandCoverThumbError,
} from "./brandCoverThumbRules";

function release(target: { release?: () => void } | null): void {
  try {
    target?.release?.();
  } catch {
    // Already released by the runtime.
  }
}

export async function makeBrandCoverThumbBytes(uri: string): Promise<Uint8Array> {
  let context: { release?: () => void } | null = null;
  let rendered: { release?: () => void } | null = null;
  try {
    const Manipulator = await import("expo-image-manipulator");
    const ctx = Manipulator.ImageManipulator.manipulate(uri);
    context = ctx;
    const image = await ctx
      .resize({ width: BRAND_COVER_THUMB_SIZE, height: BRAND_COVER_THUMB_SIZE })
      .renderAsync();
    rendered = image;
    const saved = await image.saveAsync({
      format: Manipulator.SaveFormat.JPEG,
      compress: BRAND_COVER_THUMB_JPEG_QUALITY,
    });
    const { bytes, byteLength } = await readBrandAvatarFileBytes(saved.uri);
    if (byteLength <= 0) throw new BrandCoverThumbError();
    return bytes;
  } catch (error) {
    if (error instanceof BrandCoverThumbError) throw error;
    throw new BrandCoverThumbError();
  } finally {
    release(rendered);
    release(context);
  }
}
