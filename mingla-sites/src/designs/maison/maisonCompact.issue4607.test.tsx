// @vitest-environment jsdom
/*
 * #4607 — Maison's compact type option in the runtime and its stylesheet
 * (public/designs/maison/options-1.css).
 *
 * Without options a Maison page is drawn and linked exactly as before. With
 * `design.options.type = "compact"` the page scope carries `data-mg-type`,
 * the options sheet is linked after Maison's own, and the sheet brings the
 * display type down to the agreed sizes: at 1440px headline <= 64, section
 * title <= 40, story <= 28; on a phone (390px) never larger than Standard.
 */
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { assertArtifactV2, type ArtifactV2 } from "../../contracts/generated/artifactV2.ts";
import { homePage, type ArtifactPage } from "../../lib/pageRouting";
import type { FormsContext } from "../../lib/siteForms";
import { SiteDocument } from "../../components/v2/SiteDocument";
import { galleryArtifact } from "../shared/galleryDesigns.fixture";
import { DESIGN_RENDERERS } from "../registry";
import { DESIGNS, resolveDesignOptions } from "../../contracts/generated/designs.ts";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {}, prefetch: () => {} }) }));
vi.mock("../../lib/config", () => ({ runtimeConfig: () => ({ runtimeHmac: Buffer.alloc(32, 7).toString("base64"), videoCdnHosts: [] }) }));

const forms = { renderedAt: 1_760_000_000_000, signature: "stamp", enquiries: "available", preview: false, notice: null } as unknown as FormsContext;

function maisonArtifact(options?: ArtifactV2["design"]["options"]): ArtifactV2 {
  const artifact = galleryArtifact("maison");
  if (options) artifact.design = { ...artifact.design, options };
  assertArtifactV2(artifact);
  return artifact;
}

const draw = (artifact: ArtifactV2) =>
  renderToStaticMarkup(<SiteDocument artifact={artifact} page={homePage(artifact) as ArtifactPage} forms={forms} nonce="n" />);

const raw = fs.readFileSync(path.resolve(process.cwd(), "public/designs/maison/options-1.css"), "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");
const base = fs.readFileSync(path.resolve(process.cwd(), "public/designs/maison/1.css"), "utf8");

/** The px a `clamp(min, Xvw, max)` resolves to at a viewport width. */
function clampAt(value: string, width: number): number {
  const m = /clamp\((\d+(?:\.\d+)?)px,\s*(\d+(?:\.\d+)?)vw,\s*(\d+(?:\.\d+)?)px\)/.exec(value);
  if (!m) throw new Error(`not a clamp: ${value}`);
  return Math.min(Number(m[3]), Math.max(Number(m[1]), (Number(m[2]) * width) / 100));
}
const varIn = (source: string, name: string) => {
  const m = new RegExp(`${name}:\\s*(clamp\\([^)]*\\))`).exec(source);
  if (!m) throw new Error(`${name} missing`);
  return m[1]!;
};

describe("#4607 a Maison site without options is drawn as before", () => {
  it("no type attribute and no options stylesheet", () => {
    const html = draw(maisonArtifact());
    expect(html).not.toContain("data-mg-type");
    expect(html).not.toContain("options-1.css");
    expect(html).toContain('href="/designs/maison/1.css"');
  });
});

describe("#4607 Maison with compact type", () => {
  it("marks the scope and links maison/options-1.css after maison/1.css", () => {
    const html = draw(maisonArtifact({ type: "compact" }));
    expect(html).toMatch(/id="mg-scope"[^>]*data-mg-type="compact"/);
    const own = html.indexOf('href="/designs/maison/1.css"');
    const options = html.indexOf('href="/designs/maison/options-1.css"');
    expect(own).toBeGreaterThan(-1);
    expect(options).toBeGreaterThan(own);
  });

  it("the contract offers it on Maison only, and only Compact changes the drawing", () => {
    expect(DESIGNS.maison.options).toEqual(["type"]);
    expect(DESIGN_RENDERERS.maison.optionsStylesheet).toBe("/designs/maison/options-1.css");
    expect(resolveDesignOptions(DESIGNS.maison, { type: "compact" })).toEqual({ type: "compact" });
    expect(resolveDesignOptions(DESIGNS.maison, { type: null })).toBeNull();
    expect(resolveDesignOptions(DESIGNS.grid, { type: "compact" })).toBeNull();
    for (const key of Object.keys(DESIGNS) as Array<keyof typeof DESIGNS>) {
      if (key !== "maison") expect([key, DESIGNS[key].options?.includes("type") ?? false]).toEqual([key, false]);
    }
    const artifact = maisonArtifact();
    expect(() => assertArtifactV2({ ...artifact, design: { ...artifact.design, options: { type: "huge" } } })).toThrow("ARTIFACT_DESIGN_MISMATCH");
    const grid = galleryArtifact("grid");
    expect(() => assertArtifactV2({ ...grid, design: { ...grid.design, options: { type: "compact" } } })).toThrow("ARTIFACT_DESIGN_MISMATCH");
  });
});

describe("#4607 maison/options-1.css", () => {
  it("names the issue and the immutability rule; every rule is gated on the type attribute (I-SITES-DESIGN-OPTIONS-GATED)", () => {
    expect(raw).toContain("#4607");
    expect(raw).toContain("Immutable: a change is options-2.css");
    expect(css).not.toMatch(/@layer|@keyframes|@media/);
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim());
    expect(selectors).toEqual(['[data-design="maison"] .mg-page[data-mg-type="compact"]']);
  });

  it("meets the size targets at 1440px, and a phone is never larger than Standard", () => {
    const sizes = {
      "--mg-h1-size": { max1440: 64 },
      "--mg-h2-size": { max1440: 40 },
      "--mg-man-size": { max1440: 28 },
    } as const;
    for (const [name, { max1440 }] of Object.entries(sizes)) {
      const compact = varIn(css, name);
      const standard = varIn(base, name);
      expect([name, clampAt(compact, 1440) <= max1440]).toEqual([name, true]);
      expect([name, clampAt(compact, 1440) < clampAt(standard, 1440)]).toEqual([name, true]);
      for (const width of [320, 390, 768, 1024, 1920]) {
        expect([name, width, clampAt(compact, width) <= clampAt(standard, width)]).toEqual([name, width, true]);
      }
    }
    // Today's measured sizes (Standard) stay as they were: 104/42, 63/34, 42/26.
    expect(Math.round(clampAt(varIn(base, "--mg-h1-size"), 1440))).toBe(104);
    expect(clampAt(varIn(base, "--mg-h1-size"), 390)).toBe(42);
  });
});
