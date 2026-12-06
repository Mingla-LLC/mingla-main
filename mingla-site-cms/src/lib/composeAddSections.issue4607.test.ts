/**
 * #4607 — composer v2's half of "Rebuild adds the Mingla sections a kept page
 * lacks" (the endpoint half: endpoints/composeAddSections.issue4607.test.ts).
 * Pure: which kept pages gain which Mingla-sourced sections, and when none do.
 */
import { describe, expect, it } from "vitest";
import { EMPTY_INVENTORY, type ContentInventory } from "../contracts/generated/sectionSources.ts";
import { composeFormatSite, MINGLA_SOURCED_SECTIONS, type ComposeV2Input } from "./composeFormat";
import { DESIGN_KEYS, DESIGNS } from "../contracts/generated/designs.ts";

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

type Existing = ComposeV2Input["existing"][number];
const kept = (slug: string, blockTypes: string[]): Existing => ({ id: `page-${slug || "home"}`, slug, topLevel: true, blockCount: blockTypes.length, allDraft: false, blockTypes });

describe("#4607 composer v2 adds the Mingla sections a kept page lacks", () => {
  it("a kept Speakeasy Home gains its rooms and menu taster; a kept Private hire page gains its rooms; a kept Reserve its reservation and times", () => {
    const input: ComposeV2Input = {
      ...bar(),
      replaceDrafts: true,
      existing: [
        kept("", ["hero", "media_feature", "gallery", "cta"]),
        kept("rooms", ["page_header", "gallery", "page_links"]),
        kept("reserve", ["page_header", "faq", "page_links"]),
        kept("menu", ["page_header", "menu_board", "cta", "page_links"]),
      ],
    };
    const result = composeFormatSite(input)!;
    const added = Object.fromEntries(result.addTo.map((entry) => [entry.page.slug, entry.blocks.map((block) => block.blockType)]));
    expect(added[""]).toEqual(["venue_spaces", "menu_preview"]);
    expect(added.rooms).toEqual(["venue_spaces"]);
    expect(added.reserve).toEqual(["venue_reservation", "availability"]);
    // Menu already has its board: nothing added, nothing replaced.
    expect(added.menu).toBeUndefined();
    expect(result.replace.map((entry) => entry.page.slug)).toEqual([]);
    for (const entry of result.addTo) for (const block of entry.blocks) expect(MINGLA_SOURCED_SECTIONS).toContain(block.blockType);
  });

  it("only Build and Ari's pass add (replaceDrafts); the plan preview, which sends no section types, never does", () => {
    const existing = [kept("menu", ["page_header", "cta"])];
    expect(composeFormatSite({ ...bar(), existing })!.addTo).toEqual([]);
    const { blockTypes: _omit, ...noTypes } = existing[0]!;
    expect(composeFormatSite({ ...bar(), replaceDrafts: true, existing: [noTypes] })!.addTo).toEqual([]);
    expect(composeFormatSite({ ...bar(), replaceDrafts: true, existing })!.addTo.map((entry) => entry.page.slug)).toEqual(["menu"]);
  });

  it("a section Mingla cannot fill yet is never added (no menu published: no board)", () => {
    const result = composeFormatSite({ ...bar("maison", { published_menu: false }), replaceDrafts: true, existing: [kept("menu", ["page_header", "cta"])] })!;
    expect(result.addTo).toEqual([]);
  });

  it("a page already at the section limit is left as it is", () => {
    const full = kept("menu", ["page_header", ...Array.from({ length: 59 }, () => "rich_text")]);
    expect(composeFormatSite({ ...bar(), replaceDrafts: true, existing: [full] })!.addTo).toEqual([]);
  });

  it("never adds a section the site's design cannot draw (no Rooms on Maison; I-SITES-BUILT-ARTIFACT-DRAWABLE)", () => {
    const existing = [kept("", ["hero", "cta"]), kept("rooms", ["page_header", "page_links"]), kept("reserve", ["page_header"]), kept("menu", ["page_header"])];
    for (const key of DESIGN_KEYS) {
      const result = composeFormatSite({ ...bar(key), replaceDrafts: true, existing })!;
      for (const entry of result.addTo) {
        for (const block of entry.blocks) {
          const offered = DESIGNS[key].variants[block.blockType as keyof (typeof DESIGNS)[typeof key]["variants"]];
          expect([key, entry.page.slug, block.blockType, offered.length > 0]).toEqual([key, entry.page.slug, block.blockType, true]);
        }
      }
      if (key === "maison") expect(result.addTo.flatMap((entry) => entry.blocks.map((block) => block.blockType))).not.toContain("venue_spaces");
    }
  });
});
