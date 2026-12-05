/*
 * #4607 tester (L3) adversarial — the library import's claim and checksum
 * de-dupe, attacked from outside the implementor's own tests:
 *   - claim lifecycle: a background run that outlives its claim can never
 *     delete the newer claim that replaced it; the claim TTL covers the whole
 *     function lifetime (route maxDuration); a claim key can never be taken
 *     for (or collide with) a Core gateway nonce;
 *   - checksum de-dupe under concurrency, including a copy that fails while a
 *     second name for the same picture waits on it;
 *   - a background run whose every copy fails is observed, never thrown and
 *     never silent, and gives its claim back.
 * D3 (fixed in the rework): two SEPARATE runs
 * (compose's synchronous hero copy and a photo-import run) can copy the same
 * picture twice, because the in-run map is per run and the READY lookup does
 * not see a copy still in flight.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { completeUpload, createUploadGrant, observations, rows } = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  observations: [] as Array<Record<string, unknown>>,
  createUploadGrant: vi.fn(),
  completeUpload: vi.fn(),
}));
vi.mock("./mediaPipeline", () => ({ completeUpload, createUploadGrant }));
vi.mock("./objectStore", () => ({ writeObject: vi.fn(async () => undefined) }));
vi.mock("./config", () => ({ cmsConfig: () => ({ quarantineBucket: "q" }) }));
vi.mock("./observability", async (original) => ({
  ...(await original<typeof import("./observability")>()),
  emitCmsObservation: vi.fn((row: Record<string, unknown>) => { observations.push(row); }),
}));
vi.mock("./designPass", () => ({ isClaimDuplicate: (error: { code?: unknown }) => error?.code === "23505" }));

import type { PayloadRequest } from "payload";
import { importBrandLibrary, LIBRARY_IMPORT_BUDGET_MS, startLibraryImportInBackground, type BrandLibraryDeps, type LibrarySource } from "./brandLibrary";
import { claimSiteWork, composeClaimKey, COMPOSE_CLAIM_TTL_MS, libraryImportClaimKey, LIBRARY_IMPORT_CLAIM_TTL_MS, releaseSiteWork } from "./siteClaims";
import { LIBRARY_IMPORT_SYNC_BUDGET_MS } from "../endpoints/composeEndpoint";

// The fake clock only stays honest when nothing waits on real time: WebCrypto's
// digest resolves on the thread pool, so under CI load it let 100 ms fake steps
// pass mid-copy and timing assertions drifted. A synchronous hash removes that.
vi.mock("./crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./crypto")>();
  const { createHash } = await import("node:crypto");
  return {
    ...actual,
    sha256: async (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex"),
  };
});

const TENANT = "46070000-0000-4000-8000-0000000ad004";
const SITE = "46070000-0000-4000-8000-0000000ad001";
type Doc = Record<string, unknown>;

const cover: LibrarySource = { kind: "brand_cover", label: "Cover - Lantern Room", path: "brand_covers/b/cover.jpg" };
const venue = (n: number): LibrarySource => ({ kind: "venue_photo", label: `Venue - Lantern Room ${n}`, path: `brand_covers/b/gallery/${n}.jpg` });

function store() {
  const nonces: Doc[] = [];
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
      if (collection === "gateway-nonces") return { docs: nonces.filter((row) => row.nonce === (where?.nonce as Doc).equals) };
      const checksum = ((where?.and as Doc[] | undefined)?.find((row) => "checksum" in row)?.checksum as Doc | undefined)?.equals;
      return { docs: rows.filter((row) => row.checksum === checksum && row.state === "READY") };
    }),
    findByID: vi.fn(async () => ({ quarantine_key: "quarantine/x" })),
    create: vi.fn(async ({ collection, data }: { collection: string; data: Doc }) => {
      if (collection === "gateway-nonces") {
        if (nonces.some((row) => row.nonce === data.nonce)) throw Object.assign(new Error("duplicate"), { code: "23505" });
        nonces.push({ ...data });
      }
      return { ...data, id: "x" };
    }),
    delete: vi.fn(async ({ where }: { where: Doc }) => {
      const expires = where.expires_at as Doc;
      for (let i = nonces.length - 1; i >= 0; i -= 1) {
        const row = nonces[i]!;
        if (row.nonce !== (where.nonce as Doc).equals) continue;
        if ("equals" in expires && row.expires_at !== expires.equals) continue;
        if ("less_than" in expires && !(Date.parse(String(row.expires_at)) < Date.parse(String(expires.less_than)))) continue;
        nonces.splice(i, 1);
      }
      return { docs: [] };
    }),
  };
  const req = { payload, context: { minglaSignedCore: true }, user: { id: "u", tenantId: TENANT, siteId: SITE } } as unknown as PayloadRequest;
  return { req, nonces };
}

/** Same bytes for the same path (so two runs over one source share a checksum). */
function reader(ms: number, fail: (path: string) => boolean = () => false): BrandLibraryDeps {
  return {
    fetchCover: async (path: string) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (fail(path)) throw new Error(`storage read failed for ${path}`);
      return { bytes: new Uint8Array([0xff, 0xd8, 0xff, ...[...path].map((c) => c.charCodeAt(0))]), contentType: "image/jpeg" };
    },
    fetchStill: async () => null,
  };
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.finally(() => { done = true; });
  for (let i = 0; i < 6000 && !done; i += 1) await vi.advanceTimersByTimeAsync(100);
  return promise;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  rows.length = 0;
  observations.length = 0;
  let minted = 0;
  // A grant makes a non-READY row; completing it (1 s later) makes it READY with its checksum — like the real pipeline.
  createUploadGrant.mockReset();
  createUploadGrant.mockImplementation(async () => { minted += 1; rows.push({ id: `m-${minted}`, state: "PENDING" }); return { media_id: `m-${minted}` }; });
  completeUpload.mockReset();
  completeUpload.mockImplementation(async (_req: unknown, id: string, checksum: string) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const row = rows.find((item) => item.id === id)!;
    Object.assign(row, { state: "READY", checksum });
    return { id, state: "READY" };
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("probe 1 — claim lifecycle", () => {
  it("a background run that outlived its claim gives back only its own row: the newer claim that replaced it survives", async () => {
    const s = store();
    const tasks: Array<() => Promise<void>> = [];
    const schedule = (task: () => Promise<void>) => { tasks.push(task); };
    // Run 1 hangs far past the claim's TTL (only possible off Vercel, where nothing kills the function at maxDuration).
    expect(await startLibraryImportInBackground(s.req, TENANT, SITE, [venue(1)], { library: reader(LIBRARY_IMPORT_CLAIM_TTL_MS + 60_000), schedule })).toEqual({ scheduled: true });
    const first = settle(tasks[0]!());
    await vi.advanceTimersByTimeAsync(LIBRARY_IMPORT_CLAIM_TTL_MS + 1000);
    // The expired claim is cleared and re-taken by run 2.
    expect(await startLibraryImportInBackground(s.req, TENANT, SITE, [venue(2)], { library: reader(10), schedule })).toEqual({ scheduled: true });
    const newer = s.nonces.map((row) => row.expires_at);
    expect(newer).toHaveLength(1);
    await first;
    // Run 1's release matched its own expiry only: run 2's claim is still there.
    expect(s.nonces.map((row) => row.expires_at)).toEqual(newer);
    await settle(tasks[1]!());
    expect(s.nonces.filter((row) => !String(row.nonce).startsWith("library-settled"))).toEqual([]);
  });

  it("on Vercel a claim cannot expire while its function lives: the import TTL covers the route's maxDuration, and both budgets fit inside it", () => {
    const route = readFileSync(join(__dirname, "../app/(payload)/api/[...slug]/route.ts"), "utf8");
    const maxDurationS = Number(/export const maxDuration = (\d+)/.exec(route)?.[1]);
    expect(Number.isFinite(maxDurationS)).toBe(true);
    // The claim is taken AFTER the request started, so expiry >= request start + TTL >= the platform's kill time.
    expect(LIBRARY_IMPORT_CLAIM_TTL_MS).toBeGreaterThanOrEqual(maxDurationS * 1000);
    expect(LIBRARY_IMPORT_SYNC_BUDGET_MS + LIBRARY_IMPORT_BUDGET_MS).toBeLessThan(maxDurationS * 1000);
    expect(COMPOSE_CLAIM_TTL_MS).toBeLessThanOrEqual(LIBRARY_IMPORT_CLAIM_TTL_MS);
  });

  it("a claim key can never be a Core gateway nonce, and fits the nonce column", () => {
    const gateway = readFileSync(join(__dirname, "gateway.ts"), "utf8");
    const shape = /if \(!\/(\^\[0-9a-f-\]\{36\}\$)\/i\.test\(envelope\.nonce\)\)/.exec(gateway)?.[1];
    expect(shape, "gateway.ts still checks the envelope nonce shape before writing it").toBeDefined();
    const nonceShape = new RegExp(shape!, "i");
    for (const key of [composeClaimKey(TENANT), libraryImportClaimKey(TENANT)]) {
      expect(nonceShape.test(key)).toBe(false);
      expect(key.length).toBeLessThanOrEqual(64);
    }
    // And no UUID-shaped Core nonce can ever start with a claim prefix.
    expect(nonceShape.test("compose:")).toBe(false);
  });

  it("a Core gateway nonce row for the same site neither blocks a claim nor is deleted by a release", async () => {
    const s = store();
    s.nonces.push({ nonce: SITE, direction: "core_to_cms", site_id: SITE, operation_id: "op", expires_at: new Date(Date.now() + 300_000).toISOString() });
    const claim = await claimSiteWork(s.req, composeClaimKey(TENANT), COMPOSE_CLAIM_TTL_MS, "compose_from_plan", SITE);
    expect(claim).not.toBeNull();
    await releaseSiteWork(s.req, claim!);
    expect(s.nonces.map((row) => row.nonce)).toEqual([SITE]);
  });

  it("compose and the photo import hold different keys: a compose claim never blocks the import, and vice versa", async () => {
    const s = store();
    const compose = await claimSiteWork(s.req, composeClaimKey(TENANT), COMPOSE_CLAIM_TTL_MS, "compose_from_plan", SITE);
    const library = await claimSiteWork(s.req, libraryImportClaimKey(TENANT), LIBRARY_IMPORT_CLAIM_TTL_MS, "library_import", SITE);
    expect(compose).not.toBeNull();
    expect(library).not.toBeNull();
    expect(await claimSiteWork(s.req, libraryImportClaimKey(TENANT), LIBRARY_IMPORT_CLAIM_TTL_MS, "library_import", SITE)).toBeNull();
  });
});

describe("probe 2 — checksum de-dupe under concurrency", () => {
  it("a copy that FAILS while a second name for the same picture waits on it: both skipped and observed, no unhandled rejection, a re-run copies it once", async () => {
    const s = store();
    let failNext = true;
    completeUpload.mockImplementation(async (_req: unknown, id: string, checksum: string) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (failNext) { failNext = false; throw Object.assign(new Error("deadlock detected"), { code: "40P01" }); }
      Object.assign(rows.find((item) => item.id === id)!, { state: "READY", checksum });
      return { id, state: "READY" };
    });
    const twin: LibrarySource = { ...venue(1), label: "Venue - Lantern Room 1 (again)" };
    const result = await settle(importBrandLibrary(s.req, TENANT, [venue(1), twin], reader(100), { concurrency: 3 }));
    expect(result.items).toEqual([]);
    expect(createUploadGrant).toHaveBeenCalledTimes(1);
    expect(observations.filter((row) => row.state_transition === "library_import->failed")).toHaveLength(2);
    const again = await settle(importBrandLibrary(s.req, TENANT, [venue(1), twin], reader(100), { concurrency: 3 }));
    expect(again.items).toHaveLength(1);
    expect(createUploadGrant).toHaveBeenCalledTimes(2);
  });

  it("two background starts racing for one site: exactly one is scheduled, so the 3-wide pools never overlap", async () => {
    const s = store();
    const tasks: Array<() => Promise<void>> = [];
    const schedule = (task: () => Promise<void>) => { tasks.push(task); };
    const results = await Promise.all([
      startLibraryImportInBackground(s.req, TENANT, SITE, [venue(1), venue(2)], { library: reader(100), schedule }),
      startLibraryImportInBackground(s.req, TENANT, SITE, [venue(1), venue(2)], { library: reader(100), schedule }),
    ]);
    expect(results.filter((row) => row.scheduled)).toHaveLength(1);
    expect(tasks).toHaveLength(1);
    await settle(tasks[0]!());
    expect(rows.filter((row) => row.state === "READY")).toHaveLength(2);
  });

  // D3 (fixed: copies in flight are shared per tenant and checksum across runs). Was: compose copies the hero under the compose claim only; a photo-import run
  // (library-import claim) over the same list copies the cover at the same time. Neither sees the other's
  // in-flight copy, so the cover lands twice. Flip to it() once compose's hero copy is covered.
  it("compose's hero copy and a photo-import run at the same time copy the cover once", async () => {
    const a = store();
    const heroCopy = importBrandLibrary(a.req, TENANT, [cover], reader(500), { concurrency: 1 });
    const photoImport = importBrandLibrary(a.req, TENANT, [cover, venue(1)], reader(500), { concurrency: 3 });
    await settle(Promise.all([heroCopy, photoImport]));
    const coverRows = rows.filter((row) => row.state === "READY").length - 1; // minus venue 1
    expect(coverRows).toBe(1);
  });
});

describe("probe 3 — background failures are observed, never thrown, never silent", () => {
  it("every copy failing in the background: the task resolves, the claim goes back, and each failure is observed", async () => {
    const s = store();
    const tasks: Array<() => Promise<void>> = [];
    const sources = [venue(1), venue(2), venue(3), venue(4)];
    await startLibraryImportInBackground(s.req, TENANT, SITE, sources, { library: reader(100, () => true), schedule: (task) => { tasks.push(task); } });
    await expect(settle(tasks[0]!())).resolves.toBeUndefined();
    expect(s.nonces).toEqual([]);
    expect(observations.filter((row) => row.state_transition === "library_import->failed")).toHaveLength(sources.length);
    expect(observations.some((row) => row.state_transition === "library_import->background_done")).toBe(true);
    // Value-free: no observation carries the storage path from the thrown message.
    expect(JSON.stringify(observations)).not.toContain("brand_covers/b/gallery");
  });

  it("a release that fails after the run is logged (not thrown) and the claim then expires on its own", async () => {
    const s = store();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
    const tasks: Array<() => Promise<void>> = [];
    await startLibraryImportInBackground(s.req, TENANT, SITE, [venue(1)], { library: reader(100), schedule: (task) => { tasks.push(task); } });
    s.req.payload.delete = vi.fn(async () => { throw Object.assign(new Error(`connection to ${TENANT} lost`), { code: "08006" }); }) as never;
    await expect(settle(tasks[0]!())).resolves.toBeUndefined();
    const line = errors.find((row) => row.startsWith("[site-claim] could not release the claim"));
    expect(line).toBeDefined();
    expect(line).not.toContain(TENANT);
    vi.restoreAllMocks();
  });
});
