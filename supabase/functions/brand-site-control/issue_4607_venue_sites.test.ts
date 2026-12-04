/*
 * #4607 — Core's half of Sites for every venue category and the venue photos:
 *   - composeFacts reads Core's format-keyed venue facts (a bar is the brand's
 *     one `restaurants` venue: count, id, reservations, rooms, categories) and,
 *     for one release, the old category-keyed shape too (C.1.2);
 *   - the website library gets the verified venues' photos after the logo and
 *     cover and before the flyers, only under the brand's own
 *     `brand_covers/<brand_id>/` prefix, each once, at most 20, labelled for
 *     Studio (C.1.5), and only while SITES_VENUE_PHOTOS covers the brand.
 *
 * invariant: I-SITES-LIBRARY-VENUE-PHOTOS-OWN-BRAND — brandLibrarySources
 * never emits a venue_photo path outside brand_covers/<brandId>/ (declared in
 * supabase/migrations/__tests__/issue_4607_sites_venue_categories.implementor.pg17.test.sql;
 * the edge half is pinned here).
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { composeFacts } from "./designPass.ts";
import { brandLibrarySources, MAX_LIBRARY_SOURCES, MAX_VENUE_PHOTOS, venuePhotoSources } from "./sitePlan.ts";

const SITE = "46070000-0000-4000-8000-0000000000d1";
const BRAND = "46070000-0000-4000-8000-0000000000b1";
const OTHER_BRAND = "46070000-0000-4000-8000-0000000000b2";
const BAR = "46070000-0000-4000-8000-0000000000c1";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
function rpcWith(venues: Record<string, unknown>, calls: string[] = []): Rpc {
  return async (fn, args) => {
    calls.push(`${fn}:${String(args.p_venue_id ?? "")}`);
    if (fn === "brand_site_compose_facts") return { data: { venues, published_menu: true, live_stay_offerings: 0, mingla_reviews: 0 }, error: null };
    if (fn === "brand_site_venue_slots") return { data: { days: [{ slots: [{ state: "open" }, { state: "few" }, { state: "full" }] }] }, error: null };
    return { data: null, error: null };
  };
}

Deno.test("#4607 C.1.2: a verified bar (format-keyed facts) is the brand's one restaurants venue", async () => {
  const calls: string[] = [];
  const facts = await composeFacts(rpcWith({
    restaurants: { count: 1, venue_id: BAR, reservations_on: true, categories: ["bar_lounge"], spaces: 3 },
  }, calls), SITE, []);
  assertEquals(facts.verified_venues, { restaurants: 1 });
  assertEquals(facts.venue_id, { restaurants: BAR });
  assertEquals(facts.venue_reservations_on, { restaurants: true });
  assertEquals(facts.open_venue_slots, { restaurants: 2 });
  assertEquals(facts.venue_spaces, { restaurants: 3 });
  assertEquals(facts.venue_categories, ["bar_lounge"]);
  assertEquals(facts.published_menu, true);
  assert(calls.includes(`brand_site_venue_slots:${BAR}`), "table slots are read for the bar");
});

Deno.test("#4607 C.1.2: club and cafe rows count the same way; two venues give a count and no single id", async () => {
  const club = await composeFacts(rpcWith({ restaurants: { count: 1, venue_id: BAR, reservations_on: false, categories: ["club"], spaces: 0 } }), SITE, []);
  assertEquals(club.verified_venues.restaurants, 1);
  assertEquals(club.venue_categories, ["club"]);
  assertEquals(club.open_venue_slots, {}, "no slots read with reservations off");
  const two = await composeFacts(rpcWith({ restaurants: { count: 2, venue_id: null, reservations_on: null, categories: ["bar_lounge", "restaurant"], spaces: null } }), SITE, []);
  assertEquals(two.verified_venues.restaurants, 2);
  assertEquals(two.venue_id, {});
  assertEquals(two.venue_spaces, {});
  assertEquals(two.venue_categories, ["bar_lounge", "restaurant"]);
});

Deno.test("#4607 C.1.2 [TRANSITIONAL]: the old category-keyed shape still reads for one release", async () => {
  const facts = await composeFacts(rpcWith({
    restaurant: { count: 1, venue_id: BAR, reservations_on: true },
    creative_and_arts: { count: 2 },
    stay: { count: 1, venue_id: BAR, reservations_on: false },
  }), SITE, []);
  assertEquals(facts.verified_venues, { restaurants: 1, art: 2, hotels: 1 });
  assertEquals(facts.venue_id.restaurants, BAR);
  assertEquals(facts.venue_categories.sort(), ["creative_and_arts", "restaurant", "stay"]);
});

Deno.test("#4607 C.1.2: unknown keys and malformed rows are left out (fail closed)", async () => {
  const facts = await composeFacts(rpcWith({ nightclubs: { count: 1, venue_id: BAR }, restaurants: null, play: { count: 1, venue_id: BAR, reservations_on: false, categories: ["<script>", "coworking"], spaces: -1 } }), SITE, []);
  assertEquals(facts.verified_venues, { play: 1 });
  assertEquals(facts.venue_categories, ["coworking"]);
  assertEquals(facts.venue_spaces, {});
});

const own = (name: string) => `brand_covers/${BRAND}/gallery/${name}.jpg`;

Deno.test("#4607 C.1.5 I-SITES-LIBRARY-VENUE-PHOTOS-OWN-BRAND: only this brand's prefix, each once, in Core's order", () => {
  const sources = venuePhotoSources(BRAND, [
    { path: own("one"), venue_name: "Lantern Room", n: 1 },
    { path: `brand_covers/${OTHER_BRAND}/gallery/foreign.jpg`, venue_name: "Harmattan Club", n: 2 },
    { path: `event_covers/${BRAND}/x.jpg`, venue_name: "Lantern Room", n: 3 },
    { path: `brand_covers/${BRAND}/gallery/../../${OTHER_BRAND}/x.jpg`, venue_name: "Lantern Room", n: 4 },
    { path: `brand_covers/${BRAND}//double.jpg`, venue_name: "Lantern Room", n: 5 },
    { path: own("one"), venue_name: "Lantern Room", n: 6 },
    { path: own("two"), venue_name: "Lantern <Room>", n: 7 },
    "not a row",
    { path: 42 },
  ]);
  assertEquals(sources.map((source) => source.path), [own("one"), own("two")]);
  assertEquals(sources.map((source) => source.label), ["Venue - Lantern Room 1", "Venue - Lantern Room 2"]);
  for (const source of sources) {
    assertEquals(source.kind, "venue_photo");
    assert(source.path!.startsWith(`brand_covers/${BRAND}/`));
    assert(!/[<>]/.test(source.label));
  }
  assertEquals(venuePhotoSources("not-a-uuid", [{ path: own("one"), venue_name: "x" }]), []);
});

Deno.test("#4607 C.1.5: at most 20 venue photos; the library keeps logo, cover, venue photos, then flyers, at most 36", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ path: own(`p${i}`), venue_name: "Lantern Room", n: i + 1 }));
  const venue = venuePhotoSources(BRAND, rows);
  assertEquals(venue.length, MAX_VENUE_PHOTOS);
  assertEquals(venue[19]!.label, "Venue - Lantern Room 20");
  const flyers = Array.from({ length: 14 }, (_, i) => ({
    id: `f${i}`, kind: "event", status: "scheduled", title: `Night ${i}`, start_at: `2099-01-${String(i + 1).padStart(2, "0")}`,
    cover: { path: `event_covers/${BRAND}/flyer${i}.jpg` },
  }));
  const library = brandLibrarySources({
    name: "Lantern Room",
    profile_photo_url: `https://proj.supabase.co/storage/v1/object/public/brand_avatars/${BRAND}/logo.png`,
    cover_media_type: "image",
    cover_media_url: `https://proj.supabase.co/storage/v1/object/public/brand_covers/${BRAND}/cover.jpg`,
  }, flyers, venue);
  assertEquals(library.map((source) => source.kind).slice(0, 3), ["brand_logo", "brand_cover", "venue_photo"]);
  assertEquals(library.filter((source) => source.kind === "venue_photo").length, 20);
  assertEquals(library.filter((source) => source.kind === "event_flyer").length, 11);
  assertEquals(library.length, 33);
  assert(library.length <= MAX_LIBRARY_SOURCES);
  // Without venue photos (flag off) the library is exactly what it was.
  assertEquals(brandLibrarySources({ name: "Lantern Room" }, [], []).length, 0);
});
