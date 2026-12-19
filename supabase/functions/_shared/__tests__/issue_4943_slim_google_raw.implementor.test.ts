// Issue #4943: place_pool.raw_google_data is stored without photos, reviews and
// regularOpeningHours, and a Google refresh never replaces raw_google_data on a
// claimed or business-authored place.
//
// MINGLA-INVARIANT: I-4943-RAW-GOOGLE-SLIM | issue #4943 | Every Google writer of place_pool.raw_google_data stores it through slimGoogleRaw, and admin-refresh-places never replaces it on a business-owned place
//
// FAILS-ON-REVERT: restoring `raw_google_data: gPlace` in admin-seed-places,
// admin-refresh-places or admin-place-search, or `.update(merged)` in
// admin-refresh-places, fails the source checks; removing a key from
// GOOGLE_RAW_DROPPED_KEYS or a marker from isBusinessOwnedPlace fails the unit checks.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildSeedMergeUpdate,
  businessOwnedGooglePlaceIds,
  splitUpsertByOwnership,
  GOOGLE_RAW_DROPPED_KEYS,
  isBusinessOwnedPlace,
  keepBusinessRaw,
  mergeGoogleUpdate,
  slimGoogleRaw,
} from "../placeGoogleMerge.ts";

const gPlace = {
  id: "gp1",
  displayName: { text: "Cafe" },
  location: { latitude: 1, longitude: 2 },
  userRatingCount: 12,
  types: ["cafe"],
  photos: [{ name: "places/gp1/photos/a" }],
  reviews: [{ text: { text: "good" } }],
  regularOpeningHours: { weekdayDescriptions: ["Mon: 9-5"] },
  editorialSummary: { text: "A cafe" },
};

Deno.test("slimGoogleRaw drops exactly the three bulky keys and keeps the rest", () => {
  assertEquals([...GOOGLE_RAW_DROPPED_KEYS].sort(), ["photos", "regularOpeningHours", "reviews"]);
  const slim = slimGoogleRaw(gPlace);
  for (const key of GOOGLE_RAW_DROPPED_KEYS) assertEquals(key in slim, false, key);
  assertEquals(slim.displayName, gPlace.displayName);
  assertEquals(slim.location, gPlace.location);
  assertEquals(slim.userRatingCount, 12);
  assertEquals(slim.editorialSummary, gPlace.editorialSummary);
  // the input is not mutated: the dedicated columns are still built from it
  assert("photos" in gPlace && "reviews" in gPlace && "regularOpeningHours" in gPlace);
  assertEquals(slimGoogleRaw(null), {});
});

Deno.test("the seed merge still reads name, location and rating count from the slim raw", () => {
  const row = {
    name: "Cafe", lat: 1, lng: 2, review_count: 12, raw_google_data: slimGoogleRaw(gPlace),
  };
  const update = buildSeedMergeUpdate(row, []);
  assertEquals(update.name, "Cafe");
  assertEquals(update.lat, 1);
  assertEquals(update.review_count, 12);
  assertEquals("photos" in (update.raw_google_data as Record<string, unknown>), false);
});

Deno.test("isBusinessOwnedPlace: owner flags and raw markers", () => {
  assertEquals(isBusinessOwnedPlace(null), false);
  assertEquals(isBusinessOwnedPlace({ is_claimed: false, raw_google_data: { types: [] } }), false);
  assertEquals(isBusinessOwnedPlace({ is_claimed: true }), true);
  assertEquals(isBusinessOwnedPlace({ claimed_by: "u1" }), true);
  assertEquals(isBusinessOwnedPlace({ business_author_brand_id: "b1" }), true);
  for (const key of ["business_claim_diff", "source", "not_google_reviewed", "business_authored_inputs_hash"]) {
    assertEquals(isBusinessOwnedPlace({ raw_google_data: { [key]: "x" } }), true, key);
  }
});

Deno.test("a refresh of a claimed place leaves raw_google_data untouched; an unclaimed one gets the slim raw", () => {
  const merged = mergeGoogleUpdate({ name: "Cafe", raw_google_data: slimGoogleRaw(gPlace) }, []);
  const claimed = keepBusinessRaw(merged, {
    is_claimed: true,
    raw_google_data: { business_claim_diff: { archived_google: { name: "Old" } } },
  });
  assertEquals("raw_google_data" in claimed, false);
  assertEquals(claimed.name, "Cafe");

  const authored = keepBusinessRaw(merged, { raw_google_data: { source: "business_authored" } });
  assertEquals("raw_google_data" in authored, false);

  const plain = keepBusinessRaw(merged, { is_claimed: false, raw_google_data: {} });
  assertEquals(plain.raw_google_data, slimGoogleRaw(gPlace));
  assertEquals(keepBusinessRaw(merged, null).raw_google_data, slimGoogleRaw(gPlace));
});

Deno.test("every Google writer stores the slim raw, and refresh guards business-owned places", () => {
  for (const fn of ["admin-seed-places", "admin-refresh-places", "admin-place-search"]) {
    const src = Deno.readTextFileSync(new URL(`../../${fn}/index.ts`, import.meta.url));
    assertEquals(/raw_google_data:\s*gPlace\s*,/.test(src), false, `${fn} stores the full response`);
    assertEquals(src.match(/raw_google_data: slimGoogleRaw\(gPlace\),/g)?.length, 1, fn);
  }
  const refresh = Deno.readTextFileSync(new URL("../../admin-refresh-places/index.ts", import.meta.url));
  assert(refresh.includes(".update(keepBusinessRaw(merged, ownerRow))"));
  assertEquals(refresh.includes(".update(merged)"), false, "refresh can overwrite a claimed place's raw again");
  assert(refresh.includes('.select("is_claimed, claimed_by, business_author_brand_id, raw_google_data")'));
});

Deno.test("place search push: business-owned places are upserted without raw_google_data", () => {
  const owned = businessOwnedGooglePlaceIds([
    { google_place_id: "claimed", is_claimed: true },
    { google_place_id: "authored", raw_google_data: { business_authored_inputs_hash: "h" } },
    { google_place_id: "plain", is_claimed: false, raw_google_data: { types: [] } },
  ]);
  assertEquals([...owned].sort(), ["authored", "claimed"]);
  const rows = ["claimed", "authored", "plain", "new"].map((id) => ({
    google_place_id: id, name: id, raw_google_data: slimGoogleRaw(gPlace),
  }));
  const { plain, owned: ownedRows } = splitUpsertByOwnership(rows, owned);
  assertEquals(plain.map((r) => r.google_place_id), ["plain", "new"]);
  assertEquals(ownedRows.map((r) => r.google_place_id), ["claimed", "authored"]);
  for (const r of ownedRows) assertEquals("raw_google_data" in r, false);
  for (const r of plain) assertEquals(r.raw_google_data, slimGoogleRaw(gPlace));
});

Deno.test("seed and place-search source: the ownership guard is wired in", () => {
  const seed = Deno.readTextFileSync(new URL("../../admin-seed-places/index.ts", import.meta.url));
  assert(seed.includes(".select(PLACE_OWNERSHIP_SELECT)"));
  assert(/\.update\(keepBusinessRaw\(\s*buildSeedMergeUpdate\(row, adminEdits\.get\(row\.google_place_id\)\),\s*ownedIds\.has\(row\.google_place_id\)/.test(seed),
    "the re-seed update can overwrite a business-owned place's raw again");
  const search = Deno.readTextFileSync(new URL("../../admin-place-search/index.ts", import.meta.url));
  assert(search.includes(".select(PLACE_OWNERSHIP_SELECT)"));
  assert(search.includes("splitUpsertByOwnership(rows, businessOwnedGooglePlaceIds(ownerRows))"));
  assertEquals(/\.upsert\(rows,/.test(search), false, "place search upserts every row with its raw again");
});
