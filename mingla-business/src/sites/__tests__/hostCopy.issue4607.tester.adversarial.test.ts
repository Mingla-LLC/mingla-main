/*
 * #4607 tester (L3) adversarial — probe 4, the Q1 Host copy (spec comment
 * 7429263691 §4.5, approved in 7430334270 for Host web; the app gets it only
 * on an OTA Seth approves). Checks the shipped source, not the implementor's
 * own helper:
 *   - each §4.5 sentence appears word for word, exactly once, in Host's src;
 *   - neither sits behind a Platform branch, so web and the app bundle can
 *     never show different words for one Studio answer;
 *   - hostile `library_pending` / `pending` values from Core never turn on
 *     the "still coming in" copy.
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

const mockInvoke = jest.fn();
jest.mock("../../services/brandSitesService", () => ({
  BrandSitesError: class extends Error {},
  createBrandSiteOperationId: () => "46070000-0000-4000-8000-0000000ad999",
  invokeBrandSiteControl: (...args: unknown[]) => mockInvoke(...args),
}));
jest.mock("../../services/supabase", () => ({ supabase: { functions: { invoke: jest.fn() }, rpc: jest.fn(), from: jest.fn() } }));
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, user: { id: "u" } }) }));

import { composeBrandSiteFromPlan } from "../planApi";
import { importBrandSiteLibrary } from "../brandLibraryApi";

const REBUILD_PENDING = "Ari rebuilt your pages. Your venue photos are still coming in. Rebuild again in a minute to put them in your rooms and gallery.";
const CHOOSER_PENDING = "Bringing in your brand and venue photos. They'll appear here as they're ready.";

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "__tests__" || name === "node_modules") continue;
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe("#4607 probe 4 — the Host copy is the approved copy, on every surface", () => {
  const src = join(__dirname, "..", "..");
  const files = sourceFiles(src).map((path) => ({ path, text: readFileSync(path, "utf8") }));

  it.each([[REBUILD_PENDING], [CHOOSER_PENDING]])("ships %j word for word, exactly once", (copy) => {
    const hits = files.filter((file) => file.text.includes(copy));
    expect(hits.map((file) => file.path.slice(src.length))).toHaveLength(1);
    expect(hits[0]!.text.split(copy).length - 1).toBe(1);
  });

  it("neither sentence is chosen by platform (web and the app say the same thing)", () => {
    for (const copy of [REBUILD_PENDING, CHOOSER_PENDING]) {
      const file = files.find((row) => row.text.includes(copy))!;
      const at = file.text.indexOf(copy);
      // The statement that picks the copy: from the line's start back to the enclosing branch (200 chars).
      const around = file.text.slice(Math.max(0, at - 200), at + copy.length + 40);
      expect(around).not.toMatch(/Platform\.OS|Platform\.select|\bphone\s*\?/);
    }
  });
});

describe("#4607 probe 4 — hostile values never switch the pending copy on", () => {
  beforeEach(() => mockInvoke.mockReset());

  it.each([[Infinity], [-Infinity], [-0], [0.4], ["32"], [true], [{}], [[3]]])("library_pending %p reads as 0", async (bad) => {
    mockInvoke.mockResolvedValueOnce({ site_id: "s", pages: [], created: [], library_pending: bad });
    expect((await composeBrandSiteFromPlan("b")).libraryPending).toBe(0);
  });

  it("a fractional count is floored, never rounded up into 'pending'", async () => {
    mockInvoke.mockResolvedValueOnce({ site_id: "s", pages: [], created: [], library_pending: 2.9 });
    expect((await composeBrandSiteFromPlan("b")).libraryPending).toBe(2);
  });

  it.each([[1], ["yes"], [{}], [null]])("pending %p reads as false", async (bad) => {
    mockInvoke.mockResolvedValueOnce({ imported: 4, offered: 17, pending: bad });
    expect((await importBrandSiteLibrary("b")).pending).toBe(false);
  });
});
