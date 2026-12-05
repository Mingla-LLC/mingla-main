/*
 * #4607 tester retest (L3) adversarial — the D1-D4 rework (head cc228edc1f).
 *   D1 — `library_pending` now counts deferred sources whose label-named READY
 *        Media row is missing. A source whose bytes match a picture already in
 *        (the cover reused as a venue photo, one flyer reused for a recurring
 *        night) is de-duplicated by checksum and never gets a row under its own
 *        name, so it is counted "still coming in" on every Rebuild. A source
 *        that can never come in (a 404, an unsupported type) is too.
 *   D2 — the hard 8 s deadline: nothing started after it, nothing repeated.
 *   D3 — in-flight sharing is per process: a second server instance (a fresh
 *        module) still copies the cover twice, and the next run does not
 *        clean the duplicate up.
 * Defects are pinned with it.fails (they pass while the defect exists): flip
 * each to it() when it is fixed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { completeUpload, createUploadGrant, rows } = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  createUploadGrant: vi.fn(),
  completeUpload: vi.fn(),
}));
vi.mock("./mediaPipeline", () => ({ completeUpload, createUploadGrant }));
vi.mock("./objectStore", () => ({ writeObject: vi.fn(async () => undefined) }));
vi.mock("./config", () => ({ cmsConfig: () => ({ quarantineBucket: "q" }) }));
vi.mock("./observability", async (original) => ({ ...(await original<typeof import("./observability")>()), emitCmsObservation: vi.fn() }));
vi.mock("./designPass", () => ({ isClaimDuplicate: (error: { code?: unknown }) => error?.code === "23505" }));

import type { PayloadRequest } from "payload";
import * as library from "./brandLibrary";
import type { BrandLibraryDeps, LibrarySource } from "./brandLibrary";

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

const TENANT = "46070000-0000-4000-8000-0000000ae004";
const SITE = "46070000-0000-4000-8000-0000000ae001";
type Doc = Record<string, unknown>;

const cover: LibrarySource = { kind: "brand_cover", label: "Cover - Lantern Room", path: "brand_covers/b/cover.jpg" };
const venue = (n: number): LibrarySource => ({ kind: "venue_photo", label: `Venue - Lantern Room ${n}`, path: `brand_covers/b/gallery/${n}.jpg` });
const flyer = (n: number): LibrarySource => ({ kind: "event_flyer", label: `Flyer - Friday ${n}`, path: `event_covers/b/friday${n}.jpg` });

/** Media rows carry the grant's file name; READY lookups by checksum and by name, as in Studio. */
function store() {
  const nonces: Doc[] = [];
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
      if (collection === "gateway-nonces") return { docs: nonces.filter((row) => row.nonce === (where?.nonce as Doc).equals) };
      const and = (where?.and as Doc[] | undefined) ?? [];
      const names = (and.find((row) => "original_filename_safe" in row)?.original_filename_safe as Doc | undefined)?.in as string[] | undefined;
      if (names) return { docs: rows.filter((row) => row.state === "READY" && names.includes(String(row.original_filename_safe))) };
      const checksum = (and.find((row) => "checksum" in row)?.checksum as Doc | undefined)?.equals;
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
      const at = (where.expires_at as Doc).equals;
      for (let i = nonces.length - 1; i >= 0; i -= 1) if (nonces[i]!.nonce === (where.nonce as Doc).equals && nonces[i]!.expires_at === at) nonces.splice(i, 1);
      return { docs: [] };
    }),
  };
  const req = { payload, context: { minglaSignedCore: true }, user: { id: "u", tenantId: TENANT, siteId: SITE } } as unknown as PayloadRequest;
  return { req, nonces };
}

/** `bytesOf` picks each path's bytes, so two sources can carry the same picture. */
function reader(ms: number, bytesOf: (path: string) => string = (path) => path, missing: (path: string) => boolean = () => false): BrandLibraryDeps {
  return {
    fetchCover: async (path: string) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (missing(path)) return null;
      return { bytes: new Uint8Array([0xff, 0xd8, 0xff, ...[...bytesOf(path)].map((c) => c.charCodeAt(0))]), contentType: "image/jpeg" };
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
  let minted = 0;
  createUploadGrant.mockReset();
  createUploadGrant.mockImplementation(async (_req: unknown, input: { filename: string }) => {
    minted += 1;
    rows.push({ id: `m-${minted}`, state: "PENDING", original_filename_safe: input.filename });
    return { media_id: `m-${minted}` };
  });
  completeUpload.mockReset();
  completeUpload.mockImplementation(async (_req: unknown, id: string, checksum: string) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    Object.assign(rows.find((item) => item.id === id)!, { state: "READY", checksum });
    return { id, state: "READY" };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("retest D1 — what is still missing after every copy has run", () => {
  it("distinct pictures: once the library has run, nothing is counted missing", async () => {
    const s = store();
    const later = [venue(1), venue(2), flyer(1)];
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(3);
    await settle(library.importBrandLibrary(s.req, TENANT, [cover, ...later], reader(100)));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
  });

  // RESIDUAL P2: the cover is also venue photo 1 (a common upload). Venue photo 1 is de-duplicated to the
  // "Cover - …" row by checksum, so "Venue - Lantern Room 1.jpg" never exists and every Rebuild reports 1.
  it("the cover reused as a venue photo: nothing is missing once the library has run", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    const same = (path: string) => (path === venue(1).path ? cover.path! : path);
    await settle(library.importBrandLibrary(s.req, TENANT, [cover, ...later], reader(100, same)));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
  });

  // RESIDUAL P2: one flyer reused for a recurring night.
  it("one flyer reused for two nights: nothing is missing once the library has run", async () => {
    const s = store();
    const later = [flyer(2), flyer(3)];
    const same = (path: string) => (path === flyer(3).path ? flyer(2).path! : path);
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, same)));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
  });

  // RESIDUAL P2: a source that can never come in (a 404, a HEIC, an oversized file) is "still coming in" forever.
  it("a source that can never be read is not reported as still coming in", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, undefined, (path) => path === venue(2).path)));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
  });

  it("round 2: an unreadable source is settled for an hour, then counts as still coming in again", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, undefined, (path) => path === venue(2).path)));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(1);
    // A later run retries it: the source is read again.
    const reads: string[] = [];
    const watch: BrandLibraryDeps = { ...reader(10, undefined, () => true), fetchCover: async (path) => { reads.push(path); return null; } };
    await settle(library.importBrandLibrary(s.req, TENANT, later, watch));
    expect(reads).toContain(venue(2).path);
  });

  it("round 2: a transient failure (a thrown read) is NOT settled, so it stays pending", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const flaky: BrandLibraryDeps = { ...reader(100), fetchCover: async (path) => { if (path === venue(2).path) throw new Error("socket hang up"); return reader(100).fetchCover(path); } };
    await settle(library.importBrandLibrary(s.req, TENANT, later, flaky));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(1);
  });

  it("a label with characters the file name strips is still matched", async () => {
    const s = store();
    const odd: LibrarySource = { kind: "venue_photo", label: "Venue - Café <Lagos> 3", path: "brand_covers/b/gallery/odd.jpg" };
    await settle(library.importBrandLibrary(s.req, TENANT, [odd], reader(100)));
    expect(await library.countMissingLibrarySources(s.req, TENANT, [odd])).toBe(0);
  });
});

describe("retest D2 — the hard deadline", () => {
  it("answers at the deadline, starts nothing after it, and the in-flight copies end inside `finished`", async () => {
    const s = store();
    const sources = Array.from({ length: 12 }, (_, i) => venue(i + 1));
    const started: string[] = [];
    const deps: BrandLibraryDeps = { ...reader(5700), fetchCover: async (path) => { started.push(path); return reader(5700).fetchCover(path); } };
    const t0 = Date.now();
    const slice = await settle(library.importBrandLibrary(s.req, TENANT, sources, deps, { concurrency: 3, budgetMs: 8000, hardDeadline: true }));
    expect(Date.now() - t0).toBeLessThanOrEqual(8100);
    expect(slice.in_flight + slice.items.length + slice.not_started).toBe(sources.length);
    const startedAtAnswer = started.length;
    await settle(slice.finished);
    expect(started.length).toBe(startedAtAnswer);
    expect(rows.filter((row) => row.state === "READY")).toHaveLength(startedAtAnswer);
  });

  it("a hand-over whose scheduler fails gives the claim back only after the copies still running have ended", async () => {
    const s = store();
    const slice = await settle(library.importBrandLibrary(s.req, TENANT, [venue(1), venue(2), venue(3), venue(4)], reader(5700), { concurrency: 3, budgetMs: 8000, hardDeadline: true }));
    expect(slice.in_flight).toBeGreaterThan(0);
    const claim = { nonce: `library-import:${TENANT}`, expiresAt: new Date(Date.now() + 240_000).toISOString() };
    s.nonces.push({ nonce: claim.nonce, expires_at: claim.expiresAt });
    const result = await library.startLibraryImportInBackground(s.req, TENANT, SITE, [], {
      library: reader(10), schedule: () => { throw new Error("after() outside a request scope"); }, heldClaim: claim, waitFor: slice.finished,
    });
    expect(result).toEqual({ scheduled: false });
    // P3 (fixed): the claim is held while copies still run, and goes back once they end.
    expect(s.nonces.map((row) => row.nonce)).toEqual([claim.nonce]);
    await settle(slice.finished);
    await vi.advanceTimersByTimeAsync(10);
    expect(s.nonces.filter((row) => row.nonce === claim.nonce)).toEqual([]);
  });
});

describe("retest D3 — in-flight sharing is per process", () => {
  it("two runs in one process copy the cover once", async () => {
    const s = store();
    await settle(Promise.all([
      library.importBrandLibrary(s.req, TENANT, [cover], reader(500), { concurrency: 1 }),
      library.importBrandLibrary(s.req, TENANT, [cover, venue(1)], reader(500)),
    ]));
    expect(rows.filter((row) => String(row.original_filename_safe).startsWith("Cover"))).toHaveLength(1);
  });

  it("a second server instance (a fresh module) copies the cover again, and the next run leaves the duplicate in place", async () => {
    const s = store();
    vi.resetModules();
    const other = await import("./brandLibrary");
    expect(other).not.toBe(library);
    await settle(Promise.all([
      library.importBrandLibrary(s.req, TENANT, [cover], reader(500), { concurrency: 1 }),
      other.importBrandLibrary(s.req, TENANT, [cover, venue(1)], reader(500)),
    ]));
    expect(rows.filter((row) => String(row.original_filename_safe).startsWith("Cover"))).toHaveLength(2);
    // A later run finds a READY row by checksum and copies nothing — but it does not remove the extra row.
    createUploadGrant.mockClear();
    await settle(library.importBrandLibrary(s.req, TENANT, [cover, venue(1)], reader(100)));
    expect(createUploadGrant).not.toHaveBeenCalled();
    expect(rows.filter((row) => String(row.original_filename_safe).startsWith("Cover"))).toHaveLength(2);
  });
});

describe("retest D4 — a failed copy logs its class only", () => {
  it("a thrown pipeline error with a path, a tenant id and a URL logs only the class and the Postgres code", async () => {
    const s = store();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
    createUploadGrant.mockImplementation(async () => {
      throw Object.assign(new TypeError(`grant for ${TENANT} at https://x.example/brand_covers/b/gallery/1.jpg failed`), { code: "40P01" });
    });
    await settle(library.importBrandLibrary(s.req, TENANT, [venue(1)], reader(10)));
    const line = errors.find((row) => row.startsWith("[library-import] copy failed"))!;
    expect(JSON.parse(line.slice("[library-import] copy failed ".length))).toEqual({ error_class: "TypeError", pg_code: "40P01" });
    expect(line).not.toMatch(/https?:|brand_covers|46070000|Lantern/);
  });
});
