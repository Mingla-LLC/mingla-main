// MINGLA-INVARIANT: I-4969-MAPS-ASK-THEN-OPEN | issue #4969 | one "Open in maps" tap: iOS asks Apple Maps or Google Maps (system sheet), Android opens the geo: intent (OS chooser), web opens Google Maps; decided by mapsOpenPlan inside useMapsChooser, the one owner.
/**
 * Issue #4969 (item 9) — the ask-then-open decision for every maps button.
 *
 *   deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4969_maps_chooser_plan.test.ts
 *
 * FAILS-ON-REVERT: open Apple Maps directly on iOS, show a one-row sheet on
 * Android, ask on web for the button sweep, or drop the plan from the hook.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { listMapsAppChoices } from "../mapsDeepLink.ts";
import { mapsOpenPlan } from "../mapsChooserPlan.ts";

const STOP = { geo: { lat: 6.43, lng: 3.42 }, label: "1376 Tiamiyu Savage St" };
const plan = (platform: string, present: "action-sheet" | "dialog" = "action-sheet", web: "google" | "ask" = "google") =>
  mapsOpenPlan({
    choiceCount: listMapsAppChoices({ ...STOP, platform }).length,
    platform,
    present,
    web,
  });

Deno.test("#4969 iPhone asks Apple Maps or Google Maps (system sheet)", () => {
  assertEquals(listMapsAppChoices({ ...STOP, platform: "ios" }).map((c) => c.label), ["Apple Maps", "Google Maps"]);
  assertEquals(plan("ios"), "sheet");
  // The public pages keep their in-page dialog.
  assertEquals(plan("ios", "dialog"), "dialog");
});

Deno.test("#4969 Android hands the geo: intent to the OS chooser, no sheet", () => {
  assertEquals(plan("android"), "direct");
  const [only] = listMapsAppChoices({ ...STOP, platform: "android" });
  assert(only.url.startsWith("geo:"));
});

Deno.test("#4969 web opens Google Maps (the public pages may still ask)", () => {
  assertEquals(plan("web"), "google");
  assertEquals(plan("web", "dialog", "ask"), "dialog");
  const google = listMapsAppChoices({ ...STOP, platform: "web" }).find((c) => c.id === "google");
  assert(google !== undefined && google.url.startsWith("https://www.google.com/maps/"));
});

Deno.test("#4969 nothing to open goes to the host's unavailable path", () => {
  assertEquals(mapsOpenPlan({ choiceCount: 0, platform: "ios", present: "action-sheet", web: "google" }), "host");
});

Deno.test("#4969 the hook acts on the plan, and useVenueMapsActions is built on it", async () => {
  const src = await Deno.readTextFile(new URL("../VenueMapsActions.tsx", import.meta.url));
  assert(src.includes("const plan = mapsOpenPlan({ choiceCount: choices.length, platform, present, web });"));
  assert(src.includes("actionSheet.showActionSheetWithOptions("));
  assert(/useMapsChooser\(\{\s*openTarget: onOpenMaps,\s*platform,\s*present: "dialog",\s*web: "ask",\s*\}\)/.test(src));
});
