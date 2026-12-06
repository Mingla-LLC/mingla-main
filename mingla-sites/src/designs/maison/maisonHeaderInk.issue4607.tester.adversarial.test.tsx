/*
 * #4607 tester (adversarial) — Maison's centred header over every first
 * section Maison can carry, in real Chromium with the real sheets.
 *
 * Covers what the implementor's file does not: the shared hero layouts Maison
 * offers (fullbleed, editorial, arch), a plain first section, the owner's
 * private preview (section markers), an owner's burgundy panel, the
 * phone menu button and the header button. Each first section is measured at
 * scroll 0 against the colour actually painted under the header.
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
import { chromium, type Browser, type Page } from "@playwright/test";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {}, prefetch: () => {} }) }));
vi.mock("../../lib/config", () => ({ runtimeConfig: () => ({ runtimeHmac: Buffer.alloc(32, 7).toString("base64"), videoCdnHosts: [] }) }));

const forms = { renderedAt: 1_760_000_000_000, signature: "stamp", enquiries: "available", preview: false, notice: null } as unknown as FormsContext;

let browser: Browser | null = null;
let page: Page | null = null;
beforeAll(async () => {
  try {
    browser = await chromium.launch(process.env.MINGLA_TEST_CHROMIUM ? { executablePath: process.env.MINGLA_TEST_CHROMIUM } : {});
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  } catch {
    browser = null;
  }
});
afterAll(async () => { await browser?.close(); });
const itRender = (name: string, fn: () => Promise<void>) => it(name, async (ctx) => { if (!page) return ctx.skip(); await fn(); });

function artifactWith(heroVariant: string | null, opts: { first?: Record<string, unknown>; panels?: string; marked?: boolean } = {}): ArtifactV2 {
  const artifact = galleryArtifact("maison");
  if (opts.panels) artifact.tokens = resolveTokens(DESIGNS.maison.tokens, { colors: { surface_deep: opts.panels as never } });
  const home = artifact.pages.find((p) => p.path === "")!;
  if (heroVariant) (home.blocks[0] as unknown as { variant: string }).variant = heroVariant;
  if (opts.first) home.blocks = [opts.first, ...home.blocks.slice(1)] as unknown as typeof home.blocks;
  assertArtifactV2(artifact);
  if (opts.marked) (home as unknown as { previewSectionIds: string[] }).previewSectionIds = home.blocks.map((_, i) => `s${i}`);
  return artifact;
}

function pageHtml(artifact: ArtifactV2): string {
  const html = renderToStaticMarkup(<SiteDocument artifact={artifact} page={homePage(artifact) as ArtifactPage} forms={forms} nonce="n" />);
  const inlined = html.replace(/<link rel="stylesheet" href="(\/designs\/[^"]+\.css)"[^>]*\/?>/g, (_m, href: string) => `<style>${fs.readFileSync(path.resolve(process.cwd(), "public", href.slice(1)), "utf8")}</style>`);
  return `<!doctype html><html data-design="maison"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0">${inlined}</body></html>`;
}

/** The header's ink, its button's ink and the colour painted under the header's centre (hit-tested, header hidden). */
async function measure(artifact: ArtifactV2, width = 1440): Promise<{ ink: string; cta: string | null; menu: string | null; under: string; underEl: string }> {
  await page!.setViewportSize({ width, height: 900 });
  await page!.setContent(pageHtml(artifact));
  return page!.evaluate(() => {
    const hex = (css: string) => {
      const c = document.createElement("canvas").getContext("2d")!;
      c.fillStyle = "#000"; c.fillStyle = css; c.fillRect(0, 0, 1, 1);
      const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
      return "#" + [r, g, b].map((v) => v!.toString(16).padStart(2, "0")).join("");
    };
    const header = document.querySelector<HTMLElement>(".mg-hd--center")!;
    const ink = hex(getComputedStyle(header).color);
    const ctaEl = header.querySelector<HTMLElement>(".mg-hd__cta");
    const menuEl = header.querySelector<HTMLElement>(".mg-menu-btn");
    const vis = (el: HTMLElement | null) => el && getComputedStyle(el).display !== "none" ? hex(getComputedStyle(el).color) : null;
    const rect = header.getBoundingClientRect();
    header.style.visibility = "hidden";
    let el = document.elementFromPoint(Math.max(8, rect.width / 6), rect.top + rect.height / 2) as HTMLElement | null;
    const name = el ? `${el.tagName.toLowerCase()}.${el.className}` : "none";
    let under = "#ffffff";
    while (el) { const bg = getComputedStyle(el).backgroundColor; if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") { under = hex(bg); break; } el = el.parentElement; }
    header.style.visibility = "";
    return { ink, cta: vis(ctaEl), menu: vis(menuEl), under, underEl: name };
  });
}

describe("#4607 tester — Maison header ink over every first section", () => {
  it("Maison offers the shared hero layouts this file exercises", () => {
    expect(DESIGNS.maison.variants.hero).toEqual(expect.arrayContaining(["maison-frame", "arch", "fullbleed", "editorial"]));
  });

  const solid: Array<{ name: string; hero: string | null; opts?: Parameters<typeof artifactWith>[1] }> = [
    { name: "maison-frame hero", hero: "maison-frame" },
    { name: "arch hero (light canvas under the header)", hero: "arch" },
    { name: "plain first section (rich text)", hero: null, opts: { first: { type: "rich_text", variant: DESIGNS.maison.variants.rich_text[0], eyebrow: "The house", body: { type: "doc", children: [{ type: "paragraph", children: [{ type: "text", text: "Hello." }] }] } } } },
    { name: "dark page header, owner preview with section markers", hero: null, opts: { first: { type: "page_header", variant: DESIGNS.maison.variants.page_header[0], heading: "Menus" }, marked: true } },
    { name: "page header on an owner's burgundy panel (#5C233A)", hero: null, opts: { first: { type: "page_header", variant: DESIGNS.maison.variants.page_header[0], heading: "Menus" }, panels: "#5c233a" } },
  ];
  for (const t of solid) {
    for (const width of [1440, 390]) {
      itRender(`${t.name} @${width}px: header ink, button and menu button >= 4.5:1 against what is under the header at scroll 0`, async () => {
        const m = await measure(artifactWith(t.hero, t.opts), width);
        const detail = `${JSON.stringify(m)}`;
        expect(contrastRatio(m.ink, m.under), `ink ${detail}`).toBeGreaterThanOrEqual(4.5);
        if (m.cta) expect(contrastRatio(m.cta, m.under), `cta ${detail}`).toBeGreaterThanOrEqual(4.5);
        if (m.menu) expect(contrastRatio(m.menu, m.under), `menu ${detail}`).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  for (const hero of ["fullbleed", "editorial"]) {
    itRender(`${hero} hero (photo + scrim): header takes the light photo ink at scroll 0`, async () => {
      const artifact = artifactWith(hero);
      const m = await measure(artifact);
      expect(m.ink).toBe((artifact.tokens.colors as unknown as Record<string, string>).ink_on_photo_body);
    });
  }
});
