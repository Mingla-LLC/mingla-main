/**
 * randomId / randomUuid — kept as aliases of the one secure ID owner (#4656).
 *
 * Both now always return a strict RFC 4122 v4 UUID (36 chars), which also
 * satisfies every text Idempotency-Key contract their prefixed callers feed
 * (ORCH-0787's 8..128 chars and `^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$`). With no
 * secure random source they throw `secure_random_unavailable`.
 */
import { newUuid } from "../lib/secureId";

export const randomId = (): string => newUuid();

/** UUID for server resources whose primary key is PostgreSQL uuid. */
export const randomUuid = (): string => newUuid();
