// MINGLA-INVARIANT: I-SITES-COMPOSE-NO-SYNC-LIBRARY | issue #4607 | compose-from-plan imports at most one library picture (the hero) before answering; every other library source is imported after the response, and no two composes or library imports run at once for one site.
/*
 * #4607 (spec comment 7429263691 §5 SC-1, §7 test 1) — "Rebuild my pages"
 * copied the bar pilot brand's 17 venue photos inside the request (40-97 s)
 * while Core stops waiting at 15 s. Compose now copies only the hero's ONE
 * picture before answering and hands every other source to the after-response
 * scheduler.
 *
 * Drives the REAL compose endpoint; Payload's storage, Core's signature, the
 * picture reader (3 s per picture on a fake clock) and Next's `after()` (a
 * recorder that does not run the task) are faked.
 * FAILS-ON-REVERT: restoring `importBrandLibrary(scoped, tenantId,
 * parsed.librarySources, …)` before the composer makes the answer wait for all
 * 33 pictures (99 s on the test clock) and records no background task.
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

import type { PayloadRequest } from "payload";
import { composeDeps, composeEndpoints } from "./composeEndpoint";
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

const SITE = "46070000-0000-4000-8000-00000000c001";
const BRAND = "46070000-0000-4000-8000-00000000c002";
const USER = "46070000-0000-4000-8000-00000000c003";
const TENANT = "46070000-0000-4000-8000-00000000c004";
const EVENT = "46070000-0000-4000-8000-00000000c005";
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

/** A picture reader where every read takes 3 s (on the fake clock). */
function slowReader(reads: string[] = []): BrandLibraryDeps {
  const jpeg = (seed: number) => ({ bytes: new Uint8Array([0xff, 0xd8, 0xff, seed & 0xff, (seed >> 8) & 0xff]), contentType: "image/jpeg" });
  let seed = 0;
  return {
    fetchCover: async (path: string) => {
      reads.push(path);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      seed += 1;
      return jpeg(seed);
    },
    fetchStill: async () => null,
  };
}

/** Lets the fake clock run until the promise settles. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.finally(() => { done = true; });
  for (let i = 0; i < 4000 && !done; i += 1) await vi.advanceTimersByTimeAsync(100);
  return promise;
}

const original = { ...composeDeps };
let tasks: Array<() => Promise<void>>;
let ran: number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  tasks = [];
  ran = 0;
  composeDeps.schedule = (task) => { tasks.push(async () => { ran += 1; await task(); }); };
  composeDeps.now = () => Date.now();
});
afterEach(() => {
  Object.assign(composeDeps, original);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function compose(sources: LibrarySource[], store = fakeStore(), reads: string[] = []) {
  composeDeps.libraryDeps = () => slowReader(reads);
  const raw = JSON.stringify(composeBody(sources));
  const req = { text: async () => raw, headers: new Headers(), payload: store.payload, context: {}, user: null } as unknown as PayloadRequest;
  const startedAt = Date.now();
  const response = await settle(Promise.resolve(composeEndpoints[0]!.handler(req)));
  const elapsedMs = Date.now() - startedAt;
  return { response, json: await response.json() as Doc, elapsedMs, store, reads };
}

describe("#4607 SC-1 — compose answers inside Core's 15 s, the library comes in after", () => {
  it("logo + cover + 20 venue photos + 11 flyers at 3 s each: answers in under 5 s with only the cover copied", async () => {
    const { response, json, elapsedMs, store, reads } = await compose(FULL_LIBRARY);
    expect(response.status, JSON.stringify(json)).toBe(200);
    expect(elapsedMs).toBeLessThan(5000);
    // Exactly one picture was read before the answer: the hero's (the brand cover).
    expect(reads).toEqual([cover.path]);
    // The other 32 were handed to the after-response scheduler, which has not run yet.
    expect(tasks).toHaveLength(1);
    expect(ran).toBe(0);
    expect((json.data as Doc).library_pending).toBe(FULL_LIBRARY.length - 1);
    // The compose claim was given back; the library-import claim is held for the background run.
    expect(store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled")).map((row) => String(row.nonce).split(":")[0])).toEqual(["library-import"]);

    // The background run copies the other 32, never more than 3 at once, then gives its claim back.
    await settle(tasks[0]!());
    expect(ran).toBe(1);
    expect(reads.slice(1).sort()).toEqual(FULL_LIBRARY.filter((source) => source !== cover).map((source) => source.path!).sort());
    expect(store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled"))).toEqual([]);
  });

  it("the hero's picture is the first flyer when there is no cover", async () => {
    const { json, reads } = await compose([logo, venue(1), flyer(1), flyer(2)]);
    expect(reads).toEqual([flyer(1).path]);
    expect((json.data as Doc).library_pending).toBe(3);
  });

  it("edge: no cover and no flyer — nothing is copied before answering; the hero falls back as before", async () => {
    // An empty library: the booking-first fallback (the next offering's own picture) is asked, as today.
    const store = fakeStore({ media: [] });
    const { response, json, reads } = await compose([logo, venue(1), venue(2)], store);
    expect(response.status, JSON.stringify(json)).toBe(200);
    expect(reads).toEqual([]);
    expect(heroFromOfferings).toHaveBeenCalledTimes(1);
    expect(tasks).toHaveLength(1);
    expect((json.data as Doc).library_pending).toBe(3);
  });

  it("no library sources: nothing is scheduled and nothing is pending", async () => {
    const { json, reads } = await compose([]);
    expect(reads).toEqual([]);
    expect(tasks).toHaveLength(0);
    expect((json.data as Doc).library_pending).toBe(0);
  });
});
