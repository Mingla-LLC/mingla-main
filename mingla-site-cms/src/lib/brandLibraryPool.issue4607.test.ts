/*
 * #4607 (spec comment 7429263691 §5 SC-5, SC-6; §7 test 3) — the library
 * import as a bounded pool:
 *   - never more than 3 copies in flight, none started after the time budget
 *     (those in flight finish), and the answer in Core's order;
 *   - the same picture under two names is copied once (by checksum), also when
 *     both are in flight together, and a re-run makes no new Media row;
 *   - two background imports for one site never run together: the second is
 *     not scheduled while the first holds `library-import:<tenant>`, and the
 *     claim is given back when the background run ends (or fails).
 * FAILS-ON-REVERT: the old sequential loop has a peak of 1 in flight, no
 * budget, and returns an array (no `not_started`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { completeUpload, createUploadGrant } = vi.hoisted(() => {
  let n = 0;
  return {
    createUploadGrant: vi.fn(async (_req: PayloadRequest) => { n += 1; return { media_id: `new-${n}` }; }),
    completeUpload: vi.fn(async (_req: unknown, id: string) => ({ id, state: "READY" })),
  };
});
vi.mock("./mediaPipeline", () => ({ completeUpload, createUploadGrant }));
vi.mock("./objectStore", () => ({ writeObject: vi.fn(async () => undefined) }));
vi.mock("./config", () => ({ cmsConfig: () => ({ quarantineBucket: "q" }) }));
vi.mock("./observability", () => ({ emitCmsObservation: vi.fn() }));
vi.mock("./designPass", () => ({
  isClaimDuplicate: (error: { code?: unknown }) => error?.code === "23505",
}));

import type { PayloadRequest } from "payload";
import { importBrandLibrary, splitLibrarySources, startLibraryImportInBackground, type BrandLibraryDeps, type LibrarySource } from "./brandLibrary";
import { libraryImportClaimKey } from "./siteClaims";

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

const TENANT = "46070000-0000-4000-8000-00000000e004";
const SITE = "46070000-0000-4000-8000-00000000e001";
type Doc = Record<string, unknown>;

const venue = (n: number): LibrarySource => ({ kind: "venue_photo", label: `Venue - Lantern Room ${n}`, path: `brand_covers/b/gallery/${n}.jpg` });

/** Media and the claim ledger, faked; READY media is looked up by checksum. */
function store() {
  const media: Doc[] = [];
  const nonces: Doc[] = [];
  const contexts: Doc[] = [];
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
      if (collection === "gateway-nonces") return { docs: nonces.filter((row) => row.nonce === (where?.nonce as Doc).equals) };
      const checksum = ((where?.and as Doc[] | undefined)?.find((row) => "checksum" in row)?.checksum as Doc | undefined)?.equals;
      return { docs: media.filter((row) => row.checksum === checksum && row.state === "READY") };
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
  return { req, media, nonces, contexts, payload };
}

/** A reader that takes `ms` per picture and records how many reads are in flight. */
function reader(ms: number, bytesFor: (path: string) => number[] = (path) => [...path].map((c) => c.charCodeAt(0))) {
  const state = { inFlight: 0, peak: 0, started: [] as string[] };
  const deps: BrandLibraryDeps = {
    fetchCover: async (path: string) => {
      state.started.push(path);
      state.inFlight += 1;
      state.peak = Math.max(state.peak, state.inFlight);
      await new Promise((resolve) => setTimeout(resolve, ms));
      state.inFlight -= 1;
      return { bytes: new Uint8Array([0xff, 0xd8, 0xff, ...bytesFor(path)]), contentType: "image/jpeg" };
    },
    fetchStill: async () => null,
  };
  return { deps, state };
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.finally(() => { done = true; });
  for (let i = 0; i < 4000 && !done; i += 1) await vi.advanceTimersByTimeAsync(100);
  return promise;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  createUploadGrant.mockClear();
  let minted = 0;
  createUploadGrant.mockImplementation(async () => { minted += 1; return { media_id: `new-${minted}` }; });
  completeUpload.mockClear();
  completeUpload.mockImplementation(async (_req: unknown, id: string) => ({ id, state: "READY" }));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("#4607 SC-6 — a bounded pool with a time budget", () => {
  it("never has more than 3 copies in flight, and answers in Core's order", async () => {
    const { req } = store();
    const { deps, state } = reader(3000);
    const sources = Array.from({ length: 10 }, (_, i) => venue(i + 1));
    const result = await settle(importBrandLibrary(req, TENANT, sources, deps, { concurrency: 3, budgetMs: 150_000 }));
    expect(state.peak).toBe(3);
    expect(result.not_started).toBe(0);
    expect(result.items).toHaveLength(10);
    // Media ids were minted in start order; the answer follows the sources' order regardless of finish order.
    expect(result.items.map((item) => item.kind)).toEqual(sources.map((source) => source.kind));
  });

  it("starts nothing once the budget has passed; those in flight finish", async () => {
    const { req } = store();
    const { deps, state } = reader(3000);
    const sources = Array.from({ length: 17 }, (_, i) => venue(i + 1));
    // 3 at t=0, 3 at t=3 s, 3 at t=6 s; at t=9 s the 8 s budget has passed.
    const result = await settle(importBrandLibrary(req, TENANT, sources, deps, { concurrency: 3, budgetMs: 8000 }));
    expect(state.started).toHaveLength(9);
    expect(result.items).toHaveLength(9);
    expect(result.not_started).toBe(8);
    // The ones left are the tail of the list (sources start in order).
    expect(state.started).toEqual(sources.slice(0, 9).map((source) => source.path));
  });

  it("each copy runs on its own request context (the pipeline's per-copy flags never leak between copies)", async () => {
    const { req } = store();
    const seen = new Set<unknown>();
    createUploadGrant.mockImplementation(async (scoped: PayloadRequest) => { seen.add(scoped.context); return { media_id: `m-${seen.size}` }; });
    const { deps } = reader(1000);
    await settle(importBrandLibrary(req, TENANT, [venue(1), venue(2), venue(3)], deps, { concurrency: 3 }));
    expect(seen.size).toBe(3);
    expect(seen.has(req.context)).toBe(false);
  });
});

describe("#4607 — de-duplicated by checksum", () => {
  it("the same picture under two names, in flight together, is copied once", async () => {
    const { req } = store();
    const { deps } = reader(3000, () => [7, 7, 7]);
    const result = await settle(importBrandLibrary(req, TENANT, [venue(1), venue(2), venue(3)], deps, { concurrency: 3 }));
    expect(createUploadGrant).toHaveBeenCalledTimes(1);
    expect(result.items).toHaveLength(1);
  });

  it("SC-5: a re-run after the import finished creates 0 new Media rows", async () => {
    const s = store();
    const { deps } = reader(100);
    const sources = Array.from({ length: 5 }, (_, i) => venue(i + 1));
    const first = await settle(importBrandLibrary(s.req, TENANT, sources, deps));
    expect(createUploadGrant).toHaveBeenCalledTimes(5);
    // What the first run made is READY under its checksum now.
    const { sha256 } = await import("./crypto");
    for (const source of sources) s.media.push({ id: `ready-${source.path}`, state: "READY", checksum: await sha256(new Uint8Array([0xff, 0xd8, 0xff, ...[...source.path!].map((c) => c.charCodeAt(0))])) });
    createUploadGrant.mockClear();
    const second = await settle(importBrandLibrary(s.req, TENANT, sources, deps));
    expect(createUploadGrant).not.toHaveBeenCalled();
    expect(second.items).toHaveLength(first.items.length);
  });
});

describe("#4607 SC-5 — one background import per site", () => {
  it("a second schedule is refused while the first holds the claim; the claim goes back when the run ends", async () => {
    const s = store();
    const { deps } = reader(100);
    const tasks: Array<() => Promise<void>> = [];
    const schedule = (task: () => Promise<void>) => { tasks.push(task); };
    const first = await startLibraryImportInBackground(s.req, TENANT, SITE, [venue(1), venue(2)], { library: deps, schedule });
    const second = await startLibraryImportInBackground(s.req, TENANT, SITE, [venue(3)], { library: deps, schedule });
    expect(first).toEqual({ scheduled: true });
    expect(second).toEqual({ scheduled: false });
    expect(tasks).toHaveLength(1);
    expect(s.nonces.map((row) => row.nonce)).toEqual([libraryImportClaimKey(TENANT)]);
    await settle(tasks[0]!());
    expect(s.nonces.filter((row) => !String(row.nonce).startsWith("library-settled"))).toEqual([]);
    expect(createUploadGrant).toHaveBeenCalledTimes(2);
    // Free again: the next schedule is accepted.
    expect(await startLibraryImportInBackground(s.req, TENANT, SITE, [venue(3)], { library: deps, schedule })).toEqual({ scheduled: true });
  });

  it("the background run stops starting copies at its budget", async () => {
    const s = store();
    const { deps, state } = reader(3000);
    const tasks: Array<() => Promise<void>> = [];
    await startLibraryImportInBackground(s.req, TENANT, SITE, Array.from({ length: 12 }, (_, i) => venue(i + 1)), { library: deps, schedule: (task) => { tasks.push(task); }, budgetMs: 5000 });
    await settle(tasks[0]!());
    // 3 at t=0, 3 at t=3 s; at t=6 s the 5 s budget has passed.
    expect(state.started).toHaveLength(6);
    expect(s.nonces).toEqual([]);
  });

  it("the background run works on a fresh request: no transaction of the answered request, same authority, the tenant named", async () => {
    const s = store();
    const answered = { ...s.req, transactionID: "tx-of-the-answered-request" } as unknown as PayloadRequest;
    const used: PayloadRequest[] = [];
    createUploadGrant.mockImplementation(async (scoped: PayloadRequest) => { used.push(scoped); return { media_id: "m" }; });
    const tasks: Array<() => Promise<void>> = [];
    await startLibraryImportInBackground(answered, TENANT, SITE, [venue(1)], { library: reader(10).deps, schedule: (task) => { tasks.push(task); } });
    await settle(tasks[0]!());
    expect(used).toHaveLength(1);
    expect(used[0]!.transactionID).toBeUndefined();
    expect(used[0]!.user).toBe(s.req.user);
    expect(used[0]!.context).toMatchObject({ minglaSignedCore: true, minglaInternalTenantId: TENANT });
  });

  it("a scheduler that throws gives the claim back and never throws to the caller", async () => {
    const s = store();
    const result = await startLibraryImportInBackground(s.req, TENANT, SITE, [venue(1)], { library: reader(10).deps, schedule: () => { throw new Error("after() outside a request scope"); } });
    expect(result).toEqual({ scheduled: false });
    expect(s.nonces).toEqual([]);
  });

  it("nothing to import: no claim, nothing scheduled", async () => {
    const s = store();
    const tasks: unknown[] = [];
    expect(await startLibraryImportInBackground(s.req, TENANT, SITE, [], { library: reader(10).deps, schedule: (task) => { tasks.push(task); } })).toEqual({ scheduled: false });
    expect(tasks).toEqual([]);
    expect(s.nonces).toEqual([]);
  });
});

describe("#4607 — what compose copies before answering", () => {
  const cover: LibrarySource = { kind: "brand_cover", label: "Cover", path: "brand_covers/b/cover.jpg" };
  const logo: LibrarySource = { kind: "brand_logo", label: "Logo", path: "brand_avatars/b/logo.png" };
  const flyer: LibrarySource = { kind: "event_flyer", label: "Flyer", path: "event_covers/b/f.jpg" };
  it("only the hero's source: the cover, else the first flyer, else none; the rest in Core's order", () => {
    expect(splitLibrarySources([logo, cover, venue(1), flyer])).toEqual({ now: [cover], later: [logo, venue(1), flyer] });
    expect(splitLibrarySources([logo, venue(1), flyer, { ...flyer, label: "Flyer 2" }])).toEqual({ now: [flyer], later: [logo, venue(1), { ...flyer, label: "Flyer 2" }] });
    expect(splitLibrarySources([logo, venue(1)])).toEqual({ now: [], later: [logo, venue(1)] });
  });
});
