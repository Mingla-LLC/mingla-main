/*
 * #4607 (spec comment 7429263691 §4.2 libraryImport, §5 SC-9; §7 test 5) —
 * "Bring in my brand and venue photos" copied every picture inside the
 * request, so 17 venue photos failed at Core's 15 s like Rebuild did. It now
 * copies for up to 8 s (3 at a time), answers `pending: true`, and hands the
 * rest to the after-response run under the SAME claim (no second import can
 * start in between). A run already filling the library answers 200
 * `already_running`, not an error.
 * FAILS-ON-REVERT: the old endpoint imported all 17 before answering (51 s on
 * the test clock) and had no `pending`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/gateway", () => ({
  verifyCoreRequest: vi.fn(async () => ({ site_id: SITE })),
  callCore: vi.fn(async () => { throw new Error("no Core call in this test"); }),
}));

import type { PayloadRequest } from "payload";
import { composeDeps, composeEndpoints } from "./composeEndpoint";
import { libraryImportClaimKey, LIBRARY_IMPORT_CLAIM_TTL_MS } from "../lib/siteClaims";
import type { BrandLibraryDeps, LibrarySource } from "../lib/brandLibrary";

// The fake clock only stays honest when nothing waits on real time: WebCrypto's
// digest resolves on the thread pool, so under CI load it let 100 ms fake steps
// pass mid-copy and timing assertions drifted. A synchronous hash removes that.
vi.mock("../lib/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/crypto")>();
  const { createHash } = await import("node:crypto");
  return {
    ...actual,
    sha256: async (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex"),
  };
});

const SITE = "46070000-0000-4000-8000-00000000a101";
const BRAND = "46070000-0000-4000-8000-00000000a102";
const USER = "46070000-0000-4000-8000-00000000a103";
const TENANT = "46070000-0000-4000-8000-00000000a104";
type Doc = Record<string, unknown>;

const venue = (n: number): LibrarySource => ({ kind: "venue_photo", label: `Venue - Lantern Room ${n}`, path: `brand_covers/${BRAND}/gallery/${n}.jpg` });
const SEVENTEEN = Array.from({ length: 17 }, (_, i) => venue(i + 1));

function fakeStore() {
  const nonces: Doc[] = [];
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
      if (collection === "tenants") return { docs: [{ id: TENANT, core_site_id: SITE, core_brand_id: BRAND }] };
      if (collection === "gateway-nonces") return { docs: nonces.filter((row) => row.nonce === (where?.nonce as Doc).equals) };
      // Every picture's checksum already has a READY row: a copy is only the (slow) read.
      if (collection === "media") return { docs: [{ id: `ready-${Math.random()}` }] };
      return { docs: [] };
    }),
    create: vi.fn(async ({ collection, data }: { collection: string; data: Doc }) => {
      if (collection === "gateway-nonces") {
        if (nonces.some((row) => row.nonce === data.nonce)) throw Object.assign(new Error("duplicate"), { code: "23505" });
        nonces.push({ ...data });
      }
      return { ...data, id: "x" };
    }),
    delete: vi.fn(async ({ where }: { where: Doc }) => {
      for (let i = nonces.length - 1; i >= 0; i -= 1) if (nonces[i]!.nonce === (where.nonce as Doc).equals && nonces[i]!.expires_at === (where.expires_at as Doc).equals) nonces.splice(i, 1);
      return { docs: [] };
    }),
  };
  return { payload, nonces };
}

function slowReader(reads: string[]): BrandLibraryDeps {
  return {
    fetchCover: async (path: string) => {
      reads.push(path);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return { bytes: new Uint8Array([0xff, 0xd8, 0xff, ...[...path].map((c) => c.charCodeAt(0))]), contentType: "image/jpeg" };
    },
    fetchStill: async () => null,
  };
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.finally(() => { done = true; });
  for (let i = 0; i < 4000 && !done; i += 1) await vi.advanceTimersByTimeAsync(100);
  return promise;
}

const original = { ...composeDeps };
let tasks: Array<() => Promise<void>>;
let reads: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  tasks = [];
  reads = [];
  composeDeps.schedule = (task) => { tasks.push(task); };
  composeDeps.now = () => Date.now();
  composeDeps.libraryDeps = () => slowReader(reads);
});
afterEach(() => {
  Object.assign(composeDeps, original);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function bringIn(store: ReturnType<typeof fakeStore>, sources: LibrarySource[] = SEVENTEEN) {
  const raw = JSON.stringify({ kind: "library_import", site_id: SITE, brand_id: BRAND, user_id: USER, sources });
  const req = { text: async () => raw, headers: new Headers(), payload: store.payload, context: {}, user: null } as unknown as PayloadRequest;
  const startedAt = Date.now();
  const response = await settle(Promise.resolve(composeEndpoints[1]!.handler(req)));
  return { response, json: await response.json() as Doc, elapsedMs: Date.now() - startedAt };
}

describe("#4607 SC-9 — the photo import answers inside Core's 15 s", () => {
  it("17 venue photos at 3 s each: 6 finished and 3 still running at the 8 s deadline, answers pending, the other 8 finish after the answer", async () => {
    const store = fakeStore();
    const { response, json, elapsedMs } = await bringIn(store);
    expect(response.status, JSON.stringify(json)).toBe(200);
    expect(elapsedMs).toBeLessThan(10_000);
    expect(json.data).toEqual({ imported: 6, offered: 17, pending: true });
    expect(reads).toEqual(SEVENTEEN.slice(0, 9).map((source) => source.path));
    // The claim was handed over, not given back: no second import can start before the rest is in.
    expect(store.nonces.map((row) => row.nonce)).toEqual([libraryImportClaimKey(TENANT)]);
    expect(tasks).toHaveLength(1);

    await settle(tasks[0]!());
    expect(reads).toEqual(SEVENTEEN.map((source) => source.path));
    expect(store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled"))).toEqual([]);
  });

  it("a short library finishes inside the slice: pending false, the claim given back, nothing scheduled", async () => {
    const store = fakeStore();
    const { json } = await bringIn(store, SEVENTEEN.slice(0, 3));
    expect(json.data).toEqual({ imported: 3, offered: 3, pending: false });
    expect(tasks).toEqual([]);
    expect(store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled"))).toEqual([]);
  });

  it("a run already filling the library answers 200 already_running and copies nothing", async () => {
    const store = fakeStore();
    store.nonces.push({ nonce: libraryImportClaimKey(TENANT), expires_at: new Date(Date.now() + LIBRARY_IMPORT_CLAIM_TTL_MS).toISOString() });
    const { response, json } = await bringIn(store);
    expect(response.status).toBe(200);
    expect(json.data).toEqual({ imported: 0, offered: 17, pending: true, already_running: true });
    expect(reads).toEqual([]);
    expect(tasks).toEqual([]);
    expect(store.nonces).toHaveLength(1);
  });

  it("every copy failing is skipped (observed), not a refusal: pending false and the claim given back", async () => {
    const store = fakeStore();
    store.payload.find.mockImplementation(async ({ collection }: { collection: string }) => {
      if (collection === "tenants") return { docs: [{ id: TENANT, core_site_id: SITE, core_brand_id: BRAND }] };
      if (collection === "gateway-nonces") return { docs: [] };
      throw Object.assign(new Error("terminating connection"), { code: "57P01" });
    });
    composeDeps.libraryDeps = () => ({ fetchCover: async () => ({ bytes: new Uint8Array([0xff, 0xd8, 0xff, 1]), contentType: "image/jpeg" }), fetchStill: async () => null });
    const { response, json } = await bringIn(store, SEVENTEEN);
    expect(response.status).toBe(200);
    expect(json.data).toEqual({ imported: 0, offered: 17, pending: false });
    expect(tasks).toEqual([]);
    expect(store.nonces).toEqual([]);
  });

  it("a scheduler that fails the hand-over answers pending false and gives the claim back", async () => {
    const store = fakeStore();
    composeDeps.schedule = () => { throw new Error("after() outside a request scope"); };
    const { response, json } = await bringIn(store);
    expect(response.status).toBe(200);
    expect(json.data).toEqual({ imported: 6, offered: 17, pending: false });
    // The 3 copies still running at the deadline keep the claim; it goes back when they end (#4607 retest P3).
    expect(store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled")).map((row) => String(row.nonce).split(":")[0])).toEqual(["library-import"]);
    await settle(new Promise((resolve) => setTimeout(resolve, 20_000)));
    expect(store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled"))).toEqual([]);
  });

  it("an uncoded error in the endpoint itself is 503 with the diagnosis line", async () => {
    const store = fakeStore();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
    store.payload.find.mockImplementationOnce(async () => { throw Object.assign(new Error("db down"), { code: "08006" }); });
    const { response } = await bringIn(store);
    expect(response.status).toBe(503);
    const line = errors.find((row) => row.startsWith("[library-import] refused"))!;
    expect(JSON.parse(line.slice("[library-import] refused ".length))).toEqual({ stage: "tenant", error_class: "Error", pg_code: "08006", field_paths: [], tree_problem: null, code: "SERVICE_TEMPORARILY_UNAVAILABLE" });
    expect(line).not.toContain("db down");
  });
});
