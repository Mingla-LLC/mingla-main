// #4943 — off-bucket images and the failure marker are never thumbed and never fail a place.
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { processPlaceThumbs } from "./index.ts";

Deno.test("off-bucket and marker-only photo lists are skipped, not failed", async () => {
  const db = { storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: "x" } }) }) } };
  const r = await processPlaceThumbs(db as never, {
    id: "p1",
    stored_photo_urls: ["https://x.supabase.co/storage/v1/object/public/brand_covers/a.jpg", "__backfill_failed__"],
  });
  assertEquals(r.skipped, true);
  assertEquals(r.failedPhotos.length, 0);
});
