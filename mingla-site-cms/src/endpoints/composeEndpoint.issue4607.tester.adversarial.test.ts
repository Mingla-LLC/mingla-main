/*
 * #4607 tester (L3) adversarial — the compose and photo-import endpoints,
 * driven for real (Payload storage, Core's signature, the picture reader and
 * Next's after() are faked), attacking what the implementor's suites assume:
 *   probe 1 — the compose claim goes back as the answer leaves, while the
 *             background copy still runs under library-import: a second
 *             Rebuild runs, schedules nothing, and never starts a second pool;
 *   probe 2 — compose's background and a photo import never run together;
 *   probe 3 — the photo import's 8 s slice is bounded by 8 s PLUS the slowest
 *             copy already in flight (no read timeout), so at the forensics'
 *             measured slow speed (97 s / 17 = 5.7 s a picture) it answers
 *             past SC-9's 10 s;
 *   probe 5 — `library_pending` counts what was HANDED OVER, not what is
 *             missing: once every photo is in, every Rebuild still reports 32
 *             and Host keeps saying "still coming in";
 *   probe 6 — the refusal log stays value-free for hostile error shapes.
 * KNOWN DEFECTS are pinned with it.fails (they pass while the defect exists):
 * flip each to it() when it is fixed.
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

const SITE = "46070000-0000-4000-8000-000000adc001";
const BRAND = "46070000-0000-4000-8000-000000adc002";
const USER = "46070000-0000-4000-8000-000000adc003";
const TENANT = "46070000-0000-4000-8000-000000adc004";
const EVENT = "46070000-0000-4000-8000-000000adc005";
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

describe("probe 1 — the compose claim versus the after-response copy", () => {
  it("a second Rebuild while the first one's background copy is still running: 200, nothing scheduled, one pool only", async () => {
    const store = fakeStore();
    const first = await compose(store);
    expect(first.response.status).toBe(200);
    // The answer has gone: compose's claim is back, the background copy's claim is held.
    expect(keys(store)).toEqual(["library-import"]);
    expect(tasks).toHaveLength(1);

    const second = await compose(store);
    expect(second.response.status, JSON.stringify(second.json)).toBe(200);
    expect((second.json.data as Doc).library_pending).toBe(0);
    expect(tasks).toHaveLength(1);
    expect(keys(store)).toEqual(["library-import"]);

    await settle(tasks[0]!());
    expect(store.nonces.filter((row) => !String(row.nonce).startsWith("library-settled"))).toEqual([]);
    // Free again: the third Rebuild schedules its own copy.
    await compose(store);
    expect(tasks).toHaveLength(2);
  });

  it("a Rebuild racing a live compose claim is 409 OPERATION_IN_PROGRESS, takes no import claim and schedules nothing", async () => {
    const store = fakeStore();
    store.nonces.push({ nonce: composeClaimKey(TENANT), expires_at: new Date(Date.now() + COMPOSE_CLAIM_TTL_MS).toISOString() });
    const reads: string[] = [];
    const { response, json } = await compose(store, FULL_LIBRARY, reads);
    expect(response.status).toBe(409);
    expect((json.error as Doc).code).toBe("OPERATION_IN_PROGRESS");
    expect(reads).toEqual([]);
    expect(tasks).toEqual([]);
    expect(keys(store)).toEqual(["compose"]);
    expect(store.pages).toEqual([]);
  });
});

describe("probe 2 — compose's background copy and the photo import never run together", () => {
  it("the photo import during compose's background copy answers already_running and reads nothing", async () => {
    const store = fakeStore();
    await compose(store);
    const reads: string[] = [];
    const { response, json } = await bringIn(store, FULL_LIBRARY, reads);
    expect(response.status).toBe(200);
    expect(json.data).toMatchObject({ imported: 0, pending: true, already_running: true });
    expect(reads).toEqual([]);
    expect(tasks).toHaveLength(1);
  });

  it("a Rebuild during a photo import schedules nothing — but still copies the hero itself (the cover overlap pinned in the lib suite)", async () => {
    const store = fakeStore();
    store.nonces.push({ nonce: libraryImportClaimKey(TENANT), expires_at: new Date(Date.now() + LIBRARY_IMPORT_CLAIM_TTL_MS).toISOString() });
    const reads: string[] = [];
    const { response, json } = await compose(store, FULL_LIBRARY, reads);
    expect(response.status).toBe(200);
    expect((json.data as Doc).library_pending).toBe(0);
    expect(tasks).toEqual([]);
    expect(reads).toEqual([FULL_LIBRARY[1]!.path]);
  });
});

describe("probe 3 — the time budget really bounds the answer", () => {
  it("compose waits for exactly one picture however slow the library is", async () => {
    const store = fakeStore();
    const { response, elapsedMs } = await compose(store, FULL_LIBRARY, [], 6000);
    expect(response.status).toBe(200);
    expect(elapsedMs).toBeLessThan(6000 + 1000);
  });

  it("the photo import answers within 8 s plus ONE in-flight copy", async () => {
    const store = fakeStore();
    const perPicture = 5700;
    const { json, elapsedMs } = await bringIn(store, FULL_LIBRARY.filter((source) => source.kind === "venue_photo").slice(0, 17), [], perPicture);
    expect(json.data).toMatchObject({ pending: true });
    expect(elapsedMs).toBeLessThanOrEqual(LIBRARY_IMPORT_SYNC_BUDGET_MS + perPicture);
  });

  // D2 (fixed): the 8 s slice is a hard answer deadline; copies in flight carry on in the background under the same claim.
  it("SC-9: at the measured slow speed (5.7 s a picture) the photo import still answers in under 10 s", async () => {
    const store = fakeStore();
    const { elapsedMs } = await bringIn(store, FULL_LIBRARY.filter((source) => source.kind === "venue_photo").slice(0, 17), [], 5700);
    expect(elapsedMs).toBeLessThan(10_000);
  });
});

describe("rework D2 — hard deadline, same claim, nothing duplicated", () => {
  it("copies running at the deadline are not abandoned: the claim is held until they end, then the rest follows", async () => {
    const store = fakeStore();
    const reads: string[] = [];
    const sources = FULL_LIBRARY.filter((source) => source.kind === "venue_photo").slice(0, 10);
    const { json, elapsedMs } = await bringIn(store, sources, reads, 5700);
    expect(elapsedMs).toBeLessThanOrEqual(LIBRARY_IMPORT_SYNC_BUDGET_MS + 500);
    expect(json.data).toMatchObject({ pending: true });
    expect(keys(store)).toEqual(["library-import"]);
    const startedBefore = reads.length;
    await settle(tasks[0]!());
    expect(keys(store)).toEqual([]);
    // Each source read exactly once overall: nothing abandoned, nothing repeated.
    expect(new Set(reads).size).toBe(sources.length);
    expect(reads.length).toBe(sources.length);
    expect(reads.length).toBeGreaterThan(startedBefore - 1);
  });

  it("a read that never answers can't hold the run: it times out and is counted as a failed copy", async () => {
    const store = fakeStore();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
    composeDeps.libraryDeps = () => ({ fetchCover: () => new Promise(() => undefined), fetchStill: async () => null });
    const raw = JSON.stringify({ kind: "library_import", site_id: SITE, brand_id: BRAND, user_id: USER, sources: [venue(1), venue(2)] });
    const req = { text: async () => raw, headers: new Headers(), payload: store.payload, context: {}, user: null } as unknown as PayloadRequest;
    const response = await settle(Promise.resolve(composeEndpoints[1]!.handler(req)));
    expect(response.status).toBe(200);
    await settle(tasks[0]!());
    expect(keys(store)).toEqual([]);
    // D4: the failure carries its class only.
    const line = errors.find((row) => row.startsWith("[library-import] copy failed"));
    expect(line).toContain("Error");
    expect(line).not.toMatch(/brand_covers|Lantern|READ_TIMEOUT/);
  });
});

describe("round 2 — the hero read is capped", () => {
  it("a hero read slower than the cap: compose answers by about 8 s without it, the hero moves to the background list and the claim is held until its read ends", async () => {
    const store = fakeStore();
    const reads: string[] = [];
    const { response, json, elapsedMs } = await compose(store, FULL_LIBRARY, reads, 12_000);
    expect(response.status).toBe(200);
    expect(elapsedMs).toBeLessThanOrEqual(LIBRARY_IMPORT_SYNC_BUDGET_MS + 500);
    expect((json.data as Doc).library_pending).toBe(FULL_LIBRARY.length);
    expect(keys(store)).toEqual(["library-import"]);
    expect(tasks).toHaveLength(1);
    // Only the hero's read was started before the answer.
    expect(reads).toEqual([cover.path]);
    await settle(tasks[0]!());
    expect(keys(store)).toEqual([]);
  });
});

describe("rework D1 — library_pending counts only what is missing", () => {
  it("with some later photos already in, only the missing ones are counted", async () => {
    const later = FULL_LIBRARY.filter((source) => source !== cover);
    const have = later.slice(0, 20).map((source, i) => ({ id: `m-${i}`, tenant: TENANT, state: "READY", original_filename_safe: `${source.label}.png` }));
    const { json } = await compose(fakeStore({ media: have }));
    expect((json.data as Doc).library_pending).toBe(later.length - 20);
  });
});

describe("probe 5 — what library_pending tells the owner", () => {
  it("first Rebuild on a brand with 33 pictures: 32 handed over (the hero is copied before answering)", async () => {
    const { json } = await compose(fakeStore());
    expect((json.data as Doc).library_pending).toBe(FULL_LIBRARY.length - 1);
    expect(FULL_LIBRARY.length).toBe(33);
  });

  // D1 (fixed): every picture is already READY in Studio (the fake store finds a READY row for every
  // checksum), the background copy has finished, and the owner Rebuilds again as told: Studio still reports
  // 32 pending, so Host says "Your venue photos are still coming in. Rebuild again in a minute" on EVERY Rebuild.
  it("once every photo is in, the next Rebuild reports nothing pending", async () => {
    // Every later source now has its READY row (the background copy has finished).
    const later = FULL_LIBRARY.filter((source) => source !== cover);
    const store = fakeStore({ media: later.map((source, i) => ({ id: `m-${i}`, tenant: TENANT, state: "READY", original_filename_safe: `${source.label}.jpg` })) });
    await compose(store);
    await settle(tasks[0]!());
    const again = await compose(store);
    expect((again.json.data as Doc).library_pending).toBe(0);
  });
});

describe("probe 6 — the refusal line stays value-free for hostile error shapes", () => {
  it("paths carrying values, a non-Postgres code, an email-shaped class name and a URL message are all kept out", () => {
    const error = new ValidationError({
      collection: "pages",
      errors: [
        { path: "hero.title", message: "owner.private@example.com is taken" },
        { path: "owner.private@example.com", message: "x" },
        { path: "https://private.example/a?token=abc", message: "x" },
        { path: "blocks.0.body owner", message: "x" },
      ],
    });
    Object.assign(error, { code: "ENOTFOUND", cause: { code: "owner" } });
    const line = JSON.stringify(refusalDiagnosis("write", error, "SERVICE_TEMPORARILY_UNAVAILABLE"));
    expect(JSON.parse(line)).toEqual({ stage: "write", error_class: "ValidationError", pg_code: null, field_paths: ["hero.title"], tree_problem: null, code: "SERVICE_TEMPORARILY_UNAVAILABLE" });
    expect(line).not.toMatch(/@|https?:|token|owner/);
  });

  it("thrown non-errors (a string, null, a bare object) never crash the catch and log no value", () => {
    for (const thrown of ["owner.private@example.com", null, { message: "owner.private@example.com", code: "23505" }]) {
      const line = JSON.stringify(refusalDiagnosis("compose", thrown, "SERVICE_TEMPORARILY_UNAVAILABLE"));
      expect(line).not.toContain("owner.private");
    }
  });

  it("a refused compose logs exactly one line, with no tenant id, user id or brand name", async () => {
    const store = fakeStore();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
    store.payload.create.mockImplementation(async ({ collection, data }: { collection: string; data: Doc }) => {
      if (collection === "gateway-nonces") { store.nonces.push({ ...data }); return { ...data, id: "n" }; }
      throw Object.assign(new Error(`insert into pages for ${TENANT} by ${USER} (Lantern Room) failed`), { code: "40P01" });
    });
    const { response } = await compose(store, []);
    expect(response.status).toBe(503);
    const refused = errors.filter((row) => row.startsWith("[compose] refused"));
    expect(refused).toHaveLength(1);
    expect(JSON.parse(refused[0]!.slice("[compose] refused ".length))).toMatchObject({ pg_code: "40P01", code: "SERVICE_TEMPORARILY_UNAVAILABLE" });
    for (const line of errors) {
      expect(line).not.toContain(TENANT);
      expect(line).not.toContain(USER);
      expect(line).not.toContain("Lantern Room");
    }
    // The claim went back on the error path.
    expect(store.nonces).toEqual([]);
  });
});
