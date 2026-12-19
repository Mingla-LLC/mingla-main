// @ts-nocheck
// #4943 - same cases as packages/place-photo-thumb/test, run by the required mingla-business jest gate.
import {
  getPlacePhotoThumbUrl,
  resolvePlacePhotoThumbSource,
  placePhotoThumbUri,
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
  it("brand_covers images are thumbed the same way", () => {
    expect(
      getPlacePhotoThumbUrl("https://abc.supabase.co/storage/v1/object/public/brand_covers/b1/gallery/x.png?v=1"),
    ).toEqual("https://abc.supabase.co/storage/v1/object/public/brand_covers/b1/gallery/x_thumb.jpg?v=1");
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
    expect(s).toEqual({ uri: `${BASE}/p/0_thumb.jpg` });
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

describe("placePhotoThumbUri (thumb only, no second attempt)", () => {
  it("bucket URL gives the thumb", () => {
    expect(placePhotoThumbUri(`${BASE}/p/0.jpg`)).toEqual(`${BASE}/p/0_thumb.jpg`);
  });
  it("non-bucket URL and marker pass through, no URL gives null", () => {
    expect(placePhotoThumbUri("https://x.test/a.jpg")).toEqual("https://x.test/a.jpg");
    expect(placePhotoThumbUri("__backfill_failed__")).toEqual("__backfill_failed__");
    expect(placePhotoThumbUri(null)).toEqual(null);
  });
});
