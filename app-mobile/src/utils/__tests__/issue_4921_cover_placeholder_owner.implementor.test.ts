// @ts-nocheck — Deno runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// issue #4921 — the striped placeholder an Explorer cover shows when an offering
// has no video and no still follows ONE rule: hue = hueFromId(offering id), label
// = the offering's title. The deck, Discover, the sheets and the cards all ask the
// owner, so the same offering looks the same everywhere.
//
// MINGLA-INVARIANT: I-4921-OFFERING-PLACEHOLDER-ONE-OWNER | issue #4921 | one helper decides when an offering card shows the stand-in picture, and only when the host has no cover
//
// FAILS-ON-REVERT: bring back `brandCoverHue ?? hueFromId`, a `coverHue: 0`
// placeholder or a feed `coverHue` on any listed site -> the source gate fails; a
// non-id hue in the owner -> the happy case fails.
//
// Run: deno test --allow-read --no-check app-mobile/src/utils/__tests__/issue_4921_cover_placeholder_owner.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { hueFromId } from "../hueFromId.ts";
import { offeringCoverPlaceholder } from "../offeringCoverPlaceholder.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

Deno.test("happy: hue is hueFromId(id) and the label is the title", () => {
  const id = "03c3517e-0000-4000-8000-000000000001";
  assertEquals(offeringCoverPlaceholder(id, "Afro Konpa Dance Class"), {
    hue: hueFromId(id),
    label: "Afro Konpa Dance Class",
  });
});

Deno.test("adversarial: an empty or missing title omits the label; a missing id still gives a hue", () => {
  assertEquals(offeringCoverPlaceholder("abc", ""), { hue: hueFromId("abc") });
  assertEquals(offeringCoverPlaceholder("abc", "   "), { hue: hueFromId("abc") });
  assertEquals(offeringCoverPlaceholder("abc", null), { hue: hueFromId("abc") });
  assertEquals(offeringCoverPlaceholder("abc", undefined), { hue: hueFromId("abc") });
  assertEquals(offeringCoverPlaceholder(null, "T").hue, hueFromId(""));
  const h = offeringCoverPlaceholder("x", "T").hue;
  assert(h >= 0 && h < 360);
});

Deno.test("source gate: every listed call site asks the owner, and none keeps the old rules", () => {
  const sites: [string, RegExp][] = [
    ["../../components/SwipeableCards.tsx", /offeringCoverPlaceholder\(\s*String\(/],
    ["../../../app/exp/[brandSlug]/[experienceSlug].tsx", /coverHue: offeringCoverPlaceholder\(detail\.experienceId, detail\.title\)\.hue/],
    ["../../screens/Experience/ConsumerExperienceDetailScreen.tsx", /offeringCoverPlaceholder\(seed\.eventId, seed\.title\)/],
    ["../../screens/Event/ConsumerEventDetailScreen.tsx", /offeringCoverPlaceholder\(seed\.eventId, seed\.title\)/],
    ["../../screens/Trip/ConsumerTripDetailScreen.tsx", /offeringCoverPlaceholder\(detail\.tripId, detail\.title\)/],
    ["../../components/discover/BusinessEventCard.tsx", /offeringCoverPlaceholder\(data\.eventId, data\.title\)/],
    ["../../components/discover/TripCard.tsx", /offeringCoverPlaceholder\(trip\.tripId, trip\.title\)/],
    ["../../components/discover/StayCard.tsx", /offeringCoverPlaceholder\(stay\.venueId, stay\.venueName\)/],
    ["../../components/discover/DiscoverCard.tsx", /offeringCoverPlaceholder\(card\.id, card\.title\)/],
  ];
  for (const [rel, re] of sites) {
    const src = strip(read(rel));
    assert(re.test(src), `${rel} must use the owner`);
    assert(!/brandCoverHue\s*\?\?\s*hueFromId/.test(src), `${rel}: no brandCoverHue ?? hueFromId`);
    assert(!/coverHue:\s*0\b/.test(src.replace(/coverHue: 0,\s*\n\s*coverMediaUrl: null,/g, "")), `${rel}: no coverHue: 0 placeholder`);
  }
  // both DiscoverCard renders
  const discover = strip(read("../../components/discover/DiscoverCard.tsx"));
  assertEquals((discover.match(/hue=\{coverPlaceholder\.hue\}/g) ?? []).length, 2);
  // the sheets draw the owner's hue and label on the cover node, not the feed hue
  for (const rel of [
    "../../screens/Experience/ConsumerExperienceDetailScreen.tsx",
    "../../screens/Event/ConsumerEventDetailScreen.tsx",
    "../../screens/Trip/ConsumerTripDetailScreen.tsx",
  ]) {
    const src = strip(read(rel));
    assert(/hue=\{coverPlaceholder\.hue\}\s*\n\s*label=\{coverPlaceholder\.label\}/.test(src), rel);
  }
  // the deck passes its surface to the shared cover
  assert(/reportSurface="explorer_deck"/.test(strip(read("../../components/SwipeableCards.tsx"))));
  for (const [rel, surface] of [
    ["../../screens/Experience/ConsumerExperienceDetailScreen.tsx", "explorer_experience_sheet"],
    ["../../screens/Event/ConsumerEventDetailScreen.tsx", "explorer_event_sheet"],
    ["../../screens/Trip/ConsumerTripDetailScreen.tsx", "explorer_trip_sheet"],
  ] as const) {
    assert(strip(read(rel)).includes(`reportSurface="${surface}"`), rel);
  }
});
