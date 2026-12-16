// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 (delta 2) — a stop (or trip-day) photo opens full screen. With
// `onImagePress`, each IMAGE tile is a Pressable that reports its index among the
// images; without it the tiles are exactly as before; video tiles are unchanged.
// StopSpine and DayByDay thread the callback up to the bodies, and every surface
// that mounts a body passes it.
//
// (The invariant I-4921-STOP-PHOTOS-OPEN-FULL-SCREEN is declared beside its
// Explorer gate, in app-mobile/src/components/__tests__/
// issue_4921_image_lightbox_zoom_dismiss.implementor.test.ts; the gate below also
// covers Host and buyer web.)
//
// FAILS-ON-REVERT: drop a callback thread, or a sheet / preview that mounts a body
// without it, and the matching gate fails.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_stop_photo_press.implementor.test.ts
import { assert } from "https://deno.land/std@0.224.0/assert/mod.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const code = (src: string): string =>
  src.split("\n").filter((l) => !/^\s*(\/\/|\{\/\*|\*|\/\*)/.test(l)).join("\n");

Deno.test("CountAwareGallery: an image tile is pressable only with onImagePress, and reports its image index", () => {
  const src = code(read("../CountAwareGallery.tsx"));
  assert(/onImagePress\?: \(imageIndex: number\) => void;/.test(src));
  const press = src.slice(src.indexOf("if (onImagePress !== undefined) {"), src.indexOf("return (\n      <OfferingRoutedImage\n        key={`item-${index}`}"));
  assert(press.length > 100, "the press branch exists");
  // F-2: web gets role "button" (React Native Web drops "imagebutton"); native keeps "imagebutton".
  assert(/accessibilityRole=\{PRESSABLE_IMAGE_TILE_ROLE\}/.test(press));
  assert(/const PRESSABLE_IMAGE_TILE_ROLE = Platform\.select<AccessibilityRole>\(\{\s*web: "button",\s*default: "imagebutton",\s*\}\);/.test(src));
  assert(/`\$\{accessibilityLabelPrefix\} \$\{index \+ 1\}, image, opens full screen`/.test(press));
  assert(/\.filter\(\(m\) => m\.type === "image"\)\.length/.test(press.replace(/\s+/g, " ")), "index counts images only");
  assert(/onPress=\{\(\) => onImagePress\(imageIndex\)\}/.test(press));
  // without the prop the tile renders exactly as before (the original image branch is intact)
  assert(/accessibilityRole="image"\s*\n\s*accessibilityLabel=\{a11y\}/.test(src));
  // video tiles are unchanged: they toggle playback, they never call onImagePress
  const video = src.slice(src.indexOf('if (item.type === "video") {'), src.indexOf("if (onImagePress !== undefined) {"));
  assert(/setActiveVideoKey/.test(video) && !/onImagePress/.test(video));
});

Deno.test("StopSpine and DayByDay thread the press callback with their own index", () => {
  const spine = code(read("../StopSpine.tsx"));
  assert(/onStopImagePress\?: \(stopIndex: number, imageIndex: number\) => void;/.test(spine));
  assert(/onImagePress=\{\s*\n\s*onStopImagePress !== undefined\s*\n\s*\? \(imageIndex\) => onStopImagePress\(idx, imageIndex\)/.test(spine));
  const days = code(read("../DayByDay.tsx"));
  assert(/onDayImagePress\?: \(dayIndex: number, imageIndex: number\) => void;/.test(days));
  assert(/onDayImagePress\(dayIndex, imageIndex\)/.test(days));
  assert(/const dayIndex = days\.indexOf\(day\);/.test(days));
  assert(/onStopImagePress=\{onStopImagePress\}/.test(code(read("../ExperienceOfferingBody.tsx"))));
  assert(/onDayImagePress=\{onDayImagePress\}/.test(code(read("../TripOfferingBody.tsx"))));
  assert(!/from "\.\.\/\.\.\/(app-mobile|mingla-business)/.test(spine + days), "no app import (I-MOR-0827)");
});

Deno.test("every surface that mounts a body passes the press callback", () => {
  const sheets: [string, RegExp][] = [
    ["../../../app-mobile/src/screens/Experience/ConsumerExperienceDetailScreen.tsx", /onStopImagePress=\{handleStopImagePress\}/],
    ["../../../app-mobile/src/screens/Trip/ConsumerTripDetailScreen.tsx", /onDayImagePress=\{handleDayImagePress\}/],
    ["../../../mingla-business/src/components/experience/ExperiencePreview.tsx", /onStopImagePress=\{handleStopImagePress\}/],
    ["../../../mingla-business/src/components/trip/TripPreview.tsx", /onDayImagePress=\{handleDayImagePress\}/],
  ];
  for (const [rel, re] of sheets) {
    const src = code(read(rel));
    assert(re.test(src), `${rel} must pass the press callback`);
    assert(/<ImageLightbox|<OfferingPhotoViewer/.test(src), `${rel} mounts a viewer`);
  }
  // Explorer: the viewer closes by clearing the request, and the cover resumes (playbackActive reads it)
  for (const rel of [sheets[0][0], sheets[1][0], "../../../app-mobile/src/screens/Event/ConsumerEventDetailScreen.tsx"]) {
    const src = code(read(rel));
    assert(/onClose=\{\(\) => setPhotoViewer\(null\)\}/.test(src), rel);
    assert(/title=\{photoViewer\?\.title \?\? null\}/.test(src), rel);
  }
});

Deno.test("Host and buyer web viewer: built on MediaViewerShell, fitContain, arrows disabled at the ends, never the brand-group MediaViewer", () => {
  const rel = "../../../mingla-business/src/components/media/OfferingPhotoViewer.tsx";
  const src = code(read(rel));
  assert(/<MediaViewerShell/.test(src));
  assert(!/MediaViewer\b[^S]/.test(src.replace(/MediaViewerShell|MediaViewerStage/g, "")), "not the brand-group MediaViewer");
  assert(/resizeMode="contain"/.test(src), "the whole photo, never cropped");
  assert(/accessibilityLabel="Previous photo"/.test(src) && /accessibilityLabel="Next photo"/.test(src));
  assert(/disabled=\{!hasPrevious\}/.test(src) && /disabled=\{!hasNext\}/.test(src));
  assert(/onPrevious=\{hasPrevious \? \(\) => move\(-1\) : undefined\}/.test(src), "web keys: arrows page, Esc closes (the shell owns them)");
  assert(/`\$\{current \+ 1\} of \$\{total\}`/.test(src), "the count");
  assert(/`Photo \$\{current \+ 1\} of \$\{total\}`/.test(src), "the page label");
  assert(/width: 44,\s*\n\s*height: 44/.test(src), "44 pt targets");
});
