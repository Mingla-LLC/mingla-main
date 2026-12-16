// issue #4921 (delta 2) — ONE hero sequence: cover, then gallery, then stop (or
// trip-day) photos. The Explorer sheets, ParallaxCoverShell (buyer web /e/ /exp/
// /t/ and Host's preview) all ask here, so every surface shows the same order.
//
// Import-free (I-MOR-0827-PACKAGE-ISOLATION): structural types only, so it is
// provable without a renderer.
//
// I-4921-ONE-HERO-SEQUENCE: nothing else builds [cover, ...gallery] itself.
//
// Order:
//  1. the cover — always index 0, any type, kept even when its url is null so the
//     placeholder shows;
//  2. the gallery, in stored order;
//  3. stop IMAGES in stopOrder then array order (an experience), or day IMAGES in
//     day order (a trip). Stop and day VIDEOS are not in the hero: they keep their
//     own tile, so only one video plays at a time.
// Duplicates: the trimmed exact url, first occurrence wins. Empty or non-string
// urls are dropped. Cap: 20 items; anything beyond still shows in the itinerary.

export const HERO_SEQUENCE_CAP = 20;

export type HeroItemType = "image" | "video" | "gif";
export type HeroItemSource = "cover" | "gallery" | "stop";

export interface HeroItem {
  /** null only for the cover (kept so the placeholder shows). */
  url: string | null;
  type: HeroItemType;
  source: HeroItemSource;
  /** The stop (or trip day) this photo belongs to: its index in the list the guest sees. */
  stopIndex?: number;
  alt?: string | null;
}

export interface HeroCoverInput {
  url: string | null | undefined;
  type: HeroItemType | null | undefined;
  alt?: string | null;
}

export interface HeroGalleryInput {
  url: unknown;
  type?: "image" | "gif" | null;
  alt?: string | null;
}

/** One stop (or one trip day): its position, its order key and its media. */
export interface HeroStopMediaGroup {
  /** Index in the stops (or days) list the guest sees. */
  stopIndex: number;
  /** stopOrder (experience) or ordinal (trip day); null/absent keeps list order. */
  order?: number | null;
  media: ReadonlyArray<{ url: unknown; type: string; alt?: string | null }>;
}

export interface BuildOfferingHeroSequenceInput {
  cover: HeroCoverInput;
  gallery?: ReadonlyArray<HeroGalleryInput> | null;
  stopMedia?: ReadonlyArray<HeroStopMediaGroup> | null;
}

const cleanUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export function buildOfferingHeroSequence(
  input: BuildOfferingHeroSequenceInput,
): HeroItem[] {
  const out: HeroItem[] = [];
  const seen = new Set<string>();

  const coverUrl = cleanUrl(input.cover.url);
  out.push({
    url: coverUrl,
    type: input.cover.type ?? "image",
    source: "cover",
    alt: input.cover.alt ?? null,
  });
  if (coverUrl !== null) seen.add(coverUrl);

  const push = (item: HeroItem): void => {
    if (out.length >= HERO_SEQUENCE_CAP) return;
    const url = cleanUrl(item.url);
    if (url === null || seen.has(url)) return;
    seen.add(url);
    out.push({ ...item, url });
  };

  for (const g of input.gallery ?? []) {
    push({
      url: cleanUrl(g?.url),
      type: g?.type === "gif" ? "gif" : "image",
      source: "gallery",
      alt: g?.alt ?? null,
    });
  }

  const groups = (input.stopMedia ?? [])
    .map((group, position) => ({ group, position }))
    .sort((a, b) => {
      const ao = typeof a.group.order === "number" ? a.group.order : Number.POSITIVE_INFINITY;
      const bo = typeof b.group.order === "number" ? b.group.order : Number.POSITIVE_INFINITY;
      if (ao !== bo) return ao < bo ? -1 : 1;
      return a.position - b.position;
    });
  for (const { group } of groups) {
    for (const m of group.media) {
      if (m?.type !== "image") continue; // stop and day videos keep their own tile
      push({
        url: cleanUrl(m.url),
        type: "image",
        source: "stop",
        stopIndex: group.stopIndex,
        alt: m.alt ?? null,
      });
    }
  }
  return out;
}

/** The swipe step: ±1, clamped at both ends (no wrap). */
export function nextHeroIndex(
  index: number,
  count: number,
  direction: 1 | -1,
): number {
  if (!(count > 0)) return 0;
  const last = count - 1;
  const from = index < 0 ? 0 : index > last ? last : index;
  const next = from + direction;
  return next < 0 ? 0 : next > last ? last : next;
}

/** A release past 0.2 x width, or faster than 500 pt/s, turns a page. */
export const HERO_SWIPE_DISTANCE_FRACTION = 0.2;
export const HERO_SWIPE_VELOCITY = 500;

export function heroSwipeDirection(input: {
  translationX: number;
  velocityX: number;
  width: number;
}): 1 | -1 | 0 {
  const { translationX, velocityX, width } = input;
  const far = Math.abs(translationX) > HERO_SWIPE_DISTANCE_FRACTION * width;
  const fast = Math.abs(velocityX) > HERO_SWIPE_VELOCITY;
  if (!far && !fast) return 0;
  // a drag left (negative) shows the NEXT page; the sign comes from the stronger signal
  const signal = far ? translationX : velocityX;
  return signal < 0 ? 1 : -1;
}

/** The shape the pager and the row take for sequence indices 1..N. */
export interface HeroGalleryItem {
  url: string;
  type: "image" | "gif";
  alt: string | null;
  /** Set for a stop (or trip-day) photo: which one it came from. */
  stopIndex?: number;
}

/** Sequence indices 1..N as pager / row items (the cover, index 0, is the screen's own node). */
export function heroGalleryItems(sequence: ReadonlyArray<HeroItem>): HeroGalleryItem[] {
  const out: HeroGalleryItem[] = [];
  for (let i = 1; i < sequence.length; i++) {
    const item = sequence[i];
    if (item.url === null || item.type === "video") continue;
    out.push({
      url: item.url,
      type: item.type === "gif" ? "gif" : "image",
      alt: item.alt ?? null,
      ...(item.stopIndex !== undefined ? { stopIndex: item.stopIndex } : null),
    });
  }
  return out;
}

/** Sideways travel (points) before the cover claims a swipe. */
export const HERO_CLAIM_DX = 16;
/** Vertical travel (points) that hands the touch to the sheet instead. */
export const HERO_DECLINE_DY = 10;
/** The finger moves the edge page this fraction of the drag (resistance, no neighbour). */
export const HERO_EDGE_RESISTANCE = 0.3;

/**
 * Who owns a drag that started on the cover. "claim": clearly sideways, the cover
 * follows the finger. "decline": it went vertical first, so the gorhom sheet keeps
 * it for good. "wait": too small to tell yet. Explorer's HeroSwipeSurface applies
 * this rule natively through gesture-handler (activeOffsetX ±HERO_CLAIM_DX,
 * failOffsetY ±HERO_DECLINE_DY), so the sheet's own native Pan can be told to wait.
 */
export function heroSwipeIntent(input: { dx: number; dy: number }): "claim" | "decline" | "wait" {
  const adx = Math.abs(input.dx);
  const ady = Math.abs(input.dy);
  if (adx >= HERO_CLAIM_DX && ady <= HERO_DECLINE_DY) return "claim";
  if (ady > HERO_DECLINE_DY) return "decline";
  return "wait";
}

/** The drag the cover shows: 1:1 with a neighbour, 0.3x at the first / last page. */
export function heroDragOffset(input: { dx: number; index: number; count: number }): number {
  const { dx, index, count } = input;
  const atStart = index <= 0 && dx > 0;
  const atEnd = index >= count - 1 && dx < 0;
  return atStart || atEnd ? dx * HERO_EDGE_RESISTANCE : dx;
}

/**
 * issue #4921 P1-1 — where page 0 (the cover, often a video) rests for the
 * committed index: on screen at 0 when it is the shown page, otherwise one width
 * to the left, behind the shown page, ready to ride in on a swipe back. The pager
 * draws page 0 at `drag + heroCoverPageShift(index, width)` through ONE stable
 * node, so the sum is continuous across a page commit: a swipe back from page 1
 * ends with drag = +width and shift = -width (0), and the commit resets both to 0.
 */
export function heroCoverPageShift(index: number, width: number): number {
  return index <= 0 ? 0 : -width;
}
