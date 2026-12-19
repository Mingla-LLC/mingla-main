// @ts-nocheck -- the test supplies a minimal host-component RN runtime.
// #4943 — small place photos: thumb first, the original once, never a loop.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("react-native", () => {
  const ReactLocal = require("react");
  return {
    Image: (props: any) => ReactLocal.createElement("Image", props),
    View: (props: any) => ReactLocal.createElement("View", props, props.children),
  };
});

const {
  PlaceThumbImage,
} = require("../../../../../packages/place-photo-thumb/src/PlaceThumbImage.tsx");

const BASE = "https://abc.supabase.co/storage/v1/object/public/place-photos";

function mount(el: any) {
  let r: any;
  act(() => {
    r = TestRenderer.create(el);
  });
  return r;
}
const image = (r: any) => r.root.findByType("Image");

describe("PlaceThumbImage", () => {
  it("shows the thumb first for a bucket URL", () => {
    const r = mount(<PlaceThumbImage uri={`${BASE}/p/0.jpg`} style={{ width: 48 }} />);
    expect(image(r).props.source).toEqual({ uri: `${BASE}/p/0_thumb.jpg` });
  });

  it("on error makes NO second request: the source stays the thumb and the caller hears the error", () => {
    const outer = jest.fn();
    const r = mount(<PlaceThumbImage uri={`${BASE}/p/0.jpg`} onError={outer} />);
    act(() => image(r).props.onError({}));
    expect(image(r).props.source).toEqual({ uri: `${BASE}/p/0_thumb.jpg` });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("passes non-bucket URLs and the failure marker through with no retry", () => {
    const outer = jest.fn();
    const r = mount(<PlaceThumbImage uri="https://images.unsplash.com/a.jpg" onError={outer} />);
    expect(image(r).props.source).toEqual({ uri: "https://images.unsplash.com/a.jpg" });
    act(() => image(r).props.onError({}));
    expect(image(r).props.source).toEqual({ uri: "https://images.unsplash.com/a.jpg" });
    expect(outer).toHaveBeenCalledTimes(1);
    const m = mount(<PlaceThumbImage uri="__backfill_failed__" />);
    expect(image(m).props.source).toEqual({ uri: "__backfill_failed__" });
  });

  it("with no URL keeps the box (empty View) instead of an empty Image", () => {
    const r = mount(<PlaceThumbImage uri={null} style={{ width: 60 }} />);
    expect(r.root.findAllByType("Image")).toHaveLength(0);
    expect(r.root.findByType("View").props.style).toEqual({ width: 60 });
  });
});
