/**
 * #4656 — get a picked photo ready for a Blast (email photo or SMS picture
 * message), on iOS and Android.
 *
 * iPhones save photos as HEIC, which no inbox or carrier shows, and camera photos are
 * often well over the 5 MB limit. Every photo except a GIF (keeps its
 * animation) or a PNG (keeps transparency) is re-saved on the device as a
 * JPEG with its long edge capped at MARKETING_IMAGE_LONG_EDGE.
 * expo-image-manipulator decodes HEIC on iOS, so the resize is also the
 * HEIC-to-JPEG step (same approach as the add-on photo). The module is
 * imported at use, never at module scope (ORCH-1296 class).
 */
import { fitLongEdge } from "../addOns/addOnPhotoRules";
import {
  MARKETING_IMAGE_JPEG_QUALITY,
  MARKETING_IMAGE_LONG_EDGE,
  keepsOriginalMarketingImage,
  type MarketingImageAsset,
} from "./marketingImagePrepareRules";

function release(target: { release?: () => void } | null): void {
  try {
    target?.release?.();
  } catch {
    // Already released by the runtime.
  }
}

export async function prepareMarketingImageAsset(asset: MarketingImageAsset): Promise<MarketingImageAsset> {
  if (keepsOriginalMarketingImage(asset)) return asset;
  const Manipulator = await import("expo-image-manipulator");
  const context = Manipulator.ImageManipulator.manipulate(asset.uri);
  const source = await context.renderAsync();
  const size = fitLongEdge(source.width, source.height, MARKETING_IMAGE_LONG_EDGE);
  release(source);
  const resized = await context.reset().resize(size).renderAsync();
  try {
    const saved = await resized.saveAsync({
      format: Manipulator.SaveFormat.JPEG,
      compress: MARKETING_IMAGE_JPEG_QUALITY,
    });
    return { uri: saved.uri, mimeType: "image/jpeg", fileName: "photo.jpg", fileSize: null };
  } finally {
    release(resized);
    release(context);
  }
}
