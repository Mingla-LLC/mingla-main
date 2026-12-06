/**
 * #4607 rework 2 — the ONE owner of which picture each room panel shows.
 *
 * A space's own picture (from Mingla) always wins. A room with none takes one
 * of the venue's own photos from this site's library — the photos "Bring in
 * my brand and venue photos" / Build imported, named "Venue - <venue> <n>" —
 * but only while SITES_VENUE_PHOTOS covers the brand (Core's
 * `venue_photos_on`). Each room gets a DIFFERENT photo in a fixed order (the
 * venue name, then n), cycling only when there are fewer photos than rooms.
 * The picture's description is the room's name: nothing is invented. With the
 * flag off or no venue photos, the room keeps its plain tile.
 */
export type RoomPhoto = { id: string; url: string };
export type RoomForPhoto = { photo_url: string | null; photo_alt: string | null; name: string };

const VENUE_FILE = /^Venue - (.+) (\d{1,3})\.(?:jpg|png|webp)$/;

/** The site's imported venue photos (READY images named by the library import), in their fixed order. */
export function venueLibraryPhotos(media: ReadonlyArray<Record<string, unknown>>): Array<{ id: string; venue: string; n: number }> {
  return media
    .flatMap((doc) => {
      if (doc.state !== "READY" || doc.kind === "file_video" || doc.kind === "stream_video") return [];
      const match = typeof doc.original_filename_safe === "string" ? VENUE_FILE.exec(doc.original_filename_safe) : null;
      return match ? [{ id: String(doc.id), venue: match[1]!, n: Number(match[2]) }] : [];
    })
    .sort((a, b) => a.venue.localeCompare(b.venue) || a.n - b.n || a.id.localeCompare(b.id));
}

/** Each room's picture: its own, else the next venue photo (no repeats while photos remain), else none. */
export function assignRoomPhotos<T extends RoomForPhoto>(rooms: readonly T[], photos: readonly RoomPhoto[], venuePhotosOn: boolean): T[] {
  let next = 0;
  return rooms.map((room) => {
    if (room.photo_url) return room;
    if (!venuePhotosOn || photos.length === 0) return room;
    const photo = photos[next % photos.length]!;
    next += 1;
    return { ...room, photo_url: photo.url, photo_alt: room.name };
  });
}
