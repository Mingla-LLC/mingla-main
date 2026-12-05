/*
 * #4607 — Studio copies the venue photos after it answers (Core stops waiting
 * at 15 s). Host reads the two additive fields: `library_pending` on Rebuild
 * (how many photos are still coming in) and `pending` on "Bring in my brand and
 * venue photos". An older Studio sends neither: 0 and false, and the old copy
 * stands.
 * FAILS-ON-REVERT: the old parsers dropped both fields.
 */
const mockInvoke = jest.fn();
jest.mock("../../services/brandSitesService", () => ({
  BrandSitesError: class extends Error {},
  createBrandSiteOperationId: () => "46070000-0000-4000-8000-000000000999",
  invokeBrandSiteControl: (...args: unknown[]) => mockInvoke(...args),
}));
jest.mock("../../services/supabase", () => ({ supabase: { functions: { invoke: jest.fn() }, rpc: jest.fn(), from: jest.fn() } }));
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, user: { id: "u" } }) }));

import { composeBrandSiteFromPlan } from "../planApi";
import { importBrandSiteLibrary } from "../brandLibraryApi";

beforeEach(() => mockInvoke.mockReset());

describe("#4607 Rebuild: photos still coming in", () => {
  it("reads library_pending from the compose answer", async () => {
    mockInvoke.mockResolvedValueOnce({ site_id: "s", pages: ["home"], created: [], library_pending: 32 });
    expect(await composeBrandSiteFromPlan("b")).toEqual({ siteId: "s", pages: ["home"], created: [], libraryPending: 32 });
  });

  it("an older Studio (no field) or a bad value reads as 0", async () => {
    mockInvoke.mockResolvedValueOnce({ site_id: "s", pages: ["home"], created: [] });
    expect((await composeBrandSiteFromPlan("b")).libraryPending).toBe(0);
    for (const bad of ["3", -2, Number.NaN, null]) {
      mockInvoke.mockResolvedValueOnce({ site_id: "s", pages: ["home"], created: [], library_pending: bad });
      expect((await composeBrandSiteFromPlan("b")).libraryPending).toBe(0);
    }
  });
});

describe("#4607 Bring in my brand and venue photos: pending", () => {
  it("reads pending: true, and anything else as false", async () => {
    mockInvoke.mockResolvedValueOnce({ imported: 9, offered: 17, pending: true });
    expect(await importBrandSiteLibrary("b")).toEqual({ imported: 9, offered: 17, pending: true });
    mockInvoke.mockResolvedValueOnce({ imported: 3, offered: 3 });
    expect(await importBrandSiteLibrary("b")).toEqual({ imported: 3, offered: 3, pending: false });
    mockInvoke.mockResolvedValueOnce({ imported: 0, offered: 17, pending: "true", already_running: true });
    expect((await importBrandSiteLibrary("b")).pending).toBe(false);
  });
});
