// @ts-nocheck
// Run with `node --experimental-strip-types --test` (explicit .ts import).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  getPlacePhotoThumbUrl,
  resolvePlacePhotoThumbSource,
  pickPlacePhotoUri,
  shouldRetryWithOriginal,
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
    assert.deepEqual(s, { uri: `${BASE}/p/0_thumb.jpg`, fallbackUri: `${BASE}/p/0.jpg` });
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

describe("retry-the-original-once rule", () => {
  const s = resolvePlacePhotoThumbSource(`${BASE}/p/0.jpg`);
  test("thumb shown first, original after the first failure", () => {
    assert.equal(pickPlacePhotoUri(s, false), s.uri);
    assert.equal(pickPlacePhotoUri(s, true), s.fallbackUri);
  });
  test("exactly one retry: a second failure never retries again", () => {
    assert.equal(shouldRetryWithOriginal(s, false), true);
    assert.equal(shouldRetryWithOriginal(s, true), false);
  });
  test("pass-through sources never retry", () => {
    const p = resolvePlacePhotoThumbSource("https://x.test/a.jpg");
    assert.equal(shouldRetryWithOriginal(p, false), false);
    assert.equal(pickPlacePhotoUri(p, true), "https://x.test/a.jpg");
  });
  test("null source", () => {
    assert.equal(pickPlacePhotoUri(null, true), null);
    assert.equal(shouldRetryWithOriginal(null, false), false);
  });
});
