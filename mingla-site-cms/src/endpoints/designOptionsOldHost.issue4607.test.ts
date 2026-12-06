/*
 * #4607 tester D1 — the Host app already in owners' hands (built before
 * `design_options.type` existed) refuses the WHOLE options group when it sees
 * an unknown key, even `type: null`, and then reads Grid's cover and photos as
 * unset (changing one would clear the other). get_brand_site, the one read the
 * Host's look comes from, therefore never carries a newer option key unless
 * it is set and the site's design offers it. Checked against the pre-#4607
 * validator, copied below as a fixture.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/gateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/gateway")>()),
  verifyCoreRequest: vi.fn(async () => ({ site_id: "44530000-0000-4000-8000-00000000c001" })),
  callCore: vi.fn(async () => { throw new Error("these saves never ask Core for anything"); }),
}));
vi.mock("../lib/config", () => ({ cmsConfig: () => ({ approvedBucket: "approved", artifactBucket: "artifacts" }) }));
vi.mock("../lib/objectStore", () => ({ presignedGet: vi.fn(async () => "https://thumbs.test/x"), readObject: vi.fn(), writeObject: vi.fn() }));
vi.mock("../lib/lookSavedReport", () => ({ reportLookSavedHook: () => async () => undefined }));
vi.mock("../lib/observability", () => ({ emitCmsObservation: async () => {}, observeCmsEndpoint: (_r: string, _d: string, handler: unknown) => handler }));

import { sitesEndpoints } from "./sitesEndpoints";
import { contentEndpoints } from "./contentEndpoint";
import { setLook } from "../lib/sectionActions";
import { AriRefusal } from "../lib/ariSiteActions";
import { BRAND, SITE, TENANT, USER, memberRequest, seedSite, signedRequest, type Doc } from "./workspaceTestKit.issue4453";

type Site = Awaited<ReturnType<typeof seedSite>>;

const ariEndpoint = sitesEndpoints.find((endpoint) => endpoint.path === "/internal/ari")!;

async function ari(site: Site, action: string, args: Doc = {}) {
  const response = await ariEndpoint.handler(signedRequest(site, { action, site_id: SITE, brand_id: BRAND, user_id: USER, rank: 20, args }));
  const json = await response.json() as Doc;
  return { status: response.status, data: (json.data ?? {}) as Doc, error: (json.error ?? {}) as Doc };
}

async function content(site: Site, action: string, args: Doc = {}) {
  const response = await contentEndpoints[0]!.handler(signedRequest(site, { action, site_id: SITE, brand_id: BRAND, user_id: USER, rank: 20, args }));
  const json = await response.json() as Doc;
  return { status: response.status, data: (json.data ?? {}) as Doc, error: (json.error ?? {}) as Doc };
}

const stored = (site: Site) => site.rows("site-settings")[0]!;

/** FIXTURE: packages/site-contracts/src/designs.ts assertDesignOptions as of origin/main 4d0082a10d (the live Host app's copy). */
const BASE_DESIGN_OPTION_VALUES = { cover: ["full"], photos: ["colour", "mono"] } as const;
function baseAssertDesignOptions(value: unknown): void {
  if (value === null || value === undefined) return;
  if (typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new Error("DESIGN_OPTIONS_INVALID:design_options");
  for (const [key, entry] of Object.entries(value)) {
    if (!(key in BASE_DESIGN_OPTION_VALUES)) throw new Error(`DESIGN_OPTIONS_INVALID:${key}`);
    if (entry === null || entry === undefined) continue;
    const allowed = BASE_DESIGN_OPTION_VALUES[key as keyof typeof BASE_DESIGN_OPTION_VALUES] as readonly string[];
    if (typeof entry !== "string" || !allowed.includes(entry)) throw new Error(`DESIGN_OPTIONS_INVALID:${key}`);
  }
}

const read = async (site: Site) => {
  const answer = await ari(site, "get_brand_site");
  expect(answer.status, JSON.stringify(answer.error)).toBe(200);
  return JSON.parse(JSON.stringify(answer.data.settings)) as Doc;
};

describe("#4607 D1 get_brand_site never sends an option key the live Host app refuses", () => {
  it("a Grid site with Payload's type: null reads back cover and photos the old app accepts", async () => {
    const site = await seedSite("grid");
    stored(site).design_options = { cover: "full", photos: "mono", type: null };
    const settings = await read(site);
    expect(settings.design_options).toEqual({ cover: "full", photos: "mono" });
    expect(() => baseAssertDesignOptions(settings.design_options)).not.toThrow();
  });

  it("a Grid site that kept Maison's Compact from before a switch still reads cleanly in the old app", async () => {
    const site = await seedSite("grid");
    stored(site).design_options = { cover: null, photos: "colour", type: "compact" };
    const settings = await read(site);
    expect(settings.design_options).toEqual({ cover: null, photos: "colour" });
    expect(() => baseAssertDesignOptions(settings.design_options)).not.toThrow();
  });

  it("Maison: Standard sends no type; Compact sends it (the new app reads it; the old app shows no options card on Maison)", async () => {
    const site = await seedSite("maison");
    stored(site).design_options = { cover: null, photos: null, type: null };
    const standard = (await read(site)).design_options;
    expect(standard).toEqual({ cover: null, photos: null });
    expect(() => baseAssertDesignOptions(standard)).not.toThrow();
    stored(site).design_options = { cover: null, photos: null, type: "compact" };
    expect((await read(site)).design_options).toEqual({ cover: null, photos: null, type: "compact" });
  });

  it("a site with no options group is answered as it was", async () => {
    const site = await seedSite("voyage");
    delete stored(site).design_options;
    expect((await read(site)).design_options).toBeUndefined();
  });
});
