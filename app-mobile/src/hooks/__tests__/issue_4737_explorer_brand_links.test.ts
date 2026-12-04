/**
 * #4737 — Explorer reads a brand's links like buyer web and the Host app.
 *
 * Before #4737 `mapBrand` read `social_links` and `custom_links` into its row
 * type and dropped both, so Explorer showed no socials, no website and no
 * custom links (Seth, 3 Dec 2026: Explorer shows them too).
 *
 *   X-1 custom links are mapped in order; invalid stored ones are dropped;
 *   X-2 socials and the website are mapped (trimmed, unknown keys ignored);
 *   X-3 nothing to show ⇒ no `links` key at all;
 *   X-4 the public fetch path carries them through.
 *
 * fails-on-revert: deleting the `links` mapping from mapBrand fails X-1/X-2/X-4.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockFrom = jest.fn();
jest.mock("../../services/supabase", () => ({
  supabase: {
    from: (table: string) => mockFrom(table),
    rpc: () => Promise.resolve({ data: [], error: null }),
  },
}));
jest.mock(
  "@mingla/offering-rendering",
  () => ({
    resolveTheme: () => ({
      color: "#000000",
      foregroundColor: "#ffffff",
      font: "inter",
      fontFamilyValue: "Inter",
      animation: "none",
    }),
    isThemeAnimationSlug: () => false,
    isThemeColor: () => false,
    isThemeFontSlug: () => false,
    resolveEventAcquisitionState: () => ({ kind: "current" }),
  }),
  { virtual: true },
);

import { fetchConsumerBrandBySlug, mapBrand, type PublicBrandRow } from "../useBrandBySlug";

const row = (over: Partial<PublicBrandRow> = {}): PublicBrandRow => ({
  id: "brand-1",
  slug: "lantern-room",
  name: "Lantern Room",
  description: "Records, small plates.",
  profile_photo_url: null,
  contact_email: null,
  contact_phone: null,
  social_links: {},
  custom_links: [],
  address: null,
  cover_hue: 210,
  cover_media_url: null,
  cover_media_type: null,
  theme_color: null,
  theme_font: null,
  theme_animation: null,
  ...over,
});

const chain = (result: unknown) => {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "gte", "lte", "is", "neq", "limit"])
    builder[method] = jest.fn(() => builder);
  builder.order = jest.fn(() => Promise.resolve(result));
  builder.maybeSingle = jest.fn(() => Promise.resolve(result));
  builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return builder;
};

beforeEach(() => {
  mockFrom.mockReset();
});

describe("#4737 Explorer brand links", () => {
  test("X-1 custom links in order; invalid ones dropped", () => {
    const brand = mapBrand(
      row({
        custom_links: [
          { label: "Tickets", url: "https://dice.fm/lantern" },
          { label: "Old", url: "http://lantern.example" },
          { label: "Script", url: "javascript:alert(1)" },
          { label: "Menu", url: "https://lantern.example/menu" },
        ],
      }),
    );
    expect(brand.links?.custom).toEqual([
      { label: "Tickets", url: "https://dice.fm/lantern" },
      { label: "Menu", url: "https://lantern.example/menu" },
    ]);
  });

  test("X-2 socials and the website are mapped", () => {
    const brand = mapBrand(
      row({
        social_links: {
          website: " https://lantern.example ",
          instagram: "lanternroom",
          tiktok: "",
          mystery: "x",
        },
      }),
    );
    expect(brand.links).toEqual({
      website: "https://lantern.example",
      instagram: "lanternroom",
    });
  });

  test("X-3 nothing to show: no links key", () => {
    const brand = mapBrand(row({ social_links: null, custom_links: null }));
    expect("links" in brand).toBe(false);
  });

  test("X-4 the public fetch carries the links through", async () => {
    mockFrom.mockImplementation((table: unknown) => {
      if (table === "business_public_brands_view") {
        return chain({
          data: row({
            social_links: { instagram: "lanternroom" },
            custom_links: [{ label: "Menu", url: "https://lantern.example/menu" }],
          }),
          error: null,
        });
      }
      return chain({ data: [], error: null });
    });
    const detail = await fetchConsumerBrandBySlug("lantern-room");
    expect(detail?.brand.links).toEqual({
      instagram: "lanternroom",
      custom: [{ label: "Menu", url: "https://lantern.example/menu" }],
    });
  });
});
