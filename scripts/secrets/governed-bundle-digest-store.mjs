/**
 * #4835 — the ONE place that knows where expected governed-bundle digests live.
 *
 * The automatic edge deploy compares each governed bundle's live SHA-256 digest
 * (as Supabase reports it) with the expected digest read here; the bundle
 * setter writes the expected digest here after Supabase confirms it. Callers
 * use only `readExpectedDigests` and `writeExpectedDigest`, so the storage can
 * be swapped (committed file, database table, ...) by editing this module
 * alone. Neither function prints a digest.
 *
 * Current storage: the committed file `supabase/governed-bundle-digests.json`
 *   { schema_version: 1, project_ref, bundles: { NAME: { sha256, field_names, recorded_at } } }
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_DIGEST_STORE = resolve(
  REPO_ROOT,
  "supabase",
  "governed-bundle-digests.json",
);
const SHA256_HEX = /^[0-9a-f]{64}$/;

export class DigestStoreError extends Error {
  constructor(code, details = []) {
    super(code);
    this.name = "DigestStoreError";
    this.code = code;
    this.details = [...new Set(details)].sort();
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Read the whole store. Returns the parsed document; shape is validated by the
 * consumer (`assertBundleDigest`), which fails closed on anything unexpected.
 * Throws `digest_store_unreadable` when the store cannot be read at all.
 */
export function readExpectedDigests({ path = DEFAULT_DIGEST_STORE } = {}) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new DigestStoreError("digest_store_unreadable");
  }
}

/** Record one bundle's confirmed digest and field names, atomically. */
export function writeExpectedDigest({
  bundleName,
  sha256,
  fieldNames,
  projectRef,
  path = DEFAULT_DIGEST_STORE,
  now = () => new Date(),
}) {
  if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
    throw new DigestStoreError("bundle_digest_invalid", [bundleName]);
  }
  const current = readExpectedDigests({ path });
  if (
    current?.schema_version !== 1 || current.project_ref !== projectRef ||
    !isRecord(current.bundles)
  ) throw new DigestStoreError("bundle_digest_manifest_invalid");
  current.bundles[bundleName] = {
    sha256,
    field_names: [...new Set(fieldNames)].sort(),
    recorded_at: now().toISOString(),
  };
  current.bundles = Object.fromEntries(
    Object.entries(current.bundles).sort(([a], [b]) => a.localeCompare(b)),
  );
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(current, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}
