/*
 * #4607 tester (adversarial) — design switch never breaks the preview, and
 * nothing the new design CAN draw silently disappears.
 *
 * Independent of the implementor's designSwitchNotDrawn test: sweeps every
 * design x every block type (not only a Speakeasy Home), a page whose only
 * section the new design cannot draw, the exact layouts coming back after a
 * round trip, and that the left-out record never carries the owner's words.
 */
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

import { BLOCK_TYPES } from "../contracts/generated/blocks.ts";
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
async function buildArtifact(blocks: Array<Record<string, unknown>>, design: string, checkContract = true) {
  const tenant = { id: "t1", core_site_id: SITE, core_brand_id: BRAND, primary_hostname: "lantern.sites.localhost" };
  const settings = { id: "settings-1", tenant: "t1", display_name: "Lantern Room", design };
  const page = { id: "page-home", tenant: "t1", slug: "", title: "Home", enabled: true, blocks };
  const media = MEDIA.map((mediaId, index) => mediaDoc(mediaId, index));
  const collections: Record<string, unknown[]> = { pages: [page], navigation: [{ id: "nav-1", tenant: "t1", items: [] }], footer: [{ id: "footer-1", tenant: "t1" }], "site-settings": [settings], media };
  const sourceDigest = await publicationDraftDigest({ pages: [page], navigation: collections.navigation![0] ?? null, footer: collections.footer![0] ?? null, settings, media });
  const req = { context: {}, payload: { find: async ({ collection }: { collection: string }) => ({ docs: collections[collection] ?? [] }) } } as never;
  return buildPublicationArtifact(req, { tenant: tenant as never, operationId: "op-4607-t", publicationId: PUBLICATION, sourceRevisionId: "rev-4607-t", sourceDigest, generatedAt: "2026-12-05T00:00:00Z", fontPipeline: offlineFonts, checkContract });
}



const SECRET = "Owner words never logged 4607";

/** Minimal blocks of as many catalogue types as build from a heading alone, each carrying the owner's words. */
let buildable: Array<Record<string, unknown>> | null = null;
async function everyType(): Promise<Array<Record<string, unknown>>> {
  if (buildable) return buildable;
  // Greedy: a type joins the page when, from a heading alone, the page stays
  // contract-valid on EVERY design (so a failure in the sweep can only come
  // from the design switch, never from this harness's minimal content).
  const page: Array<Record<string, unknown>> = [
    { blockType: "hero", variant: "slideshow", heading: `${SECRET} hero`, media: MEDIA[0], slides: [{ media: MEDIA[1], alt: "The bar" }, { media: MEDIA[2] }] },
  ];
  for (const type of BLOCK_TYPES) {
    if (type === "hero") continue;
    const candidate = [...page, { blockType: type, heading: `${SECRET} ${type}` }];
    let ok = true;
    for (const key of DESIGN_KEYS) {
      try {
        await buildArtifact(candidate, key, true);
      } catch {
        ok = false;
        break;
      }
    }
    if (ok) page.push(candidate[candidate.length - 1]!);
  }
  const kept = page.map((block) => String(block.blockType));
  expect(kept.length).toBeGreaterThanOrEqual(8);
  for (const type of ["venue_spaces", "menu_board"]) expect(kept).toContain(type);
  buildable = page;
  return page;
}

describe("#4607 tester: every design x every block type", () => {
  it("each design builds a contract-valid preview; every emitted block is in a layout that design draws; only undrawable types are left out", async () => {
    core.spaces = { venue_id: VENUE, venue_slug: "lantern-room", brand_slug: "lantern-room-bar", hire_on: true, spaces: [{ id: SPACE_1, name: "Main Room", capacity_standing: 120 }] };
    core.spacesUnavailable = false;
    const emittedBy = new Map<string, Set<string>>();
    for (const key of DESIGN_KEYS) {
      core.observed.length = 0;
      const built = await buildArtifact(await everyType(), key, true);
      expect(() => assertArtifactV2(JSON.parse(built.serialized))).not.toThrow();
      const blocks = built.artifact.pages[0]!.blocks as Array<Record<string, unknown>>;
      for (const block of blocks) {
        const offered = (DESIGNS[key].variants as Record<string, readonly string[]>)[String(block.type)] ?? [];
        expect([key, block.type, offered.includes(String(block.variant))]).toEqual([key, block.type, true]);
      }
      emittedBy.set(key, new Set(blocks.map((block) => String(block.type))));
      // A left-out record names a type this design truly cannot draw, and never the owner's words.
      const notDrawn = core.observed.filter((row) => row.startsWith("publish.block_not_drawn|"));
      for (const row of notDrawn) {
        const type = row.split("|")[1]!.split("@")[0]!;
        expect([key, type, ((DESIGNS[key].variants as Record<string, readonly string[]>)[type] ?? []).length]).toEqual([key, type, 0]);
      }
      expect(core.observed.join("\n")).not.toContain(SECRET);
    }
    // Nothing else silently disappears: a type some design emits is emitted by every design that draws it.
    const union = new Set([...emittedBy.values()].flatMap((set) => [...set]));
    for (const key of DESIGN_KEYS) {
      for (const type of union) {
        const draws = (((DESIGNS[key].variants as Record<string, readonly string[]>)[type]) ?? []).length > 0;
        expect([key, type, emittedBy.get(key)!.has(type)]).toEqual([key, type, draws]);
      }
    }
  });
});

describe("#4607 tester: edge pages and the round trip", () => {
  const ROOMS_ONLY = () => [{ blockType: "venue_spaces", variant: "panels", heading: "Our rooms" }];

  it("a Home whose ONLY section is Rooms is refused on Maison with a NAMED code (ARTIFACT_HOME_EMPTY), never a silent 404; with a header it builds", async () => {
    core.spaces = { venue_id: VENUE, venue_slug: "lantern-room", brand_slug: "lantern-room-bar", hire_on: true, spaces: [{ id: SPACE_1, name: "Main Room", capacity_standing: 120 }] };
    let thrown: unknown = null;
    try {
      await buildArtifact(ROOMS_ONLY(), "maison", true);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PreviewInvalidError);
    expect((thrown as PreviewInvalidError).code).toBe("ARTIFACT_HOME_EMPTY");
    const ok = await buildArtifact([{ blockType: "page_header", heading: "Rooms" }, ...ROOMS_ONLY()], "maison", true);
    expect((ok.artifact.pages[0]!.blocks as Array<Record<string, unknown>>).map((block) => block.type)).toEqual(["page_header"]);
  });

  it("Speakeasy -> Maison -> Speakeasy: the owner's exact Speakeasy layouts come back (panels, bar-card, slideshow)", async () => {
    core.spaces = { venue_id: VENUE, venue_slug: "lantern-room", brand_slug: "lantern-room-bar", hire_on: true, spaces: [{ id: SPACE_1, name: "Main Room", capacity_standing: 120 }, { id: SPACE_2, name: "Back Room", capacity_standing: 30 }] };
    const stored = [
      { blockType: "hero", variant: "slideshow", heading: "Lantern Room", media: MEDIA[0], slides: [{ media: MEDIA[1], alt: "The bar" }, { media: MEDIA[2] }] },
      { blockType: "venue_spaces", variant: "panels", heading: "Our rooms" },
      { blockType: "menu_board", variant: "bar-card", heading: "Menu", ordering: "off" },
    ];
    const snapshot = JSON.stringify(stored);
    const onMaison = (await buildArtifact(stored, "maison")).artifact.pages[0]!.blocks as Array<Record<string, unknown>>;
    expect(onMaison.map((block) => block.type)).toEqual(["hero", "menu_board"]);
    const back = (await buildArtifact(stored, "speakeasy")).artifact.pages[0]!.blocks as Array<Record<string, unknown>>;
    expect(back.map((block) => `${String(block.type)}:${String(block.variant)}`)).toEqual(["hero:slideshow", "venue_spaces:panels", "menu_board:bar-card"]);
    // The builder never mutates what Studio stores.
    expect(JSON.stringify(stored)).toBe(snapshot);
  });

  it("a preview build that the contract refuses throws PreviewInvalidError (never a stored broken preview)", async () => {
    let thrown: unknown = null;
    try {
      await buildArtifact([{ blockType: "cta", heading: "y".repeat(10_000), label: "Go", href: "/" }], "speakeasy", true);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PreviewInvalidError);
    expect(String((thrown as PreviewInvalidError).code)).toMatch(/^ARTIFACT_[A-Z_]+$/);
  });
});
