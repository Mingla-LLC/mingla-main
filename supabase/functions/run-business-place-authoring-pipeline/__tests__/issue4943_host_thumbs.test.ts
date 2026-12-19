// #4943 — venue writes only mirror an own-storage hero photo into the place's photos, and refuse a
// newly added own-storage photo whose device-made thumbnail is missing.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  brandCoverThumbUrl,
  heroPhotoForStoredList,
  photosMissingThumbs,
} from "../index.ts";
import { buildThumbPathFromObjectPath } from "../../backfill-place-photo-thumbs/index.ts";

const BRAND = "3c7ebebf-7249-45a2-8b0b-c6b5ec319ec0";
const OTHER = "7fc38fd8-13e2-4af7-b191-09fd02ce7992";
const BASE = "https://x.supabase.co/storage/v1/object/public/brand_covers";

Deno.test("hero: a video or a provider link is never a place photo", () => {
  assertEquals(heroPhotoForStoredList("video", `${BASE}/${BRAND}/cover/a.mp4`, BRAND), null);
  assertEquals(heroPhotoForStoredList("image", "https://images.pexels.com/photos/1/a.jpg", BRAND), null);
  assertEquals(heroPhotoForStoredList("gif", "https://media.giphy.com/media/x/giphy.gif", BRAND), null);
  assertEquals(heroPhotoForStoredList(null, `${BASE}/${BRAND}/cover/a.jpg`, BRAND), null);
  assertEquals(heroPhotoForStoredList("image", "", BRAND), null);
});

Deno.test("hero: this brand's own image or gif is the place photo; another brand's is not", () => {
  const own = `${BASE}/${BRAND}/cover/a.jpg`;
  assertEquals(heroPhotoForStoredList("image", own, BRAND), own);
  assertEquals(heroPhotoForStoredList("gif", `${BASE}/${BRAND}/cover/b.gif`, BRAND), `${BASE}/${BRAND}/cover/b.gif`);
  assertEquals(heroPhotoForStoredList("image", `${BASE}/${OTHER}/cover/a.jpg`, BRAND), null);
});

Deno.test("brandCoverThumbUrl follows the server's buildThumbPathFromObjectPath rule", () => {
  for (const objectPath of [`${BRAND}/gallery/abc.png`, `${BRAND}/cover/x.y.jpeg`, `${BRAND}/gallery/noext`]) {
    assertEquals(brandCoverThumbUrl(`${BASE}/${objectPath}`), `${BASE}/${buildThumbPathFromObjectPath(objectPath)}`);
  }
  assertEquals(brandCoverThumbUrl("https://x.supabase.co/storage/v1/object/public/place-photos/p/0.jpg"), null);
  assertEquals(brandCoverThumbUrl("not a url"), null);
});

Deno.test("photosMissingThumbs skips prior photos and non-brand_covers URLs, reports a missing one", async () => {
  const kept = `${BASE}/${BRAND}/gallery/kept.jpg`;
  const ok = `${BASE}/${BRAND}/gallery/ok.jpg`;
  const missing = `${BASE}/${BRAND}/gallery/missing.jpg`;
  const google = "https://x.supabase.co/storage/v1/object/public/place-photos/p/0.jpg";
  const asked: string[] = [];
  const result = await photosMissingThumbs([kept, ok, missing, google], [kept], async (url) => {
    asked.push(url);
    return url !== `${BASE}/${BRAND}/gallery/missing_thumb.jpg`;
  });
  assertEquals(result, [missing]);
  assertEquals(asked, [`${BASE}/${BRAND}/gallery/ok_thumb.jpg`, `${BASE}/${BRAND}/gallery/missing_thumb.jpg`]);
  assertEquals(await photosMissingThumbs([kept], [kept], async () => false), []);
});
