/*
 * #4607 tester — adversarial checks on the page-tree lock (spec comment
 * 7440460609 §3.1-§3.2) that the implementor's suite does not pin:
 *  - every shape Payload 3.92 gives `req.transactionID` (an in-flight Promise,
 *    a resolved string, a numeric id) finds the session; a Promise that
 *    resolves to nothing fails closed;
 *  - the lock key is the tenant whose tree is read and written: a write that
 *    names another tenant is refused by bindRequestTenant after the lock, so
 *    a site's tree is never checked under another site's lock;
 *  - the tenant id is a bound parameter, never spliced into SQL text;
 *  - a deadlock (40P01) or serialization error is passed on unchanged (only
 *    55P03 becomes OPERATION_IN_PROGRESS);
 *  - a refused delete with no session reads nothing.
 * FAILS-ON-REVERT: dropping `await` on req.transactionID, keying sessions by
 * the raw value, or locking on a tenant other than requestTenant fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { PayloadRequest } from "payload";
import { Pages } from "../collections/Pages";
import { lockPageTree, PAGE_TREE_LOCK_NAMESPACE } from "./pageTreeLock";

const TENANT = "46071111-0000-4000-8000-00000000b001";
const OTHER = "46071111-0000-4000-8000-00000000b009";
type Doc = Record<string, unknown>;
const dialect = new PgDialect();
const hooks = Pages.hooks!.beforeChange!;
const protectPage = Pages.hooks!.beforeDelete![0]!;

function request(transactionID: unknown, sessionKey: string | null, user: Doc = { tenantId: TENANT, rank: 50 }) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const execute = vi.fn(async (query: SQL) => {
    statements.push(dialect.sqlToQuery(query));
    return [];
  });
  const find = vi.fn(async () => ({ docs: [{ id: "home", tenant: TENANT, slug: "", parent: null, kind: "standard", revision: 1 }], totalDocs: 1 }));
  const findByID = vi.fn(async () => ({ id: "p", slug: "p", tenant: TENANT }));
  const req = {
    user,
    context: {},
    t: (key: string) => key,
    payload: { db: { sessions: sessionKey === null ? {} : { [sessionKey]: { db: { execute } } } }, find, findByID },
    transactionID,
  } as unknown as PayloadRequest;
  return { req, statements, execute, find, findByID };
}

let errors: string[];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
});
afterEach(() => vi.restoreAllMocks());

describe("#4607 tester — every transactionID shape Payload 3.92 uses finds the session", () => {
  const shapes: [string, () => unknown, string][] = [
    ["an in-flight Promise (initTransaction before it resolves)", () => Promise.resolve("uuid-1"), "uuid-1"],
    ["a resolved string id", () => "uuid-2", "uuid-2"],
    ["a numeric id (sessions are keyed by its string)", () => 7, "7"],
  ];
  it.each(shapes)("%s", async (_label, id, key) => {
    const { req, statements, execute } = request(id(), key);
    await lockPageTree(req, TENANT);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(statements[1]!.params).toEqual([PAGE_TREE_LOCK_NAMESPACE, TENANT]);
  });

  it("a Promise that resolves to null (the adapter opened no transaction) fails closed", async () => {
    const { req, execute } = request(Promise.resolve(null), "null");
    await expect(lockPageTree(req, TENANT)).rejects.toThrow("SERVICE_TEMPORARILY_UNAVAILABLE");
    expect(execute).not.toHaveBeenCalled();
  });

  it("a committed (stale) id whose session is gone fails closed instead of writing unlocked on the pool", async () => {
    const { req, execute } = request("committed-id", "another-live-id");
    await expect(lockPageTree(req, TENANT)).rejects.toThrow("SERVICE_TEMPORARILY_UNAVAILABLE");
    expect(execute).not.toHaveBeenCalled();
    expect(errors.some((line) => line.includes("\"no_transaction\""))).toBe(true);
  });
});

describe("#4607 tester — the locked tenant is the tenant whose tree is checked and written", () => {
  it("the lock and the tree read both use the session's tenant; naming another tenant is refused before any write", async () => {
    const { req, statements, find } = request(Promise.resolve("t1"), "t1");
    let data: Doc = { title: "Story", slug: "story", kind: "standard", blocks: [], revision: 1, tenant: OTHER };
    const run = async () => {
      for (const hook of hooks) data = ((await hook({ data, req, operation: "create", originalDoc: undefined, context: {} } as never)) ?? data) as Doc;
    };
    await expect(run()).rejects.toThrow("FORBIDDEN");
    expect(statements[1]!.params).toEqual([PAGE_TREE_LOCK_NAMESPACE, TENANT]);
    expect(JSON.stringify((find.mock.calls[0] as unknown[])[0])).toContain(TENANT);
    expect(JSON.stringify((find.mock.calls[0] as unknown[])[0])).not.toContain(OTHER);
  });

  it("an update of another tenant's stored page is refused after the lock (stored tenant mismatch)", async () => {
    const { req } = request(Promise.resolve("t2"), "t2");
    const originalDoc = { id: "x", tenant: OTHER, slug: "x", parent: null, kind: "standard", title: "X", revision: 1 };
    let data: Doc = { ...originalDoc, tenant: undefined, title: "Y" };
    const run = async () => {
      for (const hook of hooks) data = ((await hook({ data, req, operation: "update", originalDoc, context: {} } as never)) ?? data) as Doc;
    };
    await expect(run()).rejects.toThrow("FORBIDDEN");
  });

  it("the tenant id is a bound parameter, never spliced into the SQL text", async () => {
    const { req, statements } = request("t3", "t3");
    await lockPageTree(req, TENANT);
    for (const statement of statements) expect(statement.sql).not.toContain(TENANT);
    expect(statements[0]!.params).toEqual([]);
  });
});

describe("#4607 tester — only a lock timeout becomes OPERATION_IN_PROGRESS", () => {
  it.each(["40P01", "40001", "57014", "08006"])("SQLSTATE %s passes through unchanged", async (code) => {
    const { req, execute } = request("t4", "t4");
    const failure = Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("db"), { code }) });
    execute.mockImplementation(async (query: SQL) => {
      if (dialect.sqlToQuery(query).sql.includes("pg_advisory_xact_lock")) throw failure;
      return [];
    });
    await expect(lockPageTree(req, TENANT)).rejects.toBe(failure);
  });

  it("55P03 raised by the SET LOCAL itself is also OPERATION_IN_PROGRESS (no raw 500)", async () => {
    const { req, execute } = request("t5", "t5");
    execute.mockImplementation(async () => { throw Object.assign(new Error("x"), { code: "55P03" }); });
    await expect(lockPageTree(req, TENANT)).rejects.toThrow("OPERATION_IN_PROGRESS");
  });
});

describe("#4607 tester — a delete with no session reads nothing", () => {
  it("protectPage with a stale id: no findByID, no children read", async () => {
    const { req, find, findByID } = request("stale", null);
    await expect(protectPage({ id: "p", req } as never)).rejects.toThrow("SERVICE_TEMPORARILY_UNAVAILABLE");
    expect(findByID).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
  });
});
