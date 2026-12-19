// #4943 — the marker and URLs outside our storage are skipped (the database gate keeps such places from being
// served); both of our image buckets are thumbed.
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { extractThumbableObject, processPlaceThumbs } from "./index.ts";

Deno.test("external URLs and the marker are skipped, not failed", async () => {
  const db = { storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: "x" } }) }) } };
  const r = await processPlaceThumbs(db as never, {
    id: "p1",
    stored_photo_urls: ["https://images.unsplash.com/a.jpg", "__backfill_failed__"],
  });
  assertEquals(r.skipped, true);
  assertEquals(r.failedPhotos.length, 0);
});

Deno.test("place-photos and brand_covers are both thumbable, other buckets are not", () => {
  assertEquals(extractThumbableObject("https://x.co/storage/v1/object/public/place-photos/p/0.jpg?v=1"), { bucket: "place-photos", objectPath: "p/0.jpg" });
  assertEquals(extractThumbableObject("https://x.co/storage/v1/object/public/brand_covers/b/g/a.png"), { bucket: "brand_covers", objectPath: "b/g/a.png" });
  assertEquals(extractThumbableObject("https://x.co/storage/v1/object/public/host-library/a.jpg"), null);
});
