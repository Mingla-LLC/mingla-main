#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEACTIVATING_RECOVERY_CODES,
  INVENTORY_INVALID_RULES,
  SITES_BUCKETS,
  TENANT_DOCUMENTS_SQL,
  callCore,
  coreConfigFromEnv,
  encryptBundle,
  encryptionKeyFromEnv,
  fail,
  getObject,
  isEphemeralObject,
  listBucket,
  postgresEnvFromUrl,
  requireUuid,
  requiredEnv,
  resolveObjectOwner,
  safeCliFailure,
  sha256Bytes,
  stableJson,
  storageConfigFromEnv,
  timestampsRepresentSameInstant,
  validateCmsDatabaseUrl,
  validateManagementBackupResponse,
  validateManagementProjectResponse,
  validateManifest,
  validateObjectIdentity,
  validateRecoveryStateResponse,
  validateProtectionResponse,
  validateReadinessResponse,
  writePlainBundle,
  writeSafeResult,
} from "./lib/sites-ops.mjs";

export { INVENTORY_INVALID_RULES };

/** Every object the backup keeps: a bucket's listing minus ephemeral style previews. */
async function listBackedUpObjects(config, bucket, fetchImpl) {
  return (await listBucket(config, bucket, fetchImpl))
    .filter((object) => !isEphemeralObject(bucket, object.key));
}

const INVENTORY_SQL = String.raw`
SELECT json_build_object(
  'tenants', COALESCE((
    SELECT json_agg(json_build_object(
      'tenant_id', tenant.id,
      'site_id', tenant.core_site_id,
      'documents', ${TENANT_DOCUMENTS_SQL}
    ) ORDER BY tenant.id)
    FROM sites_cms.tenants tenant
  ), '[]'::json),
  'media', COALESCE((
    SELECT json_agg(json_build_object(
      'tenant_id', tenant_id,
      'media_id', id,
      'state', state,
      'kind', kind,
      'quarantine_key', quarantine_key,
      'approved_master_key', approved_master_key,
      'rendition_manifest', rendition_manifest,
      'recovery_until', recovery_until
    ) ORDER BY id)
    FROM sites_cms.media
  ), '[]'::json),
  'publications', COALESCE((
    SELECT json_agg(json_build_object(
      'tenant_id', tenant_id,
      'status', status,
      'artifact_key', artifact_key,
      'artifact_digest', artifact_digest
    ) ORDER BY id)
    FROM sites_cms.publication_jobs
  ), '[]'::json),
  'counts', json_build_object(
    'tenants', (SELECT count(*) FROM sites_cms.tenants),
    'documents',
      (SELECT count(*) FROM sites_cms.pages) +
      (SELECT count(*) FROM sites_cms.media) +
      (SELECT count(*) FROM sites_cms.navigation) +
      (SELECT count(*) FROM sites_cms.footer) +
      (SELECT count(*) FROM sites_cms.site_settings) +
      (SELECT count(*) FROM sites_cms.publication_jobs)
  )
);`;

const BUNDLE_SIZE_WARNING_BYTES = 1.5 * 1024 * 1024 * 1024;

function runCommand(command, args, env, spawn = spawnSync) {
  const result = spawn(command, args, {
    encoding: "utf8",
    env: {
      ...postgresEnvFromUrl(env.SITES_CMS_DATABASE_URL, env),
      PGAPPNAME: "mingla-sites-backup-v1",
      PGCONNECT_TIMEOUT: "15",
    },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) fail("DATABASE_COMMAND_FAILED");
  return String(result.stdout || "");
}

function verifyPostgres17(env, spawn) {
  for (const command of ["pg_dump", "psql"]) {
    const output = runCommand(command, ["--version"], env, spawn);
    if (!/\(PostgreSQL\) 17\./.test(output)) fail("POSTGRES_17_REQUIRED");
  }
}

/*
 * #4607 — the details every inventory rejection carries: which rule, which row
 * kind, which row (UUID only) and which reference field. `safeCliFailureLine`
 * prints them through an allowlist; nothing here is ever a key or digest.
 */
function inventoryDetails(rule, { row = "inventory", id = null, field = null } = {}) {
  return { rule, row, id, field };
}

function inventoryInvalid(rule, context) {
  fail("DATABASE_INVENTORY_INVALID", inventoryDetails(rule, context));
}

const emptyValue = (value) => value === null || value === undefined || value === "";

/*
 * #4607 — a deleted media row with nothing left in storage. Two writers in
 * mingla-site-cms/src/lib/mediaPipeline.ts make it, and both are pinned by
 * scripts/sites/__tests__/issue_4607_backup_inventory_rules.test.mjs:
 *   - `existingReadyCopy` (#4572 D12) tombstones a never-processed repeated
 *     upload: no kind, no manifest, no keys (recovery_until stamped "now").
 *   - `runRetentionSweep` purges a deleted photo after its 30 days: it keeps
 *     its kind but loses manifest, approved key and recovery_until.
 * Exactly those shapes and nothing wider: a row with a kind whose recovery
 * date is still set was processed and is still in its recovery window, so a
 * missing manifest there is an error.
 */
export function isTombstoneWithNothingStored(media) {
  return media?.state === "TOMBSTONED" &&
    (media.rendition_manifest === null || media.rendition_manifest === undefined) &&
    emptyValue(media.approved_master_key) &&
    emptyValue(media.quarantine_key) &&
    (
      media.kind === null || media.kind === undefined ||
      media.recovery_until === null || media.recovery_until === undefined
    );
}

export function readDatabaseInventory(env, spawn) {
  const output = runCommand(
    "psql",
    ["-X", "--no-psqlrc", "--tuples-only", "--no-align", "--command", INVENTORY_SQL],
    env,
    spawn,
  ).trim();
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    inventoryInvalid("INVENTORY_JSON_UNPARSEABLE");
  }
  if (
    !value || !Array.isArray(value.tenants) || !Array.isArray(value.media) ||
    !Array.isArray(value.publications) || !value.counts ||
    !Number.isSafeInteger(Number(value.counts.tenants)) ||
    !Number.isSafeInteger(Number(value.counts.documents))
  ) inventoryInvalid("INVENTORY_SHAPE");
  value.counts.tenants = Number(value.counts.tenants);
  value.counts.documents = Number(value.counts.documents);
  for (const tenant of value.tenants) {
    tenant.documents = Number(tenant?.documents);
    if (!Number.isSafeInteger(tenant.documents) || tenant.documents < 0) {
      inventoryInvalid("TENANT_DOCUMENTS_NOT_COUNT", {
        row: "tenant",
        id: typeof tenant?.tenant_id === "string" ? tenant.tenant_id : null,
      });
    }
  }
  return value;
}

/*
 * #2830 — the database holds every brand's tenant. Each tenant must carry its
 * own valid, unique site id, and `siteId` (the site this job signs for) must be
 * one of them. Every row and every key is then checked against ITS OWN tenant,
 * so a row in an unknown tenant or a key under another tenant still fails closed.
 */
export function buildReferenceMap(inventory, siteId) {
  const tenantsById = new Map();
  const siteIds = new Set();
  for (const row of inventory.tenants) {
    const tenantId = requireUuid(row?.tenant_id, "DATABASE_SITE_SCOPE_MISMATCH");
    const rowSiteId = requireUuid(row?.site_id, "DATABASE_SITE_SCOPE_MISMATCH");
    if (tenantsById.has(tenantId) || siteIds.has(rowSiteId)) {
      fail("DATABASE_SITE_SCOPE_MISMATCH");
    }
    siteIds.add(rowSiteId);
    tenantsById.set(tenantId, { ...row, tenant_id: tenantId, site_id: rowSiteId });
  }
  const tenants = [...tenantsById.values()];
  const signingTenant = tenants.find((tenant) => tenant.site_id === siteId);
  if (!signingTenant) fail("DATABASE_PILOT_TENANT_MISSING");
  const ownerOf = (row) => {
    const owner = tenantsById.get(String(row.tenant_id));
    if (!owner) fail("DATABASE_SITE_SCOPE_MISMATCH");
    return owner;
  };
  const references = new Map();
  const add = (
    owner,
    bucket,
    key,
    state,
    expectedDigest = null,
    expectedBytes = null,
    optionalPresence = false,
    context = {},
  ) => {
    if (key === null || key === undefined || key === "") return;
    if (typeof key !== "string") inventoryInvalid("REF_KEY_NOT_STRING", context);
    if (expectedDigest !== null && !/^[0-9a-f]{64}$/.test(expectedDigest)) {
      inventoryInvalid("REF_DIGEST_INVALID", context);
    }
    if (
      expectedBytes !== null &&
      (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1)
    ) inventoryInvalid("REF_BYTES_INVALID", context);
    validateObjectIdentity(bucket, key, owner.site_id, owner.tenant_id);
    const identity = `${bucket}/${key}`;
    const previous = references.get(identity);
    if (
      previous &&
      (previous.expected_digest !== expectedDigest ||
        previous.expected_bytes !== expectedBytes)
    ) fail("DATABASE_INVENTORY_CONFLICT", inventoryDetails("REF_CONFLICT", context));
    references.set(identity, {
      state: previous && previous.state !== state
        ? `${previous.state}+${state}`
        : state,
      expected_digest: expectedDigest,
      expected_bytes: expectedBytes,
      optional_presence: previous
        ? previous.optional_presence === true && optionalPresence
        : optionalPresence,
    });
  };
  for (const media of inventory.media) {
    const owner = ownerOf(media);
    const mediaId = requireUuid(
      String(media.media_id),
      "DATABASE_INVENTORY_INVALID",
      inventoryDetails("MEDIA_ID_NOT_UUID", { row: "media" }),
    );
    const row = { row: "media", id: mediaId };
    // #4607 — a deleted row with nothing stored owns no object: no references.
    if (isTombstoneWithNothingStored(media)) continue;
    const state = String(media.state || "UNKNOWN").slice(0, 32);
    add(
      owner,
      "sites-media-quarantine",
      media.quarantine_key,
      `media:${state}`,
      null,
      null,
      state === "UPLOADING",
      { ...row, field: "quarantine" },
    );
    const manifest = media.rendition_manifest;
    // #2830 — a stream video lives on the stream service: READY with nothing
    // in Sites storage is its normal state. It must also hold no object here.
    if (media.kind === "stream_video") {
      if (manifest !== null && manifest !== undefined || media.approved_master_key) {
        inventoryInvalid("STREAM_VIDEO_HOLDS_OBJECT", row);
      }
      continue;
    }
    if (
      ["READY", "TOMBSTONED"].includes(state) &&
      (!manifest || typeof manifest !== "object" || Array.isArray(manifest))
    ) inventoryInvalid("READY_WITHOUT_MANIFEST", row);
    if (manifest !== null && manifest !== undefined) {
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
        inventoryInvalid("MANIFEST_NOT_OBJECT", row);
      }
      if (
        !manifest.master || typeof manifest.master !== "object" ||
        manifest.master.key !== media.approved_master_key
      ) inventoryInvalid("MASTER_KEY_MISMATCH", { ...row, field: "master" });
      add(
        owner,
        "sites-media-approved",
        manifest.master.key,
        `media:${state}`,
        manifest.master.digest,
        manifest.master.bytes,
        false,
        { ...row, field: "master" },
      );
      if (state === "TOMBSTONED") {
        add(
          owner,
          "sites-media-recovery",
          `recovery/${owner.tenant_id}/${manifest.master.key.slice("approved/".length)}`,
          `media:${state}`,
          manifest.master.digest,
          manifest.master.bytes,
          false,
          { ...row, field: "master" },
        );
      }
      if (manifest.renditions !== undefined && !Array.isArray(manifest.renditions)) {
        inventoryInvalid("RENDITIONS_NOT_LIST", row);
      }
      for (const [index, rendition] of (manifest.renditions || []).entries()) {
        const renditionRow = { ...row, field: `rendition[${index}]` };
        add(
          owner,
          "sites-media-approved",
          rendition?.key,
          `media:${state}`,
          rendition?.digest,
          rendition?.bytes,
          false,
          renditionRow,
        );
        if (state === "TOMBSTONED") {
          add(
            owner,
            "sites-media-recovery",
            `recovery/${owner.tenant_id}/${String(rendition?.key || "").slice("approved/".length)}`,
            `media:${state}`,
            rendition?.digest,
            rendition?.bytes,
            false,
            renditionRow,
          );
        }
      }
    } else if (media.approved_master_key) {
      inventoryInvalid("APPROVED_KEY_WITHOUT_MANIFEST", row);
    }
  }
  for (const publication of inventory.publications) {
    const owner = ownerOf(publication);
    // The inventory carries no publication id today; one is named only when
    // present and a UUID, so the printed line never carries anything else.
    const publicationRow = {
      row: "publication",
      id: typeof publication.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(publication.id)
        ? publication.id
        : null,
    };
    if (
      String(publication.status) === "published" &&
      (!publication.artifact_key || !publication.artifact_digest)
    ) inventoryInvalid("PUBLISHED_WITHOUT_ARTIFACT", publicationRow);
    add(
      owner,
      "sites-publication-artifacts",
      publication.artifact_key,
      `publication:${String(publication.status || "unknown").slice(0, 32)}`,
      publication.artifact_digest || null,
      null,
      false,
      { ...publicationRow, field: "artifact" },
    );
  }
  return { references, tenantId: signingTenant.tenant_id, tenants };
}

export function assertReferenceIntegrity(references, downloaded) {
  for (const [identity, reference] of references) {
    const object = downloaded.get(identity);
    if (!object) {
      if (reference.optional_presence === true) continue;
      fail("REFERENCED_OBJECT_MISSING");
    }
    if (
      reference.expected_digest !== null &&
      object.sha256 !== reference.expected_digest
    ) fail("REFERENCED_OBJECT_DIGEST_MISMATCH");
    if (
      reference.expected_bytes !== null &&
      object.bytes !== reference.expected_bytes
    ) fail("REFERENCED_OBJECT_SIZE_MISMATCH");
  }
}

async function readManagementProject(env, fetchImpl, now) {
  const projectRef = requiredEnv(env, "SITES_CMS_PROJECT_REF");
  const token = requiredEnv(env, "SUPABASE_MANAGEMENT_TOKEN");
  const response = await fetchImpl(
    `https://api.supabase.com/v1/projects/${projectRef}`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        "user-agent": "Mingla-Sites-Backup/1.0",
      },
    },
  );
  if (!response.ok) fail("PROJECT_API_FAILED");
  const value = await response.json().catch(() => null);
  return validateManagementProjectResponse(value, projectRef, now);
}

async function readManagementBackup(env, fetchImpl, now, project) {
  const projectRef = requiredEnv(env, "SITES_CMS_PROJECT_REF");
  const token = requiredEnv(env, "SUPABASE_MANAGEMENT_TOKEN");
  const response = await fetchImpl(
    `https://api.supabase.com/v1/projects/${projectRef}/database/backups`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        "user-agent": "Mingla-Sites-Backup/1.0",
      },
    },
  );
  if (!response.ok) fail("DATABASE_BACKUP_API_FAILED");
  const value = await response.json().catch(() => null);
  return validateManagementBackupResponse(value, {
    now,
    projectCreatedAt: project.created_at,
  });
}

// #3628 — one definition, reachable by BOTH the in-process path below and the
// workflow's `deactivate` job. While this set was private to this file the job
// could not consult it, so it fell back to "the run failed" and took a live
// site down on a transient transport error. See
// DEACTIVATING_RECOVERY_CODES in lib/sites-ops.mjs.
const DEACTIVATING_BACKUP_CODES = DEACTIVATING_RECOVERY_CODES;

/*
 * #2829 — a backup that proves recovery readiness is violated ALERTS; it never
 * takes a site down (Seth 2026-10-12 D1: hold-and-page). The old signed pilot
 * deactivation is gone: Core records the recovery state and pages, and every
 * published site keeps resolving.
 */
export async function alertForBackupFailure({
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
  error,
} = {}) {
  if (!error || !DEACTIVATING_BACKUP_CODES.has(error.code)) return false;
  return alertRecoveryFailure({ env, fetchImpl, now });
}

function recoveryOperationId(env) {
  const repository = requiredEnv(env, "GITHUB_REPOSITORY");
  const runId = requiredEnv(env, "GITHUB_RUN_ID");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !/^[0-9]+$/.test(runId)) {
    fail("INVALID_RECOVERY_RUN_IDENTITY");
  }
  const bytes = Buffer.from(sha256Bytes(Buffer.from(
    `mingla-sites-recovery-alert\n${repository}\n${runId}`,
  )).slice(0, 32), "hex");
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Record a late/stale recovery state in Core (which pages) — signed for the
 * site this job backs up, but it names nothing to switch off.
 */
export async function alertRecoveryFailure({
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
  state = "stale",
} = {}) {
  if (!["late", "stale"].includes(state)) fail("INVALID_RECOVERY_STATE");
  const siteId = requireUuid(requiredEnv(env, "SITES_PILOT_SITE_ID"));
  const coreConfig = coreConfigFromEnv(env);
  const path = `/internal/v1/sites/${siteId}/recovery-state`;
  const value = await callCore(coreConfig, {
    siteId,
    operationId: recoveryOperationId(env),
    method: "POST",
    path,
    payload: {
      schema_version: 1,
      state,
      observed_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    },
    fetchImpl,
    now,
  });
  validateRecoveryStateResponse(value, state);
  process.stdout.write(`SITES_RECOVERY_ALERTED state=${state} sites_taken_offline=0\n`);
  return true;
}

async function readProtection(coreConfig, siteId, fetchImpl, now) {
  const path = `/internal/v1/sites/${siteId}/retention-protection`;
  const value = await callCore(coreConfig, {
    siteId,
    method: "GET",
    path,
    fetchImpl,
    now,
  });
  return validateProtectionResponse(value, siteId);
}

function protectedMediaIds(protectedArtifacts, downloaded, siteId) {
  const mediaIds = new Set();
  for (const key of protectedArtifacts) {
    const object = downloaded.get(`sites-publication-artifacts/${key}`);
    if (!object) fail("PROTECTED_OBJECT_MISSING");
    let artifact;
    try {
      artifact = JSON.parse(readFileSync(object.path, "utf8"));
    } catch {
      fail("PROTECTED_ARTIFACT_INVALID");
    }
    if (artifact?.site_id !== siteId || !Array.isArray(artifact?.media)) {
      fail("PROTECTED_ARTIFACT_INVALID");
    }
    for (const media of artifact.media) {
      const mediaId = requireUuid(String(media?.id || ""), "PROTECTED_ARTIFACT_INVALID");
      validateObjectIdentity("sites-media-approved", String(media?.object_key || ""), siteId);
      mediaIds.add(mediaId);
    }
  }
  return mediaIds;
}

function isProtected(bucket, key, protectedArtifacts, mediaIds, siteId) {
  if (bucket === "sites-publication-artifacts") return protectedArtifacts.has(key);
  if (bucket === "sites-media-recovery") return true;
  if (bucket !== "sites-media-approved") return false;
  const mediaId = key.split("/")[2];
  return key.startsWith(`approved/${siteId}/`) && mediaIds.has(mediaId);
}

function immutableBundleName(siteId, generatedAt, manifestDigest) {
  const timestamp = generatedAt.replace(/[-:.]/g, "");
  return `mingla-sites-${siteId}-${timestamp}-${manifestDigest}.msbk`;
}

export async function runBackup({
  env = process.env,
  fetchImpl = fetch,
  spawn = spawnSync,
  now = new Date(),
} = {}) {
  for (const name of [
    "SITES_CMS_DATABASE_URL",
    "SITES_CMS_PROJECT_REF",
    "SUPABASE_MANAGEMENT_TOKEN",
    "SITES_PILOT_SITE_ID",
    "SITES_BACKUP_OUTPUT_DIR",
    "SITES_BACKUP_RESULT_PATH",
  ]) requiredEnv(env, name);
  const siteId = requireUuid(env.SITES_PILOT_SITE_ID);
  validateCmsDatabaseUrl(env);
  const storageConfig = storageConfigFromEnv(env);
  const coreConfig = coreConfigFromEnv(env);
  const encryptionKey = encryptionKeyFromEnv(env);
  verifyPostgres17(env, spawn);

  const outputDirectory = resolve(env.SITES_BACKUP_OUTPUT_DIR);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  if (!statSync(outputDirectory).isDirectory()) fail("INVALID_OUTPUT_DIRECTORY");
  const resultPath = resolve(env.SITES_BACKUP_RESULT_PATH);
  if (resolve(resultPath).startsWith(`${realpathSync(outputDirectory)}/`) === false) {
    fail("RESULT_PATH_OUTSIDE_OUTPUT");
  }
  const temporary = mkdtempSync(join(outputDirectory, ".scratch-"));
  chmodSync(temporary, 0o700);
  try {
    const managementProject = await readManagementProject(env, fetchImpl, now);
    if (managementProject.region !== "us-east-2") fail("BACKUP_REGION_MISMATCH");
    const managementBackup = await readManagementBackup(
      env,
      fetchImpl,
      now,
      managementProject,
    );
    if (managementBackup.region !== managementProject.region) fail("BACKUP_REGION_MISMATCH");
    const before = readDatabaseInventory(env, spawn);
    const { references, tenantId, tenants } = buildReferenceMap(before, siteId);
    // A draft-only site has no publications, so Core answers with an empty list.
    const protection = new Map();
    for (const tenant of tenants) {
      protection.set(
        tenant.site_id,
        await readProtection(coreConfig, tenant.site_id, fetchImpl, now),
      );
    }

    const databasePath = join(temporary, "database.dump");
    runCommand(
      "pg_dump",
      [
        "--format=custom",
        "--schema=sites_cms",
        "--no-owner",
        "--no-privileges",
        "--file",
        databasePath,
      ],
      env,
      spawn,
    );
    if (!statSync(databasePath).isFile() || statSync(databasePath).size < 1) {
      fail("DATABASE_DUMP_MISSING");
    }
    chmodSync(databasePath, 0o600);

    const firstListings = new Map();
    for (const bucket of SITES_BUCKETS) {
      firstListings.set(bucket, await listBackedUpObjects(storageConfig, bucket, fetchImpl));
    }
    const downloaded = new Map();
    let index = 0;
    for (const bucket of SITES_BUCKETS) {
      for (const listed of firstListings.get(bucket)) {
        const owner = resolveObjectOwner(bucket, listed.key, tenants);
        const bytes = await getObject(storageConfig, bucket, listed.key, fetchImpl);
        if (bytes.byteLength !== listed.bytes) fail("OBJECT_SIZE_MISMATCH");
        const path = join(temporary, `object-${String(index).padStart(8, "0")}.bin`);
        writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
        downloaded.set(`${bucket}/${listed.key}`, {
          bucket,
          key: listed.key,
          owner,
          path,
          bytes: bytes.byteLength,
          sha256: sha256Bytes(bytes),
        });
        index += 1;
      }
    }
    const secondListings = new Map();
    for (const bucket of SITES_BUCKETS) {
      secondListings.set(bucket, await listBackedUpObjects(storageConfig, bucket, fetchImpl));
      if (stableJson(secondListings.get(bucket)) !== stableJson(firstListings.get(bucket))) {
        fail("OBJECT_INVENTORY_CHANGED_DURING_BACKUP");
      }
    }
    const after = readDatabaseInventory(env, spawn);
    if (stableJson(before) !== stableJson(after)) fail("DATABASE_CHANGED_DURING_BACKUP");
    assertReferenceIntegrity(references, downloaded);
    const protectedMedia = new Map(tenants.map((tenant) => [
      tenant.site_id,
      protectedMediaIds(protection.get(tenant.site_id), downloaded, tenant.site_id),
    ]));
    const generatedAt = now.toISOString();
    const databaseBackupVerifiedAt = managementBackup.state === "pending_first_backup"
      ? generatedAt
      : managementBackup.inserted_at;
    const objects = [...downloaded.values()].sort((left, right) =>
      `${left.bucket}/${left.key}`.localeCompare(`${right.bucket}/${right.key}`))
      .map((object) => ({
        bucket: object.bucket,
        key: object.key,
        bytes: object.bytes,
        sha256: object.sha256,
        // #2830 — a shared font has no owner: no site, and always kept, since
        // any published site may use it.
        site_id: object.owner === null ? null : object.owner.site_id,
        reference_state:
          references.get(`${object.bucket}/${object.key}`)?.state || "unreferenced",
        protected: object.owner === null || isProtected(
          object.bucket,
          object.key,
          protection.get(object.owner.site_id),
          protectedMedia.get(object.owner.site_id),
          object.owner.site_id,
        ),
        path: object.path,
      }));
    const manifest = {
      schema_version: 2,
      site_id: siteId,
      tenant_id: tenantId,
      tenants: tenants.map((tenant) => {
        const owned = objects.filter((object) => object.site_id === tenant.site_id);
        return {
          tenant_id: tenant.tenant_id,
          site_id: tenant.site_id,
          documents: tenant.documents,
          objects: owned.length,
          object_bytes: owned.reduce((total, object) => total + object.bytes, 0),
        };
      }),
      generated_at: generatedAt,
      database: {
        format: "pg_dump-custom",
        bytes: statSync(databasePath).size,
        sha256: sha256Bytes(readFileSync(databasePath)),
      },
      backup: {
        database_backup_verified_at: databaseBackupVerifiedAt,
        management_observed_at: now.toISOString(),
        retention_days: managementBackup.retention_days,
      },
      counts: {
        tenants: before.counts.tenants,
        documents: before.counts.documents,
        objects: objects.length,
        object_bytes: objects.reduce((total, object) => total + object.bytes, 0),
      },
      objects: objects.map(({ path, ...object }) => object),
    };
    validateManifest(manifest, new Date(generatedAt));
    const manifestDigest = sha256Bytes(Buffer.from(stableJson(manifest)));
    const plaintextPath = join(temporary, "backup.plain");
    await writePlainBundle(plaintextPath, manifest, databasePath, objects);
    const bundleName = immutableBundleName(siteId, generatedAt, manifestDigest);
    const bundlePath = join(outputDirectory, bundleName);
    const encrypted = await encryptBundle(plaintextPath, bundlePath, encryptionKey);
    const result = {
      ok: true,
      code: "SITES_BACKUP_BUNDLE_READY",
      bundle_name: basename(bundlePath),
      bundle_path: bundlePath,
      bundle_sha256: encrypted.sha256,
      manifest_digest: manifestDigest,
      database_backup_verified_at: databaseBackupVerifiedAt,
      managed_backup_state: managementBackup.state,
      object_manifest_verified_at: generatedAt,
      object_count: manifest.counts.objects,
      object_bytes: manifest.counts.object_bytes,
      // #2830 — the sites this verified snapshot covers; the retention job
      // sweeps exactly these.
      site_ids: tenants.map((tenant) => tenant.site_id),
    };
    writeSafeResult(resultPath, result);
    process.stdout.write(
      `SITES_BACKUP_OK tenants=${tenants.length} objects=${result.object_count} bytes=${result.object_bytes}\n`,
    );
    // decryptBundle and the restore drill read the whole bundle at once, and
    // Node refuses a file over 2 GiB. Say so while there is still room.
    if (encrypted.bytes > BUNDLE_SIZE_WARNING_BYTES) {
      process.stdout.write(`::warning::SITES_BACKUP_NEAR_SIZE_LIMIT bytes=${encrypted.bytes}\n`);
    }
    return result;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export async function recordBackupEvidence({
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
} = {}) {
  for (const name of [
    "SITES_BACKUP_RESULT_PATH",
    "SITES_BACKUP_BLOB_PATHNAME",
    "SITES_BACKUP_INDEPENDENT_READBACK_SHA256",
    "SITES_BACKUP_UPLOAD_VERIFIED_AT",
    "SITES_BACKUP_RESTORE_RESULT_PATH",
    "SITES_PILOT_SITE_ID",
  ]) requiredEnv(env, name);
  let result;
  try {
    result = JSON.parse(readFileSync(resolve(env.SITES_BACKUP_RESULT_PATH), "utf8"));
  } catch {
    fail("BACKUP_RESULT_INVALID");
  }
  const siteId = requireUuid(env.SITES_PILOT_SITE_ID);
  const expectedKeys = [
    "bundle_name", "bundle_path", "bundle_sha256", "code",
    "database_backup_verified_at", "managed_backup_state", "manifest_digest", "object_bytes",
    "object_count", "object_manifest_verified_at", "ok", "site_ids",
  ];
  if (
    !result || JSON.stringify(Object.keys(result).sort()) !== JSON.stringify(expectedKeys.sort()) ||
    result.ok !== true || result.code !== "SITES_BACKUP_BUNDLE_READY" ||
    !/^[0-9a-f]{64}$/.test(result.bundle_sha256) ||
    !/^[0-9a-f]{64}$/.test(result.manifest_digest) ||
    !["current", "pending_first_backup", "retention_proven"].includes(
      result.managed_backup_state,
    ) ||
    !Number.isSafeInteger(result.object_count) || result.object_count < 0 ||
    !Number.isSafeInteger(result.object_bytes) || result.object_bytes < 0 ||
    !Array.isArray(result.site_ids) || !result.site_ids.includes(siteId)
  ) fail("BACKUP_RESULT_INVALID");
  if (
    env.SITES_BACKUP_INDEPENDENT_READBACK_SHA256 !== result.bundle_sha256 ||
    env.SITES_BACKUP_BLOB_PATHNAME !== `recovery/sites/${result.bundle_name}`
  ) fail("INDEPENDENT_BACKUP_READBACK_MISMATCH");
  const verified = Date.parse(env.SITES_BACKUP_UPLOAD_VERIFIED_AT);
  if (
    !Number.isFinite(verified) || verified > now.getTime() + 5 * 60 * 1000 ||
    now.getTime() - verified > 60 * 60 * 1000
  ) fail("INDEPENDENT_BACKUP_READBACK_STALE");
  let restore;
  try {
    restore = JSON.parse(
      readFileSync(resolve(env.SITES_BACKUP_RESTORE_RESULT_PATH), "utf8"),
    );
  } catch {
    fail("RESTORE_RESULT_INVALID");
  }
  const restoreKeys = [
    "code", "document_count", "object_bytes", "object_count", "ok",
    "restore_drill_evidence_digest", "restore_drill_verified_at", "tenant_count",
  ];
  const restoredAt = Date.parse(restore?.restore_drill_verified_at);
  if (
    !restore || JSON.stringify(Object.keys(restore).sort()) !==
      JSON.stringify(restoreKeys.sort()) ||
    restore.ok !== true || restore.code !== "SITES_RESTORE_DRILL_COMPLETE" ||
    restore.object_count !== result.object_count ||
    restore.object_bytes !== result.object_bytes ||
    restore.tenant_count !== result.site_ids.length ||
    !Number.isSafeInteger(restore.document_count) || restore.document_count < 1 ||
    !/^[0-9a-f]{64}$/.test(restore.restore_drill_evidence_digest) ||
    !Number.isFinite(restoredAt) || restoredAt > now.getTime() + 5 * 60 * 1000 ||
    now.getTime() - restoredAt > 60 * 60 * 1000
  ) fail("RESTORE_RESULT_INVALID");
  const coreConfig = coreConfigFromEnv(env);
  const readinessPath = `/internal/v1/sites/${siteId}/readiness-evidence`;
  const readiness = await callCore(coreConfig, {
    siteId,
    method: "POST",
    path: readinessPath,
    payload: {
      schema_version: 1,
      evidence_kind: "nightly_backup",
      observed_at: now.toISOString(),
      backup_retention_days: 7,
      database_backup_verified_at: result.database_backup_verified_at,
      object_manifest_verified_at: result.object_manifest_verified_at,
      manifest_digest: result.manifest_digest,
      backup_bundle_digest: result.bundle_sha256,
      object_count: result.object_count,
      object_bytes: result.object_bytes,
    },
    fetchImpl,
    now,
  });
  validateReadinessResponse(readiness, siteId, "nightly_backup");
  if (
    readiness.readiness.backup_retention_days !== 7 ||
    !timestampsRepresentSameInstant(
      readiness.readiness.database_backup_verified_at,
      result.database_backup_verified_at,
    ) ||
    !timestampsRepresentSameInstant(
      readiness.readiness.object_manifest_verified_at,
      result.object_manifest_verified_at,
    )
  ) fail("CORE_READINESS_READBACK_MISMATCH");
  process.stdout.write("SITES_BACKUP_EVIDENCE_OK\n");
  return readiness;
}

async function runBackupCli() {
  try {
    return await runBackup();
  } catch (error) {
    if (error && DEACTIVATING_BACKUP_CODES.has(error.code)) {
      try {
        await alertForBackupFailure({ error });
      } catch {
        fail("RECOVERY_ALERT_FAILED");
      }
    }
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const action = process.argv[2] || "create";
  (action === "create"
    ? runBackupCli()
    : action === "record-evidence"
      ? recordBackupEvidence()
      // #2829 — the workflow still calls its old "deactivate" step by this
      // name; it now records an alert and takes nothing down.
      : action === "alert" || action === "deactivate"
        ? alertRecoveryFailure()
      : Promise.reject(new Error("unsupported")))
    .catch(safeCliFailure);
}
