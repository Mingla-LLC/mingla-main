/**
 * #4969 — the one GIPHY client for chat GIFs, shared by Explorer and Host.
 *
 * Called on the phone (or Host web) with the app's public
 * EXPO_PUBLIC_GIPHY_API_KEY; GIPHY's terms do not allow an edge proxy
 * (mingla-business/app.config.js). Rating `pg`. Results are GifRefs built from
 * the `fixed_width` renditions. Errors are typed so every screen can say what
 * happened, never a dead grid.
 */
import { GIPHY_ID, isGiphyMediaUrl, type GifRef } from "./gifRef.ts";

// Kept here, not in gifRef.ts: only the lazily loaded picker turns GIPHY results
// into references, so Host web's startup chunk does not carry this code.
type GiphyRendition = { url?: unknown; mp4?: unknown; webp?: unknown; width?: unknown; height?: unknown };
export interface GiphyApiResult {
  id?: unknown;
  title?: unknown;
  images?: {
    fixed_width?: GiphyRendition;
    fixed_width_still?: GiphyRendition;
  };
}

const toSize = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? value : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 4096 ? n : null;
};

/**
 * One GIPHY search/trending result as a GifRef (the `fixed_width` renditions:
 * small, moving, cheap). Null when GIPHY sent something we cannot use.
 */
export function gifRefFromGiphy(result: GiphyApiResult): GifRef | null {
  const id = typeof result.id === "string" && GIPHY_ID.test(result.id) ? result.id : null;
  const moving = result.images?.fixed_width;
  const still = result.images?.fixed_width_still?.url;
  const w = toSize(moving?.width);
  const h = toSize(moving?.height);
  if (id === null || !moving || w === null || h === null) return null;
  if (!isGiphyMediaUrl(moving.mp4) || !isGiphyMediaUrl(moving.webp) || !isGiphyMediaUrl(still)) return null;
  const title = typeof result.title === "string" ? result.title.trim().slice(0, 140) : "";
  return {
    provider: "giphy",
    id,
    mp4: moving.mp4,
    webp: moving.webp,
    still,
    w,
    h,
    ...(title.length > 0 ? { title } : {}),
  };
}


export const GIPHY_PAGE_SIZE = 25;
export const GIPHY_TIMEOUT_MS = 8000;
export const GIPHY_RATING = "pg";

export type GiphyErrorCode = "missing_key" | "rate_limited" | "network" | "bad_response";

export class GiphyError extends Error {
  constructor(readonly code: GiphyErrorCode, message: string) {
    super(message);
    this.name = "GiphyError";
  }
}

export interface GiphyPage {
  gifs: GifRef[];
  /** The offset of the next page, or null when GIPHY has no more. */
  nextOffset: number | null;
}

type Fetch = (input: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

interface GiphyRequest {
  apiKey: string | null | undefined;
  offset?: number;
  /** Tests pass a fake; apps use the global fetch. */
  fetchImpl?: Fetch;
  timeoutMs?: number;
}

async function giphyPage(path: "search" | "trending", params: Record<string, string>, request: GiphyRequest): Promise<GiphyPage> {
  const apiKey = (request.apiKey ?? "").trim();
  if (apiKey.length === 0) throw new GiphyError("missing_key", "GIFs aren't available in this version.");
  const offset = Math.max(0, Math.floor(request.offset ?? 0));
  const query = new URLSearchParams({
    api_key: apiKey,
    limit: String(GIPHY_PAGE_SIZE),
    offset: String(offset),
    rating: GIPHY_RATING,
    ...params,
  });
  const fetchImpl: Fetch = request.fetchImpl ?? ((input, init) => fetch(input, init));
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), request.timeoutMs ?? GIPHY_TIMEOUT_MS);
  let response: Awaited<ReturnType<Fetch>>;
  try {
    response = await fetchImpl(`https://api.giphy.com/v1/gifs/${path}?${query.toString()}`, {
      signal: controller?.signal,
    });
  } catch {
    throw new GiphyError("network", "You're offline.");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 429) throw new GiphyError("rate_limited", "GIFs are busy, try again in a minute.");
  if (!response.ok) throw new GiphyError("bad_response", "Couldn't load GIFs.");
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new GiphyError("bad_response", "Couldn't load GIFs.");
  }
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new GiphyError("bad_response", "Couldn't load GIFs.");
  const pagination = (body as { pagination?: { total_count?: unknown; count?: unknown } }).pagination;
  const total = typeof pagination?.total_count === "number" ? pagination.total_count : null;
  const gifs = data
    .map((item) => gifRefFromGiphy(item as GiphyApiResult))
    .filter((gif): gif is GifRef => gif !== null);
  const next = offset + data.length;
  const more = data.length > 0 && (total === null || next < total);
  return { gifs, nextOffset: more ? next : null };
}

export function trendingGifs(request: GiphyRequest): Promise<GiphyPage> {
  return giphyPage("trending", {}, request);
}

export function searchGifs(request: GiphyRequest & { q: string }): Promise<GiphyPage> {
  const q = request.q.trim().slice(0, 50);
  return giphyPage("search", { q }, request);
}

/** Plain words for a GIF picker error. */
export function giphyErrorCopy(code: GiphyErrorCode): string {
  switch (code) {
    case "missing_key":
      return "GIFs aren't available in this version.";
    case "rate_limited":
      return "GIFs are busy, try again in a minute.";
    case "network":
      return "GIFs need a connection.";
    case "bad_response":
      return "Couldn't load GIFs.";
    default: {
      const never: never = code;
      return never;
    }
  }
}
