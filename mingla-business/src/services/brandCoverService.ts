/**
 * brandCoverService — upload + verify + cleanup for brand cover media
 * (ORCH-0805, I-PROPOSED-BE BRAND_COVER_MEDIA_HONORED).
 *
 * Two entry points:
 *   1. `uploadBrandCover` — device file → Supabase Storage `brand_covers`
 *      bucket → verified public URL. Mirrors the proven ORCH-0786 avatar
 *      pipeline (rules → reader → service → verify → cleanup).
 *   2. `coverFromProviderRef` — wraps `validateBrandCoverProviderUrl` for
 *      the Pexels / Giphy paths where there is no upload, just URL
 *      persistence.
 *
 * Both return the same shape `{ publicUrl, mediaType }` so the upload hook
 * does not need to branch downstream.
 *
 * Per ORCH-0805 SPEC §6.3.
 */

import { supabase } from "./supabase";
import { readBrandCoverFileBytes } from "./brandCoverFileReader";
// issue #3318 — TYPES only: this service is in business-web's boot chunk, so the
// retry runner is passed in by the caller that wants it (see `uploadWithRetry`).
import type { CoverUploadStage, StorageUploadRunner } from "./storageUploadWithRetry";
import {
  BRAND_COVER_MAX_BYTES,
  BrandCoverError,
  brandCoverMediaTypeFromMime,
  brandCoverStoragePath,
  extractBrandCoverStoragePath,
  generateBrandCoverPathToken,
  resolveBrandCoverContentType,
  validateBrandCoverProviderUrl,
  verifyBrandCoverPublicUrl,
  type BrandCoverAssetInput,
  type BrandCoverMediaType,
  type BrandCoverMimeType,
  type BrandCoverProviderRef,
} from "../utils/brandCoverRules";

export const BRAND_COVERS_BUCKET = "brand_covers";

export interface BrandCoverPersistedRef {
  publicUrl: string;
  mediaType: BrandCoverMediaType;
}

export interface BrandCoverUploadResult extends BrandCoverPersistedRef {
  storagePath: string;
  contentType: BrandCoverMimeType;
}

export interface BrandCoverUploadOptions {
  /** When provided, the previously-persisted public URL is parsed for its
   * storage path and best-effort removed after the new upload verifies. */
  previousPublicUrl?: string | null;
  /** issue #3318 — told as the upload moves from reading to storage to verifying. */
  onStage?: (stage: CoverUploadStage) => void;
  /**
   * issue #3318 — runs the storage call (e.g. `createStorageUploadWithRetry()`).
   * Absent: one attempt, exactly as before.
   */
  uploadWithRetry?: StorageUploadRunner;
}

export const uploadBrandCover = async (
  brandId: string,
  input: BrandCoverAssetInput,
  options: BrandCoverUploadOptions = {},
): Promise<BrandCoverUploadResult> => {
  const contentType = resolveBrandCoverContentType(input);
  if (contentType === null) {
    throw new BrandCoverError(
      "unsupported_type",
      "Choose a JPEG, PNG, WebP, or GIF.",
    );
  }

  // ORCH-0805 hotfix (2026-05-12) — pre-read size guard. Reject oversize
  // files via expo-image-picker's `asset.fileSize` BEFORE the byte read,
  // because `expo-file-system.File.arrayBuffer()` on a 15–30 MB GIF blocks
  // the JS thread long enough to look like a hard app freeze. Most modern
  // ImagePicker invocations return a numeric fileSize on both iOS and
  // Android; when it's absent we fall through to the post-read check
  // below (rare path, acceptable brief freeze risk).
  if (
    typeof input.fileSize === "number" &&
    input.fileSize > BRAND_COVER_MAX_BYTES
  ) {
    throw new BrandCoverError(
      "file_too_large",
      "That file is too large — pick one under 8 MB.",
    );
  }

  options.onStage?.("read");
  const { bytes, byteLength } = await readBrandCoverFileBytes(input.uri);

  // ORCH-0786 — fetch(uri).blob() silently returns size-0 on RN iOS.
  if (byteLength <= 0) {
    throw new BrandCoverError(
      "empty_local_file",
      "We couldn't read that file. Try another.",
    );
  }

  if (byteLength > BRAND_COVER_MAX_BYTES) {
    throw new BrandCoverError(
      "file_too_large",
      "That file is too large — pick one under 8 MB.",
    );
  }

  // Rotate the storage path on every upload — required so the public URL
  // string changes per pick and the native image cache cannot serve stale
  // bytes after reload. See ORCH-0786 stale-cache follow-up.
  const pathToken = generateBrandCoverPathToken();
  const storagePath = brandCoverStoragePath(brandId, contentType, pathToken);
  // issue #3318 — every attempt goes to the same `storagePath` (a fresh token
  // per upload, `upsert: true`), so a caller's retry runner can repeat it.
  options.onStage?.("upload");
  const attempt = () =>
    supabase.storage
      .from(BRAND_COVERS_BUCKET)
      .upload(storagePath, bytes, {
        contentType,
        upsert: true,
      });
  try {
    if (options.uploadWithRetry !== undefined) {
      await options.uploadWithRetry(attempt, byteLength);
    } else {
      const { error: uploadError } = await attempt();
      if (uploadError !== null) throw uploadError;
    }
  } catch (failure) {
    const uploadError = new BrandCoverError(
      "upload_failed",
      "Couldn't upload cover. Tap to try again.",
    );
    // The storage failure rides along, so a caller can tell a network stall.
    (uploadError as BrandCoverError & { cause?: unknown }).cause = failure;
    throw uploadError;
  }

  // #4943 — a cover image can be served as a place photo (a venue's hero is mirrored
  // into its photos), so its thumbnail is made on the device and stored beside it.
  // No thumbnail, no cover: the original is removed and the upload fails on screen.
  // Loaded at use so business web's boot chunk stays as it was (#3318).
  try {
    const { uploadBrandCoverThumb } = await import("./brandCoverThumbUpload");
    await uploadBrandCoverThumb(BRAND_COVERS_BUCKET, storagePath, input.uri);
  } catch (failure) {
    await supabase.storage.from(BRAND_COVERS_BUCKET).remove([storagePath]).catch(() => {});
    const thumbError = new BrandCoverError(
      "upload_failed",
      "We couldn't prepare that photo. Try a different one.",
    );
    (thumbError as BrandCoverError & { cause?: unknown }).cause = failure;
    throw thumbError;
  }

  const { data } = supabase.storage
    .from(BRAND_COVERS_BUCKET)
    .getPublicUrl(storagePath);

  options.onStage?.("verify");
  await verifyBrandCoverPublicUrl(data.publicUrl);

  // Best-effort orphan cleanup. Never fail the upload on cleanup error.
  const previousPath = extractBrandCoverStoragePath(
    options.previousPublicUrl ?? null,
  );
  if (previousPath !== null && previousPath !== storagePath) {
    try {
      const { brandCoverThumbPath } = await import("./brandCoverThumbRules");
      const previousThumb = brandCoverThumbPath(previousPath);
      await supabase.storage
        .from(BRAND_COVERS_BUCKET)
        .remove(previousThumb === null ? [previousPath] : [previousPath, previousThumb]);
    } catch {
      // ignore — orphan cleanup is non-blocking
    }
  }

  return {
    publicUrl: data.publicUrl,
    storagePath,
    contentType,
    mediaType: brandCoverMediaTypeFromMime(contentType),
  };
};

/** Validates a Pexels / Giphy URL and returns it as a persistence-ready
 * ref. Used when the brand admin picks a library result instead of
 * uploading a device file. */
export const coverFromProviderRef = (
  ref: BrandCoverProviderRef,
): BrandCoverPersistedRef => {
  const validated = validateBrandCoverProviderUrl(ref);
  return {
    publicUrl: validated.publicUrl,
    mediaType: validated.mediaType,
  };
};
