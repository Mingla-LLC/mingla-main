/**
 * #4453 (spec v1 Part 4 foundation, spec v2 §6.4) — one rule for "this
 * section has real content". Studio refuses an ineligible block Ari writes,
 * the composer places only eligible sections, and the public renderer leaves
 * a section out when its live data is empty. All three read this file.
 *
 * invariant: I-SITES-SECTION-NEEDS-CONTENT — a section is placed only when
 * its source holds real content (test:
 * mingla-site-cms/src/lib/sectionSources.issue4453.test.ts).
 *
 * The inventory is counts and booleans only, computed server-side from the
 * brand's own data and the owner's own answers; nothing here holds copy.
 * A count the caller does not know is 0 (fail closed: not eligible).
 */

export type OfferingCounts = { readonly trip: number; readonly event: number; readonly experience: number };

export type ContentInventory = {
  readonly upcoming: OfferingCounts;
  readonly ended: OfferingCounts;
  readonly confirmed_reviews: number;
  readonly enabled_destinations: number;
  readonly enabled_stories: number;
  readonly ready_photos: number;
  readonly ready_videos: number;
  /** Q5 answers. */
  readonly value_points: number;
  /** Q6 answers. */
  readonly faq_items: number;
  /** Q7 answers (spec v2 §6.7). */
  readonly process_steps?: number;
  /** Q8 facts (spec v2 §5.6). */
  readonly quick_facts?: number;
  /** Owner phrases for the ticker (Q8 with "use in the ticker", or typed). */
  readonly ticker_phrases?: number;
  /** Approved Mingla place reviews of the brand's verified venues (§5.6). */
  readonly mingla_reviews?: number;
  readonly has_bio: boolean;
  readonly has_tagline: boolean;
  readonly has_contact_email: boolean;
  readonly has_city: boolean;
  readonly social_networks: readonly string[];
  readonly has_logo: boolean;
  readonly has_cover: boolean;
  /** Live booking facts (spec v2 §6.4; Core signs these in once the booking blocks ship). */
  readonly verified_venues?: number;
  readonly venue_reservations_on?: boolean;
  readonly open_venue_slots?: number;
  readonly live_stay_offerings?: number;
  readonly sellable_nights?: number;
  readonly bookable_dates?: number;
  readonly public_ticket_tiers?: number;
  readonly published_menu?: boolean;
  readonly booking_target?: boolean;
  /** #4607 — active, hireable spaces of the brand's one verified venue (Rooms). */
  readonly venue_spaces?: number;
};

export type SectionReason =
  | "TOO_FEW_TRIPS_FOR_SEARCH"
  | "NO_PHOTO"
  | "NO_UPCOMING"
  | "NO_PAST"
  | "NO_CONFIRMED_REVIEWS"
  | "REVIEWS_ONLY_FROM_COLLECTION"
  | "NO_DESTINATIONS"
  | "NO_STORIES"
  | "NO_VIDEO"
  | "TOO_FEW_VALUE_POINTS"
  | "NO_FAQ"
  | "NO_PHOTOS"
  | "NO_TEXT"
  | "NO_CONTACT"
  | "NO_PROCESS_STEPS"
  | "NO_FACTS"
  | "NO_PHRASES"
  | "TOO_FEW_MINGLA_REVIEWS"
  | "NO_VERIFIED_VENUE"
  | "NO_LIVE_SLOTS"
  | "NO_LIVE_NIGHTS"
  | "NO_LIVE_DATES"
  | "NO_ROOMS"
  | "NO_TICKET_TIERS"
  | "NO_MENU"
  | "NO_BOOKING_TARGET"
  /** #4453 milestone 7b — "Keep exploring" needs at least 2 other pages to link to. */
  | "NO_OTHER_PAGES"
  /** #4607 — Rooms needs the verified venue's spaces in Mingla. */
  | "NO_SPACES";

export type SectionEligibility = { readonly eligible: true; readonly reason: null } | { readonly eligible: false; readonly reason: SectionReason };

/** The options that change a block's source (read from the block's own fields). */
export type SectionOptions = {
  readonly show_search?: boolean;
  readonly mode?: "upcoming" | "past";
  readonly kind?: "trip" | "event" | "experience" | "stay" | null;
  readonly from_collection?: boolean;
  /** Typed `items` (testimonials): never allowed for Ari or the composer. */
  readonly has_typed_items?: boolean;
  readonly page?: "about" | string;
  readonly layout?: string | null;
  readonly show_rating?: boolean;
  readonly fact_badge?: boolean;
  /** #4453 milestone 7b — page_links: how many OTHER placed pages it could link to. */
  readonly other_pages?: number;
  /** #4453 milestone 7b — page_links: up to 4 menu pages (teaser) or the next 3 (next). */
  readonly links?: "teaser" | "next";
  readonly booking_bar?: boolean;
  readonly source?: "venue_slots" | "stay_nights" | "experience" | "event" | "trip";
};

/** The rating badge's floor (spec v2 §5.6, D4). */
export const MINGLA_REVIEWS_MIN = 20;
/** The processes section needs this many steps (Q7). */
export const PROCESS_STEPS_MIN = 3;
/** The ticker needs this many owner phrases (Q8). */
export const TICKER_PHRASES_MIN = 2;

const yes: SectionEligibility = { eligible: true, reason: null };
const no = (reason: SectionReason): SectionEligibility => ({ eligible: false, reason });
const n = (value: number | undefined): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const anyOf = (counts: OfferingCounts): number => n(counts.trip) + n(counts.event) + n(counts.experience);

/** Always placeable: Mingla's own words or the owner's (forms, headers, layout). */
const ALWAYS: ReadonlySet<string> = new Set(["newsletter_signup", "contact_form", "page_header", "cta", "divider", "spacer"]);
/** Ari places these only with owner material (the claim check applies); the composer never does. */
export const OWNER_MATERIAL_ONLY: ReadonlySet<string> = new Set(["stats", "team", "pull_quote", "map_embed"]);

/**
 * Whether a block of `type` may be placed for this inventory, and why not.
 * Types this table does not name are eligible (their own validators apply).
 */
export function sectionEligibility(type: string, inventory: ContentInventory, options: SectionOptions = {}): SectionEligibility {
  // Options that need their own source, checked before the block's own rule.
  if (options.show_rating === true && n(inventory.mingla_reviews) < MINGLA_REVIEWS_MIN) return no("TOO_FEW_MINGLA_REVIEWS");
  if (type === "hero" && options.fact_badge === true && n(inventory.quick_facts) < 1) return no("NO_FACTS");
  if (type === "hero" && options.booking_bar === true && inventory.booking_target !== true) return no("NO_BOOKING_TARGET");
  if (ALWAYS.has(type)) return yes;
  switch (type) {
    case "hero":
      if (options.show_search === true && n(inventory.upcoming.trip) < 2) return no("TOO_FEW_TRIPS_FOR_SEARCH");
      return inventory.has_cover || n(inventory.ready_photos) >= 1 ? yes : no("NO_PHOTO");
    case "offering_grid": {
      if (options.kind === "stay") return n(inventory.live_stay_offerings) >= 1 ? yes : no("NO_ROOMS");
      if (options.mode === "past") {
        const ended = options.kind ? n(inventory.ended[options.kind]) : anyOf(inventory.ended);
        return ended >= 1 ? yes : no("NO_PAST");
      }
      const upcoming = options.kind ? n(inventory.upcoming[options.kind]) : anyOf(inventory.upcoming);
      return upcoming >= 1 ? yes : no("NO_UPCOMING");
    }
    case "offering_history":
      return anyOf(inventory.ended) >= 1 ? yes : no("NO_PAST");
    case "testimonials":
      if (options.has_typed_items === true || options.from_collection === false) return no("REVIEWS_ONLY_FROM_COLLECTION");
      return n(inventory.confirmed_reviews) >= 1 ? yes : no("NO_CONFIRMED_REVIEWS");
    case "destination_grid":
      return n(inventory.enabled_destinations) >= 1 ? yes : no("NO_DESTINATIONS");
    case "story_grid":
      return n(inventory.enabled_stories) >= 1 ? yes : no("NO_STORIES");
    case "video_feature":
      return n(inventory.ready_videos) >= 1 ? yes : no("NO_VIDEO");
    case "feature_cards":
      return n(inventory.value_points) >= 2 ? yes : no("TOO_FEW_VALUE_POINTS");
    case "faq":
      return n(inventory.faq_items) >= 1 ? yes : no("NO_FAQ");
    case "gallery":
      return n(inventory.ready_photos) >= (options.layout === "pinned" ? 4 : 3) ? yes : no("NO_PHOTOS");
    case "media_feature":
      return n(inventory.ready_photos) >= 1 ? yes : no("NO_PHOTOS");
    case "rich_text":
      return options.page !== "about" || inventory.has_bio ? yes : no("NO_TEXT");
    case "contact_details":
      return inventory.has_contact_email || inventory.has_city ? yes : no("NO_CONTACT");
    case "process_steps":
      return n(inventory.process_steps) >= PROCESS_STEPS_MIN ? yes : no("NO_PROCESS_STEPS");
    // #4453 milestone 7b — the owner's own facts (Q8), and links to at least 2 other pages.
    case "facts_table":
      return n(inventory.quick_facts) >= 1 ? yes : no("NO_FACTS");
    case "page_links":
      return n(options.other_pages) >= 2 ? yes : no("NO_OTHER_PAGES");
    case "marquee":
      return n(inventory.ticker_phrases) >= TICKER_PHRASES_MIN ? yes : no("NO_PHRASES");
    case "venue_reservation":
      return n(inventory.verified_venues) === 1 && inventory.venue_reservations_on === true ? yes : no("NO_VERIFIED_VENUE");
    // #4607 — the taster shows the same Mingla menu, so it needs it too.
    case "menu_board":
    case "menu_preview":
      return n(inventory.verified_venues) >= 1 && inventory.published_menu === true ? yes : no("NO_MENU");
    case "ticket_tiers":
      return n(inventory.public_ticket_tiers) >= 1 ? yes : no("NO_TICKET_TIERS");
    // #4607 — the venue's rooms, from its one verified venue's active spaces.
    case "venue_spaces":
      if (n(inventory.verified_venues) !== 1) return no("NO_VERIFIED_VENUE");
      return n(inventory.venue_spaces) >= 1 ? yes : no("NO_SPACES");
    case "availability":
      if (options.source === "venue_slots") {
        if (n(inventory.verified_venues) !== 1 || inventory.venue_reservations_on !== true) return no("NO_VERIFIED_VENUE");
        return n(inventory.open_venue_slots) >= 1 ? yes : no("NO_LIVE_SLOTS");
      }
      if (options.source === "stay_nights") {
        return n(inventory.live_stay_offerings) >= 1 && n(inventory.sellable_nights) >= 1 ? yes : no("NO_LIVE_NIGHTS");
      }
      return n(inventory.bookable_dates) >= 1 ? yes : no("NO_LIVE_DATES");
    default:
      return yes;
  }
}

/** Where each section's content comes from, in the owner's words (Ari's brief, proposal cards). */
export const ARI_SECTION_SOURCES: Readonly<Record<string, string>> = {
  hero: "your cover photo or a photo in your Media",
  offering_grid: "your trips, events and experiences on Mingla",
  offering_history: "trips you've run that have ended",
  testimonials: "confirmed reviews in your Reviews",
  destination_grid: "the places in your Destinations",
  story_grid: "the stories in your Stories",
  video_feature: "a film in your Media",
  feature_cards: "what makes you different, from your setup answers",
  faq: "the questions you answered in setup",
  gallery: "photos in your Media",
  media_feature: "a photo in your Media",
  rich_text: "your bio and story",
  contact_details: "your contact email and city",
  process_steps: "the steps you described in setup",
  marquee: "the phrases you gave for the ticker",
  newsletter_signup: "Mingla's sign-up form",
  contact_form: "Mingla's question form",
  facts_table: "the quick facts you gave in setup",
  page_links: "the other pages on your website",
  // #4607 C.1.4 — the venue sections name their Mingla source too.
  menu_board: "the menu of your verified venue on Mingla",
  venue_reservation: "table reservations at your verified venue on Mingla",
  availability: "the open times at your verified venue or your offerings on Mingla",
  venue_spaces: "the rooms and spaces of your verified venue on Mingla",
};

/**
 * #4607 C.1.4 — why a section is not on the website, in the owner's words,
 * and what to do about it. Fixed, Mingla-written text (no model call): Ari's
 * brief and the Website workspace say this instead of "not supported".
 */
export const SECTION_REASON_FIX: Readonly<Record<SectionReason, string>> = {
  TOO_FEW_TRIPS_FOR_SEARCH: "The trip search needs at least two upcoming trips. Add another trip on Mingla.",
  NO_PHOTO: "There is no photo yet. Add a cover photo, or bring in your brand and venue photos.",
  NO_UPCOMING: "Nothing upcoming is on sale yet. Publish a trip, event or experience on Mingla.",
  NO_PAST: "Nothing has ended yet. This shows once your first trip or event is over.",
  NO_CONFIRMED_REVIEWS: "There are no confirmed reviews yet. Add a review your guest wrote and confirm it.",
  REVIEWS_ONLY_FROM_COLLECTION: "Reviews come only from your confirmed Reviews, never typed in.",
  NO_DESTINATIONS: "There are no destinations yet. Add a place in Destinations.",
  NO_STORIES: "There are no stories yet. Write a story in Stories.",
  NO_VIDEO: "There is no film yet. Upload a video to your Media.",
  TOO_FEW_VALUE_POINTS: "This needs at least two things that make you different. Add them in setup.",
  NO_FAQ: "There are no questions yet. Answer a few common questions in setup.",
  NO_PHOTOS: "There are not enough photos yet. Bring in your brand and venue photos, or upload more.",
  NO_TEXT: "There is no bio yet. Add a short bio to your brand.",
  NO_CONTACT: "There is no contact email or city yet. Add one to your brand.",
  NO_PROCESS_STEPS: "This needs at least three steps of what happens when someone comes. Add them in setup.",
  NO_FACTS: "There are no quick facts yet. Add a few in setup.",
  NO_PHRASES: "The ticker needs at least two short phrases. Add them in setup.",
  TOO_FEW_MINGLA_REVIEWS: "The Mingla rating shows from 20 approved Mingla reviews.",
  NO_VERIFIED_VENUE: "This needs one verified venue with table reservations on. Verify your venue on Mingla and turn on table reservations.",
  NO_LIVE_SLOTS: "There are no open table times in the next week. Check your venue's opening hours and tables on Mingla.",
  NO_LIVE_NIGHTS: "There are no nights on sale yet. Open dates for your rooms on Mingla.",
  NO_LIVE_DATES: "There are no bookable dates yet. Add dates on Mingla.",
  NO_ROOMS: "There are no rooms on sale yet. Publish a room on Mingla.",
  NO_TICKET_TIERS: "Your next event has no tickets on sale yet. Put tickets on sale on Mingla.",
  NO_MENU: "This needs your menu on Mingla and one verified venue. Publish your menu and verify your venue on Mingla.",
  NO_BOOKING_TARGET: "The booking bar needs your verified venue with reservations on, a room or an upcoming experience on Mingla.",
  NO_OTHER_PAGES: "This links to your other pages; it shows once you have at least two.",
  NO_SPACES: "This needs your venue's rooms and spaces on Mingla. Add your spaces to your venue.",
};

/** The empty inventory (a brand with nothing yet): a starting point for callers. */
export const EMPTY_INVENTORY: ContentInventory = {
  upcoming: { trip: 0, event: 0, experience: 0 },
  ended: { trip: 0, event: 0, experience: 0 },
  confirmed_reviews: 0,
  enabled_destinations: 0,
  enabled_stories: 0,
  ready_photos: 0,
  ready_videos: 0,
  value_points: 0,
  faq_items: 0,
  has_bio: false,
  has_tagline: false,
  has_contact_email: false,
  has_city: false,
  social_networks: [],
  has_logo: false,
  has_cover: false,
};
