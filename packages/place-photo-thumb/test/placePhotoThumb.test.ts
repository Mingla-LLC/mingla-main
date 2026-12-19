// @ts-nocheck
// Run with `node --experimental-strip-types --test` (explicit .ts import).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  getPlacePhotoThumbUrl,
  resolvePlacePhotoThumbSource,
  placePhotoThumbUri,
} from "../src/index.ts";

const BASE = "https://abc.supabase.co/storage/v1/object/public/place-photos";

describe("getPlacePhotoThumbUrl", () => {
  test("bucket URL becomes its _thumb.jpg sibling", () => {
    assert.equal(getPlacePhotoThumbUrl(`${BASE}/ChIJ123/0.jpg`), `${BASE}/ChIJ123/0_thumb.jpg`);
  });
  test("non-jpg original still maps to .jpg", () => {
    assert.equal(getPlacePhotoThumbUrl(`${BASE}/p/2.png`), `${BASE}/p/2_thumb.jpg`);
  });
  test("query string and fragment are preserved", () => {
    assert.equal(getPlacePhotoThumbUrl(`${BASE}/p/1.jpg?v=3#x`), `${BASE}/p/1_thumb.jpg?v=3#x`);
  });
  test("brand_covers images are thumbed the same way", () => {
    assert.equal(
      getPlacePhotoThumbUrl("https://abc.supabase.co/storage/v1/object/public/brand_covers/b1/gallery/x.png?v=1"),
      "https://abc.supabase.co/storage/v1/object/public/brand_covers/b1/gallery/x_thumb.jpg?v=1",
    );
  });
  test("non-bucket URLs are left alone", () => {
    assert.equal(getPlacePhotoThumbUrl("https://images.unsplash.com/photo-1.jpg"), null);
    assert.equal(getPlacePhotoThumbUrl("https://places.googleapis.com/v1/x/media"), null);
  });
  test("the __backfill_failed__ marker and empty inputs are left alone", () => {
    assert.equal(getPlacePhotoThumbUrl("__backfill_failed__"), null);
    assert.equal(getPlacePhotoThumbUrl(""), null);
    assert.equal(getPlacePhotoThumbUrl(null), null);
    assert.equal(getPlacePhotoThumbUrl(undefined), null);
  });
  test("an existing thumb is not thumbed twice", () => {
    assert.equal(getPlacePhotoThumbUrl(`${BASE}/p/0_thumb.jpg`), null);
  });
  test("never uses the render/image transformation endpoint", () => {
    assert.ok(!getPlacePhotoThumbUrl(`${BASE}/p/0.jpg`).includes("/render/image"));
  });
});

describe("resolvePlacePhotoThumbSource", () => {
  test("bucket URL: thumb first, original as the single fallback", () => {
    const s = resolvePlacePhotoThumbSource(`${BASE}/p/0.jpg`);
    assert.deepEqual(s, { uri: `${BASE}/p/0_thumb.jpg` });
  });
  test("non-bucket URL and marker pass through with no fallback", () => {
    assert.deepEqual(resolvePlacePhotoThumbSource("https://x.test/a.jpg"), { uri: "https://x.test/a.jpg" });
    assert.deepEqual(resolvePlacePhotoThumbSource("__backfill_failed__"), { uri: "__backfill_failed__" });
  });
  test("no URL returns null", () => {
    assert.equal(resolvePlacePhotoThumbSource("  "), null);
    assert.equal(resolvePlacePhotoThumbSource(undefined), null);
  });
});

describe("placePhotoThumbUri (thumb only, no second attempt)", () => {
  test("bucket URL gives the thumb", () => {
    assert.equal(placePhotoThumbUri(`${BASE}/p/0.jpg`), `${BASE}/p/0_thumb.jpg`);
  });
  test("non-bucket URL and marker pass through, no URL gives null", () => {
    assert.equal(placePhotoThumbUri("https://x.test/a.jpg"), "https://x.test/a.jpg");
    assert.equal(placePhotoThumbUri("__backfill_failed__"), "__backfill_failed__");
    assert.equal(placePhotoThumbUri(null), null);
  });
});
