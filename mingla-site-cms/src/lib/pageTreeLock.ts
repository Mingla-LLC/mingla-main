// The same drizzle `sql` that @payloadcms/db-postgres re-exports (one drizzle-orm copy in this tree).
import { sql } from "drizzle-orm";
import type { PayloadRequest } from "payload";

/*
 * #4607 — I-SITES-PAGE-TREE-SERIALIZED (spec comment 7440460609 §2, §3.1).
 *
 * The page hooks read a site's whole page tree, check it in memory, then let
 * the write go ahead. Two overlapping writes on one site both read the tree
 * before either committed, so both passed: on 2026-12-05 two top-level
 * `rooms` pages were stored 344 ms apart and the site refused every later
 * page write.
 *
 * Every page create, update and delete now takes this site's page-tree lock
 * on the request's OWN transaction, before it reads the tree. The lock is a
 * transaction-level advisory lock, so it is held until that transaction
 * commits or rolls back: the next writer on the site waits, then reads the
 * tree with the first writer's page in it (READ COMMITTED takes a new
 * snapshot per statement).
 *
 * Fail closed: a request with no transaction session never writes unlocked.
 * A wait longer than the lock timeout is OPERATION_IN_PROGRESS (409), never
 * a 500.
 */

/** Fixed advisory-lock namespace ("page tree"); the two-int4 key space keeps it apart from single-key locks. */
export const PAGE_TREE_LOCK_NAMESPACE = 0x5174;
/** How long a page write waits for another write on the same site. */
export const PAGE_TREE_LOCK_TIMEOUT = "10s";
const LOCK_NOT_AVAILABLE = "55P03";

type ExecutableSession = { db?: { execute?: (query: unknown) => Promise<unknown> } };

function sqlState(error: unknown): string | null {
  // node-postgres errors carry `code`; drizzle wraps them (DrizzleQueryError.cause).
  for (let current = error, depth = 0; current && typeof current === "object" && depth < 4; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

export async function lockPageTree(req: PayloadRequest, tenantId: string): Promise<void> {
  const transactionId = req.transactionID ? await req.transactionID : null;
  const sessions = (req.payload?.db as { sessions?: Record<string, ExecutableSession> } | undefined)?.sessions;
  const session = transactionId !== null && transactionId !== undefined ? sessions?.[String(transactionId)] : undefined;
  const execute = session?.db?.execute?.bind(session.db);
  if (!execute) {
    console.error("[pages] refused", JSON.stringify({ stage: "page_tree_lock", reason: "no_transaction" }));
    throw new Error("SERVICE_TEMPORARILY_UNAVAILABLE");
  }
  try {
    // SET LOCAL lasts until this transaction ends; it bounds the wait below.
    await execute(sql.raw(`SET LOCAL lock_timeout = '${PAGE_TREE_LOCK_TIMEOUT}'`));
    await execute(sql`select pg_advisory_xact_lock(${PAGE_TREE_LOCK_NAMESPACE}::int4, hashtext(${tenantId}))`);
  } catch (error) {
    if (sqlState(error) === LOCK_NOT_AVAILABLE) throw new Error("OPERATION_IN_PROGRESS");
    throw error;
  }
}
