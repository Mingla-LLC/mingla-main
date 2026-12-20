/**
 * #4943 — upload a Host photo's device-made thumbnail beside its original in `brand_covers`.
 * Called by every upload whose image can become a place photo (venue gallery, venue
 * hero/cover). Throws when the thumbnail cannot be made or stored, so the caller never
 * hands back a URL without its thumbnail. The server write (`sync_gallery`, hero sync)
 * refuses such a URL too.
 */
import { supabase } from "./supabase";
import { makeBrandCoverThumbBytes } from "./brandCoverThumb";
import { BrandCoverThumbError, brandCoverThumbPath } from "./brandCoverThumbRules";

export async function uploadBrandCoverThumb(
  bucket: string,
  objectPath: string,
  localUri: string,
): Promise<string> {
  const thumbPath = brandCoverThumbPath(objectPath);
  if (thumbPath === null) throw new BrandCoverThumbError();
  const bytes = await makeBrandCoverThumbBytes(localUri);
  const { error } = await supabase.storage.from(bucket).upload(thumbPath, bytes, {
    contentType: "image/jpeg",
    upsert: true,
    cacheControl: "31536000",
  });
  if (error !== null) {
    throw new BrandCoverThumbError("Couldn't upload photo. Try again.");
  }
  return thumbPath;
}

/** The given storage paths plus each one's thumbnail path, for cleanup. */
export function withThumbPaths(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const path of paths) {
    out.push(path);
    const thumb = brandCoverThumbPath(path);
    if (thumb !== null) out.push(thumb);
  }
  return out;
}
