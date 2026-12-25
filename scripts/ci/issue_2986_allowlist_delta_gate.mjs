#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

const ALLOWLIST_PATH = "supabase/security/anon_executable_definer_allowlist.txt";
const RETIRED_WORKFLOW_PATH = ".github/workflows/issue-2117-offering-visibility-gate-tests.yml";
const OLD_HEADER = "# Signature count: 193 (intended-public 24, internally-gated 108, predicate/read-helper 58, PostGIS 3).";
const NEW_HEADER = "# Signature count: 196 (intended-public 27, internally-gated 108, predicate/read-helper 58, PostGIS 3).";
const ANCHOR = "pg_published_trips_public(p_destination_query text, p_departure_query text, p_date_from timestamp with time zone, p_date_to timestamp with time zone, p_min_price_cents integer, p_max_price_cents integer, p_group_size_min integer, p_group_size_max integer, p_sort text, p_limit integer, p_offset integer)";
const EXACT_BLOCK = [
  "# #2986: exact Host-relative path only; returns the closed lifecycle plus address-safe visible facts, never authoring, buyer, token, contact, or exact hidden-address data.",
  "resolve_public_search_document(p_path text)",
  "# #2986: enumerable only by design; emits current, non-test, individually validated search_ready Host paths and real source timestamps, never page facts or noindex states.",
  "list_public_search_sitemap()",
].join("\n");
const SIGNATURES = ["resolve_public_search_document(p_path text)", "list_public_search_sitemap()"];

// #3426 — the second binding amendment, and the only other one. Exactly ONE
// intended-public reader (the brand page's date-decided sections) plus its one
// justification comment, inserted directly after the Upcoming reader it
// partners. Nothing else in the file may move, and the #2986 count header is
// deliberately NOT edited (the #2986 security suite pins it).
const I3426_ANCHOR = "pg_public_brand_upcoming(p_brand_slug text, p_cursor_at timestamp with time zone, p_limit integer)";
const I3426_SIGNATURE = "pg_public_brand_offering_section(p_brand_slug text, p_section text, p_cursor_at timestamp with time zone, p_cursor_id uuid, p_limit integer)";
const I3426_BLOCK = [
  "# #3426: one date-decided section (happening_now/upcoming/past) of a public brand page; the same visibility, private-access and paid-supply guards as pg_public_brand_upcoming, no theme column, bounded page size.",
  I3426_SIGNATURE,
].join("\n");
const I3426_NAME = "pg_public_brand_offering_section(";

// #3281 R3 — third binding amendment. Exactly ONE intended-public reader (buyer
// time-step remaining for public live experiences) plus its justification
// comment, inserted directly after pg_public_experiences_by_brand. The #2986
// count header is deliberately NOT edited (the #2986 security suite pins it).
const I3281_ANCHOR = "pg_public_experiences_by_brand(p_brand_slug text)";
const I3281_SIGNATURE =
  "pg_experience_slot_availability(p_event_id uuid, p_event_date_id uuid, p_ticket_type_id uuid)";
const I3281_BLOCK = [
  "# #3281 R3: buyer time-step remaining for public live experiences only. Returns",
  "# empty slots (not an error) for private/draft/non-experience ids; exposes only",
  "# startAt/remaining/full — no buyer identity, holds, or authoring fields.",
  I3281_SIGNATURE,
].join("\n");
const I3281_NAME = "pg_experience_slot_availability(";

// #3872 R1 — fourth binding amendment. Exactly THREE intended-public display
// readers and their three justification comments, inserted directly after the
// legacy tier all-in reader. The pinned #2986 count header remains untouched.
const I3872_ANCHOR = "pg_public_event_tier_allin(p_event_id uuid)";
const I3872_SIGNATURES = [
  "pg_public_event_tier_pricing(p_event_id uuid)",
  "pg_public_event_display_prices(p_event_ids uuid[])",
  "pg_public_menu_item_sales(p_venue_id uuid)",
];
const I3872_BLOCK = [
  "# #3872 R1: public event tiers with server-owned list, all-in and current sale prices; only already-public tier facts, bounded to one event.",
  I3872_SIGNATURES[0],
  "# #3872 R1: bounded batch of public event display prices for cards and links; rejects more than 100 ids and returns no authoring or buyer data.",
  I3872_SIGNATURES[1],
  "# #3872 R1: current sale overlays for one public venue menu; returns item ids and price facts only, with no order or buyer data.",
  I3872_SIGNATURES[2],
].join("\n");
const I3872_NAME = "pg_public_event_tier_pricing(";

// #3697 — fourth binding amendment. Exactly ONE intended-public reader returns
// the non-sensitive pixel consent mode for one country and defaults to
// on_arrival. It exposes neither the region inventory nor any credential.
const I3697_OLD_HEADER = "# Signature count: 196 (intended-public 27, internally-gated 108, predicate/read-helper 58, PostGIS 3).";
const I3697_NEW_HEADER = "# Signature count: 197 (intended-public 28, internally-gated 108, predicate/read-helper 58, PostGIS 3).";
const I3697_ANCHOR = "# === INTENDED-PUBLIC READS (power anonymous public pages / checkout / signup) — INVESTIGATION F-8 / SPEC §4.4 ===";
const I3697_SIGNATURE = "ad_pixel_public_config(p_country_code text)";
const I3697_BLOCK = [
  "# #3697: one non-sensitive country-mode scalar; exposes no country inventory and defaults on_arrival.",
  I3697_SIGNATURE,
].join("\n");
const I3697_NAME = "ad_pixel_public_config(";

// #3682 — fifth binding amendment. The two aggregate-only count readers sit
// directly after the #3281 public slot reader. The frozen #2986 count header is
// deliberately unchanged.
const I3682_ANCHOR = I3281_SIGNATURE;
const I3682_SIGNATURES = [
  "get_brand_follower_count(p_brand_id uuid)",
  "get_brand_follower_counts(p_brand_ids uuid[])",
];
const I3682_BLOCK = [
  "# #3682: aggregate-only brand follower counts for public brand and offering pages; one bigint or (brand_id, follower_count) rows for live brands, never a user id; batch capped at 100 ids.",
  ...I3682_SIGNATURES,
].join("\n");
const I3682_NAMES = ["get_brand_follower_count(", "get_brand_follower_counts("];

// #4111 — sixth binding amendment. Two intended-public brand-page reads (does
// this brand take enquiries; its aggregate reply time) sit directly after the
// #3682 follower-count readers. The frozen #2986 count header is deliberately
// unchanged.
const I4111_ANCHOR = I3682_SIGNATURES[1];
const I4111_SIGNATURES = [
  "brand_enquiry_public_profile(p_brand_id uuid)",
  "issue_4111_brand_takes_enquiries(p_brand_id uuid)",
];
const I4111_BLOCK = [
  "# #4111: signed-out brand pages need whether a brand takes enquiries and its measured reply time; both return only a boolean or an aggregate, never guest data.",
  ...I4111_SIGNATURES,
].join("\n");
const I4111_NAMES = ["brand_enquiry_public_profile(", "issue_4111_brand_takes_enquiries("];

// #3872 R3/R4 — seventh binding amendment. The Creator Program, Mingla Local,
// buyer referral landing and attribution-redirect readers that signed-out
// viewers reach by design, appended as one commented block after the PostGIS
// tail. Each returns only already-public display facts or a listing target.
// The frozen #2986 count header is deliberately unchanged.
const I3872P_ANCHOR = "st_estimatedextent(text, text, text, boolean)";
const I3872P_SIGNATURES = [
  "gig_ratings_public(p_creator_account_id uuid)",
  "public_creator_profile(p_creator_account_id uuid)",
  "public_local_profile(p_user_id uuid)",
  "public_place_local_reviews(p_place_id uuid)",
  "public_content_share_friend_discount(p_short_code text)",
  "public_content_share_sharer(p_short_code text)",
  "public_referral_landing(p_slug text, p_listing_kind text, p_listing_id uuid)",
  "referral_link_resolve(p_slug text)",
  "tracking_link_resolve(p_slug text)",
];
const I3872P_BLOCK = [
  "",
  "# === #3872 Creator Program public surfaces (signed-out viewers by design) ===",
  "# Public creator card and ratings on profiles and the buyer web: display name,",
  "# niches, processed showcase ids, completed-gig count, live promotions, and",
  "# submitted star ratings. No handles, contact details, money or account data.",
  I3872P_SIGNATURES[0],
  I3872P_SIGNATURES[1],
  "# Mingla Local public profile and a place's published Local reviews: the Local's",
  "# display name, avatar and city, and reviews Mingla has already published.",
  I3872P_SIGNATURES[2],
  I3872P_SIGNATURES[3],
  "# Buyer referral landing on the buyer web before sign-in: whether a share link or",
  "# referral offer is active, the sharer's display name and avatar, and the friend",
  "# discount shown on the landing. No buyer, order or payout data.",
  I3872P_SIGNATURES[4],
  I3872P_SIGNATURES[5],
  I3872P_SIGNATURES[6],
  "# Attribution redirects: a referral or tracking slug resolves to its listing so a",
  "# signed-out click can be attributed. Returns the listing target only.",
  I3872P_SIGNATURES[7],
  I3872P_SIGNATURES[8],
].join("\n");
const I3872P_NAMES = I3872P_SIGNATURES.map((signature) => signature.slice(0, signature.indexOf("(") + 1));

// #2829 W4 — ninth binding amendment. The public trip-guide reader sits
// directly after the public venue-menu sale reader. It returns guide copy only
// for a public, non-private trip and NULL for every hidden/non-trip shape. This
// amendment also advances the audited intended-public count by exactly one.
const I2829_OLD_HEADER = I3697_NEW_HEADER;
const I2829_NEW_HEADER =
  "# Signature count: 198 (intended-public 29, internally-gated 108, predicate/read-helper 58, PostGIS 3).";
const I2829_ANCHOR = I3872_SIGNATURES[2];
const I2829_SIGNATURE = "pg_public_trip_guide(p_trip_id uuid)";
const I2829_BLOCK = [
  "# #2829 W4: one public trip's guide, gated by the same public/non-private trip predicate as the public offering read model; returns guide copy only and NULL for draft, private, deleted, or non-trip ids.",
  I2829_SIGNATURE,
].join("\n");
const I2829_NAME = "pg_public_trip_guide(";

// #4137 — tenth binding amendment. Two anonymous Blog readers expose only a
// published post's already-public embed facts or one non-enumerable preview,
// and four boolean helpers let RLS enforce published-only visibility without
// returning row payloads. The audited count advances by exactly six.
const I4137_OLD_HEADER = I2829_NEW_HEADER;
const I4137_NEW_HEADER =
  "# Signature count: 204 (intended-public 31, internally-gated 108, predicate/read-helper 62, PostGIS 3).";
const I4137_PUBLIC_ANCHOR = I3697_SIGNATURE;
const I4137_PUBLIC_SIGNATURES = [
  "blog_public_post_embeds(p_slug text)",
  "blog_public_preview(p_token text)",
];
const I4137_PUBLIC_BLOCK = [
  "# #4137: published-post embeds expose only the same allow-listed public place/event facts as the post page; no host identity or draft fields.",
  I4137_PUBLIC_SIGNATURES[0],
  "# #4137: one high-entropy, expiring preview token resolves one immutable review payload; the token is non-enumerable and returns no staff identity.",
  I4137_PUBLIC_SIGNATURES[1],
].join("\n");
const I4137_PREDICATE_ANCHOR = "is_support_staff(p_user_id uuid)";
const I4137_PREDICATE_SIGNATURES = [
  "issue_4137_blog_media_is_public(p_media_id uuid)",
  "issue_4137_blog_post_is_public(p_post blog_posts)",
  "issue_4137_blog_post_visible(p_status text, p_deleted_at timestamp with time zone, p_published_version_id uuid, p_publish_at timestamp with time zone, p_take_down_at timestamp with time zone)",
  "issue_4137_blog_version_is_public(p_version_id uuid)",
];
const I4137_PREDICATE_BLOCK = [
  "# #4137: RLS predicate helpers return one boolean over caller-supplied public row/id inputs so anonymous policies can enforce published-only visibility; they expose no row payload.",
  ...I4137_PREDICATE_SIGNATURES,
].join("\n");
const I4137_NAMES = [...I4137_PUBLIC_SIGNATURES, ...I4137_PREDICATE_SIGNATURES]
  .map((signature) => signature.slice(0, signature.indexOf("(") + 1));

// #4318 — eleventh binding amendment. Exactly TWO intended-public readers:
// the /links week of public listings, and the quiet-week places near a city
// centre. They sit directly after the #4137 Blog preview reader, return a
// column allow-list only (no ids beyond the place id, prices, buyers,
// addresses or authoring fields) and advance the intended-public count by two.
const I4318_OLD_HEADER = I4137_NEW_HEADER;
const I4318_NEW_HEADER =
  "# Signature count: 206 (intended-public 33, internally-gated 108, predicate/read-helper 62, PostGIS 3).";
const I4318_ANCHOR = I4137_PUBLIC_SIGNATURES[1];
const I4318_SIGNATURE = "links_page_week()";
const I4318_PLACES_SIGNATURE = "links_page_places(p_lat double precision, p_lng double precision, p_radius_km integer, p_limit integer)";
const I4318_BLOCK = [
  "# #4318: the /links week: public, published, upcoming listings for the next seven days under the discover_v2_items eligibility rule; column allow-list only, no ids, buyers or authoring fields, a withheld address gives no place text and a one-decimal point, capped at 500 rows.",
  I4318_SIGNATURE,
  "# #4318: the /links quiet week: at most 6 Explorer-servable, operational places with a stored thumb within 100 km of a point the page passes; name, category, city label, point and bucket-relative thumb only, no address or private column.",
  I4318_PLACES_SIGNATURE,
].join("\n");
const I4318_NAME = "links_page_week(";
const I4318_PLACES_NAME = "links_page_places(";

// #4318 follow-up — twelfth binding amendment. Exactly ONE intended-public
// reader: the cities live in Explorer (seeding_cities.is_live_for_consumers),
// so usemingla.com/links lists exactly the app's live cities with no hand-kept
// list. It sits directly after the #4318 places reader, returns the city id,
// name, country code, centre and a photo-place count only, and advances the
// intended-public count by one.
const I4318C_OLD_HEADER = I4318_NEW_HEADER;
const I4318C_NEW_HEADER =
  "# Signature count: 207 (intended-public 34, internally-gated 108, predicate/read-helper 62, PostGIS 3).";
const I4318C_ANCHOR = I4318_PLACES_SIGNATURE;
const I4318C_SIGNATURE = "links_page_cities()";
const I4318C_BLOCK = [
  "# #4318 live cities: every city live for consumers in Explorer; id, name, country code, centre and a count of photo places under the links_page_places rules only, no seeding, coverage, cost or private column.",
  I4318C_SIGNATURE,
].join("\n");
const I4318C_NAME = "links_page_cities(";

// #4318 follow-up — thirteenth binding amendment. No new reader and no count
// change: links_page_places gains p_city_id uuid (an index-ordered per-city
// top-N) and links_page_cities answers has_places instead of a count, so the
// places signature and both justification comments are rewritten in place.
// It is applied LAST: a base that already carries it is first rewound to the
// twelve-amendment text, run through the chain, and moved forward again, so
// the earlier amendments keep their original anchors.
const I4318F_PLACES_SIGNATURE =
  "links_page_places(p_lat double precision, p_lng double precision, p_radius_km integer, p_limit integer, p_city_id uuid)";
const I4318F_SWAPS = [
  [I4318_BLOCK.split("\n")[2],
    "# #4318: the /links quiet week: at most 6 Explorer-servable, operational places with a stored thumb, in one live city by id or within 100 km of a point the page passes; name, category, city label, point and bucket-relative thumb only, no address or private column."],
  [I4318_PLACES_SIGNATURE, I4318F_PLACES_SIGNATURE],
  [I4318C_BLOCK.split("\n")[0],
    "# #4318 live cities: every city live for consumers in Explorer; id, name, country code, centre and whether it has photo places under the links_page_places rules only, no seeding, coverage, cost or private column."],
];
const swapLine = (source, from, to) => source.replace(`\n${from}\n`, `\n${to}\n`);
const rewind4318Fast = (base) => {
  const present = I4318F_SWAPS.map(([, next]) => countExactLine(base, next) === 1);
  if (present.every((p) => !p)) return base;
  if (!present.every(Boolean)) throw new Error("base contains a partial #4318 per-city places amendment");
  return I4318F_SWAPS.reduce((text, [prior, next]) => swapLine(text, next, prior), base);
};
const expectedAfter4318Fast = (base) => {
  for (const [prior] of I4318F_SWAPS) {
    if (countExactLine(base, prior) !== 1) throw new Error("base #4318 per-city places anchor is absent or duplicated");
  }
  return I4318F_SWAPS.reduce((text, [prior, next]) => swapLine(text, prior, next), base);
};

// #4452 — fourteenth binding amendment. Exactly TWO intended-public readers
// for usemingla.com: the live page content (published blocks, live forms
// without routing owners, inboxes, automations or staff ids, and form page
// slugs) and the one-hour page preview behind a high-entropy token. They sit
// directly after the #4318 live-cities reader and advance the intended-public
// count by two. Like #4318's per-city swap it is applied LAST: a base that
// already carries it is first rewound, run through the chain, and moved
// forward again, so the earlier amendments keep their original anchors.
const I4452_OLD_HEADER = I4318C_NEW_HEADER;
const I4452_NEW_HEADER =
  "# Signature count: 209 (intended-public 36, internally-gated 108, predicate/read-helper 62, PostGIS 3).";
const I4452_ANCHOR = I4318C_SIGNATURE;
const I4452_SIGNATURES = ["site_public_content()", "site_public_preview(p_token text)"];
const I4452_BLOCK = [
  "# #4452: usemingla.com page content; live published page blocks, live forms (no routing owners, inboxes, automations or staff ids) and form page slugs only, the same public facts the pages render.",
  I4452_SIGNATURES[0],
  "# #4452: one high-entropy, one-hour preview token resolves one page draft (the blog_public_preview pattern); a malformed, unknown or expired token returns NULL and no staff identity.",
  I4452_SIGNATURES[1],
].join("\n");
const I4452_NAMES = ["site_public_content(", "site_public_preview("];
const has4452Lookalike = (text) => I4452_NAMES.some((name) => text.includes(name)) || text.includes("# #4452:");
const rewind4452 = (base) => {
  if (
    I4452_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4452_ANCHOR}\n${I4452_BLOCK}\n`) &&
    countExactLine(base, I4452_NEW_HEADER) === 1
  ) {
    return base
      .replace(`${I4452_ANCHOR}\n${I4452_BLOCK}\n`, `${I4452_ANCHOR}\n`)
      .replace(I4452_NEW_HEADER, I4452_OLD_HEADER);
  }
  if (has4452Lookalike(base) || countExactLine(base, I4452_NEW_HEADER) !== 0) {
    throw new Error("base contains a partial or lookalike #4452 site page reader");
  }
  return base;
};
const expectedAfter4452 = (base) => {
  if (has4452Lookalike(base)) throw new Error("base contains a partial or lookalike #4452 site page reader");
  if (countExactLine(base, I4452_OLD_HEADER) !== 1) {
    throw new Error("base #4452 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4452_ANCHOR) !== 1) {
    throw new Error("base #4452 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I4452_OLD_HEADER, I4452_NEW_HEADER)
    .replace(`${I4452_ANCHOR}\n`, `${I4452_ANCHOR}\n${I4452_BLOCK}\n`);
};

// #4490 — fifteenth binding amendment. Exactly SIX intended-public venue reads
// (the public venue page, its four booking-pane reads and the deck card facts),
// each with its justification comment, directly after the #4452 preview reader;
// the retired four-argument pg_venue_available_slots line becomes the live
// five-argument signature in place (#4490 added the space argument); and the
// intended-public count advances by six. Applied LAST, like #4452: a base that
// already carries it is first rewound, run through the chain, and moved
// forward again.
const I4490_OLD_HEADER = I4452_NEW_HEADER;
const I4490_NEW_HEADER =
  "# Signature count: 216 (intended-public 42, internally-gated 108, predicate/read-helper 63, PostGIS 3).";
const I4490_ANCHOR = I4452_SIGNATURES[1];
const I4490_SIGNATURES = [
  "pg_public_venue_page(p_brand_slug text, p_venue_slug text)",
  "pg_venue_offer_availability(p_offering_id uuid, p_from date, p_to date, p_guests integer, p_price_option_id uuid)",
  "pg_venue_hire_options(p_offering_id uuid, p_window_id uuid, p_guests integer)",
  "pg_venue_hour_day(p_offering_id uuid, p_date date, p_guests integer, p_price_option_id uuid)",
  "pg_venue_available_tables(p_venue_id uuid, p_date date, p_party_size integer, p_slot_start timestamp with time zone, p_space_id uuid)",
  "pg_deck_venue_facts(p_place_ids uuid[])",
];
const I4490_BLOCK = [
  "# #4490: the public venue page; verified venues of live brands only; the page's own facts (spaces, hours, switched-on features, live offers and plans with their prices, upcoming public events); no contact, owner or buyer data.",
  I4490_SIGNATURES[0],
  "# #4490: day rows for one live offer of a verified venue of a live brand (open, full or closed, and the price per day); no buyer, booking or hold identity.",
  I4490_SIGNATURES[1],
  "# #4490: hire windows and prices for one live private-hire offer of a verified venue of a live brand; no buyer or booking identity.",
  I4490_SIGNATURES[2],
  "# #4490: hour slots for one live by-the-hour or hire offer of a verified venue; free or taken only, no buyer or booking identity.",
  I4490_SIGNATURES[3],
  "# #4490: free tables for one slot of a verified venue (table ids, names and seats, the guest table picker); no reservation or guest identity.",
  I4490_SIGNATURES[4],
  "# #4490 Explorer W3: deck card facts for at most 100 place ids; only verified venues of live, non-internal brands; slugs, names, venue type, switched-on features, live \"from\" prices the public venue page already lists, and whether an event is on today; no contact, owner, address or buyer data.",
  I4490_SIGNATURES[5],
].join("\n");
const I4490_SLOTS_PRIOR = "pg_venue_available_slots(p_date date, p_party_size integer, p_venue_id uuid, p_brand_id uuid)";
const I4490_SLOTS_NEXT = "pg_venue_available_slots(p_date date, p_party_size integer, p_venue_id uuid, p_brand_id uuid, p_space_id uuid)";
// The four-argument line STAYS, directly above the five-argument one, with this
// comment: the pre-#1931 and pre-#2117 replay lanes skip the #4490 P5 migration
// that replaces the reader, so those lanes still hold the four-argument
// definer and the anon gate there must find it allowlisted. In the full chain
// it is gone (the gate prints it as a stale line, never a failure).
const I4490_SLOTS_KEPT = [
  I4490_SLOTS_PRIOR,
  "# #4490 P5: the same public slot reader with the optional space filter. The 4-argument line above",
  "# stays because the pre-#1931 and pre-#2117 replay lanes skip the #4490 P5 migration that",
  "# replaces it; in the full chain only this 5-argument signature exists.",
  I4490_SLOTS_NEXT,
].join("\n");
const I4490_NAMES = [
  "pg_public_venue_page(",
  "pg_venue_offer_availability(",
  "pg_venue_hire_options(",
  "pg_venue_hour_day(",
  "pg_venue_available_tables(",
  "pg_deck_venue_facts(",
];
const has4490Lookalike = (text) =>
  I4490_NAMES.some((name) => text.includes(name)) || text.includes("# #4490") || text.includes(I4490_SLOTS_NEXT);
const rewind4490 = (base) => {
  if (
    I4490_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4490_ANCHOR}\n${I4490_BLOCK}\n`) &&
    countExactLine(base, I4490_SLOTS_NEXT) === 1 &&
    countExactLine(base, I4490_SLOTS_PRIOR) === 1 &&
    base.includes(`\n${I4490_SLOTS_KEPT}\n`) &&
    countExactLine(base, I4490_NEW_HEADER) === 1
  ) {
    return swapLine(
      base.replace(`${I4490_ANCHOR}\n${I4490_BLOCK}\n`, `${I4490_ANCHOR}\n`).replace(I4490_NEW_HEADER, I4490_OLD_HEADER),
      I4490_SLOTS_KEPT,
      I4490_SLOTS_PRIOR,
    );
  }
  if (has4490Lookalike(base) || countExactLine(base, I4490_NEW_HEADER) !== 0) {
    throw new Error("base contains a partial or lookalike #4490 venue reader");
  }
  return base;
};
const expectedAfter4490 = (base) => {
  if (has4490Lookalike(base)) throw new Error("base contains a partial or lookalike #4490 venue reader");
  if (countExactLine(base, I4490_OLD_HEADER) !== 1) {
    throw new Error("base #4490 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4490_ANCHOR) !== 1) {
    throw new Error("base #4490 insertion anchor is absent or duplicated");
  }
  if (countExactLine(base, I4490_SLOTS_PRIOR) !== 1) {
    throw new Error("base #4490 table-slots line is absent or duplicated");
  }
  return swapLine(
    base.replace(I4490_OLD_HEADER, I4490_NEW_HEADER).replace(`${I4490_ANCHOR}\n`, `${I4490_ANCHOR}\n${I4490_BLOCK}\n`),
    I4490_SLOTS_PRIOR,
    I4490_SLOTS_KEPT,
  );
};

// #4636 — sixteenth binding amendment. Exactly TWO intended-public readers for
// usemingla.com staff-built pages: one page's live published block list (or the
// live nav and footer) with its media URLs, and the index of live and taken-down
// staff-made pages (address, redirect, menu and SEO fields). They sit directly
// after the #4490 deck reader and advance the intended-public count by two.
// Applied LAST, like #4490: a base that already carries it is first rewound.
const I4636_OLD_HEADER = I4490_NEW_HEADER;
const I4636_NEW_HEADER =
  "# Signature count: 218 (intended-public 44, internally-gated 108, predicate/read-helper 63, PostGIS 3).";
const I4636_ANCHOR = I4490_SIGNATURES[5];
const I4636_SIGNATURES = ["site_public_page(p_page_key text)", "site_public_custom_index()"];
const I4636_BLOCK = [
  "# #4636: one usemingla.com page's LIVE published block list (or the live nav and footer) and the public URLs of the media it shows; NULL for drafts, unknown keys and unpublished staff pages. The same facts the page renders.",
  I4636_SIGNATURES[0],
  "# #4636: the address, redirect, menu and SEO fields of live and taken-down staff-made pages, for the catch-all route, sitemap and menu; never a draft, a staff id or an unpublished body.",
  I4636_SIGNATURES[1],
].join("\n");
const I4636_NAMES = ["site_public_page(", "site_public_custom_index("];
const has4636Lookalike = (text) => I4636_NAMES.some((name) => text.includes(name)) || text.includes("# #4636");
const rewind4636 = (base) => {
  if (
    I4636_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4636_ANCHOR}\n${I4636_BLOCK}\n`) &&
    countExactLine(base, I4636_NEW_HEADER) === 1
  ) {
    return base
      .replace(`${I4636_ANCHOR}\n${I4636_BLOCK}\n`, `${I4636_ANCHOR}\n`)
      .replace(I4636_NEW_HEADER, I4636_OLD_HEADER);
  }
  if (has4636Lookalike(base) || countExactLine(base, I4636_NEW_HEADER) !== 0) {
    throw new Error("base contains a partial or lookalike #4636 staff page reader");
  }
  return base;
};
const expectedAfter4636 = (base) => {
  if (has4636Lookalike(base)) throw new Error("base contains a partial or lookalike #4636 staff page reader");
  if (countExactLine(base, I4636_OLD_HEADER) !== 1) {
    throw new Error("base #4636 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4636_ANCHOR) !== 1) {
    throw new Error("base #4636 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I4636_OLD_HEADER, I4636_NEW_HEADER)
    .replace(`${I4636_ANCHOR}\n`, `${I4636_ANCHOR}\n${I4636_BLOCK}\n`);
};

// #4943 — seventeenth binding amendment. Exactly TWO intended-public readers for
// the public read architecture: the per-place serving cell and the discover
// result, both called with the anon key by the public CDN routes
// (mingla-business/api/explore/v1/{places,discover}.js). They sit directly after
// the #4636 index reader and advance the intended-public count by two.
// Applied LAST, like #4636: a base that already carries it is first rewound.
const I4943_OLD_HEADER = I4636_NEW_HEADER;
const I4943_NEW_HEADER =
  "# Signature count: 220 (intended-public 46, internally-gated 108, predicate/read-helper 63, PostGIS 3).";
const I4943_ANCHOR = I4636_SIGNATURES[1];
const I4943_SIGNATURES = [
  "issue_4943_serving_discover(p_name text, p_country text)",
  "issue_4943_serving_place_cell(p_signal_id text, p_cell_id text)",
];
const I4943_BLOCK = [
  "# #4943: the public Explore discover result for one place name and country; allowlisted public fields and an order key only, no scores, takedowns re-checked, called by the public CDN route with the anon key.",
  I4943_SIGNATURES[0],
  "# #4943: one public place-cell serving payload; allowlisted public fields and an order key only, no scores, takedowns re-checked, called by the public CDN route with the anon key.",
  I4943_SIGNATURES[1],
].join("\n");
const I4943_NAMES = ["issue_4943_serving_discover(", "issue_4943_serving_place_cell("];
const has4943Lookalike = (text) => I4943_NAMES.some((name) => text.includes(name)) || text.includes("# #4943");
const rewind4943 = (base) => {
  if (
    I4943_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4943_ANCHOR}\n${I4943_BLOCK}\n`) &&
    countExactLine(base, I4943_NEW_HEADER) === 1
  ) {
    return base
      .replace(`${I4943_ANCHOR}\n${I4943_BLOCK}\n`, `${I4943_ANCHOR}\n`)
      .replace(I4943_NEW_HEADER, I4943_OLD_HEADER);
  }
  if (has4943Lookalike(base) || countExactLine(base, I4943_NEW_HEADER) !== 0) {
    throw new Error("base contains a partial or lookalike #4943 serving reader");
  }
  return base;
};
const expectedAfter4943 = (base) => {
  if (has4943Lookalike(base)) throw new Error("base contains a partial or lookalike #4943 serving reader");
  if (countExactLine(base, I4943_OLD_HEADER) !== 1) {
    throw new Error("base #4943 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4943_ANCHOR) !== 1) {
    throw new Error("base #4943 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I4943_OLD_HEADER, I4943_NEW_HEADER)
    .replace(`${I4943_ANCHOR}\n`, `${I4943_ANCHOR}\n${I4943_BLOCK}\n`);
};

// #4847 — eighteenth binding amendment. Exactly ONE intended-public reader for
// Flows: one live moved form's slice of the anonymous site_public_content
// projection (wording and answer labels only), read by the public form route
// only after a refused Send, through a 5-second shared cache. It sits directly
// after the #4943 place-cell reader and advances the intended-public count by one.
// Applied LAST, like #4943: a base that already carries it is first rewound.
const I4847_OLD_HEADER = I4943_NEW_HEADER;
const I4847_NEW_HEADER =
  "# Signature count: 221 (intended-public 47, internally-gated 108, predicate/read-helper 63, PostGIS 3).";
const I4847_ANCHOR = I4943_SIGNATURES[1];
const I4847_SIGNATURES = ["site_public_form_now(p_key text)"];
const I4847_BLOCK = [
  "# #4847: one live moved form's entry of the public site_public_content projection (question wording and answer labels only, no points, grades, rules or owner); NULL for any key that is not a live moved form. Read only after a refused Send, through a 5-second shared cache.",
  I4847_SIGNATURES[0],
].join("\n");
const I4847_NAMES = ["site_public_form_now("];
const has4847Lookalike = (text) => I4847_NAMES.some((name) => text.includes(name)) || text.includes("# #4847");
const rewind4847 = (base) => {
  if (
    I4847_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4847_ANCHOR}\n${I4847_BLOCK}\n`) &&
    countExactLine(base, I4847_NEW_HEADER) === 1
  ) {
    return base
      .replace(`${I4847_ANCHOR}\n${I4847_BLOCK}\n`, `${I4847_ANCHOR}\n`)
      .replace(I4847_NEW_HEADER, I4847_OLD_HEADER);
  }
  if (has4847Lookalike(base) || countExactLine(base, I4847_NEW_HEADER) !== 0) {
    throw new Error("base contains a partial or lookalike #4847 moved-form reader");
  }
  return base;
};
const expectedAfter4847 = (base) => {
  if (has4847Lookalike(base)) throw new Error("base contains a partial or lookalike #4847 moved-form reader");
  if (countExactLine(base, I4847_OLD_HEADER) !== 1) {
    throw new Error("base #4847 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4847_ANCHOR) !== 1) {
    throw new Error("base #4847 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I4847_OLD_HEADER, I4847_NEW_HEADER)
    .replace(`${I4847_ANCHOR}\n`, `${I4847_ANCHOR}\n${I4847_BLOCK}\n`);
};

// #4931 — nineteenth binding amendment. Exactly ONE intended-public function: a
// signed-out phone removing its own push registration. It sits directly after the
// #4847 reader and advances the intended-public count by one.
// Applied LAST, like #4847: a base that already carries it is first rewound.
const I4931_OLD_HEADER = I4847_NEW_HEADER;
const I4931_NEW_HEADER =
  "# Signature count: 222 (intended-public 48, internally-gated 108, predicate/read-helper 63, PostGIS 3).";
const I4931_ANCHOR = I4847_SIGNATURES[0];
const I4931_SIGNATURES = ["unregister_push_device(p_app text, p_platform text, p_token text, p_user_id uuid)"];
const I4931_BLOCK = [
  "# #4931: a signed-out phone takes itself off push notifications. The caller must send the phone's own push address and whose phone it was; it can only delete that one registration and returns nothing.",
  I4931_SIGNATURES[0],
].join("\n");
const I4931_NAMES = ["unregister_push_device("];
const has4931Lookalike = (text) => I4931_NAMES.some((name) => text.includes(name)) || text.includes("# #4931");
const rewind4931 = (base) => {
  if (
    I4931_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4931_ANCHOR}\n${I4931_BLOCK}\n`) &&
    countExactLine(base, I4931_NEW_HEADER) === 1
  ) {
    return base
      .replace(`${I4931_ANCHOR}\n${I4931_BLOCK}\n`, `${I4931_ANCHOR}\n`)
      .replace(I4931_NEW_HEADER, I4931_OLD_HEADER);
  }
  if (has4931Lookalike(base) || countExactLine(base, I4931_NEW_HEADER) !== 0) {
    throw new Error("base contains a partial or lookalike #4931 phone removal");
  }
  return base;
};
const expectedAfter4931 = (base) => {
  if (has4931Lookalike(base)) throw new Error("base contains a partial or lookalike #4931 phone removal");
  if (countExactLine(base, I4931_OLD_HEADER) !== 1) {
    throw new Error("base #4931 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4931_ANCHOR) !== 1) {
    throw new Error("base #4931 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I4931_OLD_HEADER, I4931_NEW_HEADER)
    .replace(`${I4931_ANCHOR}\n`, `${I4931_ANCHOR}\n${I4931_BLOCK}\n`);
};

// #5022 — twentieth binding amendment. Exactly ONE intended-public reader: what a
// host's loyalty card offers, on a host or event page before sign-in. It sits
// directly after the #4931 phone removal and advances the intended-public count by one.
// Applied LAST, like #4931: a base that already carries it is first rewound.
const I5022_OLD_HEADER = I4931_NEW_HEADER;
const I5022_NEW_HEADER =
  "# Signature count: 223 (intended-public 49, internally-gated 108, predicate/read-helper 63, PostGIS 3).";
const I5022_ANCHOR = I4931_SIGNATURES[0];
const I5022_SIGNATURES = ["loyalty_offer(p_brand_id uuid, p_event_id uuid)"];
const I5022_BLOCK = [
  "# #5022: what a host's loyalty card offers, on a host or event page before sign-in; the brand's name, the public deal and whether the event counts, NULL when the brand has no loyalty. No guest, order or money data.",
  I5022_SIGNATURES[0],
].join("\n");
const I5022_NAMES = ["loyalty_offer("];
const has5022Lookalike = (text) => I5022_NAMES.some((name) => text.includes(name)) || text.includes("# #5022");
const rewind5022 = (base) => {
  if (
    I5022_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I5022_ANCHOR}\n${I5022_BLOCK}\n`) &&
    countExactLine(base, I5022_NEW_HEADER) === 1
  ) {
    return base
      .replace(`${I5022_ANCHOR}\n${I5022_BLOCK}\n`, `${I5022_ANCHOR}\n`)
      .replace(I5022_NEW_HEADER, I5022_OLD_HEADER);
  }
  if (has5022Lookalike(base) || countExactLine(base, I5022_NEW_HEADER) !== 0) {
    throw new Error("base contains a partial or lookalike #5022 loyalty reader");
  }
  return base;
};
const expectedAfter5022 = (base) => {
  if (has5022Lookalike(base)) throw new Error("base contains a partial or lookalike #5022 loyalty reader");
  if (countExactLine(base, I5022_OLD_HEADER) !== 1) {
    throw new Error("base #5022 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I5022_ANCHOR) !== 1) {
    throw new Error("base #5022 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I5022_OLD_HEADER, I5022_NEW_HEADER)
    .replace(`${I5022_ANCHOR}\n`, `${I5022_ANCHOR}\n${I5022_BLOCK}\n`);
};

// The count header every later amendment leaves in place.
const CURRENT_HEADER = I5022_NEW_HEADER;

const countExactLine = (source, expected) => source.split(/\r?\n/).filter((line) => line.trim() === expected).length;

const expectedAfter2986 = (base) => {
  const baseHasPair = SIGNATURES.every((signature) => countExactLine(base, signature) === 1);
  if (baseHasPair) return base;
  if (SIGNATURES.some((signature) => base.includes(signature))) {
    throw new Error("base contains a partial or lookalike #2986 signature set");
  }
  if (countExactLine(base, OLD_HEADER) !== 1) throw new Error("base #2986 count-header anchor is absent or duplicated");
  if (countExactLine(base, ANCHOR) !== 1) throw new Error("base #2986 insertion anchor is absent or duplicated");
  return base.replace(OLD_HEADER, NEW_HEADER).replace(ANCHOR, `${ANCHOR}\n${EXACT_BLOCK}`);
};

// #3426 — applied on top of #2986. A base that already carries the exact block
// is returned unchanged, so every later change must leave the file byte-equal.
const expectedAfter3426 = (base) => {
  if (countExactLine(base, I3426_SIGNATURE) === 1 && base.includes(`${I3426_ANCHOR}\n${I3426_BLOCK}\n`)) return base;
  if (base.includes(I3426_NAME) || base.includes("#3426")) {
    throw new Error("base contains a partial or lookalike #3426 reader");
  }
  if (countExactLine(base, I3426_ANCHOR) !== 1) throw new Error("base #3426 insertion anchor is absent or duplicated");
  return base.replace(`${I3426_ANCHOR}\n`, `${I3426_ANCHOR}\n${I3426_BLOCK}\n`);
};

// #3281 — applied on top of #3426. A base that already carries the exact block
// is returned unchanged, so every later change must leave the file byte-equal.
const expectedAfter3281 = (base) => {
  if (
    countExactLine(base, I3281_SIGNATURE) === 1 &&
    base.includes(`${I3281_ANCHOR}\n${I3281_BLOCK}\n`)
  ) {
    return base;
  }
  if (base.includes(I3281_NAME) || base.includes("#3281 R3:")) {
    throw new Error("base contains a partial or lookalike #3281 R3 reader");
  }
  if (countExactLine(base, I3281_ANCHOR) !== 1) {
    throw new Error("base #3281 R3 insertion anchor is absent or duplicated");
  }
  return base.replace(`${I3281_ANCHOR}\n`, `${I3281_ANCHOR}\n${I3281_BLOCK}\n`);
};

// #3872 — applied on top of #3281. A settled base must retain the exact block
// byte-for-byte; partial, moved, or lookalike additions fail closed.
const expectedAfter3872 = (base) => {
  if (
    I3872_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I3872_ANCHOR}\n${I3872_BLOCK}\n`)
  ) {
    return base;
  }
  if (base.includes(I3872_NAME) || base.includes("# #3872 R1:")) {
    throw new Error("base contains a partial or lookalike #3872 R1 reader set");
  }
  if (countExactLine(base, I3872_ANCHOR) !== 1) {
    throw new Error("base #3872 R1 insertion anchor is absent or duplicated");
  }
  return base.replace(`${I3872_ANCHOR}\n`, `${I3872_ANCHOR}\n${I3872_BLOCK}\n`);
};

const expectedAfter3697 = (base) => {
  if (
    countExactLine(base, I3697_SIGNATURE) === 1 &&
    base.includes(`${I3697_ANCHOR}\n${I3697_BLOCK}\n`)
  ) {
    return base;
  }
  if (base.includes(I3697_NAME) || base.includes("# #3697:")) {
    throw new Error("base contains a partial or lookalike #3697 reader");
  }
  if (countExactLine(base, I3697_OLD_HEADER) !== 1) {
    throw new Error("base #3697 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I3697_ANCHOR) !== 1) {
    throw new Error("base #3697 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I3697_OLD_HEADER, I3697_NEW_HEADER)
    .replace(`${I3697_ANCHOR}\n`, `${I3697_ANCHOR}\n${I3697_BLOCK}\n`);
};

const expectedAfter3682 = (base) => {
  if (
    I3682_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I3682_ANCHOR}\n${I3682_BLOCK}\n`)
  ) {
    return base;
  }
  if (
    I3682_NAMES.some((name) => base.includes(name)) ||
    base.includes("# #3682: aggregate-only brand follower counts")
  ) {
    throw new Error("base contains a partial or lookalike #3682 follower-count reader set");
  }
  if (countExactLine(base, I3682_ANCHOR) !== 1) {
    throw new Error("base #3682 insertion anchor is absent or duplicated");
  }
  return base.replace(`${I3682_ANCHOR}\n`, `${I3682_ANCHOR}\n${I3682_BLOCK}\n`);
};

// #4111 — applied after #3682 (its anchor is the #3682 block's last reader).
const expectedAfter4111 = (base) => {
  if (
    I4111_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4111_ANCHOR}\n${I4111_BLOCK}\n`)
  ) {
    return base;
  }
  if (I4111_NAMES.some((name) => base.includes(name)) || base.includes("# #4111:")) {
    throw new Error("base contains a partial or lookalike #4111 brand-page enquiry reader set");
  }
  if (countExactLine(base, I4111_ANCHOR) !== 1) {
    throw new Error("base #4111 insertion anchor is absent or duplicated");
  }
  return base.replace(`${I4111_ANCHOR}\n`, `${I4111_ANCHOR}\n${I4111_BLOCK}\n`);
};

// #3872 R3/R4 — applied last; its anchor is the final PostGIS reader.
const expectedAfter3872Public = (base) => {
  if (
    I3872P_SIGNATURES.every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I3872P_ANCHOR}\n${I3872P_BLOCK}\n`)
  ) {
    return base;
  }
  if (I3872P_NAMES.some((name) => base.includes(name)) || base.includes("# === #3872 Creator Program public surfaces")) {
    throw new Error("base contains a partial or lookalike #3872 R3/R4 public reader set");
  }
  if (countExactLine(base, I3872P_ANCHOR) !== 1) {
    throw new Error("base #3872 R3/R4 insertion anchor is absent or duplicated");
  }
  return base.replace(`${I3872P_ANCHOR}\n`, `${I3872P_ANCHOR}\n${I3872P_BLOCK}\n`);
};

// #2829 W4 — applied after the existing eight amendments. A settled base must
// retain the exact comment, signature, placement, and count correction.
const expectedAfter2829 = (base) => {
  if (
    countExactLine(base, I2829_SIGNATURE) === 1 &&
    base.includes(`${I2829_ANCHOR}\n${I2829_BLOCK}\n`) &&
    (countExactLine(base, I2829_NEW_HEADER) === 1 || countExactLine(base, I4137_NEW_HEADER) === 1 ||
      countExactLine(base, I4318_NEW_HEADER) === 1 || countExactLine(base, I4318C_NEW_HEADER) === 1)
  ) {
    return base;
  }
  if (base.includes(I2829_NAME) || base.includes("# #2829 W4:")) {
    throw new Error("base contains a partial or lookalike #2829 W4 trip-guide reader");
  }
  if (countExactLine(base, I2829_OLD_HEADER) !== 1) {
    throw new Error("base #2829 W4 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I2829_ANCHOR) !== 1) {
    throw new Error("base #2829 W4 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I2829_OLD_HEADER, I2829_NEW_HEADER)
    .replace(`${I2829_ANCHOR}\n`, `${I2829_ANCHOR}\n${I2829_BLOCK}\n`);
};

const expectedAfter4137 = (base) => {
  if (
    [...I4137_PUBLIC_SIGNATURES, ...I4137_PREDICATE_SIGNATURES]
      .every((signature) => countExactLine(base, signature) === 1) &&
    base.includes(`${I4137_PUBLIC_ANCHOR}\n${I4137_PUBLIC_BLOCK}\n`) &&
    base.includes(`${I4137_PREDICATE_ANCHOR}\n${I4137_PREDICATE_BLOCK}\n`) &&
    (countExactLine(base, I4137_NEW_HEADER) === 1 || countExactLine(base, I4318_NEW_HEADER) === 1 ||
      countExactLine(base, I4318C_NEW_HEADER) === 1)
  ) {
    return base;
  }
  if (I4137_NAMES.some((name) => base.includes(name)) || base.includes("# #4137:")) {
    throw new Error("base contains a partial or lookalike #4137 Blog reader set");
  }
  if (countExactLine(base, I4137_OLD_HEADER) !== 1) {
    throw new Error("base #4137 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4137_PUBLIC_ANCHOR) !== 1) {
    throw new Error("base #4137 public-reader anchor is absent or duplicated");
  }
  if (countExactLine(base, I4137_PREDICATE_ANCHOR) !== 1) {
    throw new Error("base #4137 predicate-reader anchor is absent or duplicated");
  }
  return base
    .replace(I4137_OLD_HEADER, I4137_NEW_HEADER)
    .replace(`${I4137_PUBLIC_ANCHOR}\n`, `${I4137_PUBLIC_ANCHOR}\n${I4137_PUBLIC_BLOCK}\n`)
    .replace(`${I4137_PREDICATE_ANCHOR}\n`, `${I4137_PREDICATE_ANCHOR}\n${I4137_PREDICATE_BLOCK}\n`);
};

// #4318 — applied on top of #4137. A settled base must keep the exact block,
// its placement and the count; partial, moved or lookalike additions fail closed.
const expectedAfter4318 = (base) => {
  if (
    countExactLine(base, I4318_SIGNATURE) === 1 &&
    countExactLine(base, I4318_PLACES_SIGNATURE) === 1 &&
    base.includes(`${I4318_ANCHOR}\n${I4318_BLOCK}\n`) &&
    (countExactLine(base, I4318_NEW_HEADER) === 1 || countExactLine(base, I4318C_NEW_HEADER) === 1)
  ) {
    return base;
  }
  if (base.includes(I4318_NAME) || base.includes(I4318_PLACES_NAME) || base.includes("# #4318:")) {
    throw new Error("base contains a partial or lookalike #4318 /links reader");
  }
  if (countExactLine(base, I4318_OLD_HEADER) !== 1) {
    throw new Error("base #4318 count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4318_ANCHOR) !== 1) {
    throw new Error("base #4318 insertion anchor is absent or duplicated");
  }
  return base
    .replace(I4318_OLD_HEADER, I4318_NEW_HEADER)
    .replace(`${I4318_ANCHOR}\n`, `${I4318_ANCHOR}\n${I4318_BLOCK}\n`);
};

// #4318 live cities — applied on top of #4318. A settled base must keep the
// exact block, its placement and the count; partial, moved or lookalike
// additions fail closed.
const expectedAfter4318Cities = (base) => {
  if (
    countExactLine(base, I4318C_SIGNATURE) === 1 &&
    base.includes(`${I4318C_ANCHOR}\n${I4318C_BLOCK}\n`) &&
    countExactLine(base, I4318C_NEW_HEADER) === 1
  ) {
    return base;
  }
  if (base.includes(I4318C_NAME) || base.includes("# #4318 live cities:")) {
    throw new Error("base contains a partial or lookalike #4318 /links live-cities reader");
  }
  if (countExactLine(base, I4318C_OLD_HEADER) !== 1) {
    throw new Error("base #4318 live-cities count-header anchor is absent or duplicated");
  }
  if (countExactLine(base, I4318C_ANCHOR) !== 1) {
    throw new Error("base #4318 live-cities insertion anchor is absent or duplicated");
  }
  return base
    .replace(I4318C_OLD_HEADER, I4318C_NEW_HEADER)
    .replace(`${I4318C_ANCHOR}\n`, `${I4318C_ANCHOR}\n${I4318C_BLOCK}\n`);
};

export const expectedAllowlist = (input) => {
  const base = rewind4318Fast(rewind4452(rewind4490(rewind4636(rewind4943(rewind4847(rewind4931(rewind5022(input))))))));
  return expectedAfter5022(expectedAfter4931(expectedAfter4847(expectedAfter4943(expectedAfter4636(expectedAfter4490(expectedAfter4452(expectedAfter4318Fast(expectedAfter4318Cities(expectedAfter4318(expectedAfter4137(
    expectedAfter2829(
      expectedAfter3872Public(
        expectedAfter4111(
          expectedAfter3872(
            expectedAfter3682(
              expectedAfter3697(expectedAfter3281(expectedAfter3426(expectedAfter2986(base)))),
            ),
          ),
        ),
      ),
    ),
  )))))))))));
};

export const validate = ({ baseAllowlist, currentAllowlist }) => {
  const failures = [];
  let expected = "";
  try {
    expected = expectedAllowlist(baseAllowlist);
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
  if (expected && currentAllowlist !== expected) {
    failures.push(
      "allowlist delta is not the exact #2986 pair/comments/header correction plus the exact #3426 reader, #3281 R3 slot reader, #3697 pixel-mode reader, #3682 aggregate follower-count readers, #3872 R1 display readers, #4111 brand-page enquiry readers, #3872 R3/R4 public creator, Local and referral readers, #2829 W4 public trip-guide reader, #4137 Blog readers, #4318 /links week and places readers, the #4318 /links live-cities reader, the #4452 site page readers, the #4490 venue page and deck readers, and the #4636 staff page readers, the #4943 serving readers, the #4847 moved-form reader, the #4931 phone removal, and the #5022 loyalty reader",
    );
  }
  for (const signature of [
    ...SIGNATURES,
    I3426_SIGNATURE,
    I3281_SIGNATURE,
    I3697_SIGNATURE,
    ...I3682_SIGNATURES,
    ...I3872_SIGNATURES,
    ...I4111_SIGNATURES,
    ...I3872P_SIGNATURES,
    I2829_SIGNATURE,
    ...I4137_PUBLIC_SIGNATURES,
    ...I4137_PREDICATE_SIGNATURES,
    I4318_SIGNATURE,
    I4318F_PLACES_SIGNATURE,
    I4318C_SIGNATURE,
    ...I4452_SIGNATURES,
    ...I4490_SIGNATURES,
    I4490_SLOTS_NEXT,
    ...I4636_SIGNATURES,
    ...I4943_SIGNATURES,
    ...I4847_SIGNATURES,
    ...I4931_SIGNATURES,
    ...I5022_SIGNATURES,
  ]) {
    if (countExactLine(currentAllowlist, signature) !== 1) failures.push(`signature must occur exactly once: ${signature}`);
  }
  return failures;
};

const fixtureBase = () => [
  "# fixture",
  OLD_HEADER,
  I3697_ANCHOR,
  I3426_ANCHOR,
  ANCHOR,
  I3872_ANCHOR,
  I3281_ANCHOR,
  "place_discovery_range_for_viewer(p_place_pool_id uuid)",
  I4490_SLOTS_PRIOR,
  I4137_PREDICATE_ANCHOR,
  I3872P_ANCHOR,
  "",
].join("\n");

const runPostFoldBaseRegression = (allowlist) => {
  const root = mkdtempSync(resolve(tmpdir(), "allowlist-post-fold-"));
  const script = resolve(root, "scripts/ci/issue_2986_allowlist_delta_gate.mjs");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  try {
    mkdirSync(dirname(script), { recursive: true });
    mkdirSync(dirname(resolve(root, ALLOWLIST_PATH)), { recursive: true });
    writeFileSync(script, readFileSync(fileURLToPath(import.meta.url)));
    writeFileSync(resolve(root, ALLOWLIST_PATH), allowlist);
    git("init", "--quiet");
    git("add", ".");
    git("-c", "user.name=CI fixture", "-c", "user.email=fixture@example.invalid",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "Post-fold base fixture");
    const base = git("rev-parse", "HEAD").trim();
    if (git("ls-tree", "--name-only", base, "--", RETIRED_WORKFLOW_PATH).trim()) {
      throw new Error("post-fold fixture unexpectedly contains the retired workflow");
    }
    const invoke = () => spawnSync(process.execPath, [script, "--base-sha", base],
      { cwd: root, encoding: "utf8", timeout: 10_000 });
    const clean = invoke();
    if (clean.status !== 0) throw new Error(`post-fold base was refused: ${clean.stderr}`);
    writeFileSync(resolve(root, ALLOWLIST_PATH), `${allowlist}forged_after_fold()\n`);
    const forged = invoke();
    if (forged.status === 0 || !forged.stderr.includes("allowlist delta")) {
      throw new Error("post-fold base did not reject an unauthorized anonymous reader");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const runSelfTest = () => {
  // The #4318 blocks as a settled head carries them (after the per-city swap).
  const forwardBlock = (block) => I4318F_SWAPS.reduce((text, [prior, next]) => `\n${text}\n`.replace(`\n${prior}\n`, `\n${next}\n`).slice(1, -1), block);
  const H4318_BLOCK = forwardBlock(I4318_BLOCK);
  const H4318C_BLOCK = forwardBlock(I4318C_BLOCK);
  const base = fixtureBase();
  const head = expectedAllowlist(base);
  const cases = [
    ["canonical exact pair", head, true],
    ["third function", `${head}forged_third_function()\n`, false],
    ["signature removed", head.replace(`${SIGNATURES[0]}\n`, ""), false],
    ["signature changed", head.replace(SIGNATURES[0], "resolve_public_search_document(path text)"), false],
    ["lookalike overload", `${head}resolve_public_search_document(p_path text, p_debug boolean)\n`, false],
    ["comment substitution", head.replace("# #2986: exact Host-relative path only;", "# approved somehow:"), false],
    ["unrelated baseline edit", head.replace("place_discovery_range_for_viewer", "changed_baseline_reader"), false],
    // #3426 — the second amendment is exactly one reader and one comment.
    ["#3426 reader missing", head.replace(`${I3426_BLOCK}\n`, ""), false],
    ["#3426 comment missing", head.replace(`${I3426_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#3426 comment substituted", head.replace("# #3426: one date-decided section", "# #3426: approved somehow"), false],
    ["#3426 signature changed", head.replace(I3426_SIGNATURE, I3426_SIGNATURE.replace("p_section text", "p_section_name text")), false],
    ["#3426 lookalike overload", `${head}pg_public_brand_offering_section(p_brand_slug text, p_section text)\n`, false],
    ["#3426 moved away from its anchor", head.replace(`${I3426_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I3426_BLOCK}\n`), false],
    ["#3426 plus a forged neighbour", head.replace(`${I3426_BLOCK}\n`, `${I3426_BLOCK}\nforged_neighbour_function()\n`), false],
    // #3281 R3 — the third amendment is exactly one reader and its comment.
    ["#3281 reader missing", head.replace(`${I3281_BLOCK}\n`, ""), false],
    ["#3281 comment missing", head.replace(`${I3281_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#3281 comment substituted", head.replace("# #3281 R3: buyer time-step remaining", "# #3281 R3: approved somehow"), false],
    ["#3281 signature changed", head.replace(I3281_SIGNATURE, I3281_SIGNATURE.replace("p_ticket_type_id uuid", "p_ticket uuid")), false],
    ["#3281 lookalike overload", `${head}pg_experience_slot_availability(p_event_id uuid)\n`, false],
    ["#3281 moved away from its anchor", head.replace(`${I3281_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I3281_BLOCK}\n`), false],
    ["#3281 plus a forged neighbour", head.replace(`${I3281_BLOCK}\n`, `${I3281_BLOCK}\nforged_neighbour_function()\n`), false],
    // #3872 R1 — the fourth amendment is exactly three readers and three comments.
    ["#3872 reader set missing", head.replace(`${I3872_BLOCK}\n`, ""), false],
    ["#3872 comment missing", head.replace(`${I3872_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#3872 comment substituted", head.replace("# #3872 R1: public event tiers", "# #3872 R1: approved somehow"), false],
    ["#3872 signature changed", head.replace(I3872_SIGNATURES[0], "pg_public_event_tier_pricing(p_event uuid)"), false],
    ["#3872 lookalike overload", `${head}pg_public_event_tier_pricing(p_event_id uuid, p_debug boolean)\n`, false],
    ["#3872 moved away from its anchor", head.replace(`${I3872_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I3872_BLOCK}\n`), false],
    ["#3872 plus a forged neighbour", head.replace(`${I3872_BLOCK}\n`, `${I3872_BLOCK}\nforged_neighbour_function()\n`), false],
    // #3697 — the fourth amendment is exactly one reader, one comment and the
    // matching count correction.
    ["#3697 reader missing", head.replace(`${I3697_BLOCK}\n`, ""), false],
    ["#3697 comment missing", head.replace(`${I3697_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#3697 comment substituted", head.replace("# #3697: one non-sensitive country-mode scalar", "# #3697: approved somehow"), false],
    ["#3697 signature changed", head.replace(I3697_SIGNATURE, "ad_pixel_public_config(country_code text)"), false],
    ["#3697 lookalike overload", `${head}ad_pixel_public_config(p_country_code text, p_debug boolean)\n`, false],
    ["#3697 moved away from its anchor", head.replace(`${I3697_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I3697_BLOCK}\n`), false],
    ["#3697 plus a forged neighbour", head.replace(`${I3697_BLOCK}\n`, `${I3697_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#3697 count not corrected", head.replace(CURRENT_HEADER, I3697_OLD_HEADER), false],
    // #3682 — the fifth amendment is exactly two aggregate-only readers and
    // their one product-decision comment.
    ["#3682 block missing", head.replace(`${I3682_BLOCK}\n`, ""), false],
    ["#3682 comment missing", head.replace(`${I3682_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#3682 comment substituted", head.replace("# #3682: aggregate-only brand follower counts", "# #3682: approved somehow"), false],
    ["#3682 signature changed", head.replace(I3682_SIGNATURES[0], "get_brand_follower_count(brand_id uuid)"), false],
    ["#3682 lookalike overload", `${head}get_brand_follower_count(p_brand_id uuid, p_debug boolean)\n`, false],
    ["#3682 moved away from its anchor", head.replace(`${I3682_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I3682_BLOCK}\n`), false],
    ["#3682 plus a forged neighbour", head.replace(`${I3682_BLOCK}\n`, `${I3682_BLOCK}\nforged_neighbour_function()\n`), false],
    // #4111 — the sixth amendment is exactly two brand-page readers and their
    // one comment, directly after the #3682 block, with no header change.
    ["#4111 block missing", head.replace(`${I4111_BLOCK}\n`, ""), false],
    ["#4111 comment missing", head.replace(`${I4111_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#4111 comment substituted", head.replace("# #4111: signed-out brand pages need", "# #4111: approved somehow"), false],
    ["#4111 signature changed", head.replace(I4111_SIGNATURES[0], "brand_enquiry_public_profile(brand_id uuid)"), false],
    ["#4111 lookalike overload", `${head}issue_4111_brand_takes_enquiries(p_brand_id uuid, p_debug boolean)\n`, false],
    ["#4111 moved away from its anchor", head.replace(`${I4111_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I4111_BLOCK}\n`), false],
    ["#4111 plus a forged neighbour", head.replace(`${I4111_BLOCK}\n`, `${I4111_BLOCK}\nforged_neighbour_function()\n`), false],
    // #3872 R3/R4 — the seventh amendment is exactly the commented public
    // block after the PostGIS tail, with no header change.
    ["#3872 R3/R4 block missing", head.replace(`${I3872P_BLOCK}\n`, ""), false],
    ["#3872 R3/R4 comment substituted", head.replace("# === #3872 Creator Program public surfaces", "# === approved somehow"), false],
    ["#3872 R3/R4 signature changed", head.replace(I3872P_SIGNATURES[0], "gig_ratings_public(creator_account_id uuid)"), false],
    ["#3872 R3/R4 lookalike overload", `${head}referral_link_resolve(p_slug text, p_debug boolean)\n`, false],
    ["#3872 R3/R4 reader dropped", head.replace(`${I3872P_SIGNATURES[8]}\n`, ""), false],
    ["#3872 R3/R4 plus a forged neighbour", head.replace(`${I3872P_BLOCK}\n`, `${I3872P_BLOCK}\nforged_neighbour_function()\n`), false],
    // #2829 W4 — the ninth amendment is exactly one public trip-guide reader,
    // its decision comment, its placement, and the matching count correction.
    ["#2829 W4 block missing", head.replace(`${I2829_BLOCK}\n`, ""), false],
    ["#2829 W4 comment missing", head.replace(`${I2829_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#2829 W4 comment substituted", head.replace("# #2829 W4: one public trip's guide", "# #2829 W4: approved somehow"), false],
    ["#2829 W4 signature changed", head.replace(I2829_SIGNATURE, "pg_public_trip_guide(trip_id uuid)"), false],
    ["#2829 W4 lookalike overload", `${head}pg_public_trip_guide(p_trip_id uuid, p_debug boolean)\n`, false],
    ["#2829 W4 moved away from its anchor", head.replace(`${I2829_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I2829_BLOCK}\n`), false],
    ["#2829 W4 plus a forged neighbour", head.replace(`${I2829_BLOCK}\n`, `${I2829_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#2829 W4 count not corrected", head.replace(CURRENT_HEADER, I2829_OLD_HEADER), false],
    ["#2829 W4 header edited", head.replace(CURRENT_HEADER, "# Signature count: 207 (intended-public 38, internally-gated 108, predicate/read-helper 58, PostGIS 3)."), false],
    // #4137 — the tenth amendment is exactly two public Blog readers, four
    // boolean RLS helpers, their decision comments, placement, and count.
    ["#4137 public block missing", head.replace(`${I4137_PUBLIC_BLOCK}\n`, ""), false],
    ["#4137 predicate block missing", head.replace(`${I4137_PREDICATE_BLOCK}\n`, ""), false],
    ["#4137 public comment missing", head.replace(`${I4137_PUBLIC_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#4137 predicate comment missing", head.replace(`${I4137_PREDICATE_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#4137 signature changed", head.replace(I4137_PUBLIC_SIGNATURES[0], "blog_public_post_embeds(slug text)"), false],
    ["#4137 lookalike overload", `${head}blog_public_preview(p_token text, p_debug boolean)\n`, false],
    ["#4137 helper dropped", head.replace(`${I4137_PREDICATE_SIGNATURES[3]}\n`, ""), false],
    ["#4137 public block moved", head.replace(`${I4137_PUBLIC_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I4137_PUBLIC_BLOCK}\n`), false],
    ["#4137 predicate block moved", head.replace(`${I4137_PREDICATE_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I4137_PREDICATE_BLOCK}\n`), false],
    ["#4137 count not corrected", head.replace(CURRENT_HEADER, I4137_OLD_HEADER), false],
    // #4318 — the eleventh amendment is exactly one /links reader, its
    // decision comment, its placement after the Blog preview, and the count.
    ["#4318 block missing", head.replace(`${H4318_BLOCK}\n`, ""), false],
    ["#4318 comment missing", head.replace(`${H4318_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#4318 comment substituted", head.replace("# #4318: the /links week:", "# #4318: approved somehow:"), false],
    ["#4318 signature changed", head.replace(`\n${I4318_SIGNATURE}\n`, "\nlinks_page_week(p_city text)\n"), false],
    ["#4318 lookalike overload", `${head}links_page_week(p_debug boolean)\n`, false],
    ["#4318 moved away from its anchor", head.replace(`${H4318_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${H4318_BLOCK}\n`), false],
    ["#4318 plus a forged neighbour", head.replace(`${H4318_BLOCK}\n`, `${H4318_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4318 places reader dropped", head.replace(`\n${I4318F_PLACES_SIGNATURE}\n`, "\n"), false],
    ["#4318 places signature changed", head.replace(I4318F_PLACES_SIGNATURE, "links_page_places(lat double precision, lng double precision)"), false],
    // #4318 per-city places — the thirteenth amendment rewrites exactly the
    // places signature and two comments; any one left behind fails closed.
    ["#4318 per-city places reverted to the 4-argument signature", swapLine(head, I4318F_PLACES_SIGNATURE, I4318_PLACES_SIGNATURE), false],
    ["#4318 per-city places comment not rewritten", swapLine(head, I4318F_SWAPS[0][1], I4318F_SWAPS[0][0]), false],
    ["#4318 live cities comment still says count", swapLine(head, I4318F_SWAPS[2][1], I4318F_SWAPS[2][0]), false],
    ["#4318 per-city places both signatures", head.replace(`\n${I4318F_PLACES_SIGNATURE}\n`, `\n${I4318F_PLACES_SIGNATURE}\n${I4318_PLACES_SIGNATURE}\n`), false],
    ["#4318 places lookalike overload", `${head}links_page_places(p_lat double precision, p_lng double precision)\n`, false],
    ["#4318 count not corrected", head.replace(CURRENT_HEADER, I4318_OLD_HEADER), false],
    // #4318 live cities — the twelfth amendment is exactly one reader, its
    // decision comment, its placement after the places reader, and the count.
    ["#4318 live cities block missing", head.replace(`${H4318C_BLOCK}\n`, ""), false],
    ["#4318 live cities comment missing", head.replace(`${H4318C_BLOCK.split("\n")[0]}\n`, ""), false],
    ["#4318 live cities comment substituted", head.replace("# #4318 live cities: every city", "# #4318 live cities: approved somehow"), false],
    ["#4318 live cities signature changed", head.replace(`\n${I4318C_SIGNATURE}\n`, "\nlinks_page_cities(p_all boolean)\n"), false],
    ["#4318 live cities lookalike overload", `${head}links_page_cities(p_debug boolean)\n`, false],
    ["#4318 live cities moved away from its anchor", head.replace(`${H4318C_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${H4318C_BLOCK}\n`), false],
    ["#4318 live cities plus a forged neighbour", head.replace(`${H4318C_BLOCK}\n`, `${H4318C_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4318 live cities count not corrected", head.replace(CURRENT_HEADER, I4318C_OLD_HEADER), false],
    // #4452 — the fourteenth amendment is exactly two site page readers, their
    // comments, their placement after the live-cities reader and the count.
    ["#4452 block missing", head.replace(`${I4452_BLOCK}\n`, ""), false],
    ["#4452 block missing, count kept", head.replace(`${I4452_BLOCK}\n`, "").replace(CURRENT_HEADER, I4452_OLD_HEADER), false],
    ["#4452 content reader dropped", head.replace(`\n${I4452_SIGNATURES[0]}\n`, "\n"), false],
    ["#4452 preview reader dropped", head.replace(`\n${I4452_SIGNATURES[1]}\n`, "\n"), false],
    ["#4452 comment substituted", head.replace("# #4452: usemingla.com page content;", "# #4452: approved somehow;"), false],
    ["#4452 signature changed", head.replace(`\n${I4452_SIGNATURES[1]}\n`, "\nsite_public_preview(p_token text, p_debug boolean)\n"), false],
    ["#4452 lookalike overload", `${head}site_public_content(p_page text)\n`, false],
    ["#4452 moved away from its anchor", head.replace(`${I4452_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I4452_BLOCK}\n`), false],
    ["#4452 plus a forged neighbour", head.replace(`${I4452_BLOCK}\n`, `${I4452_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4452 count not corrected", head.replace(CURRENT_HEADER, I4452_OLD_HEADER), false],
    // #4490 — six venue readers with their comments, the table-slots swap and the count.
    ["#4490 block missing", head.replace(`${I4490_BLOCK}\n`, ""), false],
    ["#4490 block missing, count kept", head.replace(`${I4490_BLOCK}\n`, "").replace(CURRENT_HEADER, I4490_OLD_HEADER), false],
    ["#4490 page reader dropped", head.replace(`\n${I4490_SIGNATURES[0]}\n`, "\n"), false],
    ["#4490 deck reader dropped", head.replace(`\n${I4490_SIGNATURES[5]}\n`, "\n"), false],
    ["#4490 comment substituted", head.replace("# #4490: the public venue page;", "# #4490: approved somehow;"), false],
    ["#4490 signature changed", head.replace(`\n${I4490_SIGNATURES[2]}\n`, "\npg_venue_hire_options(p_offering_id uuid, p_window_id uuid)\n"), false],
    ["#4490 lookalike overload", `${head}pg_venue_hour_day(p_offering_id uuid)\n`, false],
    ["#4490 moved away from its anchor", head.replace(`${I4490_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I4490_BLOCK}\n`), false],
    ["#4490 plus a forged neighbour", head.replace(`${I4490_BLOCK}\n`, `${I4490_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4490 count not corrected", head.replace(CURRENT_HEADER, I4490_OLD_HEADER), false],
    ["#4490 table-slots line not swapped", head.replace(`\n${I4490_SLOTS_NEXT}\n`, `\n${I4490_SLOTS_PRIOR}\n`), false],
    ["#4490 table-slots line kept beside the new one", head.replace(`\n${I4490_SLOTS_NEXT}\n`, `\n${I4490_SLOTS_PRIOR}\n${I4490_SLOTS_NEXT}\n`), false],
    ["#4490 table-slots line dropped", head.replace(`\n${I4490_SLOTS_NEXT}\n`, "\n"), false],
    ["#4490 kept four-argument line dropped", head.replace(`\n${I4490_SLOTS_PRIOR}\n`, "\n"), false],
    ["#4490 kept-line comment substituted", head.replace("# #4490 P5: the same public slot reader", "# #4490 P5: approved somehow"), false],
    // #4636 — the sixteenth amendment is exactly two readers and their comments.
    ["#4636 block missing", head.replace(`${I4636_BLOCK}\n`, ""), false],
    ["#4636 block missing, count kept", head.replace(`${I4636_BLOCK}\n`, "").replace(CURRENT_HEADER, I4636_OLD_HEADER), false],
    ["#4636 page reader dropped", head.replace(`\n${I4636_SIGNATURES[0]}\n`, "\n"), false],
    ["#4636 comment substituted", head.replace("# #4636: one usemingla.com page's LIVE", "# #4636: approved somehow"), false],
    ["#4636 signature changed", head.replace(`\n${I4636_SIGNATURES[0]}\n`, "\nsite_public_page(p_key text)\n"), false],
    ["#4636 lookalike overload", `${head}site_public_page(p_page_key text, p_draft boolean)\n`, false],
    ["#4636 moved away from its anchor", head.replace(`${I4636_BLOCK}\n`, "").replace("place_discovery_range_for_viewer(p_place_pool_id uuid)\n", `place_discovery_range_for_viewer(p_place_pool_id uuid)\n${I4636_BLOCK}\n`), false],
    ["#4636 plus a forged neighbour", head.replace(`${I4636_BLOCK}\n`, `${I4636_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4636 count not corrected", head.replace(CURRENT_HEADER, I4636_OLD_HEADER), false],
    // #4943 — the seventeenth amendment is exactly two readers and their comments.
    ["#4943 block missing", head.replace(`${I4943_BLOCK}\n`, ""), false],
    ["#4943 block missing, count kept", head.replace(`${I4943_BLOCK}\n`, "").replace(CURRENT_HEADER, I4943_OLD_HEADER), false],
    ["#4943 discover reader dropped", head.replace(`\n${I4943_SIGNATURES[0]}\n`, "\n"), false],
    ["#4943 comment substituted", head.replace("# #4943: the public Explore discover result", "# #4943: approved somehow"), false],
    ["#4943 signature changed", head.replace(`\n${I4943_SIGNATURES[1]}\n`, "\nissue_4943_serving_place_cell(p_id text)\n"), false],
    ["#4943 lookalike overload", `${head}issue_4943_serving_place_cell(p_signal_id text, p_cell_id text, p_debug boolean)\n`, false],
    ["#4943 plus a forged neighbour", head.replace(`${I4943_BLOCK}\n`, `${I4943_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4943 count not corrected", head.replace(CURRENT_HEADER, I4943_OLD_HEADER), false],
    // #4847 — the eighteenth amendment is exactly one reader and its comment.
    ["#4847 block missing", head.replace(`${I4847_BLOCK}\n`, ""), false],
    ["#4847 block missing, count kept", head.replace(`${I4847_BLOCK}\n`, "").replace(CURRENT_HEADER, I4847_OLD_HEADER), false],
    ["#4847 moved-form reader dropped", head.replace(`\n${I4847_SIGNATURES[0]}\n`, "\n"), false],
    ["#4847 comment substituted", head.replace("# #4847: one live moved form's entry", "# #4847: approved somehow"), false],
    ["#4847 signature changed", head.replace(`\n${I4847_SIGNATURES[0]}\n`, "\nsite_public_form_now(p_id text)\n"), false],
    ["#4847 lookalike overload", `${head}site_public_form_now(p_key text, p_draft boolean)\n`, false],
    ["#4847 plus a forged neighbour", head.replace(`${I4847_BLOCK}\n`, `${I4847_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4847 count not corrected", head.replace(CURRENT_HEADER, I4847_OLD_HEADER), false],
    // #4931 — the nineteenth amendment is exactly one function and its comment.
    ["#4931 block missing", head.replace(`${I4931_BLOCK}\n`, ""), false],
    ["#4931 block missing, count kept", head.replace(`${I4931_BLOCK}\n`, "").replace(CURRENT_HEADER, I4931_OLD_HEADER), false],
    ["#4931 phone removal dropped", head.replace(`\n${I4931_SIGNATURES[0]}\n`, "\n"), false],
    ["#4931 comment substituted", head.replace("# #4931: a signed-out phone takes itself off", "# #4931: approved somehow"), false],
    ["#4931 signature changed", head.replace(`\n${I4931_SIGNATURES[0]}\n`, "\nunregister_push_device(p_app text, p_platform text, p_token text)\n"), false],
    ["#4931 lookalike overload", `${head}unregister_push_device(p_user_id uuid)\n`, false],
    ["#4931 plus a forged neighbour", head.replace(`${I4931_BLOCK}\n`, `${I4931_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#4931 count not corrected", head.replace(CURRENT_HEADER, I4931_OLD_HEADER), false],
    // #5022 — the twentieth amendment is exactly one reader and its comment.
    ["#5022 block missing", head.replace(`${I5022_BLOCK}\n`, ""), false],
    ["#5022 block missing, count kept", head.replace(`${I5022_BLOCK}\n`, "").replace(CURRENT_HEADER, I5022_OLD_HEADER), false],
    ["#5022 reader dropped", head.replace(`\n${I5022_SIGNATURES[0]}\n`, "\n"), false],
    ["#5022 comment substituted", head.replace("# #5022: what a host's loyalty card offers", "# #5022: approved somehow"), false],
    ["#5022 signature changed", head.replace(`\n${I5022_SIGNATURES[0]}\n`, "\nloyalty_offer(p_brand_id uuid)\n"), false],
    ["#5022 lookalike overload", `${head}loyalty_offer(p_event_id uuid)\n`, false],
    ["#5022 plus a forged neighbour", head.replace(`${I5022_BLOCK}\n`, `${I5022_BLOCK}\nforged_neighbour_function()\n`), false],
    ["#5022 count not corrected", head.replace(CURRENT_HEADER, I5022_OLD_HEADER), false],
  ];
  for (const [name, candidate, shouldPass] of cases) {
    const passed = validate({ baseAllowlist: base, currentAllowlist: candidate }).length === 0;
    if (passed !== shouldPass) throw new Error(`self-test ${name} ${shouldPass ? "failed" : "was not rejected"}`);
  }
  // Once a base carries every amendment (#4452 included), the ONLY accepted head is that
  // base, byte for byte.
  const settled = expectedAllowlist(base);
  if (validate({ baseAllowlist: settled, currentAllowlist: settled }).length !== 0) {
    throw new Error("self-test settled base with every amendment failed");
  }
  if (validate({ baseAllowlist: settled, currentAllowlist: `${settled}forged_after_settle()\n` }).length === 0) {
    throw new Error("self-test settled base accepted a new line");
  }
  runPostFoldBaseRegression(settled);
  process.stdout.write("#2986 allowlist delta gate self-test PASS\n");
};

const runReal = (baseSha) => {
  if (!/^[0-9a-f]{7,64}$/i.test(baseSha || "")) throw new Error("a concrete git base SHA is required");
  const root = resolve(SCRIPT_DIR, "../..");
  const baseAllowlist = execFileSync("git", ["show", `${baseSha}:${ALLOWLIST_PATH}`], { cwd: root, encoding: "utf8" });
  const currentAllowlist = readFileSync(resolve(root, ALLOWLIST_PATH), "utf8");
  // Registration and replay order are enforced by the live batch contract.
  // This gate compares the immutable base allowlist with the proposed one.
  const failures = validate({ baseAllowlist, currentAllowlist });
  if (failures.length) throw new Error(failures.join("\n"));
  process.stdout.write(
    "#2986 exact allowlist pair + #3426 exact reader + #3281 R3 slot reader + #3697 pixel-mode reader + #3682 aggregate follower-count readers + #3872 R1 display readers + #4111 brand-page enquiry readers + #3872 R3/R4 public readers + #2829 W4 public trip-guide reader + #4137 Blog readers + #4318 /links week and places readers + #4318 /links live-cities reader + #4452 site page readers + #4490 venue page and deck readers PASS\n",
  );
};

if (process.argv.includes("--self-test")) {
  runSelfTest();
} else {
  const baseIndex = process.argv.indexOf("--base-sha");
  runReal(baseIndex >= 0 ? process.argv[baseIndex + 1] : "");
}
