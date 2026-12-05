import type { PayloadRequest } from "payload";
import { isClaimDuplicate } from "./designPass";

/*
 * #4607 — one piece of site work at a time, per site (spec comment 7429263691 §4.3).
 *
 * The same atomic claim Ari's design pass uses (designPass.ts claimDesignPass):
 * a row in `gateway-nonces`, whose `nonce` is UNIQUE in the database, so of two
 * requests racing for one key only one can create it. A claim carries its own
 * expiry: a claim left behind by a crash frees the site once it has expired (it
 * is cleared once and re-taken), and a release deletes only the row this
 * request wrote (matched by nonce AND expiry), so a newer claim survives.
 *
 * Keys: `compose:<tenantId>` (Build / Rebuild my pages, 120 s) and
 * `library-import:<tenantId>` (the brand and venue photos import, 240 s = the
 * route's maxDuration). No migration: the ledger already exists.
 */

export type SiteClaim = { nonce: string; expiresAt: string };

export const COMPOSE_CLAIM_TTL_MS = 120_000;
export const LIBRARY_IMPORT_CLAIM_TTL_MS = 240_000;

export function composeClaimKey(tenantId: string): string {
  return `compose:${tenantId}`;
}

export function libraryImportClaimKey(tenantId: string): string {
  return `library-import:${tenantId}`;
}

/**
 * Takes the claim, or answers null when a live claim holds it. A database error
 * that is not "already claimed" is thrown as SERVICE_TEMPORARILY_UNAVAILABLE
 * (the caller may simply try again).
 */
export async function claimSiteWork(
  req: PayloadRequest,
  key: string,
  ttlMs: number,
  operation: string,
  siteId: string,
  now: () => number = Date.now,
): Promise<SiteClaim | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const expiresAt = new Date(now() + ttlMs).toISOString();
    try {
      await req.payload.create({
        collection: "gateway-nonces",
        overrideAccess: true,
        data: {
          nonce: key,
          direction: "core_to_cms",
          site_id: siteId,
          operation_id: operation,
          expires_at: expiresAt,
        } as never,
      });
      return { nonce: key, expiresAt };
    } catch (error) {
      if (!isClaimDuplicate(error)) {
        console.error("[site-claim] claim failed", key.split(":")[0], errorClass(error));
        throw new Error("SERVICE_TEMPORARILY_UNAVAILABLE");
      }
    }
    // Held. A live claim means the work is running; an expired one was left
    // behind, so it is cleared once and the claim retried.
    let cleared = false;
    try {
      cleared = attempt === 0 && (await clearExpiredSiteClaim(req, key, now));
    } catch (error) {
      console.error("[site-claim] could not clear an expired claim", key.split(":")[0], errorClass(error));
      throw new Error("SERVICE_TEMPORARILY_UNAVAILABLE");
    }
    if (!cleared) return null;
  }
  return null;
}

/** Deletes the claim only if it has expired (the delete re-checks the expiry, so a fresh claim made meanwhile survives). */
async function clearExpiredSiteClaim(req: PayloadRequest, key: string, now: () => number): Promise<boolean> {
  const found = await req.payload.find({
    collection: "gateway-nonces", overrideAccess: true, depth: 0, limit: 1, pagination: false, where: { nonce: { equals: key } },
  });
  const expires = Date.parse(String((found.docs[0] as { expires_at?: unknown } | undefined)?.expires_at ?? ""));
  if (!Number.isFinite(expires) || expires > now()) return false;
  await req.payload.delete({
    collection: "gateway-nonces", overrideAccess: true, where: { nonce: { equals: key }, expires_at: { less_than: new Date(now()).toISOString() } },
  });
  return true;
}

/** Gives back only this request's own claim. Logged, never thrown: the work's own outcome still reaches the caller. */
export async function releaseSiteWork(req: PayloadRequest, claim: SiteClaim): Promise<void> {
  try {
    await req.payload.delete({
      collection: "gateway-nonces", overrideAccess: true, where: { nonce: { equals: claim.nonce }, expires_at: { equals: claim.expiresAt } },
    });
  } catch (error) {
    console.error("[site-claim] could not release the claim", claim.nonce.split(":")[0], errorClass(error));
  }
}

function errorClass(error: unknown): string {
  const name = (error as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  return typeof name === "string" ? name.slice(0, 60) : "unknown";
}
