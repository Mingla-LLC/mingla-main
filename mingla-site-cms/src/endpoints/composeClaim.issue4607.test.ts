/*
 * #4607 (spec comment 7429263691 §5 SC-3, SC-4; §7 test 2) — one compose per
 * site at a time. An owner who retries after Core stopped waiting started a
 * second compose over the first (the 01:12 and 01:13 runs). The second is now
 * turned away with OPERATION_IN_PROGRESS and writes nothing; the claim is given
 * back on success and on error; a claim left behind past its 120 s expiry is
 * cleared and the next compose proceeds; a release deletes only its own row.
 * FAILS-ON-REVERT: without the claim in composeDraft the second compose writes
 * pages and the menu (200, not 409).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/gateway", () => ({
  verifyCoreRequest: vi.fn(async () => ({ site_id: SITE })),
  callCore: vi.fn(async () => { throw new Error("no Core call in this test"); }),
}));

import type { PayloadRequest } from "payload";
import { composeDeps, composeEndpoints } from "./composeEndpoint";
import { claimSiteWork, composeClaimKey, COMPOSE_CLAIM_TTL_MS, releaseSiteWork } from "../lib/siteClaims";

const SITE = "46070000-0000-4000-8000-00000000d001";
const BRAND = "46070000-0000-4000-8000-00000000d002";
const USER = "46070000-0000-4000-8000-00000000d003";
const TENANT = "46070000-0000-4000-8000-00000000d004";
const EVENT = "46070000-0000-4000-8000-00000000d005";
type Doc = Record<string, unknown>;

function fakeStore() {
  const pages: Doc[] = [];
  const navigation: Doc[] = [];
  const nonces: Doc[] = [];
  const writes: string[] = [];
  let failPages = false;
  let nextId = 1;
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
      let docs: Doc[] = [];
      if (collection === "tenants") docs = [{ id: TENANT, core_site_id: SITE, core_brand_id: BRAND }];
      else if (collection === "pages") docs = pages;
      else if (collection === "navigation") docs = navigation;
      else if (collection === "media") docs = [{ id: "m-ready", tenant: TENANT, state: "READY", kind: "image" }];
      else if (collection === "gateway-nonces") docs = nonces.filter((row) => row.nonce === (where?.nonce as Doc | undefined)?.equals);
      return { docs, totalDocs: docs.length };
    }),
    count: vi.fn(async () => ({ totalDocs: 0 })),
    create: vi.fn(async ({ collection, data }: { collection: string; data: Doc }) => {
      if (collection === "gateway-nonces") {
        if (nonces.some((row) => row.nonce === data.nonce)) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
        nonces.push({ ...data });
        return { ...data, id: `nonce-${nextId++}` };
      }
      writes.push(collection);
      if (collection === "pages" && failPages) throw new TypeError("boom");
      const stored = { ...data, id: `${collection}-${nextId++}` };
      if (collection === "pages") pages.push(stored);
      if (collection === "navigation") navigation.push(stored);
      return stored;
    }),
    update: vi.fn(async ({ collection, id, data }: { collection: string; id: string; data: Doc }) => {
      writes.push(collection);
      const list = collection === "pages" ? pages : navigation;
      const index = list.findIndex((doc) => String(doc.id) === String(id));
      list[index] = { ...list[index], ...data };
      return list[index];
    }),
    delete: vi.fn(async ({ collection, where }: { collection: string; where: Doc }) => {
      if (collection !== "gateway-nonces") return { docs: [] };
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
  return { payload, pages, nonces, writes, failPagesOnce: () => { failPages = true; } };
}

function body(): Doc {
  return {
    kind: "compose_from_plan",
    site_id: SITE,
    brand_id: BRAND,
    user_id: USER,
    plan: { offerings_selected: ["events"], venue_descriptor: null, story: { who: "Friends", why: "A quiet room" } },
    brand: { name: "Harmattan Club", tagline: null, bio: null, contact_email: null, city: "Lagos" },
    review_drafts: true,
    design_pass: {
      design_key: "pop",
      plan: { offerings_selected: ["events"], story: { who: "Friends", why: "A quiet room" } },
      answers: { value_points: null, faq: null, process_steps: null, quick_facts: null },
      address: null,
      facts: {
        upcoming: { trip: 0, event: 2, experience: 0 },
        ended: { trip: 0, event: 0, experience: 0 },
        next_offering: { event: EVENT },
        bookable: { event: 1 },
        public_ticket_tiers: 1,
        mingla_reviews: 0,
      },
    },
  };
}

async function compose(store: ReturnType<typeof fakeStore>) {
  const raw = JSON.stringify(body());
  const req = { text: async () => raw, headers: new Headers(), payload: store.payload, context: {}, user: null } as unknown as PayloadRequest;
  const response = await composeEndpoints[0]!.handler(req);
  return { response, json: await response.json() as Doc };
}

const original = { ...composeDeps };
let clock: number;
beforeEach(() => {
  clock = Date.parse("2026-12-05T01:12:00.000Z");
  composeDeps.now = () => clock;
  composeDeps.schedule = () => undefined;
  composeDeps.libraryDeps = () => ({ fetchCover: async () => null, fetchStill: async () => null });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  Object.assign(composeDeps, original);
  vi.restoreAllMocks();
});

describe("#4607 SC-3 — a second compose while one runs is turned away", () => {
  it("answers 409 OPERATION_IN_PROGRESS and writes no page, menu or media", async () => {
    const store = fakeStore();
    // The first compose holds the claim (taken 10 s ago, still live).
    store.nonces.push({ nonce: composeClaimKey(TENANT), expires_at: new Date(clock - 10_000 + COMPOSE_CLAIM_TTL_MS).toISOString() });
    const { response, json } = await compose(store);
    expect(response.status).toBe(409);
    expect((json.error as Doc).code).toBe("OPERATION_IN_PROGRESS");
    expect(store.writes).toEqual([]);
    // The first compose's claim is left alone.
    expect(store.nonces).toHaveLength(1);
  });
});

describe("#4607 SC-4 — the claim is given back, and an expired one is cleared", () => {
  it("is released after a successful compose (the next compose proceeds)", async () => {
    const store = fakeStore();
    expect((await compose(store)).response.status).toBe(200);
    expect(store.nonces).toEqual([]);
    expect((await compose(store)).response.status).toBe(200);
  });

  it("is released when the compose throws", async () => {
    const store = fakeStore();
    store.failPagesOnce();
    const { response } = await compose(store);
    expect(response.status).toBe(503);
    expect(store.nonces).toEqual([]);
  });

  it("a claim older than its 120 s expiry is cleared and the compose proceeds", async () => {
    const store = fakeStore();
    store.nonces.push({ nonce: composeClaimKey(TENANT), expires_at: new Date(clock - 1).toISOString() });
    const { response } = await compose(store);
    expect(response.status).toBe(200);
    expect(store.nonces).toEqual([]);
  });

  it("a release deletes only its own row: a newer claim with another expiry survives", async () => {
    const store = fakeStore();
    const req = { payload: store.payload } as unknown as PayloadRequest;
    const mine = await claimSiteWork(req, composeClaimKey(TENANT), COMPOSE_CLAIM_TTL_MS, "compose_from_plan", SITE, () => clock);
    expect(mine).not.toBeNull();
    // My claim ran past its expiry; another compose cleared it and took the key.
    clock += COMPOSE_CLAIM_TTL_MS + 1;
    const theirs = await claimSiteWork(req, composeClaimKey(TENANT), COMPOSE_CLAIM_TTL_MS, "compose_from_plan", SITE, () => clock);
    expect(theirs).not.toBeNull();
    await releaseSiteWork(req, mine!);
    expect(store.nonces.map((row) => row.expires_at)).toEqual([theirs!.expiresAt]);
  });

  it("a database error that is not 'already claimed' is SERVICE_TEMPORARILY_UNAVAILABLE, not a silent pass", async () => {
    const store = fakeStore();
    store.payload.create.mockImplementationOnce(async () => { throw Object.assign(new Error("connection reset"), { code: "08006" }); });
    const { response, json } = await compose(store);
    expect(response.status).toBe(503);
    expect((json.error as Doc).code).toBe("SERVICE_TEMPORARILY_UNAVAILABLE");
    expect(store.writes).toEqual([]);
  });
});
