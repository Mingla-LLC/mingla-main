/**
 * #4737 — the one rules module for a brand's own links (pure, no React).
 *
 *   R-1 url normalisation table (https, bare domain, http, javascript:,
 *       data:, mailto:, tel:, credentials, whitespace, no dot, over 1000);
 *   R-2 label bounds (editor 1-40, no control characters);
 *   R-3 duplicates (host case and one trailing slash ignored);
 *   R-4 social detection (editor advice);
 *   R-5 auto icon mapping;
 *   R-6 readCustomLinks drops bad entries and caps at 10, order kept;
 *   R-7 readPublicBrandLinks: socials + website + custom, undefined when empty;
 *   R-8 the analytics props carry the hostname only;
 *   R-2/R-1 (rework) bidi overrides and zero-width characters are refused in
 *       labels and urls, matching brands_custom_links_valid.
 *
 * fails-on-revert: letting http or javascript: through fails R-1; dropping
 * the cap fails R-6.
 */
import {
  BRAND_CUSTOM_LINK_TAPPED,
  CUSTOM_LINK_LABEL_MAX,
  CUSTOM_LINK_MAX,
  customLinkIconKind,
  customLinkTapProps,
  isDuplicateCustomLink,
  normalizeCustomLinkUrl,
  readCustomLinks,
  readPublicBrandLinks,
  socialPlatformForUrl,
  validateCustomLinkLabel,
} from "../customLinks";

describe("#4737 custom link rules", () => {
  test("R-0 the editor caps are 8 links and 40-character labels", () => {
    expect(CUSTOM_LINK_MAX).toBe(8);
    expect(CUSTOM_LINK_LABEL_MAX).toBe(40);
  });

  test.each([
    ["https://spotify.com/abc", { ok: true, url: "https://spotify.com/abc" }],
    ["  spotify.com/abc  ", { ok: true, url: "https://spotify.com/abc" }],
    ["HTTPS://Lantern.Example/Menu", { ok: true, url: "https://lantern.example/Menu" }],
    ["", { ok: false, reason: "empty" }],
    ["   ", { ok: false, reason: "empty" }],
    ["http://x.com", { ok: false, reason: "insecure" }],
    ["HTTP://x.com", { ok: false, reason: "insecure" }],
    ["javascript:alert(1)", { ok: false, reason: "unsupported" }],
    ["data:text/html,<b>x</b>", { ok: false, reason: "unsupported" }],
    ["mailto:hi@lantern.example", { ok: false, reason: "unsupported" }],
    ["tel:+2348031234567", { ok: false, reason: "unsupported" }],
    ["ftp://files.example.com", { ok: false, reason: "unsupported" }],
    ["intent://scan/#Intent;end", { ok: false, reason: "unsupported" }],
    ["https://user:pass@example.com", { ok: false, reason: "invalid" }],
    ["https://exa mple.com", { ok: false, reason: "invalid" }],
    ["https://example.com/a\nb", { ok: false, reason: "invalid" }],
    ["https://localhost/x", { ok: false, reason: "invalid" }],
    // #4737 rework (P3-4): invisible characters, refused like the server does.
    ["https://exam\u200Bple.com", { ok: false, reason: "invalid" }],
    ["https://exam\u200Dple.com", { ok: false, reason: "invalid" }],
    ["https://example.com/\u202Egnp.exe", { ok: false, reason: "invalid" }],
    ["https://example.com/a\uFEFFb", { ok: false, reason: "invalid" }],
    ["lantern", { ok: false, reason: "invalid" }],
    [`https://example.com/${"a".repeat(990)}`, { ok: false, reason: "too_long" }],
  ])("R-1 normalizeCustomLinkUrl(%j)", (input, expected) => {
    expect(normalizeCustomLinkUrl(input)).toEqual(expected);
  });

  test("R-2 label bounds", () => {
    expect(validateCustomLinkLabel("Dinner menu")).toBe(true);
    expect(validateCustomLinkLabel("  Menu  ")).toBe(true);
    expect(validateCustomLinkLabel("")).toBe(false);
    expect(validateCustomLinkLabel("    ")).toBe(false);
    expect(validateCustomLinkLabel("a".repeat(40))).toBe(true);
    expect(validateCustomLinkLabel("a".repeat(41))).toBe(false);
    expect(validateCustomLinkLabel("two\nlines")).toBe(false);
    expect(validateCustomLinkLabel("tab\there")).toBe(false);
    // #4737 rework (P3-4): bidi overrides and zero-width characters are
    // refused; an emoji ZWJ sequence (U+200D) is allowed and counts by code
    // point, like the server's length().
    expect(validateCustomLinkLabel("Menu\u202Eunem")).toBe(false);
    expect(validateCustomLinkLabel("Me\u200Bnu")).toBe(false);
    expect(validateCustomLinkLabel("Me\u2066nu\u2069")).toBe(false);
    expect(validateCustomLinkLabel("\uFEFFMenu")).toBe(false);
    expect(validateCustomLinkLabel("Family \u{1F468}\u200D\u{1F469}\u200D\u{1F467}")).toBe(true);
    expect(validateCustomLinkLabel("\u{1F3B6}".repeat(40))).toBe(true);
    expect(validateCustomLinkLabel("\u{1F3B6}".repeat(41))).toBe(false);
  });

  test("R-3 duplicates ignore host case and one trailing slash", () => {
    expect(isDuplicateCustomLink("https://Spotify.com/abc/", ["https://spotify.com/abc"])).toBe(true);
    expect(isDuplicateCustomLink("spotify.com/abc", ["https://spotify.com/abc"])).toBe(true);
    expect(isDuplicateCustomLink("https://example.com", ["https://example.com/"])).toBe(true);
    expect(isDuplicateCustomLink("https://spotify.com/abd", ["https://spotify.com/abc"])).toBe(false);
    expect(isDuplicateCustomLink("https://spotify.com/abc", [])).toBe(false);
  });

  test("R-4 social detection (subdomains included)", () => {
    expect(socialPlatformForUrl("https://www.instagram.com/lanternroom")).toBe("instagram");
    expect(socialPlatformForUrl("instagram.com/lanternroom")).toBe("instagram");
    expect(socialPlatformForUrl("https://tiktok.com/@lantern")).toBe("tiktok");
    expect(socialPlatformForUrl("https://twitter.com/lantern")).toBe("x");
    expect(socialPlatformForUrl("https://x.com/lantern")).toBe("x");
    expect(socialPlatformForUrl("https://m.facebook.com/lantern")).toBe("facebook");
    expect(socialPlatformForUrl("https://fb.com/lantern")).toBe("facebook");
    expect(socialPlatformForUrl("https://youtu.be/abc")).toBe("youtube");
    expect(socialPlatformForUrl("https://www.linkedin.com/company/lantern")).toBe("linkedin");
    expect(socialPlatformForUrl("https://threads.net/@lantern")).toBe("threads");
    expect(socialPlatformForUrl("https://notinstagram.com/x")).toBeNull();
    expect(socialPlatformForUrl("https://open.spotify.com/x")).toBeNull();
    expect(socialPlatformForUrl("http://instagram.com/x")).toBeNull();
  });

  test.each([
    ["https://open.spotify.com/playlist/1", "music"],
    ["https://music.apple.com/x", "music"],
    ["https://soundcloud.com/x", "music"],
    ["https://www.eventbrite.com/e/1", "ticket"],
    ["https://dice.fm/event/x", "ticket"],
    ["https://ra.co/events/1", "ticket"],
    ["https://www.opentable.com/r/x", "booking"],
    ["https://resy.com/cities/x", "booking"],
    ["https://vimeo.com/1", "video"],
    ["https://www.youtube.com/watch?v=1", "video"],
    ["https://lantern.myshopify.com", "shop"],
    ["https://www.etsy.com/shop/x", "shop"],
    ["https://lantern.substack.com", "newsletter"],
    ["https://maps.google.com/?q=x", "map"],
    ["https://www.google.com/maps/place/x", "map"],
    ["https://goo.gl/maps/abc", "map"],
    ["https://maps.apple.com/?q=x", "map"],
    ["https://lantern.example/menu", "link"],
    ["not a url", "link"],
  ])("R-5 customLinkIconKind(%j) is %s", (url, kind) => {
    expect(customLinkIconKind(url)).toBe(kind);
  });

  test("R-6 readCustomLinks drops bad entries, trims, keeps order, caps at 10", () => {
    const raw = [
      { label: " Menu ", url: "https://lantern.example/menu" },
      { label: "Bad scheme", url: "javascript:alert(1)" },
      { label: "Insecure", url: "http://lantern.example" },
      { label: "", url: "https://lantern.example/empty" },
      { label: "x".repeat(81), url: "https://lantern.example/long" },
      { label: "x".repeat(80), url: "https://lantern.example/eighty" },
      "https://lantern.example/string",
      null,
      { label: 5, url: "https://lantern.example/num" },
      { label: "Tickets", url: "https://dice.fm/lantern" },
    ];
    expect(readCustomLinks(raw)).toEqual([
      { label: "Menu", url: "https://lantern.example/menu" },
      { label: "x".repeat(80), url: "https://lantern.example/eighty" },
      { label: "Tickets", url: "https://dice.fm/lantern" },
    ]);
    const twelve = Array.from({ length: 12 }, (_, i) => ({
      label: `Link ${i + 1}`,
      url: `https://lantern.example/${i + 1}`,
    }));
    const read = readCustomLinks(twelve);
    expect(read).toHaveLength(10);
    expect(read[0]?.label).toBe("Link 1");
    expect(read[9]?.label).toBe("Link 10");
    expect(readCustomLinks(null)).toEqual([]);
    expect(readCustomLinks({ label: "x", url: "https://a.example" })).toEqual([]);
  });

  test("R-7 readPublicBrandLinks maps socials, website and custom links", () => {
    expect(
      readPublicBrandLinks(
        { website: " https://lantern.example ", instagram: "lanternroom", tiktok: "", other: "x" },
        [{ label: "Menu", url: "https://lantern.example/menu" }, { label: "Bad", url: "http://x.com" }],
      ),
    ).toEqual({
      website: "https://lantern.example",
      instagram: "lanternroom",
      custom: [{ label: "Menu", url: "https://lantern.example/menu" }],
    });
    expect(readPublicBrandLinks(null, [])).toBeUndefined();
    expect(readPublicBrandLinks([], "nope")).toBeUndefined();
  });

  test("R-8 the tap event carries the hostname only", () => {
    expect(BRAND_CUSTOM_LINK_TAPPED).toBe("brand_custom_link_tapped");
    expect(
      customLinkTapProps({
        brand: { id: "b-1", slug: "lantern-room" },
        url: "https://Open.Spotify.com/playlist/secret?token=abc",
        position: 2,
        linkCount: 6,
        surface: "explorer",
      }),
    ).toEqual({
      brand_id: "b-1",
      brand_slug: "lantern-room",
      link_position: 2,
      link_count: 6,
      link_host: "open.spotify.com",
      surface: "explorer",
    });
  });
});
