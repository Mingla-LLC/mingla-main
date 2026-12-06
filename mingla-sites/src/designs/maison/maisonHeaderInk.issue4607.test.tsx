/*
 * #4607 — Maison's centred header stays readable at the top of the page.
 *
 * maison/1.css drew the header in dark ink at every scroll position, so over
 * a dark page-header band the nav, wordmark and header button vanished.
 * maison/header-1.css (linked after 1.css, design version unchanged) picks the
 * ink from the section under the header at scroll 0. This test renders real
 * Maison pages, applies the patch sheet's own selectors to the markup, resolves
 * the colour variable to the page's tokens and checks WCAG contrast >= 4.5
 * against the surface under the header: at scroll 0 over (a) a page header on
 * dark panels, including an owner's #5C233A, (b) Maison's default page header,
 * (c) Maison's frame hero; and after scroll.
 */
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertArtifactV2, type ArtifactV2 } from "../../contracts/generated/artifactV2.ts";
import { DESIGNS } from "../../contracts/generated/designs.ts";
import { contrastRatio } from "../../contracts/generated/readability.ts";
import { resolveTokens } from "../../contracts/generated/tokens.ts";
import { homePage, type ArtifactPage } from "../../lib/pageRouting";
import type { FormsContext } from "../../lib/siteForms";
import { SiteDocument } from "../../components/v2/SiteDocument";
import { galleryArtifact } from "../shared/galleryDesigns.fixture";
import { DESIGN_RENDERERS } from "../registry";
import { chromium, type Browser, type Page } from "@playwright/test";
import { FX, fixtureMedia } from "../../contracts/gogiV1.fixture";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {}, prefetch: () => {} }) }));
vi.mock("../../lib/config", () => ({ runtimeConfig: () => ({ runtimeHmac: Buffer.alloc(32, 7).toString("base64"), videoCdnHosts: [] }) }));

const forms = { renderedAt: 1_760_000_000_000, signature: "stamp", enquiries: "available", preview: false, notice: null } as unknown as FormsContext;
const read = (file: string) => fs.readFileSync(path.resolve(process.cwd(), "public/designs/maison", file), "utf8");
const base = read("1.css");

type Colors = Record<string, string>;
let browser: Browser | null = null;
let page: Page | null = null;
beforeAll(async () => {
  try {
    browser = await chromium.launch(process.env.MINGLA_TEST_CHROMIUM ? { executablePath: process.env.MINGLA_TEST_CHROMIUM } : {});
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  } catch (error) {
    console.warn("no Chromium:", String(error).split("\n")[0]);
    browser = null; // no local Chromium: the real-render checks below skip (CI installs it)
  }
});
afterAll(async () => { await browser?.close(); });
const roleVar = [["--mg-band-ink", "--c-ink-on-dark-body"], ["--mg-hero-ink", "--c-ink-on-photo-body"], ["--mg-ink", "--c-ink-strong"]] as const;
const itRender = (name: string, fn: () => Promise<void>) => it(name, async (ctx) => { if (!page) return ctx.skip(); await fn(); });

function artifactWith(first: Record<string, unknown> | null, darkPanels?: string): ArtifactV2 {
  const artifact = galleryArtifact("maison");
  if (darkPanels) artifact.tokens = resolveTokens(DESIGNS.maison.tokens, { colors: { surface_deep: darkPanels as never } });
  if (first) {
    const home = artifact.pages.find((page) => page.path === "")!;
    home.blocks = [first, ...home.blocks.slice(1)] as unknown as typeof home.blocks;
  }
  assertArtifactV2(artifact);
  return artifact;
}
const pageHeader = (extra: Record<string, unknown> = {}) => ({ type: "page_header", variant: DESIGNS.maison.variants.page_header[0], heading: "Menus", subheading: "Everything we serve", ...extra });

function draw(artifact: ArtifactV2): Document {
  document.body.innerHTML = renderToStaticMarkup(<SiteDocument artifact={artifact} page={homePage(artifact) as ArtifactPage} forms={forms} nonce="n" />);
  return document;
}

/** Render the page in real Chromium with the real stylesheets (1.css, header-1.css, shared blocks) and read the header's computed ink. */
function pageHtml(artifact: ArtifactV2): string {
  const html = renderToStaticMarkup(<SiteDocument artifact={artifact} page={homePage(artifact) as ArtifactPage} forms={forms} nonce="n" />);
  const inlined = html.replace(/<link rel="stylesheet" href="(\/designs\/[^"]+\.css)"[^>]*\/?>/g, (_m, href: string) => `<style>${fs.readFileSync(path.resolve(process.cwd(), "public", href.slice(1)), "utf8")}</style>`);
  return `<!doctype html><html data-design="maison"><head><meta charset="utf-8"></head><body>${inlined}</body></html>`;
}
type Measure = { ink: string; under: string };
async function measure(artifact: ArtifactV2, scrolled: boolean, under: string): Promise<{ ink: string; surface: string }> {
  await page!.setContent(pageHtml(artifact));
  return page!.evaluate(({ scrolled, under }) => {
    const header = document.querySelector<HTMLElement>(".mg-hd--center")!;
    header.toggleAttribute("data-scrolled", scrolled);
    const hex = (css: string) => {
      const c = document.createElement("canvas").getContext("2d")!;
      c.fillStyle = "#000"; c.fillStyle = css; c.fillRect(0, 0, 1, 1);
      const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
      return "#" + [r, g, b].map((v) => v!.toString(16).padStart(2, "0")).join("");
    };
    const surface = document.querySelector<HTMLElement>(under)!;
    return { ink: hex(getComputedStyle(header).color), surface: hex(getComputedStyle(surface).backgroundColor) };
  }, { scrolled, under });
}
describe("#4607 Maison's header ink follows the surface under it", () => {
  it("the patch sheet is linked after 1.css, the design version is unchanged, and the role variables are the ones 1.css maps", () => {
    const artifact = artifactWith(null);
    const html = renderToStaticMarkup(<SiteDocument artifact={artifact} page={homePage(artifact) as ArtifactPage} forms={forms} nonce="n" />);
    expect(html.indexOf('href="/designs/maison/1.css"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="/designs/maison/header-1.css"')).toBeGreaterThan(html.indexOf('href="/designs/maison/1.css"'));
    expect(DESIGNS.maison.version).toBe(1);
    expect(DESIGN_RENDERERS.maison.stylesheet(1)).toBe("/designs/maison/1.css");
    for (const [name, token] of roleVar) expect(base).toContain(`${name}: var(${token})`);
    for (const key of Object.keys(DESIGN_RENDERERS)) if (key !== "maison") expect(DESIGN_RENDERERS[key as keyof typeof DESIGN_RENDERERS].patchStylesheet).toBeUndefined();
  });

  const cases: Array<{ name: string; first: () => Record<string, unknown> | null; panels?: string; under: string }> = [
    { name: "(a) a page header on dark panels, the design's own dark panel", first: () => pageHeader(), under: ".mg-phd" },
    { name: "(a) a page header on an owner's dark panel (burgundy #5C233A)", first: () => pageHeader(), panels: "#5c233a", under: ".mg-phd" },
    { name: "(a) a page header on a very dark owner panel", first: () => pageHeader(), panels: "#0b1d2a", under: ".mg-phd" },
    { name: "(b) the default page header of a fresh Maison page (no subtitle)", first: () => pageHeader({ subheading: undefined }), under: ".mg-phd" },
    { name: "(c) Maison's frame hero (light canvas under the header)", first: () => null, under: ".ms-hero" },
  ];
  for (const t of cases) {
    itRender(`${t.name}: >= 4.5:1 at scroll 0 and after scroll`, async () => {
      const artifact = artifactWith(t.first(), t.panels);
      const colors = artifact.tokens.colors as unknown as Colors;
      if (t.panels) expect(colors.surface_deep).toBe(t.panels);
      const top = await measure(artifact, false, t.under);
      expect(contrastRatio(top.ink, top.surface), `scroll 0: ${top.ink} on ${top.surface}`).toBeGreaterThanOrEqual(4.5);
      // After scroll the header's own light background (the canvas at 90%) decides.
      const after = await measure(artifact, true, t.under);
      expect(contrastRatio(after.ink, colors.canvas!), `scrolled: ${after.ink} on the canvas`).toBeGreaterThanOrEqual(4.5);
    });
  }

  itRender("a photo page header draws the light photo ink at scroll 0 and dark ink after scroll", async () => {
    const artifact = artifactWith(pageHeader({ media_url: fixtureMedia(FX(1)).url }));
    const colors = artifact.tokens.colors as unknown as Colors;
    const top = await measure(artifact, false, ".mg-phd--photo");
    expect(top.ink).toBe(colors.ink_on_photo_body);
    const after = await measure(artifact, true, ".mg-phd--photo");
    expect(after.ink).toBe(colors.ink_strong);
  });

  it("the old behaviour was the bug: 1.css's fixed dark ink over the dark panel is under 4.5:1", () => {
    const colors = artifactWith(null, "#5c233a").tokens.colors as unknown as Colors;
    expect(contrastRatio(colors.ink_strong!, colors.surface_deep!)).toBeLessThan(4.5);
  });
});
