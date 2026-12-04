/*
 * #4607 rework 2 — a room with no picture of its own shows one of the venue's
 * own photos (one owner: roomPhotos.ts): a different photo per room, cycling
 * only when there are fewer photos than rooms; its own picture always wins;
 * with SITES_VENUE_PHOTOS off or no venue photos the plain tile stays.
 */
import { describe, expect, it } from "vitest";
import { assignRoomPhotos, venueLibraryPhotos } from "./roomPhotos";

const room = (name: string, photo_url: string | null = null) => ({ name, photo_url, photo_alt: null as string | null });
const photos = [1, 2, 3].map((n) => ({ id: `p${n}`, url: `/media/p${n}/1440.webp` }));

describe("#4607 rework 2 rooms use venue photos when a space has none", () => {
  it("three rooms, three venue photos: three distinct photos, described by the room's name", () => {
    const out = assignRoomPhotos([room("The Bar"), room("The Vault"), room("The Snug")], photos, true);
    expect(out.map((r) => r.photo_url)).toEqual(["/media/p1/1440.webp", "/media/p2/1440.webp", "/media/p3/1440.webp"]);
    expect(out.map((r) => r.photo_alt)).toEqual(["The Bar", "The Vault", "The Snug"]);
  });

  it("more rooms than photos: cycles in order only after every photo is used", () => {
    const out = assignRoomPhotos([room("A"), room("B"), room("C"), room("D"), room("E")], photos.slice(0, 2), true);
    expect(out.map((r) => r.photo_url)).toEqual(["/media/p1/1440.webp", "/media/p2/1440.webp", "/media/p1/1440.webp", "/media/p2/1440.webp", "/media/p1/1440.webp"]);
  });

  it("flag off or no venue photos: the plain tile stays (no picture, no broken image)", () => {
    expect(assignRoomPhotos([room("A"), room("B")], photos, false).map((r) => r.photo_url)).toEqual([null, null]);
    expect(assignRoomPhotos([room("A")], [], true).map((r) => r.photo_url)).toEqual([null]);
  });

  it("a space's own picture wins and does not use up a venue photo", () => {
    const own = { name: "The Vault", photo_url: "https://cdn.example/vault.jpg", photo_alt: "Brick vault" };
    const out = assignRoomPhotos([room("The Bar"), own, room("The Snug")], photos, true);
    expect(out[1]).toEqual(own);
    expect(out.map((r) => r.photo_url)).toEqual(["/media/p1/1440.webp", "https://cdn.example/vault.jpg", "/media/p2/1440.webp"]);
  });

  it("the venue photos are the library import's own, READY images, in venue then number order", () => {
    const docs = [
      { id: "c", state: "READY", original_filename_safe: "Venue - Lantern Room 10.jpg" },
      { id: "a", state: "READY", original_filename_safe: "Venue - Lantern Room 2.jpg" },
      { id: "b", state: "READY", original_filename_safe: "Venue - Lantern Room 1.webp" },
      { id: "x", state: "PROCESSING", original_filename_safe: "Venue - Lantern Room 3.jpg" },
      { id: "y", state: "READY", original_filename_safe: "Cover - Lantern Room.jpg" },
      { id: "z", state: "READY", original_filename_safe: "Flyer - Venue night.jpg" },
      { id: "v", state: "READY", kind: "file_video", original_filename_safe: "Venue - Lantern Room 4.jpg" },
    ];
    expect(venueLibraryPhotos(docs).map((photo) => photo.id)).toEqual(["b", "a", "c"]);
  });
});
