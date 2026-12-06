/*
 * #4607 — Maison's compact type through the two look saves (the Business
 * app's Website → Design panel): the owner stores `type: "compact"` or clears
 * it (Standard); an invalid value is refused; Grid's stored choices stay.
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
const revision = (site: Site) => String(stored(site).updatedAt);
const propose = (site: Site, changes: Doc) => ari(site, "propose_site_settings_update", { expected_revision: revision(site), changes });

let site: Site;
beforeEach(async () => {
  site = await seedSite("maison");
});

describe("#4607 compact type saves", () => {
  it("propose_site_settings_update stores Compact and changes nothing else", async () => {
    const before = structuredClone(stored(site));
    const saved = await propose(site, { design_options: { cover: null, photos: null, type: "compact" } });
    expect(saved.status).toBe(200);
    expect(stored(site).design_options).toEqual({ cover: null, photos: null, type: "compact" });
    for (const key of ["design", "tokens", "fonts", "radius", "button_shape", "motion"]) expect(stored(site)[key], key).toEqual(before[key]);
  });

  it("set_look stores Compact, then Standard clears it; Undo puts Compact back", async () => {
    expect((await content(site, "set_look", { expected_revision: revision(site), design_options: { cover: null, photos: null, type: "compact" } })).status).toBe(200);
    expect(stored(site).design_options).toMatchObject({ type: "compact" });
    expect((await content(site, "set_look", { expected_revision: revision(site), design_options: { cover: null, photos: null, type: null } })).status).toBe(200);
    expect(stored(site).design_options).toMatchObject({ type: null });
    expect((await content(site, "undo")).status).toBe(200);
    expect(stored(site).design_options).toMatchObject({ type: "compact" });
  });

  it("refuses an invalid type size and stores nothing", async () => {
    const current = revision(site);
    for (const bad of [{ type: "huge" }, { type: 1 }, { type: "Compact" }]) {
      expect((await content(site, "set_look", { expected_revision: current, design_options: bad })).error.code, JSON.stringify(bad)).toBe("VALIDATION_FAILED");
      expect((await propose(site, { design_options: bad })).error.code, JSON.stringify(bad)).toBe("VALIDATION_FAILED");
    }
    expect(revision(site)).toBe(current);
  });
});
