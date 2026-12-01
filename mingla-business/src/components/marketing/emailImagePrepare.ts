/**
 * #4656 — web: the browser picker only offers JPEG, PNG or GIF for an email
 * photo (see compose.tsx), so the picked file is uploaded as it is. The native
 * file (emailImagePrepare.native.ts) owns HEIC and oversized camera photos.
 */
import type { EmailImageAsset } from "./emailImagePrepareRules";

export async function prepareEmailImageAsset(asset: EmailImageAsset): Promise<EmailImageAsset> {
  return asset;
}
