// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 (delta 2) — ONE hero sequence: the cover, then the gallery, then the
// stop (or trip-day) photos. Explorer's three sheets and ParallaxCoverShell (buyer
// web /e/ /exp/ /t/, Host's preview) all ask the one builder, so the row order is
// the same everywhere. The swipe step clamps at both ends.
//
// MINGLA-INVARIANT: I-4921-ONE-HERO-SEQUENCE | issue #4921 | one helper builds the hero order (cover, gallery, then stop photos); no sheet builds it itself
//
// FAILS-ON-REVERT: build [cover, ...gallery] in a sheet or the shell again -> the
// source gate fails; drop the dedupe / the cap / the video exclusion -> the matching
// adversarial case fails; wrap the swipe step -> the clamp case fails.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_hero_sequence.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  buildOfferingHeroSequence,
  heroGalleryItems,
  heroDragOffset,
  heroSwipeDirection,
  heroSwipeIntent,
  HERO_SEQUENCE_CAP,
  nextHeroIndex,
} from "../offeringHeroSequence.ts";
import {
  dayPhotoViewerRequest,
  heroPhotoViewerRequest,
  stopPhotoViewerRequest,
} from "../offeringPhotoViewer.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
// Line-based: a `/*` inside a line comment must not hide code from a block regex.
const code = (src: string): string =>
  src.split("\n").filter((l) => !/^\s*(\/\/|\{\/\*|\*|\/\*)/.test(l)).join("\n");

const COVER = { url: "https://c/v.mp4", type: "video" as const };
const konpa = () =>
  buildOfferingHeroSequence({
    cover: COVER,
    gallery: [],
    stopMedia: [
      {
        stopIndex: 0,
        order: 0,
        media: [1, 2, 3, 4].map((n) => ({ url: `https://c/s${n}.jpg`, type: "image" })),
      },
    ],
  });

Deno.test("happy: the order is cover, gallery, then stop photos by stopOrder", () => {
  const seq = buildOfferingHeroSequence({
    cover: COVER,
    gallery: [{ url: "https://c/g1.jpg" }, { url: "https://c/g2.jpg", type: "gif" }],
    stopMedia: [
      { stopIndex: 1, order: 1, media: [{ url: "https://c/b1.jpg", type: "image" }] },
      { stopIndex: 0, order: 0, media: [{ url: "https://c/a1.jpg", type: "image" }, { url: "https://c/a2.jpg", type: "image" }] },
    ],
  });
  assertEquals(seq.map((i) => i.url), [
    "https://c/v.mp4", "https://c/g1.jpg", "https://c/g2.jpg", "https://c/a1.jpg", "https://c/a2.jpg", "https://c/b1.jpg",
  ]);
  assertEquals(seq.map((i) => i.source), ["cover", "gallery", "gallery", "stop", "stop", "stop"]);
  assertEquals(seq[2].type, "gif");
  assertEquals(seq[3].stopIndex, 0);
  assertEquals(seq[5].stopIndex, 1);
});

Deno.test("happy: Afro Konpa is a row of 5 (the video, then its 4 stop photos)", () => {
  const seq = konpa();
  assertEquals(seq.length, 5);
  assertEquals(seq[0].type, "video");
  assertEquals(heroGalleryItems(seq).length, 4);
  assertEquals(heroGalleryItems(seq)[0].stopIndex, 0);
});

Deno.test("adversarial: a duplicate url is kept once, first occurrence wins, and a stop photo equal to the cover or a gallery url is dropped", () => {
  const seq = buildOfferingHeroSequence({
    cover: { url: "https://c/p.jpg", type: "image" },
    gallery: [{ url: "  https://c/g.jpg " }, { url: "https://c/g.jpg" }, { url: "https://c/p.jpg" }],
    stopMedia: [{ stopIndex: 0, order: 0, media: [{ url: "https://c/g.jpg", type: "image" }, { url: "https://c/s.jpg", type: "image" }] }],
  });
  assertEquals(seq.map((i) => i.url), ["https://c/p.jpg", "https://c/g.jpg", "https://c/s.jpg"]);
  assertEquals(seq[1].source, "gallery");
});

Deno.test("adversarial: stop and day videos are excluded (one video plays at a time)", () => {
  const seq = buildOfferingHeroSequence({
    cover: COVER,
    stopMedia: [{ stopIndex: 0, order: 0, media: [{ url: "https://c/s.mp4", type: "video" }, { url: "https://c/s.jpg", type: "image" }] }],
  });
  assertEquals(seq.map((i) => i.url), ["https://c/v.mp4", "https://c/s.jpg"]);
});

Deno.test("adversarial: the cap is 20, anything past it is not in the hero", () => {
  const media = Array.from({ length: 40 }, (_, n) => ({ url: `https://c/${n}.jpg`, type: "image" }));
  const seq = buildOfferingHeroSequence({ cover: COVER, stopMedia: [{ stopIndex: 0, order: 0, media }] });
  assertEquals(HERO_SEQUENCE_CAP, 20);
  assertEquals(seq.length, 20);
});

Deno.test("adversarial: empty or invalid urls are dropped; a null cover is still index 0", () => {
  const seq = buildOfferingHeroSequence({
    cover: { url: null, type: null },
    gallery: [{ url: "" }, { url: "   " }, { url: 42 }, { url: null }, { url: "https://c/g.jpg" }],
    stopMedia: [{ stopIndex: 0, order: 0, media: [{ url: undefined, type: "image" }, { url: "", type: "image" }] }],
  });
  assertEquals(seq.length, 2);
  assertEquals(seq[0].url, null);
  assertEquals(seq[0].source, "cover");
  assertEquals(seq[1].url, "https://c/g.jpg");
  assertEquals(heroGalleryItems(seq).length, 1, "a null cover never becomes a gallery item");
});

Deno.test("adversarial: a trip's day photos keep day order; absent stopMedia is the old cover plus gallery", () => {
  const trip = buildOfferingHeroSequence({
    cover: { url: "https://c/c.jpg", type: "image" },
    stopMedia: [
      { stopIndex: 1, order: 2, media: [{ url: "https://c/d2.jpg", type: "image" }] },
      { stopIndex: 0, order: 1, media: [{ url: "https://c/d1.jpg", type: "image" }] },
    ],
  });
  assertEquals(trip.map((i) => i.url), ["https://c/c.jpg", "https://c/d1.jpg", "https://c/d2.jpg"]);
  const plain = buildOfferingHeroSequence({ cover: COVER, gallery: [{ url: "https://c/g.jpg" }] });
  assertEquals(plain.map((i) => i.url), ["https://c/v.mp4", "https://c/g.jpg"]);
});

Deno.test("nextHeroIndex clamps at both ends and never wraps", () => {
  assertEquals(nextHeroIndex(0, 5, -1), 0);
  assertEquals(nextHeroIndex(4, 5, 1), 4);
  assertEquals(nextHeroIndex(0, 5, 1), 1);
  assertEquals(nextHeroIndex(3, 5, -1), 2);
  assertEquals(nextHeroIndex(9, 5, 1), 4, "a stale index is clamped first");
  assertEquals(nextHeroIndex(0, 0, 1), 0);
});

Deno.test("swipe release: past 0.2 x width or 500 pt/s turns a page, otherwise it settles back", () => {
  assertEquals(heroSwipeDirection({ translationX: -81, velocityX: 0, width: 400 }), 1);
  assertEquals(heroSwipeDirection({ translationX: 81, velocityX: 0, width: 400 }), -1);
  assertEquals(heroSwipeDirection({ translationX: -79, velocityX: 0, width: 400 }), 0);
  assertEquals(heroSwipeDirection({ translationX: -10, velocityX: -600, width: 400 }), 1);
  assertEquals(heroSwipeDirection({ translationX: 10, velocityX: 600, width: 400 }), -1);
  assertEquals(heroSwipeDirection({ translationX: 10, velocityX: 400, width: 400 }), 0);
});

Deno.test("photo viewer requests: a stop opens that stop's images at the tapped one, the cover opens pictures only", () => {
  const stop = { placeName: "Kizomba Studio", media: [
    { url: "https://c/a.jpg", type: "image" }, { url: "https://c/b.mp4", type: "video" }, { url: "https://c/c.jpg", type: "image" },
  ] };
  const req = stopPhotoViewerRequest(stop, 0, 1);
  assertEquals(req, { images: ["https://c/a.jpg", "https://c/c.jpg"], index: 1, title: "Stop 1 · Kizomba Studio" });
  assertEquals(stopPhotoViewerRequest({ placeName: null, media: [] }, 0, 0), null);
  assertEquals(stopPhotoViewerRequest({ placeName: null, media: stop.media }, 1, 99)?.index, 1, "index is clamped");
  assertEquals(stopPhotoViewerRequest({ placeName: "  ", media: stop.media }, 1, 0)?.title, "Stop 2");
  assertEquals(
    dayPhotoViewerRequest({ ordinal: 1, title: "Arrival", media: [{ url: "https://c/d.jpg", type: "image" }] }, 0),
    { images: ["https://c/d.jpg"], index: 0, title: "Day 1 · Arrival" },
  );
  const seq = konpa();
  assertEquals(heroPhotoViewerRequest(seq, 0), null, "the video page opens nothing");
  const onPhoto = heroPhotoViewerRequest(seq, 2);
  assertEquals(onPhoto?.images.length, 4);
  assertEquals(onPhoto?.index, 1);
  assertEquals(onPhoto?.title, null);
});

Deno.test("I-4921-ONE-HERO-SEQUENCE source gate: no sheet and not the shell builds [cover, ...gallery] itself", () => {
  const files = [
    "../ParallaxCoverShell.tsx",
    "../../../app-mobile/src/screens/Event/ConsumerEventDetailScreen.tsx",
    "../../../app-mobile/src/screens/Experience/ConsumerExperienceDetailScreen.tsx",
    "../../../app-mobile/src/screens/Trip/ConsumerTripDetailScreen.tsx",
  ];
  for (const rel of files) {
    const src = code(read(rel));
    assert(/buildOfferingHeroSequence\(/.test(src), `${rel} asks the owner`);
    assert(!/\[\s*cover[A-Za-z]*\s*,\s*\.\.\.\s*(coverGallery|gallery|galleryImages)\s*\]/.test(src), `${rel} must not build [cover, ...gallery]`);
    assert(!/\.\.\.\s*(coverGallery|galleryImages)\b/.test(src), `${rel} must not spread the gallery into a sequence`);
  }
  // the three sheets pass the sequence to the pager and row, never the raw gallery
  for (const rel of files.slice(1)) {
    const src = code(read(rel));
    assert(/gallery=\{heroGallery\}/.test(src), `${rel} pager/row get the hero gallery`);
    assert(!/gallery=\{coverGallery\}/.test(src), `${rel} must not pass the raw cover gallery`);
  }
  // the shell takes stop / day photos as a new optional input
  const shell = code(read("../ParallaxCoverShell.tsx"));
  assert(/heroStopMedia\?:\s*ReadonlyArray<HeroStopMediaGroup>/.test(shell));
  // Host's preview and the buyer web pages share the same order
  assert(/heroStopMedia=\{heroStopMedia\}/.test(code(read("../../../mingla-business/src/components/experience/ExperiencePreview.tsx"))));
  assert(/heroStopMedia=\{heroStopMedia\}/.test(code(read("../../../mingla-business/src/components/trip/TripPreview.tsx"))));
});

Deno.test("source gate: the row shows from 2 items and scrolls itself to the active card", () => {
  const row = code(read("../CoverGalleryRow.tsx"));
  assert(/if \(gallery\.length < 1\) return null;/.test(row), "hidden for a single item");
  assert(/scrollRef\.current\?\.scrollTo\(\{ x, y: 0, animated: !reduceMotion \}\)/.test(row));
  assert(/\[activeIndex, reduceMotion, variant\]/.test(row));
});

Deno.test("claim / decline: only a clearly sideways drag is claimed; a vertical drag stays with the sheet", () => {
  assertEquals(heroSwipeIntent({ dx: 16, dy: 0 }), "claim");
  assertEquals(heroSwipeIntent({ dx: -30, dy: 8 }), "claim");
  assertEquals(heroSwipeIntent({ dx: -30, dy: 10 }), "claim", "10 pt up or down is still sideways intent");
  assertEquals(heroSwipeIntent({ dx: 15, dy: 0 }), "wait", "under 16 pt sideways never pages");
  assertEquals(heroSwipeIntent({ dx: 3, dy: 11 }), "decline", "vertical first goes to the sheet");
  assertEquals(heroSwipeIntent({ dx: 0, dy: -40 }), "decline");
  assertEquals(heroSwipeIntent({ dx: 40, dy: 25 }), "decline", "a diagonal is not claimed");
  assertEquals(heroSwipeIntent({ dx: 2, dy: 2 }), "wait");
});

Deno.test("the cover follows the finger 1:1, and 0.3x at the first and last page (edge resistance)", () => {
  assertEquals(heroDragOffset({ dx: -100, index: 1, count: 5 }), -100);
  assertEquals(heroDragOffset({ dx: 100, index: 1, count: 5 }), 100);
  assertEquals(heroDragOffset({ dx: 100, index: 0, count: 5 }), 30, "no previous page");
  assertEquals(heroDragOffset({ dx: -100, index: 0, count: 5 }), -100, "page 0 has a next page");
  assertEquals(heroDragOffset({ dx: -100, index: 4, count: 5 }), -30, "no next page");
  assertEquals(heroDragOffset({ dx: 100, index: 4, count: 5 }), 100);
});

Deno.test("source gate: the surface is a gesture-handler Pan with the claim rule, settles in 320 ms, and honours reduce motion", () => {
  // #4921 SC-22: rebuilt on react-native-gesture-handler (a PanResponder lost
  // every swipe to the gorhom sheet's native Pan). The claim rule is the same
  // numbers heroSwipeIntent uses: 16 pt sideways activates, 10 pt up or down fails.
  const src = code(read("../../../app-mobile/src/components/offering/HeroSwipeSurface.tsx"));
  assert(!/PanResponder/.test(src), "no JS responder left");
  assert(/Gesture\.Pan\(\)/.test(src));
  assert(/\.activeOffsetX\(\[-HERO_CLAIM_DX, HERO_CLAIM_DX\]\)/.test(src), "16 pt sideways activates");
  assert(/\.failOffsetY\(\[-HERO_DECLINE_DY, HERO_DECLINE_DY\]\)/.test(src), "10 pt vertical hands the touch to the sheet");
  assert(/\.runOnJS\(true\)/.test(src), "callbacks on the JS thread: no worklet can throw on the UI thread");
  assert(/dragX\.setValue\(heroDragOffset\(\{ dx: event\.translationX, index, count \}\)\)/.test(src), "live follow with edge resistance");
  assert(/SETTLE_MS = 320/.test(src) && /Easing\.bezier\(0\.33, 1, 0\.68, 1\)/.test(src));
  // #4921 P1-1: the settle is JS-driven (a native-settled value reset from JS left iOS drawing a stale cover).
  assert(/useNativeDriver: false/.test(src) && !/useNativeDriver: true/.test(src));
  assert(/if \(reduceMotion\) \{\s*\n\s*dragX\.setValue\(value\);/.test(src), "reduce motion: instant settle");
  assert(/settleTo\(0\); \/\/ under the threshold, or at an end: snap back/.test(src));
  assert(/settleTo\(direction === 1 \? -width : width, \(\) => onIndexChange\(next\)\)/.test(src));
  const pager = code(read("../CoverGalleryPager.tsx"));
  assert(/dragX\?: Animated\.Value/.test(pager) && /drag\.setValue\(0\)/.test(pager), "the pager draws the drag and resets it on commit");
});
