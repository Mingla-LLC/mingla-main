/**
 * #4969 — a GIF sent in a chat is a GIPHY reference, never a stored file
 * (I-4969-GIF-BY-REFERENCE). The same shape the database checks in
 * issue_4969_gif_ref_is_valid (20290310044969_issue_4969_gif_messages.sql):
 * provider "giphy", an id, the small moving renditions (mp4, webp), a still,
 * and the size. Every url must be on a GIPHY media host.
 *
 * Pure (no React Native) so both apps and Deno tests import it.
 */
export interface GifRef {
  provider: "giphy";
  id: string;
  mp4: string;
  webp: string;
  still: string;
  w: number;
  h: number;
  title?: string;
}

/** The text a GIF message carries, so old app versions show "GIF", never a blank. */
export const GIF_MESSAGE_CONTENT = "GIF";

const GIPHY_MEDIA_URL = /^https:\/\/(media[0-9]*\.giphy\.com|i\.giphy\.com)\/[^\s"<>\\]+$/;
export const GIPHY_ID = /^[A-Za-z0-9]{1,64}$/;

export function isGiphyMediaUrl(url: unknown): url is string {
  return typeof url === "string" && url.length <= 2048 && GIPHY_MEDIA_URL.test(url);
}

const wholeSize = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 4096;

/** True when `value` is a GIF reference the server will accept. */
export function isValidGifRef(value: unknown): value is GifRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const gif = value as Record<string, unknown>;
  const allowed = new Set(["provider", "id", "mp4", "webp", "still", "w", "h", "title"]);
  if (Object.keys(gif).some((key) => !allowed.has(key))) return false;
  if (gif.provider !== "giphy" || typeof gif.id !== "string" || !GIPHY_ID.test(gif.id)) return false;
  if (!isGiphyMediaUrl(gif.mp4) || !isGiphyMediaUrl(gif.webp) || !isGiphyMediaUrl(gif.still)) return false;
  if (!wholeSize(gif.w) || !wholeSize(gif.h)) return false;
  if (gif.title !== undefined && (typeof gif.title !== "string" || gif.title.length > 140)) return false;
  return true;
}

/** A stored message's `gif` column, read safely (anything malformed is null). */
export function readGifRef(value: unknown): GifRef | null {
  return isValidGifRef(value) ? value : null;
}
