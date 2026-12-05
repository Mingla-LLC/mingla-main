/*
 * #4607 tester final retest (L3) adversarial — round 2's 8 s hero cap, judged
 * by the whole compose answer (Core stops waiting at 15 s), not the hero read:
 *   - a hero read just under the cap plus slow database writes and the D1
 *     count query still answers inside 15 s;
 *   - a hero read OVER the cap on a first build (empty library) falls through
 *     to `heroPictureFromOfferings`, a second synchronous storage read and
 *     upload that nothing caps, so slow storage — the very case the cap is for —
 *     still pushes the answer past 15 s;
 *   - a scheduler that fails keeps the library-import claim until the hero copy
 *     still running has ended.
 * Defects are pinned with it: flip each to it() when it is fixed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/gateway", () => ({
  verifyCoreRequest: vi.fn(async () => ({ site_id: SITE })),
  callCore: vi.fn(async () => { throw new Error("no Core call in this test"); }),
}));
const { heroFromOfferings } = vi.hoisted(() => ({ heroFromOfferings: vi.fn(async () => null) }));
vi.mock("../lib/heroPictureImport", async (original) => ({
  ...(await original<typeof import("../lib/heroPictureImport")>()),
  heroPictureFromOfferings: heroFromOfferings,
}));

import { ValidationError, type PayloadRequest } from "payload";
import { composeDeps, composeEndpoints, LIBRARY_IMPORT_SYNC_BUDGET_MS, refusalDiagnosis } from "./composeEndpoint";
import type { BrandLibraryDeps, LibrarySource } from "../lib/brandLibrary";
import { composeClaimKey, COMPOSE_CLAIM_TTL_MS, libraryImportClaimKey, LIBRARY_IMPORT_CLAIM_TTL_MS } from "../lib/siteClaims";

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

const SITE = "46070000-0000-4000-8000-000000aec001";
const BRAND = "46070000-0000-4000-8000-000000aec002";
const USER = "46070000-0000-4000-8000-000000aec003";
const TENANT = "46070000-0000-4000-8000-000000aec004";
const EVENT = "46070000-0000-4000-8000-000000aec005";
type Doc = Record<string, unknown>;

/** Payload's storage, faked: every picture's checksum already has a READY row, so a copy is only the (slow) read. */
function fakeStore(options: { media?: Doc[] } = {}) {
  const pages: Doc[] = [];
  const navigation: Doc[] = [];
  const nonces: Doc[] = [];
  const media: Doc[] = options.media ?? [{ id: "m-ready", tenant: TENANT, state: "READY", kind: "image" }];
  let nextId = 1;
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
      let docs: Doc[] = [];
      if (collection === "tenants") docs = [{ id: TENANT, core_site_id: SITE, core_brand_id: BRAND }];
      else if (collection === "pages") docs = pages;
      else if (collection === "navigation") docs = navigation;
      else if (collection === "media") docs = media;
      else if (collection === "gateway-nonces") {
        const nonce = ((where?.nonce as Doc | undefined)?.equals) as string | undefined;
        docs = nonces.filter((row) => row.nonce === nonce);
      }
      return { docs, totalDocs: docs.length };
    }),
    count: vi.fn(async () => ({ totalDocs: 0 })),
    create: vi.fn(async ({ collection, data }: { collection: string; data: Doc }) => {
      if (collection === "gateway-nonces") {
        if (nonces.some((row) => row.nonce === data.nonce)) throw Object.assign(new Error("duplicate"), { code: "23505" });
        nonces.push({ ...data });
        return { ...data, id: `nonce-${nextId++}` };
      }
      const stored = { ...data, id: `${collection}-${nextId++}` };
      if (collection === "pages") pages.push(stored);
      if (collection === "navigation") navigation.push(stored);
      return stored;
    }),
    update: vi.fn(async ({ collection, id, data }: { collection: string; id: string; data: Doc }) => {
      const list = collection === "pages" ? pages : navigation;
      const index = list.findIndex((doc) => String(doc.id) === String(id));
      list[index] = { ...list[index], ...data };
      return list[index];
    }),
    delete: vi.fn(async ({ collection, where }: { collection: string; where: Doc }) => {
      if (collection !== "gateway-nonces") return { docs: [] };
      const nonce = (where.nonce as Doc).equals;
      const expires = where.expires_at as Doc;
      for (let i = nonces.length - 1; i >= 0; i -= 1) {
        const row = nonces[i]!;
        if (row.nonce !== nonce) continue;
        if ("equals" in expires && row.expires_at !== expires.equals) continue;
        if ("less_than" in expires && !(Date.parse(String(row.expires_at)) < Date.parse(String(expires.less_than)))) continue;
        nonces.splice(i, 1);
      }
      return { docs: [] };
    }),
  };
  return { payload, pages, navigation, nonces, media };
}

const cover: LibrarySource = { kind: "brand_cover", label: "Cover - Lantern Room", path: `brand_covers/${BRAND}/cover.jpg` };
const logo: LibrarySource = { kind: "brand_logo", label: "Logo - Lantern Room", path: `brand_avatars/${BRAND}/logo.png` };
const venue = (n: number): LibrarySource => ({ kind: "venue_photo", label: `Venue - Lantern Room ${n}`, path: `brand_covers/${BRAND}/gallery/${n}.jpg` });
const flyer = (n: number): LibrarySource => ({ kind: "event_flyer", label: `Flyer - Night ${n}`, path: `event_covers/${BRAND}/flyer${n}.jpg` });
/** Core's order: logo, cover, the venue photos, then the flyers (sitePlan.ts brandLibrarySources). */
const FULL_LIBRARY: LibrarySource[] = [logo, cover, ...Array.from({ length: 20 }, (_, i) => venue(i + 1)), ...Array.from({ length: 11 }, (_, i) => flyer(i + 1))];

function composeBody(librarySources: LibrarySource[]): Doc {
  return {
    kind: "compose_from_plan",
    site_id: SITE,
    brand_id: BRAND,
    user_id: USER,
    plan: { offerings_selected: ["events"], venue_descriptor: null, story: { who: "Friends in Lagos", why: "A quiet room" } },
    brand: { name: "Lantern Room", tagline: "A quiet room", bio: "Lagos's lantern-lit bar.", contact_email: "hello@example.com", city: "Lagos", library_sources: librarySources },
    review_drafts: true,
    design_pass: {
      design_key: "pop",
      plan: { offerings_selected: ["events"], story: { who: "Friends in Lagos", why: "A quiet room" } },
      answers: { value_points: null, faq: null, process_steps: null, quick_facts: null },
      address: null,
      facts: {
        upcoming: { trip: 0, event: 2, experience: 0 },
        ended: { trip: 0, event: 1, experience: 0 },
        next_offering: { event: EVENT },
        bookable: { event: 1 },
        public_ticket_tiers: 1,
        mingla_reviews: 0,
      },
    },
  };
}

/** A reader where every read takes `ms` (fake clock); same path, same bytes. */
function slowReader(reads: string[] = [], ms = 3000): BrandLibraryDeps {
  return {
    fetchCover: async (path: string) => {
      reads.push(path);
      await new Promise((resolve) => setTimeout(resolve, ms));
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

const original = { ...composeDeps };
let tasks: Array<() => Promise<void>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  tasks = [];
  composeDeps.schedule = (task) => { tasks.push(task); };
  composeDeps.now = () => Date.now();
});
afterEach(() => {
  Object.assign(composeDeps, original);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function compose(store: ReturnType<typeof fakeStore>, sources = FULL_LIBRARY, reads: string[] = [], ms = 3000) {
  composeDeps.libraryDeps = () => slowReader(reads, ms);
  const raw = JSON.stringify(composeBody(sources));
  const req = { text: async () => raw, headers: new Headers(), payload: store.payload, context: {}, user: null } as unknown as PayloadRequest;
  const startedAt = Date.now();
  const response = await settle(Promise.resolve(composeEndpoints[0]!.handler(req)));
  return { response, json: await response.json() as Doc, elapsedMs: Date.now() - startedAt };
}

async function bringIn(store: ReturnType<typeof fakeStore>, sources: LibrarySource[], reads: string[] = [], ms = 3000) {
  composeDeps.libraryDeps = () => slowReader(reads, ms);
  const raw = JSON.stringify({ kind: "library_import", site_id: SITE, brand_id: BRAND, user_id: USER, sources });
  const req = { text: async () => raw, headers: new Headers(), payload: store.payload, context: {}, user: null } as unknown as PayloadRequest;
  const startedAt = Date.now();
  const response = await settle(Promise.resolve(composeEndpoints[1]!.handler(req)));
  return { response, json: await response.json() as Doc, elapsedMs: Date.now() - startedAt };
}

const keys = (store: ReturnType<typeof fakeStore>) => store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled")).map((row) => String(row.nonce).split(":")[0]).sort();

function withLatency(store: ReturnType<typeof fakeStore>, ms: number): { ops: () => number } {
  let ops = 0;
  for (const name of ["find", "create", "update", "delete", "count"] as const) {
    const fn = store.payload[name] as unknown as { getMockImplementation: () => ((...args: unknown[]) => Promise<unknown>) | undefined; mockImplementation: (impl: (...args: unknown[]) => Promise<unknown>) => void };
    const inner = fn.getMockImplementation()!;
    fn.mockImplementation(async (...args: unknown[]) => { ops += 1; await new Promise((resolve) => setTimeout(resolve, ms)); return inner(...args); });
  }
  return { ops: () => ops };
}

describe("final retest — compose answers inside Core's 15 s on every path", () => {
  it("hero read at 7.9 s + every database call at 100 ms + the D1 count: under 15 s", async () => {
    const store = fakeStore();
    const latency = withLatency(store, 100);
    const { response, elapsedMs, json } = await compose(store, FULL_LIBRARY, [], 7900);
    expect(response.status, JSON.stringify(json)).toBe(200);
    expect(latency.ops()).toBeGreaterThan(10);
    expect(elapsedMs).toBeLessThan(15_000);
  });

  // DEFECT P2: the hero read is capped, but when it is slow on a first build (no READY photo yet) compose falls
  // through to heroPictureFromOfferings — Core's projection read plus a storage read and upload, uncapped. With
  // storage that slow (here 9 s for the offering's picture) the answer passes 15 s again.
  it("a slow hero on a first build still answers inside 15 s", async () => {
    heroFromOfferings.mockImplementationOnce(async () => { await new Promise((resolve) => setTimeout(resolve, 9000)); return null; });
    const store = fakeStore({ media: [] });
    const { response, elapsedMs } = await compose(store, FULL_LIBRARY, [], 12_000);
    expect(response.status).toBe(200);
    expect(heroFromOfferings).not.toHaveBeenCalled();
    expect(elapsedMs).toBeLessThan(15_000);
  });

  it("a scheduler that fails while the hero copy still runs keeps the claim until that copy ends", async () => {
    const store = fakeStore();
    composeDeps.schedule = () => { throw new Error("after() outside a request scope"); };
    const reads: string[] = [];
    const { response, json } = await compose(store, FULL_LIBRARY, reads, 12_000);
    expect(response.status).toBe(200);
    expect((json.data as Doc).library_pending).toBe(0);
    expect(keys(store)).toEqual(["library-import"]);
    for (let i = 0; i < 300; i += 1) await vi.advanceTimersByTimeAsync(100);
    expect(keys(store)).toEqual([]);
  });
});
