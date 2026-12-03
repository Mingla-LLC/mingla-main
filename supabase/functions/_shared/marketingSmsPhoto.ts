/**
 * #4656 — photos in Blast texts, one set of rules for the quote and the send.
 *
 * A text Blast may carry up to 10 photos the composer uploaded to the brand's
 * `brand_covers/<brandId>/marketing-mms/` folder. Each recipient gets ONE of:
 *   - "mms":      the photo inside the text. Only where the country has an MMS
 *                 price (public.mms_country_prices: US and CA to start).
 *   - "sms_link": the same words plus "See the photo: <link>" (Nigeria and
 *                 every other country), priced as a normal SMS.
 * The quote decides per person and seals it (MMS rate ids in ratebook_ids);
 * the send attaches media only to the countries the seal names, and builds
 * the link line with the SAME function the quote measured (quote = send).
 *
 * Photo URLs are checked on the server: https, this project's Supabase host,
 * this brand's marketing-mms folder, a generated file name, no query or hash.
 * Without a known project URL every photo is refused (fail closed).
 */
import { smsRateForPhone } from "./smsPriceBook.ts";
import type { MmsRateV1 } from "./smsPriceTable.ts";

export const MMS_MAX_PHOTOS = 10;
export const MMS_MEDIA_INVALID = "book_blast_mms_media_invalid";

export type SmsPhotoEncoding = "sms" | "mms" | "sms_link";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True when `url` is a composer upload of `brandId` on `projectUrl`'s host. Pure. */
export function isAllowedMmsMediaUrl(
  url: unknown,
  brandId: string,
  projectUrl: string | null,
): boolean {
  if (typeof url !== "string" || !UUID.test(brandId)) return false;
  if (projectUrl === null || projectUrl.trim().length === 0) return false;
  let project: URL, candidate: URL;
  try {
    project = new URL(projectUrl);
    candidate = new URL(url);
  } catch {
    return false;
  }
  if (candidate.protocol !== "https:" || candidate.host !== project.host) {
    return false;
  }
  if (candidate.search.length > 0 || candidate.hash.length > 0) return false;
  const expected =
    `/storage/v1/object/public/brand_covers/${brandId}/marketing-mms/`;
  if (!candidate.pathname.startsWith(expected)) return false;
  return /^[a-z0-9]+\.(?:jpg|png|gif)$/.test(
    candidate.pathname.slice(expected.length),
  );
}

/**
 * The campaign's photos, checked. None → []. Any photo that is not an allowed
 * composer upload, or more than {@link MMS_MAX_PHOTOS} → throws
 * {@link MMS_MEDIA_INVALID} (the quote refuses; the host re-adds the photo).
 */
export function validMmsMediaUrls(
  content: Record<string, unknown>,
  brandId: string,
  projectUrl: string | null,
): string[] {
  const raw = content.media_urls;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error(MMS_MEDIA_INVALID);
  if (raw.length === 0) return [];
  if (
    raw.length > MMS_MAX_PHOTOS ||
    raw.some((url) => !isAllowedMmsMediaUrl(url, brandId, projectUrl))
  ) throw new Error(MMS_MEDIA_INVALID);
  return raw as string[];
}

/** The send's view: the allowed photos only (never throws; bad ones dropped). */
export function sendableMmsMediaUrls(
  raw: unknown,
  brandId: string,
  projectUrl: string | null,
): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((url): url is string =>
    isAllowedMmsMediaUrl(url, brandId, projectUrl)
  ).slice(0, MMS_MAX_PHOTOS);
}

/**
 * The text a "sms_link" recipient gets: the words, a blank line, then one link
 * to the first photo ("See the photos" when there are several). The URL is a
 * normal https link, so link tracking turns it into a branded short link.
 */
export function smsBodyWithPhotoLink(body: string, mediaUrls: readonly string[]): string {
  if (mediaUrls.length === 0) return body;
  const label = mediaUrls.length > 1 ? "See the photos" : "See the photo";
  return `${body}\n\n${label}: ${mediaUrls[0]}`;
}

/**
 * The ONE per-recipient rule. No photos → "sms". A phone whose country is
 * live and has an MMS rate → "mms". Otherwise → "sms_link".
 */
export function smsPhotoEncodingForPhone(
  normalizedPhone: string | null,
  hasPhotos: boolean,
  mmsRates: readonly MmsRateV1[],
  isLive: (country: string) => boolean,
): SmsPhotoEncoding {
  if (!hasPhotos) return "sms";
  return smsRateForPhone(normalizedPhone, mmsRates, isLive) === null
    ? "sms_link"
    : "mms";
}
