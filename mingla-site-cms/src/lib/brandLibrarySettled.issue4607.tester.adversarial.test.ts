/*
 * #4607 tester final retest (L3) adversarial — round 2 (head 15726b32ff): the
 * `library-settled:<tenant>:<hash>` ledger rows in `gateway-nonces`.
 *   - a changed label set (a new venue photo) counts again, and settles again;
 *   - the key fits the nonce column and can't collide with a gateway nonce,
 *     the site claims or the design-pass claim;
 *   - an EXPIRED settled row is never renewed: the next run's insert hits the
 *     UNIQUE nonce (23505, swallowed), so after 1 hour (unreadable) or 30 days
 *     (de-duplicated) the brand is "still coming in" on every Rebuild again;
 *   - a 30-day row hides a photo that has become genuinely missing.
 * Defects are pinned with it.fails: flip each to it() when it is fixed.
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

const TENANT = "46070000-0000-4000-8000-0000000af004";
const SITE = "46070000-0000-4000-8000-0000000af001";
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

const DAY = 24 * 60 * 60_000;
const twin = (a: LibrarySource, b: LibrarySource) => (path: string) => (path === b.path ? a.path! : path);

describe("final retest — the settled ledger", () => {
  it("a new venue photo changes the label set: it counts as coming in, and the set settles again once it is in", async () => {
    const s = store();
    const before = [venue(1), venue(2)];
    await settle(library.importBrandLibrary(s.req, TENANT, [cover], reader(100, twin(cover, venue(1))))); // the cover lands first, so venue 1 is the de-duplicated one
    await settle(library.importBrandLibrary(s.req, TENANT, before, reader(100, twin(cover, venue(1)))));
    expect(await library.countMissingLibrarySources(s.req, TENANT, before)).toBe(0);
    const after = [...before, venue(3)];
    expect(await library.countMissingLibrarySources(s.req, TENANT, after)).toBe(2);
    await settle(library.importBrandLibrary(s.req, TENANT, after, reader(100, twin(cover, venue(1)))));
    expect(await library.countMissingLibrarySources(s.req, TENANT, after)).toBe(0);
  });

  it("the settled key fits the nonce column and never looks like a gateway nonce or a claim", async () => {
    const s = store();
    await settle(library.importBrandLibrary(s.req, TENANT, [cover, venue(1)], reader(100, twin(cover, venue(1)))));
    const created = (s.req.payload.create as unknown as { mock: { calls: Array<[{ collection: string; data: Record<string, unknown> }]> } }).mock.calls
      .map(([call]) => call).filter((call) => call.collection === "gateway-nonces").map((call) => String(call.data.nonce));
    expect(created).toHaveLength(1);
    const key = created[0]!;
    expect(key).toMatch(/^library-settled:46070000-[0-9a-f-]{27}:[0-9a-f]{8}$/);
    expect(key.length).toBeLessThanOrEqual(64);
    expect(/^[0-9a-f-]{36}$/i.test(key)).toBe(false);
    for (const prefix of ["compose:", "library-import:", "design-pass:", "site-step:"]) expect(key.startsWith(prefix)).toBe(false);
  });

  it("rows don't pile up: settling the same set again makes no second row", async () => {
    const s = store();
    for (let i = 0; i < 3; i += 1) await settle(library.importBrandLibrary(s.req, TENANT, [cover, venue(1)], reader(100, twin(cover, venue(1)))));
    expect(s.nonces.filter((row) => String(row.nonce).startsWith("library-settled"))).toHaveLength(1);
  });

  // DEFECT P2: an expired settled row is never cleared or renewed. A permanently unreadable source (a 404, a HEIC)
  // is re-read by the next Rebuild, still unreadable, but recordSettled's insert hits the UNIQUE nonce and is
  // swallowed, so from hour 2 on the brand sees "still coming in" on every Rebuild — the original D1 symptom.
  it("an unreadable source re-read after the hour is settled again", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    const broken = reader(100, undefined, (path) => path === venue(2).path);
    await settle(library.importBrandLibrary(s.req, TENANT, later, broken));
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    await settle(library.importBrandLibrary(s.req, TENANT, later, broken));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
  });

  // DEFECT P2 (latent, day 31): the same for a de-duplicated source after the 30-day row expires.
  it("a de-duplicated source is still settled after 30 days of Rebuilds", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    await settle(library.importBrandLibrary(s.req, TENANT, [cover], reader(100, twin(cover, venue(1))))); // the cover lands first, so venue 1 is the de-duplicated one
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, twin(cover, venue(1)))));
    await vi.advanceTimersByTimeAsync(31 * DAY);
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, twin(cover, venue(1)))));
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
  });

  // KNOWN P3 (tolerable): the picture venue photo 1 was de-duplicated to is removed (the owner deletes the cover).
  // Venue photo 1 is now genuinely missing, but the live 30-day row for the same label set still answers 0.
  // The background copy still re-copies it (no READY row by checksum), so only the toast is less specific.
  // R2-3 (accepted): today's tolerated behaviour is pinned: the live row answers 0 (toast less specific) and the
  // background run still copies the photo again.
  it("R2-3: a 30-day row still answers 0 after a photo goes missing, and the next run copies it again", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    await settle(library.importBrandLibrary(s.req, TENANT, [cover], reader(100, twin(cover, venue(1))))); // the cover lands first, so venue 1 is the de-duplicated one
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, twin(cover, venue(1)))));
    rows.splice(rows.findIndex((row) => String(row.original_filename_safe).startsWith("Cover")), 1);
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
    createUploadGrant.mockClear();
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, twin(cover, venue(1)))));
    expect(createUploadGrant).toHaveBeenCalled();
  });
});

describe("round 3 — renewing an expired settled row", () => {
  it("two runs racing to renew the same expired row leave exactly one live row, and no error is logged", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    const broken = reader(100, undefined, (path) => path === venue(2).path);
    await settle(library.importBrandLibrary(s.req, TENANT, later, broken));
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
    await settle(Promise.all([library.importBrandLibrary(s.req, TENANT, later, broken), library.importBrandLibrary(s.req, TENANT, later, broken)]));
    const settledRows = s.nonces.filter((row) => String(row.nonce).startsWith("library-settled"));
    expect(settledRows).toHaveLength(1);
    expect(Date.parse(String(settledRows[0]!.expires_at))).toBeGreaterThan(Date.now());
    expect(errors.filter((row) => row.includes("could not record settled"))).toEqual([]);
    expect(await library.countMissingLibrarySources(s.req, TENANT, later)).toBe(0);
  });

  it("a live row is never deleted: a later run leaves it (and its expiry) untouched", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    await settle(library.importBrandLibrary(s.req, TENANT, [cover], reader(100, twin(cover, venue(1))))); // the cover lands first, so venue 1 is the de-duplicated one
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, twin(cover, venue(1)))));
    const before = s.nonces.filter((row) => String(row.nonce).startsWith("library-settled")).map((row) => ({ ...row }));
    expect(before).toHaveLength(1);
    const deletes = (s.req.payload.delete as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    await vi.advanceTimersByTimeAsync(DAY);
    await settle(library.importBrandLibrary(s.req, TENANT, later, reader(100, twin(cover, venue(1)))));
    expect((s.req.payload.delete as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(deletes);
    expect(s.nonces.filter((row) => String(row.nonce).startsWith("library-settled"))).toEqual(before);
  });

  it("a row that turns live between the read and the delete survives (the delete matches the expiry it read)", async () => {
    const s = store();
    const later = [venue(1), venue(2)];
    const broken = reader(100, undefined, (path) => path === venue(2).path);
    await settle(library.importBrandLibrary(s.req, TENANT, later, broken));
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    // Another run renews the row just after this run read the expired one.
    const find = s.req.payload.find as unknown as { getMockImplementation: () => (arg: { collection: string; where?: Record<string, unknown> }) => Promise<{ docs: Array<Record<string, unknown>> }>; mockImplementation: (impl: unknown) => void };
    const inner = find.getMockImplementation();
    let swapped = false;
    find.mockImplementation(async (arg: { collection: string; where?: Record<string, unknown> }) => {
      const result = { docs: (await inner(arg)).docs.map((doc) => ({ ...doc })) };
      if (!swapped && arg.collection === "gateway-nonces" && String(((arg.where?.nonce as Record<string, unknown> | undefined)?.equals) ?? "").startsWith("library-settled") && result.docs.length) {
        swapped = true;
        const row = s.nonces.find((item) => String(item.nonce).startsWith("library-settled"))!;
        row.expires_at = new Date(Date.now() + DAY).toISOString();
      }
      return result;
    });
    await settle(library.importBrandLibrary(s.req, TENANT, later, broken));
    const rowsNow = s.nonces.filter((row) => String(row.nonce).startsWith("library-settled"));
    expect(swapped).toBe(true);
    // The delete ran with the stale expiry it read, and matched nothing.
    const deleteCalls = (s.req.payload.delete as unknown as { mock: { calls: Array<[{ where: Record<string, unknown> }]> } }).mock.calls.filter(([call]) => String(((call.where.nonce as Record<string, unknown>).equals)).startsWith("library-settled"));
    expect(deleteCalls).toHaveLength(1);
    expect(rowsNow).toHaveLength(1);
    expect(Date.parse(String(rowsNow[0]!.expires_at))).toBeGreaterThan(Date.now() + DAY - 1000);
  });
});
