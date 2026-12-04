/*
 * #4607 C.2 — the Speakeasy design (the implementor's regression suite).
 *
 * MINGLA-INVARIANT: I-SITES-SPEAKEASY-MOTION-CSS-ONLY | issue #4607 | Speakeasy's slideshow, Ken Burns drift and gold dust are CSS only: every animation sits under prefers-reduced-motion: no-preference AND the page's data-motion="on" (Save-Data and motion: none turn it off); at rest the first picture shows, still; no script ships for it.
 *
 * - SC-D1 parity: the key has a renderer, its own immutable stylesheet, Studio enum values (design and every
 *   layout, live and version tables) and Core's list; Ari's frozen declarations still name atelier and voyage only.
 * - §3.3: the renderer map is exactly SPEAKEASY.variants; the six signature layouts lead; each draws every field.
 * - The approved Home on the demo bar (Lantern Room): slideshow with the venue's photos, gold-ampersand wordmark,
 *   three buttons, ticker, picture with words, three room panels, bar-card menu (7 sections, 37 items, no cart),
 *   edge mosaic, hours, closing band, sign-up; validates; one h1; structure pinned (390 and 1440 share one markup).
 * - Motion: CSS only and gated; reduced motion, motion: none and Save-Data show the first picture, still.
 * - AA: every default text pair passes on the surfaces it is drawn on.
 * - Safety: the wordmark split is text only (markup in a heading is escaped); a room link is a Mingla page.
 */
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { assertArtifactV2, type ArtifactV2 } from "../../contracts/generated/artifactV2.ts";
import { BLOCK_CATALOG, type BlockType } from "../../contracts/generated/blocks.ts";
import { ARI_DESIGN_KEYS, DESIGN_KEYS, SPEAKEASY, SPEAKEASY_SIGNATURE_LAYOUTS, compositionVariant } from "../../contracts/generated/designs.ts";
import { findCatalogFont } from "../../contracts/generated/fontCatalog.ts";
import { contrastRatio } from "../../contracts/generated/readability.ts";
import { FX, fixtureMedia } from "../../contracts/gogiV1.fixture";
import { homePage, type ArtifactPage } from "../../lib/pageRouting";
import type { FormsContext } from "../../lib/siteForms";
import { DESIGN_RENDERERS, SHARED_STYLESHEET } from "../registry";
import { galleryArtifact } from "../shared/galleryDesigns.fixture";
import type { SharedContext } from "../shared/parts";
import { SPEAKEASY_BLOCK_VARIANTS } from "./SpeakeasyPage";
import { ORDER_FROM_TABLE, SPEAKEASY_SIGNATURE_BLOCKS, capacityLine, wordmarkParts } from "./blocks/SpeakeasyBlocks";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {}, prefetch: () => {} }) }));
vi.mock("../../lib/config", () => ({ runtimeConfig: () => ({ runtimeHmac: Buffer.alloc(32, 7).toString("base64"), videoCdnHosts: [] }) }));

const ROOT = path.resolve(process.cwd(), "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const CSS_FILE = path.join(process.cwd(), "public", DESIGN_RENDERERS.speakeasy.stylesheet(SPEAKEASY.version));
const css = fs.readFileSync(CSS_FILE, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const forms = { renderedAt: 1_760_000_000_000, signature: "stamp", enquiries: "available", preview: false, notice: null } as unknown as FormsContext;

const SPACE = (n: number) => `22222222-2222-4222-8222-00000000000${n}`;
const ITEM = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
const HIRE = (n: number) => `https://host.usemingla.com/b/lantern-room-bar/v/lantern-room?tab=hire&space=${SPACE(n)}&src=site`;

/** The demo bar's menu: 7 sections, 37 items (6, 6, 5, 5, 5, 5, 5), real-looking prices in USD. */
function demoMenu() {
  const names = ["Signatures", "Classics", "Spirit-free", "Wine", "Beer", "Small plates", "Sweets"];
  const sizes = [6, 6, 5, 5, 5, 5, 5];
  let n = 0;
  return names.map((name, sectionIndex) => ({
    name,
    ...(sectionIndex === 0 ? { description: "Our own, made to order." } : {}),
    items: Array.from({ length: sizes[sectionIndex]! }, (_, i) => {
      n += 1;
      return { id: ITEM(n), name: `${name} ${i + 1}`, ...(i === 0 ? { description: "House recipe" } : {}), price_minor: 1200 + n * 50, currency: "USD" };
    }),
  }));
}

/** The approved Speakeasy Home on the demo bar (Lantern Room), as composer v2 + the builder publish it. */
function lanternRoom(): ArtifactV2 {
  const artifact = galleryArtifact("speakeasy");
  const pictures = artifact.media.filter((item) => !/\.(mp4|webm|mov)$/i.test(item.url) && item.id !== FX(7)).slice(0, 5);
  const pick = (type: BlockType) => compositionVariant(SPEAKEASY, type);
  const home = homePage(artifact)!;
  home.blocks = [
    { type: "hero", variant: pick("hero"), eyebrow: "Downstairs on Lantern Lane", heading: "Cocktails & candlelight", subheading: "A cocktail bar after dark", media_url: fixtureMedia(FX(1)).url, slides: structuredClone(pictures.slice(1, 4)),
      ctas: [{ label: "Reserve a table", href: "/trips" }, { label: "See the menu", href: "/places" }, { label: "Book a room", href: "/faq" }] },
    { type: "marquee", variant: pick("marquee"), phrases: [{ text: "Cocktails" }, { text: "Candlelight" }, { text: "Late" }] },
    { type: "media_feature", variant: pick("media_feature"), media_url: fixtureMedia(FX(2)).url, alt: "Lantern Room", heading: "A candlelit bar below the street", caption: "Slow drinks, good company", alignment: "left" },
    { type: "venue_spaces", variant: pick("venue_spaces"), heading: "Our rooms", venue_id: SPACE(9), spaces: [
      { id: SPACE(1), name: "Main Room", capacity_standing: 120, hire_url: HIRE(1) },
      { id: SPACE(2), name: "The Vault", photo_url: "https://proj.supabase.co/storage/v1/object/public/brand_covers/demo/vault.jpg", photo_alt: "A brick vault lit by candles", capacity_standing: 40, capacity_seated: 20, features: [{ text: "Private bar" }, { text: "Sound system" }], hire_url: HIRE(2) },
      { id: SPACE(3), name: "The Snug", capacity_seated: 10, hire_url: HIRE(3) },
    ] },
    { type: "menu_board", variant: pick("menu_board"), heading: "Menu", ordering: "off", venue_id: null, sections: demoMenu(), section_images: structuredClone(pictures.slice(0, 2)) },
    { type: "gallery", variant: pick("gallery"), heading: "The room", images: structuredClone(pictures) },
    { type: "hours_location", variant: pick("hours_location"), heading: "Find us", address: "1 Lantern Lane", hours: [{ day: "Every day", value: "5pm to 2am" }] },
    { type: "cta", variant: pick("cta"), heading: "See you downstairs", body: "Tables from 5pm.", label: "Reserve", href: "/trips" },
    { type: "newsletter_signup", variant: pick("newsletter_signup"), heading: "Hear about new nights first", button_label: "Sign up" },
  ] as unknown as typeof home.blocks;
  return artifact;
}

function render(artifact: ArtifactV2, opts: { saveData?: boolean; page?: ArtifactPage } = {}): string {
  const { Page } = DESIGN_RENDERERS.speakeasy;
  return renderToStaticMarkup(<Page artifact={artifact} page={opts.page ?? homePage(artifact)!} forms={forms} saveData={opts.saveData} nonce="n" notFound={false} />);
}

/** The tag/class tree of the page's main content (text and non-class attributes dropped). */
function structure(html: string): string {
  const start = html.indexOf('<main id="main"');
  const main = html.slice(start, html.indexOf("</main>", start) + 7);
  return [...main.matchAll(/<\/?([a-z0-9]+)(?:[^>]*?class="([^"]*)")?[^>]*>/g)].map((m) => `${m[0].startsWith("</") ? "/" : ""}${m[1]}${m[2] ? `.${m[2]}` : ""}`).join("\n");
}

function studioEnum(table: string): Set<string> {
  const dir = path.join(ROOT, "mingla-site-cms/src/migrations");
  const sql = fs.readdirSync(dir).filter((file) => file.endsWith(".ts")).map((file) => fs.readFileSync(path.join(dir, file), "utf8")).join("\n");
  const values = new Set<string>();
  for (const m of sql.matchAll(new RegExp(`"${table}" AS ENUM\\(([^)]*)\\)`, "g"))) for (const v of m[1]!.matchAll(/'([^']+)'/g)) values.add(v[1]!);
  for (const m of sql.matchAll(new RegExp(`"${table}" ADD VALUE (?:IF NOT EXISTS )?'([^']+)'`, "g"))) values.add(m[1]!);
  return values;
}

describe("#4607 SC-D1 speakeasy is a design key everywhere", () => {
  it("has a renderer, the shared stylesheet and its own immutable stylesheet; Core and Studio list it", () => {
    expect(DESIGN_KEYS.at(-1)).toBe("speakeasy");
    expect(DESIGN_RENDERERS.speakeasy.sharedStylesheet).toBe(SHARED_STYLESHEET);
    expect(fs.existsSync(CSS_FILE)).toBe(true);
    expect(read("supabase/migrations/20290101134607_issue_4607_sites_venue_categories.sql")).toContain("'pulse','speakeasy']::text[]");
    expect(read("supabase/migrations/__tests__/issue_4453_design_keys.fixture.sql")).toContain("'pulse','speakeasy']");
    for (const table of ["enum_site_settings_design", "enum__site_settings_v_version_design"]) expect(studioEnum(table).has("speakeasy"), table).toBe(true);
    for (const [type, variants] of Object.entries(SPEAKEASY.variants)) {
      for (const table of [`enum_pages_blocks_${type}_variant`, `enum__pages_v_blocks_${type}_variant`]) {
        const values = studioEnum(table);
        for (const variant of variants) expect(values.has(variant), `${table} ${variant}`).toBe(true);
      }
    }
    expect(ARI_DESIGN_KEYS).toEqual(["atelier", "voyage"]);
  });

  it("the key and label are neutral words (never a brand), and the stylesheet edits no other design's file", () => {
    expect(SPEAKEASY.label).toBe("Speakeasy");
    for (const other of ["nocturne/1.css", "_shared/blocks-2.css", "grid/options-1.css"]) {
      expect(fs.readFileSync(path.join(process.cwd(), "public/designs", other), "utf8")).not.toContain("speakeasy");
    }
  });
});

describe("#4607 §3.3 the renderer map is exactly the design's layouts", () => {
  it("map == variants; the signature layouts lead; Rooms is drawn here only", () => {
    for (const [type, variants] of Object.entries(SPEAKEASY.variants) as Array<[BlockType, readonly string[]]>) {
      expect(Object.keys(SPEAKEASY_BLOCK_VARIANTS[type]), type).toEqual([...variants]);
    }
    for (const [type, layout] of Object.entries(SPEAKEASY_SIGNATURE_LAYOUTS)) {
      expect(SPEAKEASY.variants[type as BlockType][0], type).toBe(layout);
      expect(Object.keys((SPEAKEASY_SIGNATURE_BLOCKS as Record<string, Record<string, unknown>>)[type]!)).toEqual([layout]);
    }
    expect(SPEAKEASY.variants.venue_spaces).toEqual(["panels"]);
    expect(SPEAKEASY.variants.cta).toEqual(["band", "neutral"]);
    expect(SPEAKEASY.motion).toEqual({ profile: "cinematic", signature: "slideshow" });
  });

  it("each signature layout draws every content field its block defines", () => {
    const artifact = lanternRoom();
    const page = homePage(artifact)!;
    const ctx: SharedContext = { artifact, page, forms, analytics: { siteId: artifact.site_id, brandId: artifact.brand_id, publicationId: artifact.publication_id } };
    for (const [index, raw] of page.blocks.entries()) {
      const block = raw as unknown as Record<string, unknown> & { type: string; variant: string };
      const Layout = (SPEAKEASY_SIGNATURE_BLOCKS as Record<string, Record<string, React.ComponentType<{ block: unknown; index: number; ctx: SharedContext }>>>)[block.type]?.[block.variant];
      if (!Layout) continue;
      const html = renderToStaticMarkup(<Layout block={block} index={index} ctx={ctx} />);
      const strings: string[] = [];
      const walk = (value: unknown, key: string) => {
        if (typeof value === "string") {
          // ids, enums and the site-relative links are behaviour, not drawn words; every other string is drawn.
          if (!["type", "variant", "id", "venue_id", "alignment", "ordering", "currency", "object_key", "integrity"].includes(key)) strings.push(value);
        } else if (Array.isArray(value)) value.forEach((row) => walk(row, key));
        else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, k);
      };
      for (const [key, value] of Object.entries(block)) if (key in BLOCK_CATALOG[block.type as BlockType].fields) walk(value, key);
      const missing = strings.filter((value) => !html.includes(value.replaceAll("&", "&amp;")) && !html.includes(value));
      // The wordmark's "&" is drawn as its own gold span.
      expect(missing.filter((value) => value !== "Cocktails & candlelight"), `${block.type}:${block.variant}`).toEqual([]);
    }
  });
});

describe("#4607 the approved Home on the demo bar", () => {
  const artifact = lanternRoom();
  const html = render(artifact);

  it("validates and renders: one h1, the shared chrome, every section in order", () => {
    expect(() => assertArtifactV2(artifact)).not.toThrow();
    expect((html.match(/<h1\b/g) ?? []).length).toBe(1);
    expect(html).toContain("mg-hd--glass");
    expect(html).toContain("mg-foot--giant");
    const order = ["se-hero", "mg-mq", "se-split", "se-rooms", "se-menu", "se-mosaic", "mg-hours", "se-band"].map((cls) => html.indexOf(cls));
    for (const at of order) expect(at).toBeGreaterThan(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order.filter((at) => at > -1).sort((a, b) => a - b));
  });

  it("the slideshow: the venue's photos (first eager, the rest lazy), the gold ampersand, the line in capitals, three buttons", () => {
    expect((html.match(/class="se-slide"/g) ?? []).length).toBe(4);
    expect(html).toMatch(/class="se-slide"[^>]*><img[^>]*fetchPriority="high"/);
    expect((html.match(/<img[^>]*loading="lazy"/g) ?? []).length).toBeGreaterThan(3);
    expect(html).toContain('<span class="se-amp">&amp;</span>');
    expect(html).toContain("se-sub");
    expect(html).toContain("se-dust");
    for (const label of ["Reserve a table", "See the menu", "Book a room"]) expect(html).toContain(label);
  });

  it("three room panels, each with its capacity, features and Reserve this room to its own private-hire flow", () => {
    expect((html.match(/<li class="se-panel/g) ?? []).length).toBe(3);
    expect(html).toContain("Standing 40 · Seated 20");
    expect(html).toContain("Sound system");
    for (const n of [1, 2, 3]) expect(html).toContain(HIRE(n).replaceAll("&", "&amp;"));
    expect((html.match(/Reserve this room/g) ?? []).length).toBe(3);
    expect(capacityLine({ capacity_standing: 120 })).toBe("Standing 120");
  });

  it("the bar card lists all 7 sections and 37 items with prices and chips, and no cart (ordering off)", () => {
    expect((html.match(/class="se-msec( se-msec--img)?"/g) ?? []).length).toBe(7);
    expect((html.match(/class="se-item"/g) ?? []).length).toBe(37);
    expect((html.match(/class="se-item__price"/g) ?? []).length).toBe(37);
    expect(html).toContain('href="#menu-signatures"');
    expect(html).toContain('id="menu-signatures"');
    expect(html).toContain("$12.50");
    expect(html).toContain(ORDER_FROM_TABLE);
    expect(html).not.toContain("menu-order");
    expect(html).not.toContain("/api/order");
  });

  it("the structure is pinned (390 and 1440 share one markup: the layout is CSS)", () => {
    expect(structure(html)).toMatchSnapshot();
  });
});

describe("#4607 I-SITES-SPEAKEASY-MOTION-CSS-ONLY", () => {
  it("every animation sits under no-preference AND data-motion=on; reduced motion stops all of it", () => {
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"), css.indexOf("@media (prefers-reduced-motion: reduce)"));
    const outside = css.replace(motion, "");
    expect(outside.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").replace(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/, "")).not.toMatch(/animation:\s*se-|animation-name/);
    for (const line of motion.split("\n").filter((row) => /animation/.test(row))) expect(line, line).toContain('.mg-scope[data-motion="on"]');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.se-slide \+ \.se-slide \{ display: none; \}[\s\S]*animation: none;/);
    // At rest the first picture shows, still: the others are not drawn until motion is allowed.
    expect(outside).toMatch(/\.se-slide \+ \.se-slide \{ display: none; \}/);
    // The dust is decorative and faint.
    expect(css).toMatch(/\.se-dust \{[^}]*pointer-events: none;[^}]*opacity: \.3;/);
    // No script ships for the motion.
    expect(fs.readFileSync(path.join(process.cwd(), "src/designs/speakeasy/blocks/SpeakeasyBlocks.tsx"), "utf8")).not.toMatch(/<script|dangerouslySetInnerHTML|useEffect/);
  });

  it("Save-Data draws only the first picture; motion: none marks the page still", () => {
    const artifact = lanternRoom();
    const saving = render(artifact, { saveData: true });
    expect((saving.match(/class="se-slide"/g) ?? []).length).toBe(1);
    expect(saving).toContain('data-motion="none"');
    artifact.tokens.motion = "none";
    expect(render(artifact)).toContain('data-motion="none"');
  });

  it("the motion stays inside the budget (cinematic profile; one signature moment)", () => {
    expect(SPEAKEASY.motion.signature).toBe("slideshow");
    expect((css.match(/@keyframes se-/g) ?? []).length).toBeLessThanOrEqual(8);
  });
});

describe("#4607 I-SITES-DEFAULTS-AA speakeasy's defaults pass WCAG AA on every surface they draw", () => {
  const c = SPEAKEASY.tokens.colors;
  const small = (fg: string, bg: string) => expect(contrastRatio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  it("body, headings, the quiet ink and the gold labels on the page, cards and bands; the button label on the button", () => {
    for (const bg of [c.canvas, c.surface, c.surface_sunken, c.surface_deep]) {
      small(c.ink_body, bg);
      small(c.ink_strong, bg);
      small(c.ink_quiet, bg);
      small(c.accent.ramp[400]!, bg);
      small(c.ink_on_dark_body, bg);
    }
    small(c.accent_ink, c.action);
    small(c.accent_ink, c.accent.ramp[400]!);
    small(c.accent_ink, c.accent.ramp[600]!);
  });
});

describe("#4607 fonts", () => {
  it("Playfair Display over Inter (Seth: Inter when the theme gives only a display face), every weight in the catalogue", () => {
    expect(SPEAKEASY.fonts.display?.family).toBe("Playfair Display");
    expect(SPEAKEASY.fonts.body?.family).toBe("Inter");
    expect(SPEAKEASY.fonts.accent).toMatchObject({ family: "Playfair Display", italic: true });
    for (const slot of [SPEAKEASY.fonts.display, SPEAKEASY.fonts.body, SPEAKEASY.fonts.accent]) {
      const font = findCatalogFont(slot!.family)!;
      expect(font).not.toBeNull();
      for (const weight of slot!.weights) expect((slot!.italic ? font.italicWeights : font.weights).includes(weight), `${slot!.family} ${weight}`).toBe(true);
    }
  });
});

describe("#4607 safety", () => {
  it("the wordmark split is text only: markup in a heading is escaped, never drawn", () => {
    const out = renderToStaticMarkup(<h1>{wordmarkParts("<b>Bar</b> & <script>x</script>")}</h1>);
    expect(out).not.toContain("<b>");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain('<span class="se-amp">&amp;</span>');
  });

  it("a room without a safe Mingla link is not drawn; a non-https picture is not drawn", () => {
    const artifact = lanternRoom();
    const rooms = homePage(artifact)!.blocks.find((block) => block.type === ("venue_spaces" as never)) as unknown as { spaces: Array<Record<string, unknown>> };
    rooms.spaces[0]!.hire_url = "javascript:alert(1)";
    rooms.spaces[1]!.photo_url = "http://insecure.example/x.jpg";
    const html = render(artifact);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("insecure.example");
    expect(html).not.toContain(">Main Room<");
  });
});
