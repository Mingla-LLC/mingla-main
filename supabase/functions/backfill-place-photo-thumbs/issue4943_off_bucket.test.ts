// #4943 — the marker and URLs outside our storage are skipped (the database gate keeps such places from being
// served); both of our image buckets are thumbed.
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  classifyThumbFailure,
  decideThumbTerminalState,
  extractThumbableObject,
  MAX_EDGE_DECODE_BYTES,
  processPlaceThumbs,
} from "./index.ts";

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

// #4943 — an original too heavy for the edge decoder is a permanent failure, so the place goes
// terminal on its first attempt instead of killing the invocation (HTTP 546) in a loop.
Deno.test("original_too_large_for_edge is permanent and terminal immediately", () => {
  assertEquals(classifyThumbFailure("original_too_large_for_edge_3912004"), "permanent");
  const d = decideThumbTerminalState(["original_too_large_for_edge_3912004"], 0);
  assertEquals(d.terminal, true);
  assertEquals(d.attempts, 1);
  assertEquals(d.reason, "permanent: original_too_large_for_edge_3912004");
});

Deno.test("the edge decode cap admits every Google photo seen and refuses a 3 MB phone photo", () => {
  // Largest Google place photo seen in 60 days of production: 1,924,542 bytes.
  assertEquals(MAX_EDGE_DECODE_BYTES >= 1_924_542, true);
  // The 546 killers were 2.9–4 MB phone photos.
  assertEquals(MAX_EDGE_DECODE_BYTES < 2_900_000, true);
});
