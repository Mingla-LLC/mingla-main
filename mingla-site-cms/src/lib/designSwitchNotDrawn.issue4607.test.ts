/*
 * #4607 — the bar pilot's draft preview showed "This website isn't available"
 * after the owner switched Speakeasy -> Maison: the Rooms section (only
 * Speakeasy draws one) stayed on the page, the builder wrote it with no
 * layout, Studio stored the preview without checking it, and the runtime's
 * contract check turned it into a bare 404.
 *
 * Now (S2) the builder leaves out a block the design draws no layout for
 * (the owner's content stays in Studio) and records publish.block_not_drawn
 * (type and design only); (S3) a preview built with `checkContract` is checked
 * against the public contract before it is stored.
 *
 * invariant: I-SITES-BUILT-ARTIFACT-DRAWABLE — every block the builder emits
 * has a layout its design draws; a block with none is left out (this file).
 */
// MINGLA-INVARIANT: I-SITES-BUILT-ARTIFACT-DRAWABLE | issue #4607 | The publish builder never emits a block its design draws no layout for; such a block is left out (content kept in Studio) and publish.block_not_drawn is recorded.
import { describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({ spaces: null as unknown, calls: [] as boolean[], tableOrdering: false, spacesUnavailable: false, observed: [] as string[] }));
const stored = new Map<string, Uint8Array>();
vi.mock("./config", () => ({ cmsConfig: () => ({ artifactBucket: "artifact-bucket" }) }));
vi.mock("./observability", () => ({ emitCmsObservation: (row: { metric: string; state_transition: string; safe_error_code: string | null }) => { core.observed.push(`${row.metric}|${row.state_transition}|${row.safe_error_code}`); } }));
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
import { DESIGN_KEYS, DESIGNS, MAISON } from "../contracts/generated/designs.ts";
import { buildPublicationArtifact, PreviewInvalidError, publicationDraftDigest } from "./artifactBuilder";
import type { FontPipelineDeps } from "./fontAssets";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENUE = id(10);
const OFFERING = id(20);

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

async function build(blocks: Array<Record<string, unknown>>, design = "speakeasy", checkContract = false) {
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
    checkContract,
  });
  // The artifact always passes the public contract.
  expect(() => assertArtifactV2(JSON.parse(built.serialized))).not.toThrow();
  return built.artifact.pages[0]!.blocks as Array<Record<string, unknown>>;
}


/** A Speakeasy bar Home: every block in a Speakeasy layout. */
const SPEAKEASY_HOME = () => [
  { blockType: "hero", variant: "slideshow", heading: "Lantern Room", media: MEDIA[0], slides: [{ media: MEDIA[1], alt: "The bar" }, { media: MEDIA[2] }], ctas: [{ label: "Reserve a table", href: "/" }, { label: "See the menu", href: "/" }, { label: "Book a room", href: "/" }] },
  { blockType: "venue_spaces", variant: "panels", heading: "Our rooms" },
  { blockType: "menu_board", variant: "bar-card", heading: "Menu", ordering: "off" },
  { blockType: "cta", variant: "band", heading: "See you downstairs", label: "Visit", href: "/" },
];

const withSpaces = () => {
  core.spaces = { venue_id: VENUE, venue_slug: "lantern-room", brand_slug: "lantern-room-bar", hire_on: true, spaces: [{ id: "22222222-2222-4222-8222-000000000001", name: "Main Room", capacity_standing: 120 }] };
  core.spacesUnavailable = false;
};

describe("#4607 S2 a switched design never publishes a block it cannot draw", () => {
  it("Speakeasy -> Maison with Rooms on Home: Rooms is left out, every block has a Maison layout, the artifact passes, one record", async () => {
    withSpaces();
    core.observed.length = 0;
    const blocks = await build(SPEAKEASY_HOME(), "maison");
    expect(blocks.map((block) => block.type)).toEqual(["hero", "menu_board", "cta"]);
    for (const block of blocks) expect(MAISON.variants[block.type as keyof typeof MAISON.variants], String(block.type)).toContain(block.variant);
    expect(blocks[0]!.variant).toBe("maison-frame");
    expect(core.observed.filter((row) => row.startsWith("publish.block_not_drawn"))).toEqual(["publish.block_not_drawn|venue_spaces@maison->section_left_out|BLOCK_NOT_DRAWN"]);
  });

  it("the same Home on Speakeasy keeps Rooms (content is never lost, only not drawn elsewhere)", async () => {
    withSpaces();
    core.observed.length = 0;
    const blocks = await build(SPEAKEASY_HOME(), "speakeasy");
    expect(blocks.map((block) => block.type)).toContain("venue_spaces");
    expect(core.observed.filter((row) => row.startsWith("publish.block_not_drawn"))).toEqual([]);
  });

  it("Atelier draws no availability, tickets or steps: each is left out and recorded once", async () => {
    core.observed.length = 0;
    const blocks = await build([
      { blockType: "page_header", heading: "Book" },
      { blockType: "availability", heading: "Times", source: "venue_slots", offering_id: VENUE },
      { blockType: "ticket_tiers", heading: "Tickets", offering_id: OFFERING },
      { blockType: "process_steps", heading: "How it works", items: [{ title: "Pick" }, { title: "Pay" }] },
      { blockType: "process_steps", heading: "Again", items: [{ title: "One" }] },
    ], "atelier");
    for (const type of ["availability", "ticket_tiers", "process_steps"]) {
      expect(DESIGNS.atelier.variants[type as "availability"]).toEqual([]);
      expect(blocks.map((block) => block.type)).not.toContain(type);
    }
    expect(core.observed.filter((row) => row.startsWith("publish.block_not_drawn")).sort()).toEqual([
      "publish.block_not_drawn|availability@atelier->section_left_out|BLOCK_NOT_DRAWN",
      "publish.block_not_drawn|process_steps@atelier->section_left_out|BLOCK_NOT_DRAWN",
      "publish.block_not_drawn|ticket_tiers@atelier->section_left_out|BLOCK_NOT_DRAWN",
    ]);
  });

  it("property: a Speakeasy Home switched to every design builds an artifact that passes, each block in a layout that design draws", async () => {
    withSpaces();
    for (const key of DESIGN_KEYS) {
      const blocks = await build(SPEAKEASY_HOME(), key);
      for (const block of blocks) {
        const offered = DESIGNS[key].variants[block.type as keyof (typeof DESIGNS)[typeof key]["variants"]];
        expect([key, block.type, offered.includes(block.variant as string)]).toEqual([key, block.type, true]);
      }
      expect([key, blocks.some((block) => block.type === "venue_spaces")]).toEqual([key, key === "speakeasy"]);
    }
  });
});

describe("#4607 S3 a preview is checked before it is stored", () => {
  it("a good preview build with checkContract passes and is stored as before", async () => {
    withSpaces();
    await expect(build(SPEAKEASY_HOME(), "maison", true)).resolves.toBeTruthy();
  });

  it("an artifact the contract refuses is never stored: PreviewInvalidError names the contract code and it is recorded", async () => {
    const objectStore = await import("./objectStore");
    const writes = vi.spyOn(objectStore, "writeObject");
    core.observed.length = 0;
    // A heading over the contract's length limit stands in for any future bug of this kind.
    let thrown: unknown = null;
    try {
      await build([{ blockType: "rich_text", heading: "x".repeat(5000), content: null }], "maison", true);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PreviewInvalidError);
    expect((thrown as PreviewInvalidError).message).toBe("PREVIEW_INVALID");
    expect((thrown as PreviewInvalidError).code).toMatch(/^ARTIFACT_[A-Z_]+$/);
    expect(writes).not.toHaveBeenCalled();
    expect(core.observed.some((row) => row.startsWith(`preview.invalid|preview_built->refused_before_store|${(thrown as PreviewInvalidError).code}`))).toBe(true);
    writes.mockRestore();
  });
});
