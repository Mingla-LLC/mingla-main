/*
 * #4607 — browser-free guard for Maison's header ink (runs in plain `npm test`,
 * unlike the Chromium render tests, which skip in CI).
 *
 * header-1.css colours the centred header at scroll 0 from the first section:
 * the band ink over a first-child `.mg-band[data-mg-hero]`, the photo ink over
 * a first-child `[data-mg-hero].mg-on-photo`. The light arch hero carries
 * `data-mg-hero` but no `.mg-on-photo`, so it must keep 1.css's dark ink. This
 * test pins the rule selectors, the markers the shared blocks emit, and the
 * link order.
 */
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { assertArtifactV2, type ArtifactV2 } from "../../contracts/generated/artifactV2.ts";
import { DESIGNS } from "../../contracts/generated/designs.ts";
import { homePage, type ArtifactPage } from "../../lib/pageRouting";
import type { FormsContext } from "../../lib/siteForms";
import { SiteDocument } from "../../components/v2/SiteDocument";
import { galleryArtifact } from "../shared/galleryDesigns.fixture";
import { fixtureMedia, FX } from "../../contracts/gogiV1.fixture";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {}, prefetch: () => {} }) }));
vi.mock("../../lib/config", () => ({ runtimeConfig: () => ({ runtimeHmac: Buffer.alloc(32, 7).toString("base64"), videoCdnHosts: [] }) }));

const forms = { renderedAt: 1_760_000_000_000, signature: "stamp", enquiries: "available", preview: false, notice: null } as unknown as FormsContext;
const css = fs.readFileSync(path.resolve(process.cwd(), "public/designs/maison/header-1.css"), "utf8");
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]!.trim() }));

function render(first: Record<string, unknown>): string {
  const artifact = galleryArtifact("maison");
  const home = artifact.pages.find((p) => p.path === "")!;
  home.blocks = [first, ...home.blocks.slice(1)] as unknown as typeof home.blocks;
  assertArtifactV2(artifact);
  return renderToStaticMarkup(<SiteDocument artifact={artifact as ArtifactV2} page={homePage(artifact) as ArtifactPage} forms={forms} nonce="n" />);
}
/** The gallery's own home hero with its variant swapped, so its content stays valid. */
const hero = (variant: string) => ({ ...(galleryArtifact("maison").pages.find((p) => p.path === "")!.blocks[0] as unknown as Record<string, unknown>), variant });
const pageHeader = (extra: Record<string, unknown> = {}) => ({ type: "page_header", variant: DESIGNS.maison.variants.page_header[0], heading: "Menus", ...extra });
/** The class attribute of the first section carrying data-mg-hero in the main column. */
function firstHero(html: string): string {
  const main = html.slice(html.indexOf('class="mg-main'));
  const tag = /<section[^>]*data-mg-hero=""[^>]*>/.exec(main);
  expect(tag, "a section with data-mg-hero is rendered first").not.toBeNull();
  return /class="([^"]*)"/.exec(tag![0])![1]!;
}

describe("#4607 Maison header ink: browser-free guard", () => {
  const ruleFor = (ink: string) => rules.filter((r) => r.body.includes(`color: ${ink}`) && r.selector.includes(".mg-hd--center:not([data-scrolled])"));

  it("header-1.css colours the unscrolled centred header with the band ink over a first-child band hero", () => {
    const found = ruleFor("var(--mg-band-ink)");
    expect(found).toHaveLength(1);
    expect(found[0]!.selector).toContain(".mg-main > :first-child");
    expect(found[0]!.selector).toContain(".mg-band[data-mg-hero]");
    expect(found[0]!.selector).toContain(":has(> .mg-band[data-mg-hero]:first-child)");
  });

  it("header-1.css colours it with the photo ink only over a first-child photo hero, never by exclusion", () => {
    const found = ruleFor("var(--mg-hero-ink)");
    expect(found).toHaveLength(1);
    const selector = found[0]!.selector;
    expect(selector).toContain(".mg-main > :first-child");
    expect(selector).toContain("[data-mg-hero].mg-on-photo");
    expect(selector).toContain(":has(> [data-mg-hero].mg-on-photo:first-child)");
    expect(selector.split(" .mg-hd--center")[0]).not.toContain(":not(");
    expect(selector.match(/\[data-mg-hero\]/g)).toHaveLength(2);
  });

  it("every photo hero and photo page header carries data-mg-hero and mg-on-photo", () => {
    for (const variant of ["fullbleed", "editorial"]) {
      const classes = firstHero(render(hero(variant))).split(" ");
      expect(classes, variant).toContain("mg-on-photo");
    }
    expect(firstHero(render(pageHeader({ media_url: fixtureMedia(FX(1)).url }))).split(" ")).toContain("mg-on-photo");
  });

  it("the light arch hero carries data-mg-hero but not mg-on-photo, so the photo ink never reaches it", () => {
    const classes = firstHero(render(hero("arch"))).split(" ");
    expect(classes).toContain("mg-hero-arch");
    expect(classes).not.toContain("mg-on-photo");
    expect(classes).not.toContain("mg-band");
  });

  it("the plain page header is a band hero, not a photo one", () => {
    const classes = firstHero(render(pageHeader())).split(" ");
    expect(classes).toContain("mg-band");
    expect(classes).not.toContain("mg-on-photo");
  });

  it("the Maison page links header-1.css after its main stylesheet", () => {
    const html = render(pageHeader());
    const main = html.indexOf('href="/designs/maison/1.css"');
    expect(main).toBeGreaterThan(-1);
    expect(html.indexOf('href="/designs/maison/header-1.css"')).toBeGreaterThan(main);
  });
});
