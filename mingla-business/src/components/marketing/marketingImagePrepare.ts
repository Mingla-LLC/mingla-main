/**
 * #4656 — web: the browser picker only offers JPEG, PNG or GIF for an email
 * photo or an SMS picture message (see compose.tsx), so the picked file is uploaded as it is. The native
 * file (marketingImagePrepare.native.ts) owns HEIC and oversized camera photos.
 */
import type { MarketingImageAsset } from "./marketingImagePrepareRules";

export async function prepareMarketingImageAsset(asset: MarketingImageAsset): Promise<MarketingImageAsset> {
  return asset;
}
