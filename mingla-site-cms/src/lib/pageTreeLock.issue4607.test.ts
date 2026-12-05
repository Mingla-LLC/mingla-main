// MINGLA-INVARIANT: I-SITES-PAGE-TREE-SERIALIZED | issue #4607 | every page create, update or delete on a site holds that site's page-tree lock (a transaction advisory lock on the request's own transaction) from before it reads the tree until its transaction commits, so the stored tree always passes pageTreePaths and no two pages share an address.
/*
 * #4607 (spec comment 7440460609 §3, §4 tests 1-3 and 5) — on 2026-12-05 two
 * overlapping page writes on one site both read the page tree before either
 * committed, both passed, and two top-level `rooms` pages were stored. The
 * Pages hooks now take the site's page-tree lock FIRST, on the request's own
 * transaction session, and fail closed without one.
 * FAILS-ON-REVERT: without lockPageTree in enforcePage / protectPage no lock
 * statement runs before the tree read; without the fail-closed branch a
 * request with no transaction writes unlocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./gateway", () => ({
  verifyCoreRequest: vi.fn(async () => ({ site_id: SITE })),
  callCore: vi.fn(async () => { throw new Error("no Core call in this test"); }),
}));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { formatErrors, ValidationError, type PayloadRequest } from "payload";
import { Pages } from "../collections/Pages";
import { composeDeps, composeEndpoints } from "../endpoints/composeEndpoint";
import { lockPageTree, PAGE_TREE_LOCK_NAMESPACE } from "./pageTreeLock";

const TENANT = "46070000-0000-4000-8000-00000000a001";
const SITE = "46070000-0000-4000-8000-00000000a002";
const BRAND = "46070000-0000-4000-8000-00000000a003";
const USER = "46070000-0000-4000-8000-00000000a004";
const EVENT = "46070000-0000-4000-8000-00000000a005";
type Doc = Record<string, unknown>;

const dialect = new PgDialect();
const enforcePage = Pages.hooks!.beforeChange![0]!;
const protectPage = Pages.hooks!.beforeDelete![0]!;

const existing: Doc[] = [
  { id: "home", tenant: TENANT, slug: "", parent: null, kind: "standard", title: "Home", revision: 1 },
  { id: "rooms", tenant: TENANT, slug: "rooms", parent: null, kind: "standard", title: "Rooms", revision: 3 },
];

/** A request whose Payload records, in order, every lock statement and every read. */
function harness(options: { transaction?: "none" | "id-without-session" | "ok"; lockError?: unknown } = {}) {
  const events: string[] = [];
  const statements: { sql: string; params: unknown[] }[] = [];
  const execute = vi.fn(async (query: SQL) => {
    const rendered = dialect.sqlToQuery(query);
    statements.push(rendered);
    events.push(rendered.sql.includes("pg_advisory_xact_lock") ? "lock" : "set_timeout");
    if (options.lockError && rendered.sql.includes("pg_advisory_xact_lock")) throw options.lockError;
    return [];
  });
  const payload = {
    db: { sessions: options.transaction === "ok" || options.transaction === undefined ? { tx1: { db: { execute } } } : {} },
    find: vi.fn(async ({ where }: { where?: Doc }) => {
      const children = JSON.stringify(where).includes("parent");
      events.push(children ? "read_children" : "read_tree");
      const docs = children ? [] : existing;
      return { docs, totalDocs: docs.length };
    }),
    findByID: vi.fn(async ({ id }: { id: string }) => {
      events.push("read_page");
      return existing.find((page) => page.id === id);
    }),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
  const req = {
    user: { tenantId: TENANT },
    context: {},
    t: (key: string) => key,
    payload,
    ...(options.transaction === "none" ? {} : { transactionID: Promise.resolve("tx1") }),
  } as unknown as PayloadRequest;
  return { req, payload, events, statements, execute };
}

let errors: string[];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
});
afterEach(() => vi.restoreAllMocks());

describe("#4607 test 1 — the page-tree lock is taken before the tree is read", () => {
  it("create: SET LOCAL lock_timeout, then the site's advisory lock, then the tree read", async () => {
    const { req, events, statements } = harness();
    await enforcePage({ data: { title: "Story", slug: "story", revision: 1 }, req, operation: "create", originalDoc: undefined } as never);
    expect(events).toEqual(["set_timeout", "lock", "read_tree"]);
    expect(statements[0]!.sql).toBe("SET LOCAL lock_timeout = '10s'");
    expect(statements[1]!.sql).toMatch(/^select pg_advisory_xact_lock\(\$1::int4, hashtext\(\$2\)\)$/);
    expect(statements[1]!.params).toEqual([PAGE_TREE_LOCK_NAMESPACE, TENANT]);
  });

  it("update: locked before the revision check and before the tree read", async () => {
    const { req, events } = harness();
    const originalDoc = existing[1]!;
    await enforcePage({ data: { ...originalDoc, title: "Our rooms", revision: 3 }, req, operation: "update", originalDoc } as never);
    expect(events).toEqual(["set_timeout", "lock", "read_tree"]);

    // A stale revision is still refused, but only after the lock is held.
    const stale = harness();
    await expect(
      enforcePage({ data: { ...originalDoc, revision: 2 }, req: stale.req, operation: "update", originalDoc } as never),
    ).rejects.toThrow("REVISION_CONFLICT");
    expect(stale.events).toEqual(["set_timeout", "lock"]);
  });

  it("the lock runs on the request's own transaction session, never the pool", async () => {
    const { req, execute } = harness();
    const pool = vi.fn();
    (req.payload as unknown as { db: Doc }).db.execute = pool;
    await enforcePage({ data: { title: "Story", slug: "story", revision: 1 }, req, operation: "create", originalDoc: undefined } as never);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(pool).not.toHaveBeenCalled();
  });

  it("delete: protectPage locks before it reads the page or its children", async () => {
    const { req, events } = harness();
    await protectPage({ id: "rooms", req } as never);
    expect(events).toEqual(["set_timeout", "lock", "read_page", "read_children"]);
  });
});

describe("#4607 test 2 — no transaction session: fail closed, nothing read or written", () => {
  it.each(["none", "id-without-session"] as const)("transaction %s: SERVICE_TEMPORARILY_UNAVAILABLE, no find, no write", async (transaction) => {
    const { req, payload, events } = harness({ transaction });
    await expect(
      enforcePage({ data: { title: "Story", slug: "story", revision: 1 }, req, operation: "create", originalDoc: undefined } as never),
    ).rejects.toThrow("SERVICE_TEMPORARILY_UNAVAILABLE");
    await expect(protectPage({ id: "rooms", req } as never)).rejects.toThrow("SERVICE_TEMPORARILY_UNAVAILABLE");
    expect(events).toEqual([]);
    expect(payload.find).not.toHaveBeenCalled();
    expect(payload.findByID).not.toHaveBeenCalled();
    expect(payload.create).not.toHaveBeenCalled();
    expect(payload.update).not.toHaveBeenCalled();
    expect(payload.delete).not.toHaveBeenCalled();
    const logged = errors.filter((line) => line.startsWith("[pages] refused"));
    expect(logged).toHaveLength(2);
    expect(JSON.parse(logged[0]!.slice("[pages] refused ".length))).toEqual({ stage: "page_tree_lock", reason: "no_transaction" });
    for (const line of errors) expect(line).not.toContain(TENANT);
  });
});

describe("#4607 test 3 — a lock wait past the timeout is OPERATION_IN_PROGRESS, never a 500", () => {
  it("SQLSTATE 55P03 from the driver", async () => {
    const { req, events } = harness({ lockError: Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }) });
    await expect(
      enforcePage({ data: { title: "Story", slug: "story", revision: 1 }, req, operation: "create", originalDoc: undefined } as never),
    ).rejects.toThrow(/^OPERATION_IN_PROGRESS$/);
    expect(events).toEqual(["set_timeout", "lock"]);
  });

  it("SQLSTATE 55P03 wrapped by drizzle (DrizzleQueryError.cause)", async () => {
    const wrapped = Object.assign(new Error("Failed query: select pg_advisory_xact_lock"), { cause: { code: "55P03" } });
    const { req } = harness({ lockError: wrapped });
    await expect(lockPageTree(req, TENANT)).rejects.toThrow(/^OPERATION_IN_PROGRESS$/);
  });

  it("any other database error is passed on unchanged", async () => {
    const other = Object.assign(new Error("connection terminated"), { code: "08006" });
    const { req } = harness({ lockError: other });
    await expect(lockPageTree(req, TENANT)).rejects.toBe(other);
  });
});

describe("#4607 test 5 — a tree refusal names its rule in the compose log, with no values", () => {
  async function duplicateRefusal(): Promise<ValidationError> {
    const { req } = harness();
    try {
      await enforcePage({ data: { title: "Rooms again", slug: "rooms", revision: 1 }, req, operation: "create", originalDoc: undefined } as never);
    } catch (error) {
      return error as ValidationError;
    }
    throw new Error("expected a refusal");
  }

  it("enforcePage puts the problem code on the error, not in the response body", async () => {
    const error = await duplicateRefusal();
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.status).toBe(400);
    expect((error.cause as Doc).tree_problem).toBe("SLUG_DUPLICATE");
    expect(error.data).toEqual({ collection: "pages", errors: [{ path: "slug", message: "Another page already uses this address. Choose a different one." }] });
    expect(JSON.stringify(formatErrors(error))).not.toContain("tree_problem");
  });

  it("the compose refusal line carries tree_problem: SLUG_DUPLICATE", async () => {
    const refusal = await duplicateRefusal();
    const original = { ...composeDeps };
    composeDeps.schedule = () => undefined;
    composeDeps.libraryDeps = () => ({ fetchCover: async () => null, fetchStill: async () => null });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const nonces: Doc[] = [];
    const payload = {
      find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
        if (collection === "tenants") return { docs: [{ id: TENANT, core_site_id: SITE, core_brand_id: BRAND }] };
        if (collection === "gateway-nonces") return { docs: nonces.filter((row) => row.nonce === (where?.nonce as Doc).equals) };
        return { docs: [] };
      }),
      count: vi.fn(async () => ({ totalDocs: 0 })),
      create: vi.fn(async ({ collection, data }: { collection: string; data: Doc }) => {
        if (collection === "gateway-nonces") { nonces.push({ ...data }); return { ...data, id: "n" }; }
        if (collection === "pages") throw refusal;
        return { ...data, id: `${collection}-1` };
      }),
      update: vi.fn(async ({ data }: { data: Doc }) => data),
      delete: vi.fn(async () => ({ docs: [] })),
    };
    const raw = JSON.stringify({
      kind: "compose_from_plan", site_id: SITE, brand_id: BRAND, user_id: USER,
      plan: { offerings_selected: ["events"], venue_descriptor: null, story: null },
      brand: { name: "Lantern Room", tagline: null, bio: null, contact_email: null, city: null },
      review_drafts: true,
      design_pass: {
        design_key: "pop",
        plan: { offerings_selected: ["events"], story: null },
        answers: { value_points: null, faq: null, process_steps: null, quick_facts: null },
        address: null,
        facts: { upcoming: { trip: 0, event: 1, experience: 0 }, ended: { trip: 0, event: 0, experience: 0 }, next_offering: { event: EVENT }, bookable: { event: 1 }, public_ticket_tiers: 1, mingla_reviews: 0 },
      },
    });
    const req = { text: async () => raw, headers: new Headers(), payload, context: {}, user: null } as unknown as PayloadRequest;
    try {
      await composeEndpoints[0]!.handler(req);
    } finally {
      Object.assign(composeDeps, original);
    }
    const lines = errors.filter((line) => line.startsWith("[compose] refused"));
    expect(lines).toHaveLength(1);
    const logged = JSON.parse(lines[0]!.slice("[compose] refused ".length)) as Doc;
    expect(logged).toMatchObject({ stage: "write", error_class: "ValidationError", field_paths: ["slug"], tree_problem: "SLUG_DUPLICATE" });
    expect(lines[0]).not.toContain("Another page already uses this address");
    expect(lines[0]).not.toContain(TENANT);
  });
});
