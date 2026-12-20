/**
 * venueGalleryService — META-ORCH-1009 Sub-E venue photo gallery.
 *
 * A self-listed/claimed venue must add 5–20 gallery photos (in addition to the
 * hero). This service:
 *   1. Opens the photo library with MULTI-SELECT (pick many at once, capped at the
 *      remaining slots) — `expo-image-picker`.
 *   2. Uploads each picked image to the existing `brand_covers` storage bucket at
 *      `{brandId}/gallery/{token}.{ext}` (its RLS gates writes by the first path
 *      segment = the brand the caller admins; public read serves them). Reuses the
 *      proven brand-avatar byte-reader + content-type + size-guard helpers — no
 *      new upload primitive.
 *   3. The resulting public URLs are persisted server-side via the
 *      `sync_gallery` pipeline action (see businessPlaceAuthoringService).
 *
 * Photos only (the hero may be a video; the gallery is images). No manipulator
 * dependency — we lean on the picker's `quality` + a 10 MB guard, same posture as
 * brandAvatarService (operator chose no manipulator dep, ORCH-0807).
 */

import { supabase } from "./supabase";
import { readBrandAvatarFileBytes } from "./brandAvatarFileReader";
// ORCH-1300: the gallery picker is now platform-split. Web resolves
// `venueGalleryDeviceMedia.ts` (real `<input type=file>` via the CI-guarded
// `pickBrowserFiles`, mirroring the ORCH-1097 cover path); native resolves
// `venueGalleryDeviceMedia.native.ts` (unchanged expo-image-picker). Before
// ORCH-1300 this imported `launchImageLibraryAsync` from `platformImagePicker`,
// whose WEB variant is a permanent-cancel stub — so "Add photos" was a silent
// dead tap on business web.
import {
  launchGalleryImagePicker,
  type GalleryDeviceMediaResult,
} from "./venueGalleryDeviceMedia";
import { generateBrandAvatarPathToken } from "../utils/brandAvatarRules";
import { extractBrandCoverStoragePath } from "../utils/brandCoverRules";

export const VENUE_GALLERY_BUCKET = "brand_covers";
// Must match brand_covers.file_size_limit. Keeping this client-side guard at
// the exact bucket boundary prevents a file the app accepts from failing only
// after the upload starts.
export const VENUE_GALLERY_MAX_BYTES = 8 * 1024 * 1024;

// META-ORCH-1009 Sub-F: the gallery accepts HEIC/HEIF too — iPhone's default photo
// format. (The brand-avatar resolver is JPEG/PNG/WEBP only because that flow uses
// an editing crop that re-encodes; multi-select gallery picks deliver originals,
// which on iOS are HEIC.) Gemini vision + iOS rendering both handle HEIC.
type GalleryMime =
  "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "image/heif";
const EXT_BY_MIME: Record<GalleryMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};
const MIME_BY_EXT: Record<string, GalleryMime> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};
function resolveGalleryContentType(asset: {
  mimeType?: string | null;
  fileName?: string | null;
  uri?: string | null;
}): GalleryMime | null {
  const m = (asset.mimeType ?? "").toLowerCase().split(";")[0].trim();
  if (m in EXT_BY_MIME) return m as GalleryMime;
  const name = asset.fileName ?? asset.uri ?? "";
  const ext = name.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? null;
}

export class VenueGalleryError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "VenueGalleryError";
  }
}

export interface GalleryPickAsset {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
}

/**
 * Open the library with multi-select, capped at `remainingSlots` so the operator
 * can never exceed the max. Returns [] when cancelled.
 */
export async function pickGalleryPhotos(
  remainingSlots: number,
): Promise<GalleryPickAsset[]> {
  if (remainingSlots <= 0) return [];
  let result: GalleryDeviceMediaResult;
  try {
    result = await launchGalleryImagePicker(remainingSlots);
  } catch {
    // ORCH-1300: a genuine cancel resolves `{ canceled: true }` (silent, below);
    // any thrown error (web picker unavailable, native permission/IO failure)
    // surfaces here as a non-silent VenueGalleryError the handler shows on
    // screen (Constitution #3 — no silent failure).
    throw new VenueGalleryError(
      "picker_failed",
      "Couldn't open photos. Try again.",
    );
  }
  if (result.canceled) return [];
  return result.assets.map((a) => ({
    uri: a.uri,
    mimeType: a.mimeType ?? null,
    fileName: a.fileName ?? null,
    fileSize: a.fileSize ?? null,
  }));
}

/**
 * Upload one picked image to the gallery path and return its public URL.
 * Throws VenueGalleryError on unsupported type / too large / read / upload fail.
 *
 * #4685 — `folder` lets dish photos reuse this exact path under
 * `{brandId}/menu/` (same bucket, same brand-scoped write policy).
 */
export async function uploadGalleryPhoto(
  brandId: string,
  asset: GalleryPickAsset,
  folder: "gallery" | "menu" = "gallery",
): Promise<string> {
  const contentType = resolveGalleryContentType(asset);
  if (contentType === null) {
    throw new VenueGalleryError(
      "unsupported_type",
      "That file isn't a photo we can use. Try a different image.",
    );
  }
  if (
    typeof asset.fileSize === "number" &&
    asset.fileSize > VENUE_GALLERY_MAX_BYTES
  ) {
    throw new VenueGalleryError(
      "file_too_large",
      "Each photo must be under 8 MB.",
    );
  }

  const { bytes, byteLength } = await readBrandAvatarFileBytes(asset.uri);
  if (byteLength <= 0) {
    throw new VenueGalleryError(
      "empty_local_file",
      "We couldn't read that photo.",
    );
  }
  if (byteLength > VENUE_GALLERY_MAX_BYTES) {
    throw new VenueGalleryError(
      "file_too_large",
      "Each photo must be under 8 MB.",
    );
  }

  const path = `${brandId}/${folder}/${generateBrandAvatarPathToken()}.${EXT_BY_MIME[contentType]}`;
  const { error } = await supabase.storage
    .from(VENUE_GALLERY_BUCKET)
    .upload(path, bytes, { contentType, upsert: true });
  if (error !== null) {
    throw new VenueGalleryError(
      "upload_failed",
      "Couldn't upload photo. Try again.",
    );
  }
  // #4943 — a gallery photo can be served as a place photo, so its thumbnail is made
  // here on the device and stored beside it. No thumbnail, no photo: the original is
  // removed and the pick fails on screen.
  if (folder === "gallery") {
    try {
      // Loaded on intent so the image tools stay out of the startup bundle.
      const { uploadBrandCoverThumb } = await import("./brandCoverThumbUpload");
      await uploadBrandCoverThumb(VENUE_GALLERY_BUCKET, path, asset.uri);
    } catch {
      await supabase.storage.from(VENUE_GALLERY_BUCKET).remove([path]).catch(() => {});
      throw new VenueGalleryError(
        "thumb_failed",
        "We couldn't prepare that photo. Try a different one.",
      );
    }
  }
  const { data } = supabase.storage
    .from(VENUE_GALLERY_BUCKET)
    .getPublicUrl(path);
  return data.publicUrl;
}

/**
 * #3655 — best-effort remove of staged gallery objects that were uploaded but
 * never committed (Discard / replace cycles). Never throws.
 */
export async function removeGalleryStorageObjects(
  urls: readonly string[],
): Promise<void> {
  const { brandCoverThumbPath } = await import("./brandCoverThumbRules");
  const paths = [
    ...new Set(
      urls
        .map((url) => extractBrandCoverStoragePath(url))
        .filter((path): path is string => path !== null)
        // #4943 — the device-made thumbnail goes with its photo.
        .flatMap((path) => [path, brandCoverThumbPath(path)])
        .filter((path): path is string => path !== null),
    ),
  ];
  if (paths.length === 0) return;
  try {
    await supabase.storage.from(VENUE_GALLERY_BUCKET).remove(paths);
  } catch {
    // orphan cleanup is non-blocking
  }
}
