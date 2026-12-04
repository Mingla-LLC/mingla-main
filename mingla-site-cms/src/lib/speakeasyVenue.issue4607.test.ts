// MINGLA-INVARIANT: I-SITES-WEBSITE-NO-ORDERING-BY-DEFAULT | issue #4607 | Every menu a new composition writes has menu_board.ordering set to off, on every design: website ordering starts only from the table QR, never by default.
/*
 * #4607 — Studio's half of venue sites and the Speakeasy design:
 *   - composer v2: a bar on Speakeasy gets the Speakeasy Home (slideshow with
 *     the venue's own photos and three buttons, ticker, picture with words,
 *     rooms, menu taster, edge-to-edge gallery, hours, closing band, sign-up)
 *     and a "Private hire" page that stands in for "Private dining" only when
 *     the venue's spaces are in Mingla; every composed menu has ordering "off";
 *   - the publish builder: the reservation button opens the venue's
 *     reservations flow (`?tab=reservations&src=site`, Pick a table); Rooms is
 *     filled from Core (each space's private-hire link) and dropped when
 *     empty; the slideshow keeps its slides and third button and every other
 *     hero layout drops them; a menu with ordering "off" carries no venue;
 *   - Ari: a menu and a gallery are placeable on every design (Studio checks
 *     against the site's own design).
 *
 * invariant: I-SITES-WEBSITE-NO-ORDERING-BY-DEFAULT — a new composition's
 * `menu_board.ordering` is "off" (this file).
 */
import { describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({ spaces: null as unknown, calls: [] as boolean[], tableOrdering: false, spacesUnavailable: false, observed: [] as string[] }));
const stored = new Map<string, Uint8Array>();
vi.mock("./config", () => ({ cmsConfig: () => ({ artifactBucket: "artifact-bucket" }) }));
vi.mock("./observability", () => ({ emitCmsObservation: async (row: { metric: string }) => { core.observed.push(row.metric); } }));
vi.mock("./gateway", () => ({
  readCoreProjection: async (_path: string, _site: string, _op: string, _ids: string[], includeMenu: boolean, includeVenue: boolean, _feed: boolean, includeSpaces: boolean) => {
    core.calls.push(includeSpaces === true);
    return {
      offerings: [],
      feed: null,
      menu: includeMenu ? [
        { menu_id: "m1", menu_name: "Cocktails", menu_description: null, item_id: "00000000-0000-4000-8000-00000000a001", item_name: "Old Fashioned", item_description: "Bourbon, bitters", price_cents: 1600, currency: "USD" },
        { menu_id: "m2", menu_name: "Small plates", menu_description: null, item_id: "00000000-0000-4000-8000-00000000a002", item_name: "Olives", item_description: null, price_cents: 600, currency: "USD" },
      ] : [],
      menu_venue_id: includeMenu || includeVenue ? "00000000-0000-4000-8000-00000000b001" : null,
      venue_slug: includeVenue ? "lantern-room" : null,
      brand_slug: includeVenue ? "lantern-room-bar" : null,
      venue_spaces: includeSpaces ? core.spaces : null,
      ...(includeSpaces && core.spacesUnavailable ? { venue_spaces_unavailable: true } : {}),
      table_ordering: includeMenu ? core.tableOrdering : false,
    };
  },
}));
vi.mock("./objectStore", () => ({
  writeObject: async (bucket: string, key: string, bytes: Uint8Array) => { stored.set(`${bucket}:${key}`, bytes); },
  readObject: async (bucket: string, key: string) => {
    const value = stored.get(`${bucket}:${key}`);
    if (!value) throw new Error("STORAGE_UNAVAILABLE");
    return value;
  },
}));

import { assertArtifactV2 } from "../contracts/generated/artifactV2.ts";
import { ariBlockCatalog, ariBlockProblems } from "../contracts/generated/ariToolSchemas.ts";
import { DESIGN_KEYS, DESIGNS, SPEAKEASY } from "../contracts/generated/designs.ts";
import { EMPTY_INVENTORY, type ContentInventory } from "../contracts/generated/sectionSources.ts";
import { buildPublicationArtifact, parseVenueSpaces, publicationDraftDigest } from "./artifactBuilder";
import { composeFormatSite, type ComposeV2Input } from "./composeFormat";
import type { FontPipelineDeps } from "./fontAssets";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENUE = id(10);

const INVENTORY: ContentInventory = {
  ...EMPTY_INVENTORY,
  ready_photos: 10,
  value_points: 3,
  faq_items: 2,
  process_steps: 3,
  quick_facts: 2,
  ticker_phrases: 3,
  has_bio: true,
  has_tagline: true,
  has_contact_email: true,
  has_city: true,
  has_cover: true,
  verified_venues: 1,
  venue_reservations_on: true,
  open_venue_slots: 8,
  published_menu: true,
  booking_target: true,
  venue_spaces: 3,
};

function bar(design: ComposeV2Input["design"] = "speakeasy", inventory: Partial<ContentInventory> = {}): ComposeV2Input {
  return {
    plan: { offerings_selected: ["venue_food_drink"], venue_descriptor: "Cocktail bar", story: { who: "A candlelit bar below the street", why: "Slow drinks, good company" } },
    answers: {
      value_points: [{ title: "Low light", sentence: "Candles on every table." }, { title: "Classic drinks", sentence: "A short list done well." }],
      faq: [{ question: "Do you take walk-ins?", answer: "Yes, at the bar." }],
      process_steps: [],
      quick_facts: { facts: [{ big: "40", small: "seats" }], use_in_ticker: true, ticker: ["Cocktails", "Candlelight", "Late"] },
    },
    brand: { name: "Lantern Room", tagline: "Downstairs, after dark", bio: "A cocktail bar.", contact_email: "hello@example.com", city: "New York" },
    design,
    inventory: { ...INVENTORY, ...inventory },
    sources: {
      cover_media_id: "media-cover",
      photos: Array.from({ length: 8 }, (_, i) => ({ id: `media-${i}`, alt: null })),
      destination_ids: [],
      next_offering: {},
      bookable: {},
      venue_id: { restaurants: VENUE },
      stay_offering_id: null,
      address: "1 Lantern Lane, New York",
      hours: [{ day: "Every day", value: "5pm to 2am" }],
    },
    existing: [],
    currentWordmark: null,
  };
}

describe("#4607 composer v2 — the Speakeasy bar Home", () => {
  it("places the Speakeasy Home in order, each section from real content", () => {
    const result = composeFormatSite(bar())!;
    const home = result.pages[0]!;
    expect(home.blocks.map((block) => `${block.blockType}:${block.variant ?? ""}`)).toEqual([
      "hero:slideshow",
      "marquee:ticker",
      "media_feature:split-large",
      "venue_spaces:panels",
      "menu_preview:neutral",
      "gallery:edge-mosaic",
      "hours_location:split",
      "cta:band",
      "newsletter_signup:",
    ]);
    const hero = home.blocks[0]!;
    // The slideshow: the cover first, then the venue's other photos; three buttons to placed pages only.
    expect(hero.media).toBe("media-cover");
    expect((hero.slides as Array<{ media: string }>).map((slide) => slide.media)).toEqual(["media-0", "media-1", "media-2", "media-3", "media-4"]);
    expect(hero.ctas).toEqual([
      { label: "Reserve a table", href: "/reserve" },
      { label: "See the menu", href: "/menu" },
      { label: "Book a room", href: "/rooms" },
    ]);
    // A picture with the owner's own words; its description is the brand's name, never an invented one.
    expect(home.blocks[2]).toMatchObject({ heading: "A candlelit bar below the street", caption: "Slow drinks, good company", alt: "Lantern Room" });
    // The closing band leads to the booking page (Mingla's own words).
    expect(home.blocks[7]).toMatchObject({ blockType: "cta", variant: "band", href: "/reserve" });
  });

  it("the Private hire page stands in for Private dining when the venue's spaces are in Mingla", () => {
    const result = composeFormatSite(bar())!;
    expect(result.pages.map((page) => page.slug)).toEqual(["", "menu", "reserve", "rooms", "about", "visit"]);
    const rooms = result.pages.find((page) => page.slug === "rooms")!;
    expect(rooms.title).toBe("Private hire");
    expect(rooms.blocks.map((block) => block.blockType)).toEqual(["page_header", "venue_spaces", "gallery", "cta", "page_links"]);
    expect(result.left_out_pages).toContainEqual({ key: "private-dining", reason: "NO_ELIGIBLE_SECTIONS" });
    // rework 1 — the header's Reserve opens the Reserve page, never the Menu.
    expect(result.header_cta).toEqual({ label: "Reserve", slug: "reserve" });
  });

  it("without spaces, the rooms page and the Book a room button are left out and Private dining stays", () => {
    const result = composeFormatSite(bar("speakeasy", { venue_spaces: 0 }))!;
    expect(result.pages.map((page) => page.slug)).toContain("private-dining");
    expect(result.pages.map((page) => page.slug)).not.toContain("rooms");
    expect(result.pages[0]!.blocks.map((block) => block.blockType)).not.toContain("venue_spaces");
    expect((result.pages[0]!.blocks[0]!.ctas as Array<{ href: string }>).map((cta) => cta.href)).toEqual(["/reserve", "/menu"]);
    expect(result.skipped).toContainEqual({ page: "home", type: "venue_spaces", reason: "NO_SPACES" });
  });

  it("I-SITES-WEBSITE-NO-ORDERING-BY-DEFAULT: every composed menu has ordering off, on every design", () => {
    for (const design of ["speakeasy", "nocturne", "maison", "voyage"] as const) {
      const result = composeFormatSite(bar(design))!;
      const menus = result.pages.flatMap((page) => page.blocks).filter((block) => block.blockType === "menu_board");
      expect(menus.length, design).toBeGreaterThan(0);
      for (const menu of menus) expect(menu.ordering, design).toBe("off");
    }
  });

  it("a design that draws no Rooms never composes it, and keeps its own Home", () => {
    const result = composeFormatSite(bar("nocturne"))!;
    const all = result.pages.flatMap((page) => page.blocks.map((block) => block.blockType));
    expect(all).not.toContain("venue_spaces");
    expect(result.pages.map((page) => page.slug)).toContain("private-dining");
    expect(result.pages[0]!.blocks[0]).toMatchObject({ blockType: "hero", variant: "editorial" });
    expect(result.pages[0]!.blocks[0]!.slides).toBeUndefined();
  });
});

describe("#4607 C.1.4 Ari may place a menu and a gallery on every design", () => {
  it("I-SITES-ARI-CAN-PLACE-MENU-AND-GALLERY: every design's catalogue offers a menu and a gallery layout", () => {
    for (const key of DESIGN_KEYS) {
      const catalog = ariBlockCatalog(key);
      expect(catalog.find((entry) => entry.type === "menu_board")!.variants.length, key).toBeGreaterThan(0);
      expect(catalog.find((entry) => entry.type === "gallery")!.variants.length, key).toBeGreaterThan(0);
    }
  });

  it("a menu in columns on a Nocturne site passes both the proposal check and Studio's per-design check", () => {
    const menu = { type: "menu_board", variant: "columns", heading: "Menu" };
    expect(ariBlockProblems(menu)).toEqual([]);
    expect(ariBlockProblems(menu, "nocturne")).toEqual([]);
    // A layout the site's design does not draw is still refused there.
    expect(ariBlockProblems({ ...menu, variant: "bar-card" }, "nocturne")).not.toEqual([]);
    // Mingla's own fields stay out of Ari's hands.
    expect(ariBlockProblems({ ...menu, ordering: "cart" }, "nocturne").join(" ")).toMatch(/ordering is not a field here/);
  });
});

/* ---------------- the publish builder ---------------- */

const SITE = "00000000-0000-4000-8000-000000000001";
const BRAND = "00000000-0000-4000-8000-000000000002";
const PUBLICATION = "00000000-0000-4000-8000-000000000904";
const MEDIA = ["11111111-1111-4111-8111-000000000801", "11111111-1111-4111-8111-000000000802", "11111111-1111-4111-8111-000000000803"];
const SPACE_1 = "22222222-2222-4222-8222-000000000001";
const SPACE_2 = "22222222-2222-4222-8222-000000000002";

const offlineFonts: FontPipelineDeps = {
  fetch: (async () => { throw new Error("NO_NETWORK_IN_TESTS"); }) as typeof fetch,
  storeFont: async () => {},
  cachedFaces: async (key) => key.split("|")[1]!.split(",").map((weight, index) => ({
    family: key.split("|")[0]!, weight: Number(weight), style: "normal" as const, unicode_range: "U+0000-00FF",
    digest: String(index).padEnd(64, "b"), bytes: 1000,
  })),
  saveFaces: async () => {},
};
const mediaDoc = (mediaId: string, index = 0) => ({
  id: mediaId, tenant: "t1", state: "READY", detected_mime: "image/jpeg", width: 1600, height: 900,
  // #4607 rework 2 — two of the site's photos came in as venue photos (the library import names them).
  original_filename_safe: index === 1 ? "Venue - Lantern Room 1.jpg" : index === 2 ? "Venue - Lantern Room 2.jpg" : "Upload.jpg",
  rendition_manifest: { renditions: [{ width: 1600, target_width: 1600, digest: "c".repeat(64), key: `approved/${SITE}/${mediaId}/1600.webp` }] },
});

async function build(blocks: Array<Record<string, unknown>>, design = "speakeasy") {
  const tenant = { id: "t1", core_site_id: SITE, core_brand_id: BRAND, primary_hostname: "lantern.sites.localhost" };
  const settings = { id: "settings-1", tenant: "t1", display_name: "Lantern Room", design };
  const page = { id: "page-home", tenant: "t1", slug: "", title: "Home", enabled: true, blocks };
  const media = MEDIA.map((mediaId, index) => mediaDoc(mediaId, index));
  const collections: Record<string, unknown[]> = {
    pages: [page], navigation: [{ id: "nav-1", tenant: "t1", items: [] }], footer: [{ id: "footer-1", tenant: "t1" }],
    "site-settings": [settings], media,
  };
  const sourceDigest = await publicationDraftDigest({ pages: [page], navigation: collections.navigation![0] ?? null, footer: collections.footer![0] ?? null, settings, media });
  const req = { context: {}, payload: { find: async ({ collection }: { collection: string }) => ({ docs: collections[collection] ?? [] }) } } as never;
  const built = await buildPublicationArtifact(req, {
    tenant: tenant as never, operationId: "op-4607", publicationId: PUBLICATION,
    sourceRevisionId: "rev-4607", sourceDigest, generatedAt: "2026-12-04T00:00:00Z", fontPipeline: offlineFonts,
  });
  expect(() => assertArtifactV2(JSON.parse(built.serialized))).not.toThrow();
  return built.artifact.pages[0]!.blocks as Array<Record<string, unknown>>;
}

const HERO = {
  blockType: "hero", variant: "slideshow", heading: "Lantern Room", media: MEDIA[0],
  slides: [{ media: MEDIA[1], alt: "The bar" }, { media: MEDIA[2] }],
  ctas: [{ label: "Reserve a table", href: "/" }, { label: "See the menu", href: "/" }, { label: "Book a room", href: "/" }],
};

describe("#4607 the publish builder", () => {
  it("C.1.3: the reservation button opens the venue's reservations flow with Pick a table", async () => {
    const blocks = await build([HERO, { blockType: "venue_reservation", heading: "Reserve a table" }]);
    expect(blocks[1]).toMatchObject({ type: "venue_reservation", url: "https://host.usemingla.com/b/lantern-room-bar/v/lantern-room?tab=reservations&src=site" });
  });

  it("the slideshow keeps its slides and three buttons; another hero layout drops the slides and the third button", async () => {
    const [hero] = await build([HERO]);
    expect((hero!.slides as unknown[]).length).toBe(2);
    expect((hero!.ctas as unknown[]).length).toBe(3);
    const [plain] = await build([{ ...HERO, variant: "fullbleed" }], "nocturne");
    expect(plain!.slides).toBeUndefined();
    expect((plain!.ctas as unknown[]).length).toBe(2);
  });

  it("C.1.6: ordering off publishes no venue (no cart); absent keeps the stored behaviour", async () => {
    const [off] = await build([{ blockType: "menu_board", variant: "bar-card", heading: "Menu", ordering: "off", section_images: [{ media: MEDIA[1], alt: "Cocktails" }] }]);
    expect(off).toMatchObject({ type: "menu_board", ordering: "off", venue_id: null });
    expect((off!.section_images as unknown[]).length).toBe(1);
    expect((off!.sections as unknown[]).length).toBe(2);
    const [stored] = await build([{ blockType: "menu_board", heading: "Menu" }]);
    expect(stored!.ordering).toBeUndefined();
    expect(stored!.venue_id).toBe("00000000-0000-4000-8000-00000000b001");
  });

  it("rework 1: an ordering-off menu claims table ordering only when the venue's table QR ordering is on", async () => {
    core.tableOrdering = false;
    const [off] = await build([{ blockType: "menu_board", heading: "Menu", ordering: "off" }]);
    expect(off!.table_ordering).toBeUndefined();
    core.tableOrdering = true;
    const [on] = await build([{ blockType: "menu_board", heading: "Menu", ordering: "off" }]);
    expect(on!.table_ordering).toBe(true);
    // A cart menu never carries it (the cart is the website's own ordering).
    const [cart] = await build([{ blockType: "menu_board", heading: "Menu", ordering: "cart" }]);
    expect(cart!.table_ordering).toBeUndefined();
    core.tableOrdering = false;
  });

  it("rework 1: Core could not read the rooms: the publish succeeds without Rooms, and the reason is recorded", async () => {
    core.spaces = null;
    core.spacesUnavailable = true;
    core.observed.length = 0;
    const blocks = await build([HERO, { blockType: "venue_spaces", variant: "panels" }]);
    expect(blocks.map((block) => block.type)).toEqual(["hero"]);
    expect(core.observed).toContain("publish.venue_spaces_unavailable");
    core.spacesUnavailable = false;
  });

  it("C.2.2: Rooms is filled from Core, each space with its own private-hire link", async () => {
    core.spaces = {
      venue_id: VENUE, venue_slug: "lantern-room", brand_slug: "lantern-room-bar", hire_on: true,
      spaces: [
        { id: SPACE_1, name: "Main Room", capacity_standing: 120, features: [] },
        { id: SPACE_2, name: "The Vault", capacity_standing: 40, capacity_seated: 20, photo_url: "https://cdn.example/vault.jpg", photo_alt: "Brick vault", features: ["Private bar", "<b>x</b>"] },
      ],
    };
    const blocks = await build([{ blockType: "venue_spaces", variant: "panels", heading: "Our rooms" }]);
    expect(blocks[0]).toMatchObject({ type: "venue_spaces", heading: "Our rooms", venue_id: VENUE });
    const spaces = blocks[0]!.spaces as Array<Record<string, unknown>>;
    expect(spaces[0]).toEqual({ id: SPACE_1, name: "Main Room", capacity_standing: 120, hire_url: `https://host.usemingla.com/b/lantern-room-bar/v/lantern-room?tab=hire&space=${SPACE_1}&src=site` });
    expect(spaces[1]).toMatchObject({ photo_url: "https://cdn.example/vault.jpg", photo_alt: "Brick vault", capacity_seated: 20, features: [{ text: "Private bar" }] });
    expect(core.calls.at(-1)).toBe(true);
  });

  it("rework 2: with SITES_VENUE_PHOTOS on, a room with no picture gets a venue photo (its own picture wins)", async () => {
    core.spaces = {
      venue_id: VENUE, venue_slug: "lantern-room", brand_slug: "lantern-room-bar", hire_on: true, venue_photos_on: true,
      spaces: [
        { id: SPACE_1, name: "Main Room", capacity_standing: 120 },
        { id: SPACE_2, name: "The Vault", capacity_standing: 40, photo_url: "https://cdn.example/vault.jpg", photo_alt: "Brick vault" },
        { id: id(77), name: "The Snug", capacity_seated: 10 },
      ],
    };
    const [rooms] = await build([{ blockType: "venue_spaces", variant: "panels" }]);
    const spaces = rooms!.spaces as Array<Record<string, unknown>>;
    expect(spaces[0]).toMatchObject({ photo_url: `/media/${MEDIA[1]}/1600.webp`, photo_alt: "Main Room" });
    expect(spaces[1]).toMatchObject({ photo_url: "https://cdn.example/vault.jpg", photo_alt: "Brick vault" });
    expect(spaces[2]).toMatchObject({ photo_url: `/media/${MEDIA[2]}/1600.webp`, photo_alt: "The Snug" });
    // Flag off: the plain tile.
    core.spaces = { ...(core.spaces as object), venue_photos_on: false };
    const [plain] = await build([{ blockType: "venue_spaces", variant: "panels" }]);
    expect((plain!.spaces as Array<Record<string, unknown>>)[0]!.photo_url).toBeUndefined();
  });

  it("C.2.2: private hire off links to the venue page; no spaces drops the block", async () => {
    core.spaces = { venue_id: VENUE, venue_slug: "lantern-room", brand_slug: "lantern-room-bar", hire_on: false, spaces: [{ id: SPACE_1, name: "Main Room", capacity_standing: 120 }] };
    const [rooms] = await build([{ blockType: "venue_spaces", variant: "panels" }]);
    expect((rooms!.spaces as Array<{ hire_url: string }>)[0]!.hire_url).toBe("https://host.usemingla.com/b/lantern-room-bar/v/lantern-room?src=site");
    core.spaces = null;
    expect(await build([HERO, { blockType: "venue_spaces", variant: "panels" }])).toHaveLength(1);
  });

  it("adversarial: a malformed rooms projection is never guessed", () => {
    expect(parseVenueSpaces({ venue_id: VENUE, venue_slug: "../x", brand_slug: "b", spaces: [{ id: SPACE_1, name: "A" }] })).toBeNull();
    expect(parseVenueSpaces({ venue_id: "nope", venue_slug: "v", brand_slug: "b", spaces: [{ id: SPACE_1, name: "A" }] })).toBeNull();
    expect(parseVenueSpaces({ venue_id: VENUE, venue_slug: "v", brand_slug: "b", spaces: [{ id: "x", name: "A" }, { id: SPACE_2, name: "<script>" }] })).toBeNull();
    const parsed = parseVenueSpaces({ venue_id: VENUE, venue_slug: "v", brand_slug: "b", spaces: [{ id: SPACE_1, name: "A", photo_url: "javascript:alert(1)", capacity_standing: 0 }] })!;
    expect(parsed.spaces[0]).toMatchObject({ photo_url: null, capacity_standing: null });
  });

  it("Speakeasy draws Rooms; no other design does (the validator refuses one there)", () => {
    expect(SPEAKEASY.variants.venue_spaces).toEqual(["panels"]);
    for (const key of DESIGN_KEYS.filter((k) => k !== "speakeasy")) expect(DESIGNS[key].variants.venue_spaces, key).toEqual([]);
  });
});
