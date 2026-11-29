/**
 * #4656 — the ONE owner of secure random IDs in mingla-business.
 *
 * Hermes (the Host phone app's JS engine) has no `crypto.randomUUID`, and
 * `crypto.getRandomValues` exists only once `react-native-get-random-values`
 * has been installed (see ./secureRandomSafe, run at app entry by
 * ./installSecureRandom). Every hand-rolled fallback that used to live at the
 * call sites either built a value Postgres rejects as a uuid (the Blast send
 * failure) or used Math.random for idempotency keys.
 *
 * CONTRACT (decision D1 on #4656 — fail closed):
 * - `crypto.randomUUID` present (web, Node): used, and its output is checked.
 * - Otherwise an RFC 4122 v4 UUID is built from 16 `getRandomValues` bytes.
 * - Neither present: throws `Error("secure_random_unavailable")`. There is no
 *   Math.random fallback anywhere; callers surface the error to the host.
 *
 * Invariant I-4656-ONE-SECURE-ID-OWNER-HOST is enforced by
 * src/lib/__tests__/issue_4656_secure_id_owner.test.ts.
 */
import { ensureSecureRandom } from "./secureRandomSafe";

export const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * A fixed, well-formed UUID used by deep-link routes as a placeholder when
 * the route parameter is not a UUID (the screen then shows its not-found
 * state). Not random and never sent as an idempotency key.
 */
export const ROUTE_PLACEHOLDER_UUID = "00000000-0000-4000-8000-000000000000";

type SecureCrypto = {
  randomUUID?: () => string;
  getRandomValues?: <T extends ArrayBufferView | null>(array: T) => T;
};

function secureCrypto(): SecureCrypto | undefined {
  ensureSecureRandom();
  return (globalThis as { crypto?: SecureCrypto }).crypto;
}

/**
 * `react-native-get-random-values` installs `getRandomValues` even when the
 * binary lacks its native module, and only throws ("Native module not found")
 * when called. Map every such failure to the named error so callers never see
 * a raw native message (P3, #4656 rework).
 */
function fillRandom(cryptoValue: SecureCrypto, n: number): Uint8Array {
  try {
    return (cryptoValue.getRandomValues as NonNullable<SecureCrypto["getRandomValues"]>)(
      new Uint8Array(n),
    );
  } catch {
    throw new Error("secure_random_unavailable");
  }
}

/** `n` bytes from the platform's cryptographic source; throws when there is none. */
export function secureRandomBytes(n: number): Uint8Array {
  const cryptoValue = secureCrypto();
  if (typeof cryptoValue?.getRandomValues !== "function") {
    throw new Error("secure_random_unavailable");
  }
  return fillRandom(cryptoValue, n);
}

/** A strict lowercase RFC 4122 v4 UUID; throws `secure_random_unavailable`. */
export function newUuid(): string {
  const cryptoValue = secureCrypto();
  if (typeof cryptoValue?.randomUUID === "function") {
    const value = cryptoValue.randomUUID().toLowerCase();
    if (UUID_V4_PATTERN.test(value)) return value;
  }
  if (typeof cryptoValue?.getRandomValues !== "function") {
    throw new Error("secure_random_unavailable");
  }
  const bytes = fillRandom(cryptoValue, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
