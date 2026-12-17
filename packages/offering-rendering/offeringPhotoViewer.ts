// issue #4921 (delta 2) — what the full-screen photo viewer opens with.
//
// One owner for every surface (Explorer's ImageLightbox, and the viewer on Host
// and buyer web). Import-free (I-MOR-0827-PACKAGE-ISOLATION).
//
//  - A tapped STOP (or trip-day) photo opens that stop's / day's images only, at
//    the tapped one ("2 of 4"), titled "Stop 1 · Kizomba Studio" / "Day 1 · Title".
//  - A tapped COVER photo opens the hero's images (pictures only, never the
//    video), at that page, with no title line.

export interface PhotoViewerRequest {
  images: string[];
  /** 0-based index into `images`. */
  index: number;
  title: string | null;
}

const imageUrls = (
  media: ReadonlyArray<{ url: unknown; type: string }>,
): string[] => {
  const out: string[] = [];
  for (const m of media) {
    if (m?.type !== "image" || typeof m.url !== "string") continue;
    const url = m.url.trim();
    if (url.length > 0) out.push(url);
  }
  return out;
};

const clampIndex = (index: number, length: number): number =>
  index < 0 ? 0 : index > length - 1 ? length - 1 : index;

const titled = (prefix: string, name: string | null | undefined): string =>
  typeof name === "string" && name.trim().length > 0
    ? `${prefix} · ${name.trim()}`
    : prefix;

/** A stop photo: that stop's images, opened at the tapped one. */
export function stopPhotoViewerRequest(
  stop: {
    placeName: string | null;
    media: ReadonlyArray<{ url: unknown; type: string }>;
  },
  stopIndex: number,
  imageIndex: number,
): PhotoViewerRequest | null {
  const images = imageUrls(stop.media);
  if (images.length === 0) return null;
  return {
    images,
    index: clampIndex(imageIndex, images.length),
    title: titled(`Stop ${stopIndex + 1}`, stop.placeName),
  };
}

/** A trip-day photo: that day's images, opened at the tapped one. */
export function dayPhotoViewerRequest(
  day: {
    ordinal: number;
    title: string | null;
    media: ReadonlyArray<{ url: unknown; type: string }>;
  },
  imageIndex: number,
): PhotoViewerRequest | null {
  const images = imageUrls(day.media);
  if (images.length === 0) return null;
  return {
    images,
    index: clampIndex(imageIndex, images.length),
    title: titled(`Day ${day.ordinal}`, day.title),
  };
}

/**
 * A tapped cover photo: every picture in the hero sequence, at the shown one.
 * The video page (or a page with no url) opens nothing.
 */
export function heroPhotoViewerRequest(
  sequence: ReadonlyArray<{ url: string | null; type: string }>,
  activeIndex: number,
): PhotoViewerRequest | null {
  const active = sequence[activeIndex];
  if (active === undefined || active.url === null || active.type === "video") {
    return null;
  }
  const images: string[] = [];
  let index = 0;
  sequence.forEach((item, i) => {
    if (item.url === null || item.type === "video") return;
    if (i === activeIndex) index = images.length;
    images.push(item.url);
  });
  return { images, index, title: null };
}
