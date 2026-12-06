/*
 * #4607 — Maison's compact type in Studio: the settings group stores
 * `type: "compact"` (validated), the publish builder freezes it into the
 * artifact as `design.options.type` only on a design that offers it, and the
 * migration adds exactly its two nullable columns and two enums.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const stored = new Map<string, Uint8Array>();
vi.mock("./config", () => ({ cmsConfig: () => ({ artifactBucket: "artifact-bucket" }) }));
vi.mock("./observability", () => ({ emitCmsObservation: async () => {} }));
vi.mock("./gateway", () => ({
  readCoreProjection: async (_path: string, _site: string, _op: string, ids: string[]) => ({
    offerings: ids.map((id) => ({ id, kind: "offering", title: "Tasting night", summary: "Six courses.", url: "https://host.usemingla.com/e/b/tasting" })),
    feed: null,
    menu: [],
    menu_venue_id: null,
  }),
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
import { buildPublicationArtifact, publicationDraftDigest } from "./artifactBuilder";
import type { FontPipelineDeps } from "./fontAssets";
import { LOOK_KEYS } from "./draftHistory";
import { lookChanged } from "./lookSavedReport";
import { designOptionsOf, validateDesignOptionsField } from "./siteLook";
import { SiteSettings } from "../collections/SiteSettings";
import { migrations } from "../migrations";

const SITE = "00000000-0000-4000-8000-000000000001";
const BRAND = "00000000-0000-4000-8000-000000000002";
const PUBLICATION = "00000000-0000-4000-8000-000000000904";
const FIXED_ID = "11111111-1111-4111-8111-000000000777";

const offlineFonts: FontPipelineDeps = {
  fetch: (async () => { throw new Error("NO_NETWORK_IN_TESTS"); }) as typeof fetch,
  storeFont: async () => {},
  cachedFaces: async (key) => key.split("|")[1]!.split(",").map((weight, index) => ({
    family: key.split("|")[0]!, weight: Number(weight), style: "normal" as const, unicode_range: "U+0000-00FF",
    digest: String(index).padEnd(64, "b"), bytes: 1000,
  })),
  saveFaces: async () => {},
};

const heroMedia = {
  id: "11111111-1111-4111-8111-000000000888", tenant: "t1", state: "READY", detected_mime: "image/jpeg", width: 1600, height: 900,
  rendition_manifest: { renditions: [{ width: 1600, target_width: 1600, digest: "c".repeat(64), key: `approved/${SITE}/11111111-1111-4111-8111-000000000888/1600.webp` }] },
};

async function build(look: Record<string, unknown>, blocks: Array<Record<string, unknown>> = [{ blockType: "offering_grid", heading: "Experiences", offering_ids: [{ offering_id: FIXED_ID }] }]) {
  const tenant = { id: "t1", core_site_id: SITE, core_brand_id: BRAND, primary_hostname: "brand.sites.localhost" };
  const settings = { id: "settings-1", tenant: "t1", display_name: "Brand", ...look };
  const page = { id: "page-home", tenant: "t1", slug: "", title: "Home", enabled: true, blocks };
  const collections: Record<string, unknown[]> = {
    pages: [page], navigation: [{ id: "nav-1", tenant: "t1", items: [] }], footer: [{ id: "footer-1", tenant: "t1" }],
    "site-settings": [settings],
    media: [heroMedia],
  };
  const sourceDigest = await publicationDraftDigest({ pages: [page], navigation: collections.navigation![0] ?? null, footer: collections.footer![0] ?? null, settings, media: [heroMedia] });
  const req = { context: {}, payload: { find: async ({ collection }: { collection: string }) => ({ docs: collections[collection] ?? [] }) } } as never;
  const built = await buildPublicationArtifact(req, {
    tenant: tenant as never, operationId: "op-4607", publicationId: PUBLICATION,
    sourceRevisionId: "rev-4607", sourceDigest, generatedAt: "2026-11-23T00:00:00Z", fontPipeline: offlineFonts,
  });
  expect(() => assertArtifactV2(JSON.parse(built.serialized))).not.toThrow();
  return built;
}

describe("#4607 compact type in the publish builder", () => {
  it("Maison with Compact freezes design.options.type; the artifact passes the contract", async () => {
    const built = await build({ design: "maison", design_options: { type: "compact" } });
    expect(built.artifact.design).toStrictEqual({ key: "maison", version: 1, options: { type: "compact" } });
    expect(JSON.parse(built.serialized).design).toStrictEqual({ key: "maison", version: 1, options: { type: "compact" } });
  });

  it.each([
    ["no design_options", {}],
    ["Standard (null)", { design_options: { cover: null, photos: null, type: null } }],
    ["Grid's options on Maison", { design_options: { cover: "full", photos: "colour" } }],
    ["garbage", { design_options: { type: "huge" } }],
  ])("Maison, %s: design is exactly { key, version }", async (_label, look) => {
    const built = await build({ design: "maison", ...look });
    expect(built.artifact.design).toStrictEqual({ key: "maison", version: 1 });
  });

  it("a design that does not offer it never carries it (Grid keeps only its own options)", async () => {
    for (const design of ["grid", "voyage", "speakeasy"]) {
      const built = await build({ design, design_options: { type: "compact" } });
      expect(built.artifact.design).toStrictEqual({ key: design, version: 1 });
    }
    const grid = await build({ design: "grid", design_options: { cover: "full", type: "compact" } });
    expect(grid.artifact.design).toStrictEqual({ key: "grid", version: 1, options: { cover: "full", photos: "colour" } });
  });
});

describe("#4607 Studio stores and validates compact type", () => {
  it("the settings group shows on Maison and Grid, and holds the type select", () => {
    const field = SiteSettings.fields.find((candidate) => "name" in candidate && candidate.name === "design_options") as unknown as {
      admin: { condition: (data: unknown) => boolean };
      fields: Array<{ name: string; type: string; options: Array<{ value: string }> }>;
    };
    expect(field.admin.condition({ design: "maison" })).toBe(true);
    expect(field.admin.condition({ design: "grid" })).toBe(true);
    expect(field.admin.condition({ design: "voyage" })).toBe(false);
    const type = field.fields.find((sub) => sub.name === "type")!;
    expect(type.type).toBe("select");
    expect(type.options.map((option) => option.value)).toEqual(["compact"]);
  });

  it("validates the stored value and reads it back", () => {
    expect(validateDesignOptionsField({ cover: null, photos: null, type: "compact" })).toBe(true);
    expect(validateDesignOptionsField({ type: null })).toBe(true);
    expect(validateDesignOptionsField({ type: "huge" })).toBe("That design option is not valid.");
    expect(designOptionsOf({ design_options: { type: "compact" } })).toEqual({ type: "compact" });
  });

  it("a change to the type size is a look save (Undo puts it back)", () => {
    expect(LOOK_KEYS).toContain("design_options");
    expect(lookChanged({ design: "maison", design_options: { type: null } }, { design: "maison", design_options: { type: "compact" } })).toBe(true);
  });
});

describe("#4607 the migration", () => {
  const source = readFileSync(path.resolve(__dirname, "../migrations/20261205_100000_issue_4607_design_option_type.ts"), "utf8");
  const [up, down] = source.split("export async function down");

  it("adds exactly two nullable columns and two enums, additive only", () => {
    expect([...up!.matchAll(/CREATE TYPE "sites_cms"\."([a-z_]+)" AS ENUM\(([^)]*)\)/g)].map((m) => [m[1], m[2]])).toEqual([
      ["enum_site_settings_design_options_type", "'compact'"],
      ["enum__site_settings_v_version_design_options_type", "'compact'"],
    ]);
    expect([...up!.matchAll(/ALTER TABLE "sites_cms"\."([a-z_]+)" ADD COLUMN "([a-z_]+)" "sites_cms"\."([a-z_]+)";/g)].map((m) => [m[1], m[2], m[3]])).toEqual([
      ["site_settings", "design_options_type", "enum_site_settings_design_options_type"],
      ["_site_settings_v", "version_design_options_type", "enum__site_settings_v_version_design_options_type"],
    ]);
    expect(up).not.toMatch(/DEFAULT|NOT NULL|DROP|ALTER TYPE|UPDATE /);
    expect(down!.match(/DROP COLUMN/g)).toHaveLength(2);
    expect(down!.match(/DROP TYPE/g)).toHaveLength(2);
  });

  it("is registered straight after the Speakeasy migration", () => {
    const names = migrations.map((migration) => migration.name);
    expect(names.indexOf("20261205_100000_issue_4607_design_option_type")).toBe(names.indexOf("20261204_100000_issue_4607_speakeasy_venue") + 1);
  });
});
