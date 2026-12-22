/**
 * #4572 — a shared link for a page with a video cover previews the cover's
 * still frame, never the video file. public_search_source_facts hands the
 * poster over as imageUrl (migration 20290314000200_issue_4572_*); the
 * renderer must never emit og:image / twitter:image / JSON-LD image / the
 * visible cover for a video URL, and labels the picture type when known.
 */
import { describe, expect, it, jest } from "@jest/globals";

jest.mock("../supabaseRpc", () => ({ requestRpcJson: jest.fn() }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const publicSearch = require("../publicSearchDocument") as {
  buildPublicPath: (kind: string, slugs: string[]) => string | null;
  renderVisibleDocument: (input: {
    facts: Record<string, unknown>;
    state: string;
    canonicalPath: string;
  }) => string;
  previewImageFor: (facts: Record<string, unknown>) => { url: string; mimeType: string };
};

const VIDEO = "https://cdn.example.test/covers/launch.mp4";
const POSTER = "https://cdn.example.test/covers/launch_poster.jpg";
const IMAGE = "https://cdn.example.test/covers/still.png";
const GIF = "https://media.giphy.com/media/abc/giphy.gif";

const routeFor: Record<string, [string, string[]]> = {
  event: ["event", ["acme", "summer-night"]],
  trip: ["trip", ["acme", "lagos-weekend"]],
  experience: ["experience", ["acme", "gallery-tour"]],
  brand: ["brand", ["acme"]],
  venue: ["venue", ["acme", "rooftop"]],
};

const factsFor = (kind: string, image: Record<string, unknown>) => ({
  kind,
  id: "11111111-1111-4111-8111-111111111111",
  brandId: "22222222-2222-4222-8222-222222222222",
  brandSlug: "acme",
  brandName: "Acme",
  slug: kind === "brand" ? undefined : "offering",
  title: `Truthful ${kind}`,
  description: `A visible, sourced description of this ${kind} with enough useful detail for an explorer.`,
  status: "scheduled",
  eventType: kind === "event" ? "event" : kind,
  visibility: "public",
  startAt: "2026-10-10T18:00:00.000Z",
  endAt: "2026-10-10T21:00:00.000Z",
  timezone: "America/New_York",
  city: "Durham",
  countryCode: "US",
  priceCents: 2500,
  currency: "USD",
  isFree: false,
  actionAvailable: ["event", "trip", "experience"].includes(kind),
  sourceUpdatedAt: "2026-09-01T10:00:00.000Z",
  eventCount: 2,
  ...image,
});

const render = (kind: string, image: Record<string, unknown>) =>
  publicSearch.renderVisibleDocument({
    facts: factsFor(kind, image),
    state: "search_ready",
    canonicalPath: publicSearch.buildPublicPath(...routeFor[kind]) as string,
  });

const meta = (html: string, attr: string, key: string) =>
  html.match(new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`))?.[1];

const jsonLdImages = (html: string) => {
  const raw = html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)?.[1];
  const graph = raw ? (JSON.parse(raw) as { "@graph": Array<Record<string, unknown>> })["@graph"] : [];
  return graph.map((node) => node.image).filter(Boolean);
};

describe("#4572 video covers preview their still frame", () => {
  it.each(Object.keys(routeFor))(
    "%s with a video cover: facts carry the poster, so og/twitter/JSON-LD/cover all use it and no .mp4 appears",
    (kind) => {
      // Shape the migrated public_search_source_facts emits for a video cover.
      const html = render(kind, { imageUrl: POSTER, imageType: "image" });
      expect(meta(html, "property", "og:image")).toBe(POSTER);
      expect(meta(html, "name", "twitter:image")).toBe(POSTER);
      expect(meta(html, "property", "og:image:type")).toBe("image/jpeg");
      expect(meta(html, "name", "twitter:card")).toBe("summary_large_image");
      expect(jsonLdImages(html)).toEqual([POSTER]);
      expect(html).toContain(`<img class="cover" src="${POSTER}"`);
      expect(html).not.toMatch(/\.mp4/);
    },
  );

  it.each(Object.keys(routeFor))(
    "%s: a video URL that still reaches the renderer is never offered as a picture",
    (kind) => {
      for (const image of [
        { imageUrl: VIDEO, imageType: "video" },
        { imageUrl: VIDEO, imageType: "image" },
        { imageUrl: "https://cdn.example.test/v/clip.webm?token=1", imageType: "gif" },
        { imageUrl: "https://cdn.example.test/v/clip.MOV" },
        { imageUrl: "https://cdn.example.test/v/master.m3u8" },
        { imageUrl: POSTER, imageType: "video" },
      ]) {
        const html = render(kind, image);
        expect(meta(html, "property", "og:image")).toBeUndefined();
        expect(meta(html, "name", "twitter:image")).toBeUndefined();
        expect(meta(html, "property", "og:image:type")).toBeUndefined();
        expect(meta(html, "name", "twitter:card")).toBe("summary");
        expect(jsonLdImages(html)).toEqual([]);
        expect(html).not.toContain('<img class="cover"');
        expect(html).not.toMatch(/\.(mp4|webm|mov|m3u8)/i);
      }
    },
  );

  it("image and gif covers are unchanged, with their type labelled", () => {
    const png = render("event", { imageUrl: IMAGE, imageType: "image" });
    expect(meta(png, "property", "og:image")).toBe(IMAGE);
    expect(meta(png, "name", "twitter:image")).toBe(IMAGE);
    expect(meta(png, "property", "og:image:type")).toBe("image/png");

    const gif = render("brand", { imageUrl: GIF, imageType: "gif" });
    expect(meta(gif, "property", "og:image")).toBe(GIF);
    expect(meta(gif, "property", "og:image:type")).toBe("image/gif");

    const unknownExt = render("venue", { imageUrl: "https://cdn.example.test/img/abc", imageType: "image" });
    expect(meta(unknownExt, "property", "og:image")).toBe("https://cdn.example.test/img/abc");
    expect(meta(unknownExt, "property", "og:image:type")).toBeUndefined();
  });

  it("previewImageFor fails closed on non-https and empty input", () => {
    expect(publicSearch.previewImageFor({ imageUrl: "http://cdn.example.test/a.jpg" }).url).toBe("");
    expect(publicSearch.previewImageFor({}).url).toBe("");
    expect(publicSearch.previewImageFor({ imageUrl: POSTER, imageType: "image" })).toEqual({
      url: POSTER,
      mimeType: "image/jpeg",
    });
  });
});
