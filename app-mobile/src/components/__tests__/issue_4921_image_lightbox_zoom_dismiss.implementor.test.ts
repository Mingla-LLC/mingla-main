// @ts-nocheck — Deno runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// issue #4921 (delta 2) — ImageLightbox is the Explorer's one full-screen photo
// viewer (chat, support and the venue card already use it). It gains, with no API
// change for those callers: pinch zoom 1x to 4x, double-tap 1x <-> 2.5x, swipe
// down to close (1x only, past 120 pt or 800 pt/s, the black fades with the
// drag), an i18n count "2 of 4", an optional title, and screen-reader support.
//
// MINGLA-INVARIANT: I-4921-STOP-PHOTOS-OPEN-FULL-SCREEN | issue #4921 | every Explorer sheet that shows stop or day photos passes the press callback, so a tapped photo opens full screen and swipes
// A stop (or trip-day) photo opens full screen: each Explorer sheet that mounts
// ExperienceOfferingBody or TripOfferingBody passes the press callback.
//
// FAILS-ON-REVERT: let swipe-down close while zoomed -> the math case fails; drop
// onRequestClose / accessibilityViewIsModal / the Modal -> the source gate fails;
// drop a sheet's callback -> the invariant fails.
//
// Run: deno test --allow-read --no-check app-mobile/src/components/__tests__/issue_4921_image_lightbox_zoom_dismiss.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  LIGHTBOX_DISMISS_DISTANCE,
  LIGHTBOX_DISMISS_VELOCITY,
  clampLightboxZoom,
  lightboxBackdropOpacity,
  lightboxDismissEnabled,
  lightboxPagingEnabled,
  lightboxPanLimit,
  nextLightboxDoubleTapZoom,
  shouldDismissLightbox,
} from "../imageLightboxMath.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const code = (src: string): string =>
  src.split("\n").filter((l) => !/^\s*(\/\/|\{\/\*|\*|\/\*)/.test(l)).join("\n");

Deno.test("zoom: pinch is clamped to 1x..4x and double-tap toggles 1x and 2.5x", () => {
  assertEquals(clampLightboxZoom(0.4), 1);
  assertEquals(clampLightboxZoom(2), 2);
  assertEquals(clampLightboxZoom(9), 4);
  assertEquals(clampLightboxZoom(NaN), 1);
  assertEquals(nextLightboxDoubleTapZoom(1), 2.5);
  assertEquals(nextLightboxDoubleTapZoom(2.5), 1);
  assertEquals(nextLightboxDoubleTapZoom(4), 1);
});

Deno.test("swipe-down: past 120 pt or 800 pt/s closes at 1x; short and slow springs back", () => {
  assertEquals(LIGHTBOX_DISMISS_DISTANCE, 120);
  assertEquals(LIGHTBOX_DISMISS_VELOCITY, 800);
  assertEquals(shouldDismissLightbox({ translationY: 121, velocityY: 0, zoom: 1 }), true);
  assertEquals(shouldDismissLightbox({ translationY: 20, velocityY: 801, zoom: 1 }), true);
  assertEquals(shouldDismissLightbox({ translationY: 119, velocityY: 799, zoom: 1 }), false);
  assertEquals(shouldDismissLightbox({ translationY: -300, velocityY: -900, zoom: 1 }), false, "upward never closes");
});

Deno.test("adversarial: swipe-down and paging are OFF while zoomed above 1x", () => {
  assertEquals(shouldDismissLightbox({ translationY: 400, velocityY: 2000, zoom: 2.5 }), false);
  assertEquals(shouldDismissLightbox({ translationY: 400, velocityY: 2000, zoom: 1.01 }), false);
  assertEquals(lightboxDismissEnabled(2.5), false);
  assertEquals(lightboxDismissEnabled(1), true);
  assertEquals(lightboxPagingEnabled(2.5), false);
  assertEquals(lightboxPagingEnabled(1), true);
});

Deno.test("the black fades 1 -> 0.3 over a 300 pt drag and never below", () => {
  assertEquals(lightboxBackdropOpacity(0), 1);
  assertEquals(lightboxBackdropOpacity(-50), 1);
  assertEquals(lightboxBackdropOpacity(300), 0.3);
  assertEquals(lightboxBackdropOpacity(900), 0.3);
  assert(lightboxBackdropOpacity(150) > 0.3 && lightboxBackdropOpacity(150) < 1);
  assertEquals(lightboxPanLimit(400, 1), 0);
  assertEquals(lightboxPanLimit(400, 2.5), 300);
});

Deno.test("source gate: still a Modal that closes on Android Back, with a modal accessibility root", () => {
  const src = code(read("../ImageLightbox.tsx"));
  assert(/<Modal\b/.test(src));
  assert(/onRequestClose=\{onClose\}/.test(src), "Android Back calls onClose");
  assert(/<View style=\{styles\.overlay\} accessibilityViewIsModal>/.test(src));
  assert(/<GestureHandlerRootView style=\{styles\.root\}>/.test(src), "gestures inside an Android Modal need their own root");
  assert(/accessibilityRole="adjustable"/.test(src) && /accessibilityActions=\{\[\{ name: 'increment' \}, \{ name: 'decrement' \}\]\}/.test(src));
  assert(/AccessibilityInfo\.announceForAccessibility\(pageLabel\(currentIndex\)\)/.test(src));
  assert(/useWindowDimensions\(\)/.test(src) && !/Dimensions\.get\('window'\)/.test(src), "live window size, not a module constant");
  assert(/Math\.abs\(index - currentIndex\) <= 1 \?/.test(src), "the +-1 lazy decode window is kept");
  assert(/scrollEnabled=\{!zoomed\}/.test(src), "paging off while zoomed");
  assert(/\.enabled\(!zoomed\)\s*\n\s*\.activeOffsetY\(20\)\s*\n\s*\.failOffsetX\(\[-15, 15\]\)/.test(src), "swipe-down config");
  assert(/Gesture\.Tap\(\)\s*\n\s*\.numberOfTaps\(2\)/.test(src), "double-tap");
  assert(/Gesture\.Pinch\(\)/.test(src));
  assert(/`Photo \$\{index \+ 1\} of \$\{images\.length\}`/.test(src), "page label");
});

Deno.test("the count is the i18n string and every locale carries the key", () => {
  const src = code(read("../ImageLightbox.tsx"));
  assert(/t\('modals:image_lightbox\.position', \{ index: currentIndex \+ 1, total: images\.length \}\)/.test(src));
  assert(!/\{currentIndex \+ 1\}\/\{images\.length\}/.test(src), "the old 1/4 text is gone");
  const dir = new URL("../../i18n/locales/", import.meta.url);
  let count = 0;
  for (const entry of Deno.readDirSync(dir)) {
    if (!entry.isDirectory) continue;
    const json = JSON.parse(Deno.readTextFileSync(new URL(`${entry.name}/modals.json`, dir)));
    assertEquals(json.image_lightbox.position, "{{index}} of {{total}}", entry.name);
    count += 1;
  }
  assertEquals(count, 29);
  // the title line: one line, ellipsis, clear of the close button
  assert(/numberOfLines=\{1\}/.test(src));
  assert(/right: 72/.test(src));
});

Deno.test("existing callers pass none of the new props", () => {
  for (const rel of [
    "../MessageInterface.tsx",
    "../support/SupportThreadScreen.tsx",
    "../expandedCard/PlaceGallery.tsx",
    "../expandedCard/EventDetailLayout.tsx",
    "../ExpandedCardModal.tsx",
  ]) {
    const src = code(read(rel));
    const at = src.indexOf("<ImageLightbox");
    if (at < 0) continue; // a caller that only imports the type
    const tag = src.slice(at, src.indexOf("/>", at));
    assert(!/\btitle=/.test(tag), `${rel}: no title prop`);
  }
});

Deno.test("I-4921-STOP-PHOTOS-OPEN-FULL-SCREEN: each Explorer sheet that mounts a body passes the press callback", () => {
  const experience = code(read("../../screens/Experience/ConsumerExperienceDetailScreen.tsx"));
  const trip = code(read("../../screens/Trip/ConsumerTripDetailScreen.tsx"));
  assert(/<ExperienceOfferingBody\s*\n\s*onStopImagePress=\{handleStopImagePress\}/.test(experience));
  assert(/<TripOfferingBody\s*\n\s*onDayImagePress=\{handleDayImagePress\}/.test(trip));
  // the request is that stop's / that day's images only, opened at the tapped one
  assert(/stopPhotoViewerRequest\(stop, stopIndex, imageIndex\)/.test(experience));
  assert(/dayPhotoViewerRequest\(day, imageIndex\)/.test(trip));
  // the viewer opens over the sheet and closes by clearing the request
  for (const src of [experience, trip]) {
    assert(/<ImageLightbox\s*\n\s*visible=\{photoViewer !== null\}/.test(src));
  }
});
