// @ts-nocheck
// #4943 - same cases as packages/place-photo-thumb/test, run by the required mingla-business jest gate.
import {
  getPlacePhotoThumbUrl,
  resolvePlacePhotoThumbSource,
  pickPlacePhotoUri,
  shouldRetryWithOriginal,
} from "../../../../../packages/place-photo-thumb/src/index.ts";

const BASE = "https://abc.supabase.co/storage/v1/object/public/place-photos";

describe("getPlacePhotoThumbUrl", () => {
  it("bucket URL becomes its _thumb.jpg sibling", () => {
    expect(getPlacePhotoThumbUrl(`${BASE}/ChIJ123/0.jpg`)).toEqual(`${BASE}/ChIJ123/0_thumb.jpg`);
  });
  it("non-jpg original still maps to .jpg", () => {
    expect(getPlacePhotoThumbUrl(`${BASE}/p/2.png`)).toEqual(`${BASE}/p/2_thumb.jpg`);
  });
  it("query string and fragment are preserved", () => {
    expect(getPlacePhotoThumbUrl(`${BASE}/p/1.jpg?v=3#x`)).toEqual(`${BASE}/p/1_thumb.jpg?v=3#x`);
  });
  it("non-bucket URLs are left alone", () => {
    expect(getPlacePhotoThumbUrl("https://images.unsplash.com/photo-1.jpg")).toEqual(null);
    expect(getPlacePhotoThumbUrl("https://places.googleapis.com/v1/x/media")).toEqual(null);
  });
  it("the __backfill_failed__ marker and empty inputs are left alone", () => {
    expect(getPlacePhotoThumbUrl("__backfill_failed__")).toEqual(null);
    expect(getPlacePhotoThumbUrl("")).toEqual(null);
    expect(getPlacePhotoThumbUrl(null)).toEqual(null);
    expect(getPlacePhotoThumbUrl(undefined)).toEqual(null);
  });
  it("an existing thumb is not thumbed twice", () => {
    expect(getPlacePhotoThumbUrl(`${BASE}/p/0_thumb.jpg`)).toEqual(null);
  });
  it("never uses the render/image transformation endpoint", () => {
    expect(getPlacePhotoThumbUrl(`${BASE}/p/0.jpg`).includes("/render/image")).toBe(false);
  });
});

describe("resolvePlacePhotoThumbSource", () => {
  it("bucket URL: thumb first, original as the single fallback", () => {
    const s = resolvePlacePhotoThumbSource(`${BASE}/p/0.jpg`);
    expect(s).toEqual({ uri: `${BASE}/p/0_thumb.jpg`, fallbackUri: `${BASE}/p/0.jpg` });
  });
  it("non-bucket URL and marker pass through with no fallback", () => {
    expect(resolvePlacePhotoThumbSource("https://x.test/a.jpg")).toEqual({ uri: "https://x.test/a.jpg" });
    expect(resolvePlacePhotoThumbSource("__backfill_failed__")).toEqual({ uri: "__backfill_failed__" });
  });
  it("no URL returns null", () => {
    expect(resolvePlacePhotoThumbSource("  ")).toEqual(null);
    expect(resolvePlacePhotoThumbSource(undefined)).toEqual(null);
  });
});

describe("retry-the-original-once rule", () => {
  const s = resolvePlacePhotoThumbSource(`${BASE}/p/0.jpg`);
  it("thumb shown first, original after the first failure", () => {
    expect(pickPlacePhotoUri(s, false)).toEqual(s.uri);
    expect(pickPlacePhotoUri(s, true)).toEqual(s.fallbackUri);
  });
  it("exactly one retry: a second failure never retries again", () => {
    expect(shouldRetryWithOriginal(s, false)).toEqual(true);
    expect(shouldRetryWithOriginal(s, true)).toEqual(false);
  });
  it("pass-through sources never retry", () => {
    const p = resolvePlacePhotoThumbSource("https://x.test/a.jpg");
    expect(shouldRetryWithOriginal(p, false)).toEqual(false);
    expect(pickPlacePhotoUri(p, true)).toEqual("https://x.test/a.jpg");
  });
  it("null source", () => {
    expect(pickPlacePhotoUri(null, true)).toEqual(null);
    expect(shouldRetryWithOriginal(null, false)).toEqual(false);
  });
});
